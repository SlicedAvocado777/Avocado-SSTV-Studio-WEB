import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { decodeSstvOffline, decodeWav } from '../src/dsp';
import { compareImages, rgbBytesToImageBuffer } from './helpers';

const FIXTURES_DIR = resolve(process.cwd(), 'tests/fixtures');

interface GoldenCase {
  readonly file: string;
  readonly expectedModeId: string;
  readonly expectedWidth: number;
  readonly expectedHeight: number;
  readonly grayscale?: boolean;
}

const GOLDEN_CASES: readonly GoldenCase[] = [
  { file: 'martin_m1', expectedModeId: 'martin1', expectedWidth: 320, expectedHeight: 256 },
  { file: 'scottie_s1', expectedModeId: 'scottie1', expectedWidth: 320, expectedHeight: 256 },
  { file: 'robot_36', expectedModeId: 'robot36', expectedWidth: 320, expectedHeight: 240 },
  { file: 'pd120', expectedModeId: 'pd120', expectedWidth: 640, expectedHeight: 496 },
  {
    file: 'robot_8_bw',
    expectedModeId: 'robot8bw',
    expectedWidth: 160,
    expectedHeight: 120,
    grayscale: true,
  },
];

describe('External Golden WAV Cross-Validation (pySSTV -> Self Rx)', () => {
  for (const tc of GOLDEN_CASES) {
    it(`decodes external pySSTV ${tc.file}.wav with Auto VIS and MAE <= 15`, () => {
      const wavPath = resolve(FIXTURES_DIR, `${tc.file}.wav`);
      const rgbPath = resolve(FIXTURES_DIR, `${tc.file}.rgb`);
      expect(existsSync(wavPath), `Missing fixture ${wavPath}`).toBe(true);
      expect(existsSync(rgbPath), `Missing fixture ${rgbPath}`).toBe(true);

      const wav = decodeWav(readFileSync(wavPath));
      const refImage = rgbBytesToImageBuffer(
        readFileSync(rgbPath),
        tc.expectedWidth,
        tc.expectedHeight,
      );

      const frame = decodeSstvOffline(wav.samples, wav.sampleRate);
      expect(frame).not.toBeNull();
      expect(frame!.visDetected).toBe(true);
      expect(frame!.visParityOk).toBe(true);
      expect(frame!.mode.id).toBe(tc.expectedModeId);
      expect(frame!.image.width).toBe(tc.expectedWidth);
      expect(frame!.image.height).toBe(tc.expectedHeight);

      // External pySSTV/Pillow grayscale fixtures use BT.601 luma
      const grayscaleMode = tc.grayscale ? 'bt601' : undefined;
      const metrics = compareImages(refImage, frame!.image, {
        grayscaleOnly: tc.grayscale,
        grayscaleMode,
      });

      // Verify top 3 rows and bottom third have no VIS/start-sync misalignment or accumulated slant
      const topMetrics = compareImages(refImage, frame!.image, {
        startRow: 0,
        endRow: 3,
        grayscaleOnly: tc.grayscale,
        grayscaleMode,
      });
      const bottomStart = Math.floor(tc.expectedHeight * 0.65);
      const bottomMetrics = compareImages(refImage, frame!.image, {
        startRow: bottomStart,
        endRow: tc.expectedHeight,
        grayscaleOnly: tc.grayscale,
        grayscaleMode,
      });

      console.info(
        `[Golden ${tc.file}] VIS=${frame!.mode.shortName} MAE=${metrics.mae.toFixed(2)} PSNR=${metrics.psnr.toFixed(2)}dB Top3MAE=${topMetrics.mae.toFixed(2)} BottomMAE=${bottomMetrics.mae.toFixed(2)} Slant=${frame!.slantPpm.toFixed(1)}ppm SyncQ=${(frame!.syncQuality * 100).toFixed(1)}%`,
      );

      expect(metrics.mae).toBeLessThanOrEqual(15);
      expect(topMetrics.mae).toBeLessThanOrEqual(15);
      expect(bottomMetrics.mae).toBeLessThanOrEqual(15);
      expect(Math.abs(frame!.slantPpm)).toBeLessThan(250);
    });
  }
});
