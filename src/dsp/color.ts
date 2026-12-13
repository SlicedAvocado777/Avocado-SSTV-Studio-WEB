export function clampByte(v: number): number {
  if (v <= 0) return 0;
  if (v >= 255) return 255;
  return Math.round(v);
}

// Precomputed IEC 61966-2-1 sRGB byte [0..255] -> linear light [0..1] LUT
const SRGB_TO_LINEAR_LUT = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  const s = i / 255;
  SRGB_TO_LINEAR_LUT[i] = s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

// Precomputed linear light [0..1] -> sRGB [0..255] float LUT (4096 bins for smooth continuous output)
const LINEAR_TO_SRGB_BINS = 4096;
const LINEAR_TO_SRGB_LUT = new Float32Array(LINEAR_TO_SRGB_BINS + 1);
for (let i = 0; i <= LINEAR_TO_SRGB_BINS; i++) {
  const lin = i / LINEAR_TO_SRGB_BINS;
  const srgb = lin <= 0.0031308 ? 12.92 * lin : 1.055 * Math.pow(lin, 1 / 2.4) - 0.055;
  LINEAR_TO_SRGB_LUT[i] = Math.max(0, Math.min(255, srgb * 255));
}

function srgbToLinear(c: number): number {
  if (c <= 0) return 0;
  if (c >= 255) return 1;
  const idx = c | 0;
  if (idx === c) return SRGB_TO_LINEAR_LUT[idx];
  const s = c / 255;
  return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

function linearToSrgb255(lin: number): number {
  if (lin <= 0) return 0;
  if (lin >= 1) return 255;
  if (lin <= 0.0031308) return 12.92 * lin * 255;
  const scaled = lin * LINEAR_TO_SRGB_BINS;
  const i0 = scaled | 0;
  const frac = scaled - i0;
  return LINEAR_TO_SRGB_LUT[i0] * (1 - frac) + LINEAR_TO_SRGB_LUT[i0 + 1] * frac;
}

/**
 * Full-range BT.601 RGB -> YCbCr (matches Pillow/pySSTV, slowrx, QSSTV, MMSSTV).
 * Used strictly for color SSTV YUV/YCrCb modes (Robot Color, PD).
 * Y  in [0, 255]
 * Cb (B-Y) in [0, 255], neutral = 128
 * Cr (R-Y) in [0, 255], neutral = 128
 */
export function rgbToYCbCr(r: number, g: number, b: number): [number, number, number] {
  const y = 0.299 * r + 0.587 * g + 0.114 * b;
  const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
  const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
  return [
    y < 0 ? 0 : y > 255 ? 255 : y,
    cb < 0 ? 0 : cb > 255 ? 255 : cb,
    cr < 0 ? 0 : cr > 255 ? 255 : cr,
  ];
}

/**
 * Full-range BT.601 YCbCr -> RGB.
 */
export function yCbCrToRgb(y: number, cb: number, cr: number): [number, number, number] {
  const cbOff = cb - 128;
  const crOff = cr - 128;
  const r = y + 1.402 * crOff;
  const g = y - 0.344136 * cbOff - 0.714136 * crOff;
  const b = y + 1.772 * cbOff;
  return [clampByte(r), clampByte(g), clampByte(b)];
}

/**
 * Legacy BT.601 luma (`0.299 R + 0.587 G + 0.114 B`), retained for external BT.601 reference checks.
 */
export function rgbToBt601Luminance(r: number, g: number, b: number): number {
  return 0.299 * r + 0.587 * g + 0.114 * b;
}

/**
 * Computes Björn Ottosson's OKLab perceptual lightness `L` in `[0, 1]` from sRGB `[0..255]`.
 */
export function rgbToOklabL(r: number, g: number, b: number): number {
  const lr = srgbToLinear(r);
  const lg = srgbToLinear(g);
  const lb = srgbToLinear(b);

  const l = 0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb;
  const m = 0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb;
  const s = 0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb;

  const l_ = Math.cbrt(l);
  const m_ = Math.cbrt(m);
  const s_ = Math.cbrt(s);

  const L = 0.2104542553 * l_ + 0.793617785 * m_ - 0.0040720468 * s_;
  return L < 0 ? 0 : L > 1 ? 1 : L;
}

/**
 * Converts sRGB `[0..255]` to a perceptually uniform sRGB grayscale value `[0..255]`
 * by desaturating in OKLab space: `sRGB -> OKLab (L, a=0, b=0) -> linear (L^3) -> sRGB`.
 *
 * Properties:
 * - Exact mathematical identity for neutral gray inputs: `(v, v, v) -> v` for all `0..255`.
 * - Preserves perceptual brightness of saturated blues, reds, and greens without crushing shadows.
 */
export function rgbToOklabGrayscale(r: number, g: number, b: number): number {
  if (r === g && g === b) {
    return r < 0 ? 0 : r > 255 ? 255 : r;
  }
  const L = rgbToOklabL(r, g, b);
  return linearToSrgb255(L * L * L);
}

/**
 * Primary Color -> B&W conversion for Robot B&W SSTV and Monochrome WEFAX encoding & previews,
 * powered by OKLab perceptual desaturation (`oklab(L, 0, 0) -> sRGB`).
 */
export function rgbToLuminance(r: number, g: number, b: number): number {
  return rgbToOklabGrayscale(r, g, b);
}

/**
 * In-place OKLab perceptual grayscale conversion on an RGBA pixel buffer (alpha preserved).
 */
export function applyOklabGrayscaleRgba(data: Uint8ClampedArray): void {
  const len = data.length;
  for (let i = 0; i < len; i += 4) {
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    if (r === g && g === b) continue;
    const v = Math.round(rgbToOklabGrayscale(r, g, b));
    data[i] = v;
    data[i + 1] = v;
    data[i + 2] = v;
  }
}
