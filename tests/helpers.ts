import { rgbToBt601Luminance, rgbToLuminance } from '../src/dsp';
import type { ImageBuffer } from '../src/dsp';

/**
 * Generates a deterministic SSTV test pattern with wide color bars (top 60%)
 * and smooth luminance/RGB gradients (bottom 40%) to avoid 1px aliasing artifacts.
 */
export function generateTestPattern(width: number, height: number): ImageBuffer {
  const data = new Uint8ClampedArray(width * height * 4);
  const bars: ReadonlyArray<readonly [number, number, number]> = [
    [235, 235, 235],
    [235, 235, 16],
    [16, 235, 235],
    [16, 235, 16],
    [235, 16, 235],
    [235, 16, 16],
    [16, 16, 235],
    [16, 16, 16],
  ];
  const split = Math.floor(height * 0.6);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      if (y < split) {
        const idx = Math.min(bars.length - 1, Math.floor((x * bars.length) / width));
        [r, g, b] = bars[idx];
      } else {
        const band = Math.floor(((y - split) * 4) / Math.max(1, height - split));
        const t = Math.round(16 + (220 * x) / Math.max(1, width - 1));
        if (band === 0) {
          r = t;
          g = t;
          b = t;
        } else if (band === 1) {
          r = t;
          g = 24;
          b = 24;
        } else if (band === 2) {
          r = 24;
          g = t;
          b = 24;
        } else {
          r = 24;
          g = 24;
          b = t;
        }
      }
      const o = (y * width + x) * 4;
      data[o] = r;
      data[o + 1] = g;
      data[o + 2] = b;
      data[o + 3] = 255;
    }
  }

  return { width, height, data };
}

/** Converts a packed RGB24 byte buffer (e.g. from Pillow tobytes()) into RGBA ImageBuffer. */
export function rgbBytesToImageBuffer(rgb: Uint8Array, width: number, height: number): ImageBuffer {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0, j = 0; i < rgb.length; i += 3, j += 4) {
    data[j] = rgb[i];
    data[j + 1] = rgb[i + 1];
    data[j + 2] = rgb[i + 2];
    data[j + 3] = 255;
  }
  return { width, height, data };
}

export interface ImageMetrics {
  readonly mae: number;
  readonly psnr: number;
  readonly comparedPixels: number;
}

/**
 * Computes Mean Absolute Error (0-255 scale) and PSNR between two same-sized RGBA images,
 * optionally over a row subset `[startRow, endRow)` and skipping rows in `excludeRange`.
 */
export function compareImages(
  ref: ImageBuffer,
  actual: ImageBuffer,
  options?: {
    startRow?: number;
    endRow?: number;
    excludeRows?: readonly [number, number];
    grayscaleOnly?: boolean;
    grayscaleMode?: 'oklab' | 'bt601';
  },
): ImageMetrics {
  if (ref.width !== actual.width || ref.height !== actual.height) {
    throw new Error(
      `Dimension mismatch: ref ${ref.width}x${ref.height} vs actual ${actual.width}x${actual.height}`,
    );
  }
  const startRow = options?.startRow ?? 0;
  const endRow = options?.endRow ?? ref.height;
  const exclude = options?.excludeRows;
  const gray = options?.grayscaleOnly ?? false;
  const grayFn = options?.grayscaleMode === 'bt601' ? rgbToBt601Luminance : rgbToLuminance;

  let sumAbs = 0;
  let sumSq = 0;
  let count = 0;

  for (let y = startRow; y < endRow; y++) {
    if (exclude && y >= exclude[0] && y < exclude[1]) continue;
    const rowOff = y * ref.width * 4;
    for (let x = 0; x < ref.width; x++) {
      const o = rowOff + x * 4;
      if (gray) {
        const refL = grayFn(ref.data[o], ref.data[o + 1], ref.data[o + 2]);
        const actL = grayFn(actual.data[o], actual.data[o + 1], actual.data[o + 2]);
        const diff = Math.abs(refL - actL);
        sumAbs += diff;
        sumSq += diff * diff;
        count++;
      } else {
        for (let c = 0; c < 3; c++) {
          const diff = Math.abs(ref.data[o + c] - actual.data[o + c]);
          sumAbs += diff;
          sumSq += diff * diff;
          count++;
        }
      }
    }
  }

  const mae = count > 0 ? sumAbs / count : 0;
  const mse = count > 0 ? sumSq / count : 0;
  const psnr = mse === 0 ? 99 : 10 * Math.log10((255 * 255) / mse);
  return { mae, psnr, comparedPixels: count };
}

/**
 * Resamples a PCM buffer by `ratio` (e.g. 1.001 for +0.1% clock drift) using linear interpolation.
 */
export function resampleLinear(input: Float32Array, ratio: number): Float32Array {
  const outLen = Math.floor(input.length * ratio);
  const out = new Float32Array(outLen);
  const invRatio = 1 / ratio;
  for (let i = 0; i < outLen; i++) {
    const srcPos = i * invRatio;
    const idx = Math.floor(srcPos);
    const frac = srcPos - idx;
    const s0 = input[idx];
    const s1 = idx + 1 < input.length ? input[idx + 1] : s0;
    out[i] = s0 + (s1 - s0) * frac;
  }
  return out;
}

/**
 * Deterministic PRNG (Mulberry32) + Box-Muller AWGN generator for repeatable SNR tests.
 */
export function addAwgn(signal: Float32Array, snrDb: number, seed = 1337): Float32Array {
  let state = seed >>> 0;
  const rand = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  let sigPower = 0;
  for (let i = 0; i < signal.length; i++) {
    sigPower += signal[i] * signal[i];
  }
  sigPower /= Math.max(1, signal.length);
  const noisePower = sigPower / Math.pow(10, snrDb / 10);
  const sigma = Math.sqrt(noisePower);

  const out = new Float32Array(signal.length);
  for (let i = 0; i < signal.length; i += 2) {
    const u1 = Math.max(1e-7, rand());
    const u2 = rand();
    const mag = sigma * Math.sqrt(-2 * Math.log(u1));
    const n0 = mag * Math.cos(2 * Math.PI * u2);
    const n1 = mag * Math.sin(2 * Math.PI * u2);
    out[i] = signal[i] + n0;
    if (i + 1 < signal.length) {
      out[i + 1] = signal[i + 1] + n1;
    }
  }
  return out;
}
