export function clampByte(v: number): number {
  if (v <= 0) return 0;
  if (v >= 255) return 255;
  return Math.round(v);
}

/**
 * Full-range BT.601 RGB -> YCbCr (matches Pillow/pySSTV, slowrx, QSSTV, MMSSTV).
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

export function rgbToLuminance(r: number, g: number, b: number): number {
  return 0.299 * r + 0.587 * g + 0.114 * b;
}
