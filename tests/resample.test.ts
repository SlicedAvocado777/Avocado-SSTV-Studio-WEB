import { describe, expect, it } from 'vitest';
import { DEFAULT_RESAMPLE_METHOD, resampleImage } from '../src/dsp';
import type { ImageBuffer, ResampleMethod } from '../src/dsp';

const ALL_METHODS: readonly ResampleMethod[] = ['lohalo', 'lanczos3', 'mitchell', 'area'];

function makeSolidImage(w: number, h: number, r: number, g: number, b: number, a = 255): ImageBuffer {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    data[i * 4] = r;
    data[i * 4 + 1] = g;
    data[i * 4 + 2] = b;
    data[i * 4 + 3] = a;
  }
  return { width: w, height: h, data };
}

function makeStepEdgeImage(w: number, h: number, low = 30, high = 220): ImageBuffer {
  const data = new Uint8ClampedArray(w * h * 4);
  const split = Math.floor(w / 2);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const v = x < split ? low : high;
      const o = (y * w + x) * 4;
      data[o] = v;
      data[o + 1] = v;
      data[o + 2] = v;
      data[o + 3] = 255;
    }
  }
  return { width: w, height: h, data };
}

describe('High-Quality Downscale Resampling (LoHalo / Lanczos3 / Mitchell / Area)', () => {
  it('defaults to LoHalo', () => {
    expect(DEFAULT_RESAMPLE_METHOD).toBe('lohalo');
  });

  it('preserves flat uniform colors with zero dark border or weight-normalization drift across all algorithms', () => {
    const src = makeSolidImage(480, 360, 142, 87, 205, 255);
    for (const method of ALL_METHODS) {
      const dst = resampleImage(src, 160, 120, method);
      expect(dst.width).toBe(160);
      expect(dst.height).toBe(120);

      for (let i = 0; i < dst.width * dst.height; i++) {
        const o = i * 4;
        expect(Math.abs(dst.data[o] - 142)).toBeLessThanOrEqual(1);
        expect(Math.abs(dst.data[o + 1] - 87)).toBeLessThanOrEqual(1);
        expect(Math.abs(dst.data[o + 2] - 205)).toBeLessThanOrEqual(1);
        expect(dst.data[o + 3]).toBe(255);
      }
    }
  });

  it('keeps all RGB values strictly in [0, 255] and suppresses ringing halos in LoHalo on sharp step edges', () => {
    const low = 40;
    const high = 215;
    const src = makeStepEdgeImage(480, 360, low, high);

    for (const method of ALL_METHODS) {
      const dst = resampleImage(src, 160, 120, method);
      let minVal = 255;
      let maxVal = 0;
      for (let i = 0; i < dst.width * dst.height; i++) {
        const v = dst.data[i * 4];
        expect(Number.isInteger(v)).toBe(true);
        expect(v).toBeGreaterThanOrEqual(0);
        expect(v).toBeLessThanOrEqual(255);
        if (v < minVal) minVal = v;
        if (v > maxVal) maxVal = v;
      }

      if (method === 'lohalo' || method === 'area') {
        // LoHalo local anti-halo clamping & Area averaging produce zero overshoot outside [low, high]
        expect(minVal).toBeGreaterThanOrEqual(low);
        expect(maxVal).toBeLessThanOrEqual(high);
      }
    }
  });

  it('properly anti-aliases high-frequency diagonal/checker patterns at 6x downscale (960x720 -> 160x120)', () => {
    // 2px alternating 0/255 stripes: nearest neighbor would alias into solid black or solid white;
    // proper downscale filters must average near ~127.5 with low variance!
    const w = 960;
    const h = 720;
    const data = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const v = ((x >> 1) + (y >> 1)) % 2 === 0 ? 240 : 16;
        const o = (y * w + x) * 4;
        data[o] = v;
        data[o + 1] = v;
        data[o + 2] = v;
        data[o + 3] = 255;
      }
    }
    const src: ImageBuffer = { width: w, height: h, data };

    for (const method of ALL_METHODS) {
      const dst = resampleImage(src, 160, 120, method);
      // Sample interior region away from outer border
      let sum = 0;
      let cnt = 0;
      for (let y = 10; y < 110; y++) {
        for (let x = 10; x < 150; x++) {
          sum += dst.data[(y * 160 + x) * 4];
          cnt++;
        }
      }
      const mean = sum / cnt;
      expect(Math.abs(mean - 128)).toBeLessThan(8);
    }
  });
});
