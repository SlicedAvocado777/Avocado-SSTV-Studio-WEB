import { describe, expect, it } from 'vitest';
import {
  FmDemodulator,
  SSTV_MODES,
  computeVisEvenParity,
  decodeSstvOffline,
  encodeSstv,
  estimateTransmissionMs,
  getModeById,
  SstvDecoder,
} from '../src/dsp';
import { compareImages, generateTestPattern } from './helpers';

const FULL_LOOPBACK_MODES = [
  'robot8bw',
  'robot12bw',
  'robot36',
  'robot72',
  'martin1',
  'martin2',
  'scottie1',
  'scottie2',
  'pd50',
  'pd120',
  'wraaseSc2_180',
] as const;

const LONG_PARTIAL_MODES = ['scottieDx', 'pd180', 'pd240', 'pd290'] as const;

describe('TX Protocol Timing & VIS Accuracy Audit', () => {
  it('encodes exact N7CXI duration (within +/- 1 ms) and valid header/VIS tones across all modes', () => {
    const sampleRate = 48000;
    for (const mode of SSTV_MODES) {
      const expectedMs = estimateTransmissionMs(mode, { includeVis: true });
      // For speed, verify exact sample count via full encode on <= 125s modes and header/VIS check
      if (expectedMs <= 130_000) {
        const img = generateTestPattern(mode.width, mode.height);
        const res = encodeSstv(img, mode, { sampleRate, includeVis: true });
        const actualMs = (res.samples.length / sampleRate) * 1000;
        expect(Math.abs(actualMs - expectedMs), `${mode.id} duration drift`).toBeLessThanOrEqual(1.0);
      }
      // Verify VIS even parity consistency
      const parity = computeVisEvenParity(mode.visCode);
      let ones = parity;
      for (let b = 0; b < 7; b++) ones += (mode.visCode >> b) & 1;
      expect(ones % 2).toBe(0);
    }
  });

  it('produces exact Calibration Header (1900/1200/1900 Hz) and VIS bit tones', () => {
    const sampleRate = 44100;
    const mode = getModeById('martin1')!;
    const img = generateTestPattern(mode.width, mode.height);
    const tx = encodeSstv(img, mode, { sampleRate, includeVis: true });

    // Demodulate first 1.0 s only
    const headSamples = tx.samples.subarray(0, Math.round(sampleRate * 1.0));
    const demod = new FmDemodulator(sampleRate);
    const freqs = demod.process(headSamples);
    const spms = demod.outputSampleRate / 1000;

    const meanRange = (ms0: number, ms1: number): number => {
      const i0 = Math.round(ms0 * spms);
      const i1 = Math.round(ms1 * spms);
      let s = 0;
      for (let i = i0; i < i1; i++) s += freqs[i];
      return s / (i1 - i0);
    };

    // Leader 1 (300 ms @ 1900 Hz)
    expect(Math.abs(meanRange(40, 260) - 1900)).toBeLessThan(10);
    // Break (10 ms @ 1200 Hz, from 300 to 310 ms)
    expect(Math.abs(meanRange(303, 308) - 1200)).toBeLessThan(35);
    // Leader 2 (300 ms @ 1900 Hz, from 310 to 610 ms)
    expect(Math.abs(meanRange(350, 570) - 1900)).toBeLessThan(10);
    // Start bit (30 ms @ 1200 Hz, from 610 to 640 ms)
    expect(Math.abs(meanRange(616, 634) - 1200)).toBeLessThan(15);

    // 7 VIS bits + Even parity bit for Martin M1 (0x2C = 0b0101100, 3 ones -> parity = 1)
    const expectedBits = [0, 0, 1, 1, 0, 1, 0, 1];
    for (let b = 0; b < 8; b++) {
      const startMs = 640 + b * 30;
      const expectedHz = expectedBits[b] === 1 ? 1100 : 1300;
      expect(Math.abs(meanRange(startMs + 6, startMs + 24) - expectedHz)).toBeLessThan(15);
    }
    // Stop bit (30 ms @ 1200 Hz, from 880 to 910 ms)
    expect(Math.abs(meanRange(886, 904) - 1200)).toBeLessThan(15);
  });
});

