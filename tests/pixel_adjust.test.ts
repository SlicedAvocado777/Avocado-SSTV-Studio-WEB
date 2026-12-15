import { describe, expect, it } from 'vitest';
import { estimatePixelAutoSlant, transformImagePixelDomain } from '../src/dsp';
import type { ImageBuffer } from '../src/dsp';

function makeBarGridImage(width: number, height: number): ImageBuffer {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      // Distinct crisp vertical bars + horizontal bands so slant & roll are unambiguous
      const bar = Math.floor((x / width) * 8);
      const isBand = y >= Math.floor(height * 0.45) && y <= Math.floor(height * 0.55);
      const v = isBand ? (bar % 2 === 0 ? 40 : 220) : bar % 2 === 0 ? 235 : 25;
      data[idx] = v;
      data[idx + 1] = bar % 3 === 0 ? 200 : v;
      data[idx + 2] = y % 256;
      data[idx + 3] = 255;
    }
  }
  return { width, height, data };
}

function measureMae(a: ImageBuffer, b: ImageBuffer, margin = 8): number {
  let sum = 0;
  let count = 0;
  for (let y = margin; y < a.height - margin; y++) {
    for (let x = margin; x < a.width - margin; x++) {
      const i = (y * a.width + x) * 4;
      sum += Math.abs(a.data[i] - b.data[i]);
      sum += Math.abs(a.data[i + 1] - b.data[i + 1]);
      sum += Math.abs(a.data[i + 2] - b.data[i + 2]);
      count += 3;
    }
  }
  return sum / Math.max(1, count);
}

describe('Pixel-Domain Geometry Rescue (Imported Images)', () => {
  it('applies exact circular Horizontal Roll and Vertical Roll without black borders', () => {
    const src = makeBarGridImage(64, 40);
    const shifted = transformImagePixelDomain(src, {
      slantPpm: 0,
      horizontalShiftPx: 12,
      verticalShiftRows: 7,
    });

    expect(shifted.width).toBe(64);
    expect(shifted.height).toBe(40);
    // Verify alpha stays 255 everywhere (zero black/transparent gaps)
    for (let i = 3; i < shifted.data.length; i += 4) {
      expect(shifted.data[i]).toBe(255);
    }

    // Applying exact inverse vertical then horizontal roll restores the image
    const restored = transformImagePixelDomain(shifted, {
      slantPpm: 0,
      horizontalShiftPx: -12,
      verticalShiftRows: -7,
    });
    expect(measureMae(src, restored, 1)).toBeLessThan(0.01);
  });

  it('straightens synthetic +300 ppm and -240 ppm slanted imported images via Auto Slant', () => {
    const straight = makeBarGridImage(320, 240);

    // 1. Already straight image must NOT be degraded
    const straightEst = estimatePixelAutoSlant(straight);
    expect(straightEst.applied).toBe(false);
    expect(straightEst.slantPpm).toBe(0);

    // 2. Introduce synthetic slant by shearing with -300 ppm (so edges drift right as y increases -> requires +300 ppm to undo)
    for (const trueCorrectionPpm of [300, -240]) {
      const slanted = transformImagePixelDomain(straight, {
        slantPpm: -trueCorrectionPpm,
        horizontalShiftPx: 0,
        verticalShiftRows: 0,
      });

      const beforeMae = measureMae(straight, slanted, 12);
      const est = estimatePixelAutoSlant(slanted);
      expect(est.applied).toBe(true);
      expect(Math.abs(est.slantPpm - trueCorrectionPpm)).toBeLessThan(25);

      const rescued = transformImagePixelDomain(slanted, {
        slantPpm: est.slantPpm,
        horizontalShiftPx: 0,
        verticalShiftRows: 0,
      });
      const afterMae = measureMae(straight, rescued, 12);
      expect(afterMae).toBeLessThan(beforeMae * 0.25);
      expect(afterMae).toBeLessThan(12);
    }
  });

  it('supports fast 2x interactive preview downscaling', () => {
    const src = makeBarGridImage(320, 240);
    const preview = transformImagePixelDomain(src, {
      slantPpm: 150,
      horizontalShiftPx: 10.5,
      verticalShiftRows: 5,
      previewScale: 2,
    });
    expect(preview.width).toBe(160);
    expect(preview.height).toBe(120);
    expect(preview.data.length).toBe(160 * 120 * 4);
  });
});
