import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  AVOXA_MODES,
  decodeAvoxaOffline,
  decodeWav,
  encodeAvoxa,
  getAvoxaDimensions,
  isAvoxaBeaconFrame,
} from '../src/dsp';
import type { AvoxaAspectCode, AvoxaModeSpec, ImageBuffer } from '../src/dsp';
import { computeImagePsnr } from '../src/dsp/avoxa/channelSim';

/**
 * The on-air format is frozen: released apps must keep understanding each other. If a test here fails, the
 * change breaks reception between versions. Give the new format an unused variant of wire index 14 (or
 * index 15) instead of updating these values.
 */

/** Test picture of `fixtures/avoxa_uq9.wav` (UQ9, 4:3, 12 kHz). */
function goldenPicture(): ImageBuffer {
  const [width, height] = [320, 240];
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i += 4) {
      const box = (x >> 5) % 2 === (y >> 5) % 2;
      data[i] = box ? 220 : x >> 1;
      data[i + 1] = box ? 40 + (y >> 1) : 170;
      data[i + 2] = box ? 60 : 200 - (y >> 1);
      data[i + 3] = 255;
    }
  }
  return { width, height, data };
}

describe('Avoxa frozen on-air format', () => {
  const golden = decodeWav(readFileSync(resolve('tests/fixtures/avoxa_uq9.wav')));

  it('still decodes the reference transmission', () => {
    const frame = decodeAvoxaOffline(golden.samples, golden.sampleRate)!;
    expect(frame.mode.id).toBe('avoxa_uq9');
    expect(frame.aspectCode).toBe(0);
    expect(frame.receivedFrames).toBe(55);
    expect(computeImagePsnr(goldenPicture(), frame.image)).toBeGreaterThan(20.5);
  });

  it('still transmits the reference waveform', () => {
    const { samples } = encodeAvoxa(goldenPicture(), { sampleRate: 12000, mode: 'avoxa_uq9', aspectCode: 0 });
    expect(samples.length).toBe(golden.samples.length);
    let error = 0;
    let power = 0;
    samples.forEach((v, i) => {
      error += (v - golden.samples[i]) ** 2;
      power += v * v;
    });
    expect(error / power).toBeLessThan(1e-6);
  });

  it('keeps the frame layout and picture sizes of all modes', () => {
    const layoutOf = (mode: AvoxaModeSpec) => [
      mode.wireIndex,
      mode.wireVariant,
      ([0, 1, 2, 3] as AvoxaAspectCode[]).map((a) => Object.values(getAvoxaDimensions(mode.tier, a))),
      Array.from({ length: mode.totalFrames }, (_, f) => (isAvoxaBeaconFrame(f) ? 'beacon' : 'picture')),
      mode.analogCutoff,
      mode.coarsePriority,
    ];
    const hash = (mode: AvoxaModeSpec) =>
      createHash('sha256').update(JSON.stringify(layoutOf(mode))).digest('hex').slice(0, 16);
    expect(Object.fromEntries(AVOXA_MODES.map((mode) => [mode.id, hash(mode)]))).toEqual({
      avoxa_uq9: '498f1c0cf65f7a1d',
      avoxa_uq13: '2f6ce2f82217ab10',
      avoxa_uq47: '49876a82da9866b4',
      avoxa_uq64: 'd8939b4d499a20f5',
      avoxa_uq96: 'c89249beaf070d1c',
      avoxa_uq144: 'fe355d432110112e',
      avoxa_uq47s: '7eea7aa14f5d06f4',
      avoxa_uq96s: '459c9a25011790f3',
      avoxa_uq144s: '12ae16e3850526b3',
      avoxa_bw7: '2864141e83760cf7',
      avoxa_bw28: 'a5541bb813db5b70',
      avoxa_bw60: 'f09da23c376fb7f0',
      avoxa_bw90: 'dca7ff8191080dcc',
    });
  });
});
