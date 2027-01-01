import { gunzipSync, gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  getRawFileProtocol,
  isRawFile,
  packAvoxaFrame,
  packSstvFrame,
  packWefaxFrame,
  unpackAvoxaFrame,
  unpackSstvFrame,
  unpackWefaxFrame,
} from '../src/audio/rawFile';
import type { RawPictureSettings } from '../src/audio/rawFile';
import {
  decodeAvoxaOffline,
  decodeSstvOffline,
  decodeWefaxOffline,
  encodeAvoxa,
  encodeSstv,
  encodeWefax,
  estimateAutoSlant,
  estimateStraightSlant,
  getModeById,
  reconstructAvoxaImage,
  redrawDecodedFrame,
  redrawWefaxFrame,
} from '../src/dsp';
import { addAwgn, generateTestPattern } from './helpers';

const SETTINGS: RawPictureSettings = {
  timestamp: 1_767_350_000_000,
  rotationDeg: 90,
  slantPpm: 120.5,
  phaseMs: -1.25,
  verticalShiftRows: 4,
  rowShifts: [
    { startRow: 20, endRow: 41, offsetMs: 12.5 },
    { startRow: 90, endRow: 7, offsetMs: -3 },
  ],
  straighten: false,
  colorLineShift: 0,
  denoiseStrength: 0.4,
  restore: true,
};

const PREFIX_BYTES = 8;

/** Changes the JSON header of a RAW file. */
function editHeader(file: Uint8Array, edit: (header: Record<string, any>) => void): Uint8Array {
  const body = gunzipSync(file.subarray(PREFIX_BYTES));
  const end = 4 + body.readUInt32LE(0);
  const header = JSON.parse(body.subarray(4, end).toString());
  edit(header);
  const json = Buffer.from(JSON.stringify(header));
  const length = Buffer.alloc(4);
  length.writeUInt32LE(json.length);
  const packed = gzipSync(Buffer.concat([length, json, body.subarray(end)]));
  return new Uint8Array(Buffer.concat([file.subarray(0, PREFIX_BYTES), packed]));
}

function largestDifference(a: ArrayLike<number>, b: ArrayLike<number>): number {
  expect(a.length).toBe(b.length);
  let largest = 0;
  for (let i = 0; i < a.length; i++) largest = Math.max(largest, Math.abs(a[i] - b[i]));
  return largest;
}

describe('RAW files', () => {
  const mode = getModeById('robot36')!;
  const clean = encodeSstv(generateTestPattern(mode.width, mode.height), mode, {
    sampleRate: 16000,
    includeVis: true,
  });
  const sstvFrame = decodeSstvOffline(addAwgn(clean.samples, 15), 16000)!;

  it('keep an SSTV picture that can be corrected as before', async () => {
    const file = await packSstvFrame(sstvFrame, SETTINGS);
    expect(isRawFile(file)).toBe(true);
    expect(getRawFileProtocol(file)).toBe('sstv');

    const { frame, settings } = await unpackSstvFrame(file);
    expect(settings).toEqual(SETTINGS);
    expect(frame.mode).toBe(sstvFrame.mode);
    expect(frame.slantPpm).toBe(sstvFrame.slantPpm);
    for (const adjustments of [SETTINGS, { slantPpm: 0, phaseMs: 0, straighten: true }]) {
      const before = redrawDecodedFrame(sstvFrame, adjustments).data;
      expect(largestDifference(redrawDecodedFrame(frame, adjustments).data, before)).toBeLessThanOrEqual(6);
    }
    // The picture in the file is the adjusted one
    expect(frame.image.data).toEqual(redrawDecodedFrame(frame, SETTINGS).data);
    expect(estimateAutoSlant(frame).slantPpm).toBeCloseTo(estimateAutoSlant(sstvFrame).slantPpm, 0);
    expect(estimateStraightSlant(frame).slantPpm).toBeCloseTo(estimateStraightSlant(sstvFrame).slantPpm, 0);
  });

  it('keep grey and colour WEFAX pictures without loss', async () => {
    for (const color of [false, true]) {
      const { samples } = encodeWefax(generateTestPattern(400, 120), {
        sampleRate: 12000,
        ioc: 288,
        lpm: 240,
        color,
      });
      const sent = decodeWefaxOffline(samples, 12000, { ioc: 288, lpm: 240, color })!;
      const { frame, settings } = await unpackWefaxFrame(await packWefaxFrame(sent, SETTINGS));
      expect(settings).toEqual(SETTINGS);
      expect(frame.rawFreqDeciHz).toEqual(sent.rawFreqDeciHz);
      expect(frame.height).toBe(sent.height);
      expect(redrawWefaxFrame(frame, SETTINGS).data).toEqual(redrawWefaxFrame(sent, SETTINGS).data);
    }
  });

  it('keep an AVOXA picture without loss', async () => {
    const { samples } = encodeAvoxa(generateTestPattern(320, 240), { sampleRate: 16000, mode: 'avoxa_uq9' });
    const sent = decodeAvoxaOffline(samples, 16000)!;
    const info = {
      modeId: sent.mode.id,
      width: sent.width,
      height: sent.height,
      receivedFrames: sent.receivedFrames,
      totalFrames: sent.totalFrames,
      estimatedSnrDb: Infinity,
      frequencyOffsetHz: sent.frequencyOffsetHz,
      clockDriftPpm: sent.clockDriftPpm + 0, // JSON has no -0
      lateJoin: sent.lateJoin,
    };
    const file = await packAvoxaFrame(sent.retainedState, info, SETTINGS);
    const raw = await unpackAvoxaFrame(file);
    expect(raw.settings).toEqual(SETTINGS);
    expect(raw.info).toEqual({ ...info, estimatedSnrDb: 0 });
    expect(raw.mode).toBe(sent.mode);
    expect(reconstructAvoxaImage(raw.state, SETTINGS).data).toEqual(
      reconstructAvoxaImage(sent.retainedState, SETTINGS).data,
    );
    await expect(
      unpackAvoxaFrame(editHeader(file, ({ frame }) => (frame.width = 640))),
    ).rejects.toThrow('picture size');
  });

  it('are refused when damaged, foreign or from a newer version', async () => {
    const file = await packSstvFrame(sstvFrame, SETTINGS);
    expect(isRawFile(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0]))).toBe(false);
    expect(isRawFile(new Uint8Array())).toBe(false);

    const newer = file.slice();
    newer[6] = 2;
    expect(() => getRawFileProtocol(newer)).toThrow();

    const flipped = file.slice();
    flipped[file.length >> 1] ^= 0xff;
    await expect(unpackSstvFrame(flipped)).rejects.toThrow();
    await expect(unpackSstvFrame(file.subarray(0, file.length >> 1))).rejects.toThrow();
    await expect(unpackWefaxFrame(file)).rejects.toThrow();

    const edits: ReadonlyArray<(header: Record<string, any>) => void> = [
      ({ frame }) => (frame.modeId = 'constructor'),
      ({ frame }) => (frame.sampleRate = 0),
      ({ frame }) => frame.lineSyncEnds.pop(),
      ({ settings }) => (settings.slantPpm = '5'),
      ({ settings }) => (settings.rotationDeg = 45),
      ({ settings }) => (settings.rowShifts = null),
      ({ arrays }) => (arrays[0].length *= 2),
      ({ arrays }) => (arrays[0].type = 'f32'),
      ({ arrays }) => arrays.pop(),
    ];
    await unpackSstvFrame(editHeader(file, () => {}));
    for (const edit of edits) await expect(unpackSstvFrame(editHeader(file, edit))).rejects.toThrow();
  });
});