describe('Full-Frame Dual Sample Rate Loopback (44100 Hz & 48000 Hz)', () => {
  for (const sampleRate of [44100, 48000] as const) {
    for (const modeId of FULL_LOOPBACK_MODES) {
      it(`loopbacks ${modeId} at ${sampleRate} Hz with Auto VIS and MAE <= 15`, () => {
        const mode = getModeById(modeId)!;
        const refImg = generateTestPattern(mode.width, mode.height);
        const tx = encodeSstv(refImg, mode, { sampleRate, includeVis: true });

        const frame = decodeSstvOffline(tx.samples, sampleRate);
        expect(frame).not.toBeNull();
        expect(frame!.visDetected).toBe(true);
        expect(frame!.visParityOk).toBe(true);
        expect(frame!.mode.id).toBe(mode.id);
        expect(frame!.image.width).toBe(mode.width);
        expect(frame!.image.height).toBe(mode.height);

        const metrics = compareImages(refImg, frame!.image, {
          grayscaleOnly: mode.colorEncoding === 'bw',
        });

        console.info(
          `[Loopback ${mode.shortName} @ ${sampleRate}Hz] MAE=${metrics.mae.toFixed(2)} PSNR=${metrics.psnr.toFixed(2)}dB SyncQ=${(frame!.syncQuality * 100).toFixed(1)}%`,
        );

        expect(metrics.mae).toBeLessThanOrEqual(15);
      });
    }
  }
});

describe('Ultra-Long Modes Tiered Verification (VIS + Duration + First 20 Lines)', () => {
  for (const modeId of LONG_PARTIAL_MODES) {
    it(`verifies ${modeId} VIS, exact duration (+/- 1 ms), and first 20 decoded lines MAE <= 15`, () => {
      const sampleRate = 48000;
      const mode = getModeById(modeId)!;
      const refImg = generateTestPattern(mode.width, mode.height);
      const tx = encodeSstv(refImg, mode, { sampleRate, includeVis: true });

      const expectedMs = estimateTransmissionMs(mode, { includeVis: true });
      const actualMs = (tx.samples.length / sampleRate) * 1000;
      expect(Math.abs(actualMs - expectedMs)).toBeLessThanOrEqual(1.0);

      // Decode only enough PCM for header + first 24 lines (20+ lines guaranteed)
      const framesNeeded = Math.ceil(24 / mode.linesPerFrame);
      const prefixMs = 1200 + framesNeeded * mode.frameMs;
      const prefixSamples = Math.min(tx.samples.length, Math.ceil((prefixMs / 1000) * sampleRate));

      const decoder = new SstvDecoder({ sampleRate, autoVis: true });
      const chunkSize = 4096;
      for (let i = 0; i < prefixSamples; i += chunkSize) {
        decoder.processSamples(tx.samples.subarray(i, Math.min(prefixSamples, i + chunkSize)));
      }

      const status = decoder.getStatus();
      expect(status.visDetected).toBe(true);
      expect(status.visParityOk).toBe(true);
      expect(status.mode?.id).toBe(mode.id);
      expect(status.currentLine).toBeGreaterThanOrEqual(20);

      const img = decoder.getCurrentImage()!;
      const metrics = compareImages(refImg, img, { startRow: 0, endRow: 20 });
      console.info(
        `[Long ${mode.shortName} @ ${sampleRate}Hz] Duration=${actualMs.toFixed(1)}ms (exp ${expectedMs.toFixed(1)}ms) First20 MAE=${metrics.mae.toFixed(2)}`,
      );
      expect(metrics.mae).toBeLessThanOrEqual(15);
    });
  }
});
