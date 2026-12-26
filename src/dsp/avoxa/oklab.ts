/** Perceptual OKLab 4:2:0 colour conversion. */

import { clampByte } from '../color';
import type { ImageBuffer } from '../types';

// ---- Fast sRGB <-> Linear Light Conversion ----

const SRGB_TO_LIN = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  const s = i / 255;
  SRGB_TO_LIN[i] = s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

const LIN_LUT_BINS = 4096;
const LIN_TO_SRGB = new Float32Array(LIN_LUT_BINS + 1);
for (let i = 0; i <= LIN_LUT_BINS; i++) {
  const lin = i / LIN_LUT_BINS;
  const s = lin <= 0.0031308 ? 12.92 * lin : 1.055 * Math.pow(lin, 1 / 2.4) - 0.055;
  LIN_TO_SRGB[i] = Math.max(0, Math.min(255, s * 255));
}

function linearToSrgbByte(lin: number): number {
  if (lin <= 0) return 0;
  if (lin >= 1) return 255;
  if (lin <= 0.0031308) return clampByte(12.92 * lin * 255);
  const pos = lin * LIN_LUT_BINS;
  const i0 = pos | 0;
  const f = pos - i0;
  return clampByte(LIN_TO_SRGB[i0] * (1 - f) + LIN_TO_SRGB[i0 + 1] * f);
}

// Perceptual Euclidean scaling (`1.0 unit ~= 1 sRGB JND step`, zero-centered at mid-gray L=0.5)
const OKLAB_L_SCALE = 255.0;
const OKLAB_AB_SCALE = 290.0;

export interface OklabPlanes {
  readonly width: number;
  readonly height: number;
  /** Full-resolution zero-centered perceptual lightness `(L - 0.5) * 255` (`width * height`). */
  readonly planeL: Float32Array;
  /** Half-resolution 4:2:0 green-red chroma (`(width/2) * (height/2)`). */
  readonly planeA: Float32Array;
  /** Half-resolution 4:2:0 blue-yellow chroma (`(width/2) * (height/2)`). */
  readonly planeB: Float32Array;
}

/** Converts an RGBA `ImageBuffer` (`width` and `height` even) into perceptual OKLab 4:2:0 float planes. */
export function imageToOklabPlanes(img: ImageBuffer): OklabPlanes {
  const w = img.width;
  const h = img.height;
  const planeL = new Float32Array(w * h);
  const cw = w >> 1;
  const ch = h >> 1;
  const planeA = new Float32Array(cw * ch);
  const planeB = new Float32Array(cw * ch);

  const fullA = new Float32Array(w * h);
  const fullB = new Float32Array(w * h);
  const data = img.data;

  for (let p = 0; p < w * h; p++) {
    const lr = SRGB_TO_LIN[data[p * 4]];
    const lg = SRGB_TO_LIN[data[p * 4 + 1]];
    const lb = SRGB_TO_LIN[data[p * 4 + 2]];

    const l = 0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb;
    const m = 0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb;
    const s = 0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb;

    const l_ = Math.cbrt(l);
    const m_ = Math.cbrt(m);
    const s_ = Math.cbrt(s);

    const L = 0.2104542553 * l_ + 0.793617785 * m_ - 0.0040720468 * s_;
    planeL[p] = (L - 0.5) * OKLAB_L_SCALE;

    const a = 1.9779984951 * l_ - 2.428592205 * m_ + 0.4505937099 * s_;
    const b = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.808675766 * s_;
    fullA[p] = a * OKLAB_AB_SCALE;
    fullB[p] = b * OKLAB_AB_SCALE;
  }

  // Anti-aliased 2x2 box average for 4:2:0 chroma subsampling
  for (let cy = 0; cy < ch; cy++) {
    const y0 = cy * 2;
    const y1 = y0 + 1;
    for (let cx = 0; cx < cw; cx++) {
      const x0 = cx * 2;
      const x1 = x0 + 1;
      const i00 = y0 * w + x0;
      const i01 = y0 * w + x1;
      const i10 = y1 * w + x0;
      const i11 = y1 * w + x1;
      planeA[cy * cw + cx] = 0.25 * (fullA[i00] + fullA[i01] + fullA[i10] + fullA[i11]);
      planeB[cy * cw + cx] = 0.25 * (fullB[i00] + fullB[i01] + fullB[i10] + fullB[i11]);
    }
  }

  return { width: w, height: h, planeL, planeA, planeB };
}

/** Reconstructs an RGBA `ImageBuffer` from OKLab 4:2:0 planes (bilinear chroma upsampling). */
export function oklabPlanesToImage(planes: OklabPlanes): ImageBuffer {
  const w = planes.width;
  const h = planes.height;
  const cw = w >> 1;
  const ch = h >> 1;
  const out = new Uint8ClampedArray(w * h * 4);
  const { planeL, planeA, planeB } = planes;

  for (let y = 0; y < h; y++) {
    // Bilinear 4:2:0 chroma coordinates (centered at 2x2 pixel centers)
    const cyPos = Math.max(0, Math.min(ch - 1, (y - 0.5) * 0.5));
    const cy0 = Math.floor(cyPos);
    const cy1 = Math.min(ch - 1, cy0 + 1);
    const fy = cyPos - cy0;

    for (let x = 0; x < w; x++) {
      const p = y * w + x;
      const L = Math.max(0, Math.min(1, planeL[p] / OKLAB_L_SCALE + 0.5));

      const cxPos = Math.max(0, Math.min(cw - 1, (x - 0.5) * 0.5));
      const cx0 = Math.floor(cxPos);
      const cx1 = Math.min(cw - 1, cx0 + 1);
      const fx = cxPos - cx0;

      const w00 = (1 - fx) * (1 - fy);
      const w01 = fx * (1 - fy);
      const w10 = (1 - fx) * fy;
      const w11 = fx * fy;

      const aVal =
        w00 * planeA[cy0 * cw + cx0] +
        w01 * planeA[cy0 * cw + cx1] +
        w10 * planeA[cy1 * cw + cx0] +
        w11 * planeA[cy1 * cw + cx1];
      const bVal =
        w00 * planeB[cy0 * cw + cx0] +
        w01 * planeB[cy0 * cw + cx1] +
        w10 * planeB[cy1 * cw + cx0] +
        w11 * planeB[cy1 * cw + cx1];

      const a = Math.max(-0.4, Math.min(0.4, aVal / OKLAB_AB_SCALE));
      const b = Math.max(-0.4, Math.min(0.4, bVal / OKLAB_AB_SCALE));

      const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
      const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
      const s_ = L - 0.0894841775 * a - 1.291485548 * b;

      const lc = Math.max(0, l_);
      const mc = Math.max(0, m_);
      const sc = Math.max(0, s_);

      const l = lc * lc * lc;
      const m = mc * mc * mc;
      const s = sc * sc * sc;

      const lr = +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
      const lg = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
      const lb = -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s;

      const dst = p * 4;
      out[dst] = linearToSrgbByte(lr);
      out[dst + 1] = linearToSrgbByte(lg);
      out[dst + 2] = linearToSrgbByte(lb);
      out[dst + 3] = 255;
    }
  }

  return { width: w, height: h, data: out };
}
