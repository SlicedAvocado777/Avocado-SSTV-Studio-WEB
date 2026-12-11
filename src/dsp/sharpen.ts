import type { ImageBuffer } from './types';
import { clampByte } from './color';

/**
 * Luminance-priority Unsharp Mask sharpening filter.
 * - Executed after compositing & scaling to target SSTV resolution.
 * - strength = 0 returns a bit-exact copy without rounding drift.
 * - strength in (0, 100] sharpens luminance (Y) using a 3x3 Gaussian blur kernel
 *   and applies delta-Y equally to R, G, B to avoid amplifying color noise.
 */
export function sharpenImage(input: ImageBuffer, strengthPercent: number): ImageBuffer {
  const { width, height, data } = input;
  const strength = Math.max(0, Math.min(100, strengthPercent));

  // Bit-exact pass-through when sharpening is disabled
  if (strength === 0) {
    return {
      width,
      height,
      data: new Uint8ClampedArray(data),
    };
  }

  const pixelCount = width * height;
  const lum = new Float32Array(pixelCount);
  for (let i = 0; i < pixelCount; i++) {
    const o = i * 4;
    lum[i] = 0.299 * data[o] + 0.587 * data[o + 1] + 0.114 * data[o + 2];
  }

  // Max unsharp amount = 2.4 at 100% (0.72 at 30%, 1.44 at 60%, 2.16 at 90%)
  const amount = (strength / 100) * 2.4;
  const out = new Uint8ClampedArray(data.length);

  for (let y = 0; y < height; y++) {
    const yUp = y > 0 ? y - 1 : 0;
    const yDown = y < height - 1 ? y + 1 : height - 1;
    const rowUp = yUp * width;
    const rowMid = y * width;
    const rowDown = yDown * width;

    for (let x = 0; x < width; x++) {
      const xLeft = x > 0 ? x - 1 : 0;
      const xRight = x < width - 1 ? x + 1 : width - 1;

      // 3x3 Gaussian blur on luminance: [1,2,1; 2,4,2; 1,2,1] / 16
      const blur =
        (lum[rowUp + xLeft] +
          2 * lum[rowUp + x] +
          lum[rowUp + xRight] +
          2 * lum[rowMid + xLeft] +
          4 * lum[rowMid + x] +
          2 * lum[rowMid + xRight] +
          lum[rowDown + xLeft] +
          2 * lum[rowDown + x] +
          lum[rowDown + xRight]) *
        0.0625;

      const deltaY = amount * (lum[rowMid + x] - blur);
      const o = (rowMid + x) * 4;
      out[o] = clampByte(data[o] + deltaY);
      out[o + 1] = clampByte(data[o + 1] + deltaY);
      out[o + 2] = clampByte(data[o + 2] + deltaY);
      out[o + 3] = data[o + 3];
    }
  }

  return { width, height, data: out };
}
