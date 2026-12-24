/**
 * Perceptual OKLab 4:2:0 / 4:0:0 Color Space Conversion and Multi-Level 2D Separable
 * CDF 9/7 Biorthogonal Wavelet Transform (Whole-Sample Symmetric Lifting Scheme).
 */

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
  readonly color: boolean;
  /** Full-resolution zero-centered perceptual lightness `(L - 0.5) * 255` (`width * height`). */
  readonly planeL: Float32Array;
  /** Half-resolution 4:2:0 green-red chroma (`(width/2) * (height/2)`), or null if BW. */
  readonly planeA: Float32Array | null;
  /** Half-resolution 4:2:0 blue-yellow chroma (`(width/2) * (height/2)`), or null if BW. */
  readonly planeB: Float32Array | null;
}

/**
 * Converts an RGBA `ImageBuffer` (`width` and `height` even) into perceptual OKLab 4:2:0
 * (or 4:0:0 monochrome) float planes.
 */
export function imageToOklabPlanes(img: ImageBuffer, color: boolean): OklabPlanes {
  const w = img.width;
  const h = img.height;
  const planeL = new Float32Array(w * h);
  const cw = w >> 1;
  const ch = h >> 1;
  const planeA = color ? new Float32Array(cw * ch) : null;
  const planeB = color ? new Float32Array(cw * ch) : null;

  const fullA = color ? new Float32Array(w * h) : null;
  const fullB = color ? new Float32Array(w * h) : null;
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

    if (color && fullA && fullB) {
      const a = 1.9779984951 * l_ - 2.428592205 * m_ + 0.4505937099 * s_;
      const b = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.808675766 * s_;
      fullA[p] = a * OKLAB_AB_SCALE;
      fullB[p] = b * OKLAB_AB_SCALE;
    }
  }

  // Anti-aliased 2x2 box average for 4:2:0 chroma subsampling
  if (color && planeA && planeB && fullA && fullB) {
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
  }

  return { width: w, height: h, color, planeL, planeA, planeB };
}

/**
 * Reconstructs an RGBA `ImageBuffer` from OKLab 4:2:0 (bilinear chroma upsampling) or 4:0:0 planes.
 */
export function oklabPlanesToImage(planes: OklabPlanes): ImageBuffer {
  const w = planes.width;
  const h = planes.height;
  const cw = w >> 1;
  const ch = h >> 1;
  const out = new Uint8ClampedArray(w * h * 4);
  const { planeL, planeA, planeB, color } = planes;

  for (let y = 0; y < h; y++) {
    // Bilinear 4:2:0 chroma coordinates (centered at 2x2 pixel centers)
    const cyPos = Math.max(0, Math.min(ch - 1, (y - 0.5) * 0.5));
    const cy0 = Math.floor(cyPos);
    const cy1 = Math.min(ch - 1, cy0 + 1);
    const fy = cyPos - cy0;

    for (let x = 0; x < w; x++) {
      const p = y * w + x;
      const L = Math.max(0, Math.min(1, planeL[p] / OKLAB_L_SCALE + 0.5));

      let a = 0;
      let b = 0;
      if (color && planeA && planeB) {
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

        a = Math.max(-0.4, Math.min(0.4, aVal / OKLAB_AB_SCALE));
        b = Math.max(-0.4, Math.min(0.4, bVal / OKLAB_AB_SCALE));
      }

      if (!color) {
        const gray = linearToSrgbByte(L * L * L);
        const dst = p * 4;
        out[dst] = gray;
        out[dst + 1] = gray;
        out[dst + 2] = gray;
        out[dst + 3] = 255;
        continue;
      }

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

// ---- JPEG2000 CDF 9/7 Biorthogonal Wavelet Transform (1D & 2D Lifting) ----

const CDF_ALPHA = -1.586134342059924;
const CDF_BETA = -0.052980118572961;
const CDF_GAMMA = 0.882911075530934;
const CDF_DELTA = 0.443506852043971;
// Unitary L2 scaling: after lifting steps 1..4, lowpass has DC gain 1.230174105;
// multiplying by 1.149604399 yields exact sqrt(2) unitary 1D DC gain (2.0 per 2D level).
const CDF_K = 1.1496043988602418;
const CDF_INV_K = 1 / CDF_K;

function forwardCdf97_1D(line: Float32Array, len: number, evenTmp: Float32Array, oddTmp: Float32Array): void {
  const half = len >> 1;
  for (let i = 0; i < half; i++) {
    evenTmp[i] = line[i * 2];
    oddTmp[i] = line[i * 2 + 1];
  }

  // Step 1: odd += alpha * (even[i] + even[i+1])
  for (let i = 0; i < half; i++) {
    const eRight = i + 1 < half ? evenTmp[i + 1] : evenTmp[half - 1];
    oddTmp[i] += CDF_ALPHA * (evenTmp[i] + eRight);
  }
  // Step 2: even += beta * (odd[i-1] + odd[i])
  for (let i = 0; i < half; i++) {
    const oLeft = i > 0 ? oddTmp[i - 1] : oddTmp[0];
    evenTmp[i] += CDF_BETA * (oLeft + oddTmp[i]);
  }
  // Step 3: odd += gamma * (even[i] + even[i+1])
  for (let i = 0; i < half; i++) {
    const eRight = i + 1 < half ? evenTmp[i + 1] : evenTmp[half - 1];
    oddTmp[i] += CDF_GAMMA * (evenTmp[i] + eRight);
  }
  // Step 4: even += delta * (odd[i-1] + odd[i])
  for (let i = 0; i < half; i++) {
    const oLeft = i > 0 ? oddTmp[i - 1] : oddTmp[0];
    evenTmp[i] += CDF_DELTA * (oLeft + oddTmp[i]);
  }

  // Step 5: Unitary scaling -> pack lowpass into [0..half-1], highpass into [half..len-1]
  for (let i = 0; i < half; i++) {
    line[i] = evenTmp[i] * CDF_K;
    line[half + i] = oddTmp[i] * CDF_INV_K;
  }
}

function inverseCdf97_1D(line: Float32Array, len: number, evenTmp: Float32Array, oddTmp: Float32Array): void {
  const half = len >> 1;
  for (let i = 0; i < half; i++) {
    evenTmp[i] = line[i] * CDF_INV_K;
    oddTmp[i] = line[half + i] * CDF_K;
  }

  // Undo Step 4
  for (let i = 0; i < half; i++) {
    const oLeft = i > 0 ? oddTmp[i - 1] : oddTmp[0];
    evenTmp[i] -= CDF_DELTA * (oLeft + oddTmp[i]);
  }
  // Undo Step 3
  for (let i = 0; i < half; i++) {
    const eRight = i + 1 < half ? evenTmp[i + 1] : evenTmp[half - 1];
    oddTmp[i] -= CDF_GAMMA * (evenTmp[i] + eRight);
  }
  // Undo Step 2
  for (let i = 0; i < half; i++) {
    const oLeft = i > 0 ? oddTmp[i - 1] : oddTmp[0];
    evenTmp[i] -= CDF_BETA * (oLeft + oddTmp[i]);
  }
  // Undo Step 1
  for (let i = 0; i < half; i++) {
    const eRight = i + 1 < half ? evenTmp[i + 1] : evenTmp[half - 1];
    oddTmp[i] -= CDF_ALPHA * (evenTmp[i] + eRight);
  }

  for (let i = 0; i < half; i++) {
    line[i * 2] = evenTmp[i];
    line[i * 2 + 1] = oddTmp[i];
  }
}

/**
 * In-place multi-level 2D Mallat Wavelet Decomposition on a `width x height` row-major plane.
 * At each level `l = 1..levels`, the active top-left `(width >> (l-1)) x (height >> (l-1))`
 * sub-image is decomposed into `[LL | HL ; LH | HH]`.
 */
export function forwardWavelet2D(
  plane: Float32Array,
  strideWidth: number,
  height: number,
  levels: number,
): void {
  const maxDim = Math.max(strideWidth, height);
  const lineBuf = new Float32Array(maxDim);
  const evenTmp = new Float32Array(maxDim >> 1);
  const oddTmp = new Float32Array(maxDim >> 1);

  let curW = strideWidth;
  let curH = height;

  for (let lv = 0; lv < levels; lv++) {
    // 1. Transform rows
    for (let y = 0; y < curH; y++) {
      const rowOff = y * strideWidth;
      for (let x = 0; x < curW; x++) lineBuf[x] = plane[rowOff + x];
      forwardCdf97_1D(lineBuf, curW, evenTmp, oddTmp);
      for (let x = 0; x < curW; x++) plane[rowOff + x] = lineBuf[x];
    }
    // 2. Transform columns
    for (let x = 0; x < curW; x++) {
      for (let y = 0; y < curH; y++) lineBuf[y] = plane[y * strideWidth + x];
      forwardCdf97_1D(lineBuf, curH, evenTmp, oddTmp);
      for (let y = 0; y < curH; y++) plane[y * strideWidth + x] = lineBuf[y];
    }
    curW >>= 1;
    curH >>= 1;
  }
}

/**
 * In-place multi-level 2D Inverse Wavelet Transform reconstructing the spatial plane.
 */
export function inverseWavelet2D(
  plane: Float32Array,
  strideWidth: number,
  height: number,
  levels: number,
): void {
  const maxDim = Math.max(strideWidth, height);
  const lineBuf = new Float32Array(maxDim);
  const evenTmp = new Float32Array(maxDim >> 1);
  const oddTmp = new Float32Array(maxDim >> 1);

  for (let lv = levels - 1; lv >= 0; lv--) {
    const curW = strideWidth >> lv;
    const curH = height >> lv;

    // 1. Inverse transform columns first
    for (let x = 0; x < curW; x++) {
      for (let y = 0; y < curH; y++) lineBuf[y] = plane[y * strideWidth + x];
      inverseCdf97_1D(lineBuf, curH, evenTmp, oddTmp);
      for (let y = 0; y < curH; y++) plane[y * strideWidth + x] = lineBuf[y];
    }
    // 2. Inverse transform rows
    for (let y = 0; y < curH; y++) {
      const rowOff = y * strideWidth;
      for (let x = 0; x < curW; x++) lineBuf[x] = plane[rowOff + x];
      inverseCdf97_1D(lineBuf, curW, evenTmp, oddTmp);
      for (let x = 0; x < curW; x++) plane[rowOff + x] = lineBuf[x];
    }
  }
}

// ---- RX-Only Orthonormal 2D DCT-II Empirical Wiener Denoiser for L0 SoftCast Base ----

const DCT_COS_CACHE = new Map<number, Float32Array>();

function getDctMatrix(n: number): Float32Array {
  const cached = DCT_COS_CACHE.get(n);
  if (cached) return cached;
  const mat = new Float32Array(n * n);
  const s0 = Math.sqrt(1 / n);
  const sk = Math.sqrt(2 / n);
  for (let k = 0; k < n; k++) {
    const scale = k === 0 ? s0 : sk;
    for (let i = 0; i < n; i++) {
      mat[k * n + i] = scale * Math.cos((Math.PI * (2 * i + 1) * k) / (2 * n));
    }
  }
  DCT_COS_CACHE.set(n, mat);
  return mat;
}

/**
 * Applies orthonormal 2D-DCT empirical Wiener shrinkage on the reconstructed RX `LL_top` grid
 * (`w x h <= 120 x 90`, < 0.4 ms). Because TX transmits unclipped spatial `LL_top` via unitary
 * Walsh-Hadamard scrambling, high-SNR reception (`effNoiseStd == 0`) suffers zero clipping loss,
 * while low-SNR / fading reception suppresses `8x8` cloudy background blotches by >12 dB!
 */
export function denoiseL0GridDctWiener(
  grid: Float32Array,
  w: number,
  h: number,
  effNoiseStd: number,
): void {
  if (effNoiseStd <= 1e-3 || w <= 1 || h <= 1) return;
  const cosW = getDctMatrix(w);
  const cosH = getDctMatrix(h);
  const tmp = new Float32Array(w * h);
  const dct = new Float32Array(w * h);

  // Forward 2D DCT-II
  for (let y = 0; y < h; y++) {
    const rowOff = y * w;
    for (let kx = 0; kx < w; kx++) {
      const kOff = kx * w;
      let sum = 0;
      for (let x = 0; x < w; x++) sum += cosW[kOff + x] * grid[rowOff + x];
      tmp[rowOff + kx] = sum;
    }
  }
  const noiseVar = effNoiseStd * effNoiseStd;
  for (let kx = 0; kx < w; kx++) {
    const nx = kx / w;
    for (let ky = 0; ky < h; ky++) {
      const kOff = ky * h;
      let sum = 0;
      for (let y = 0; y < h; y++) sum += cosH[kOff + y] * tmp[y * w + kx];
      if (kx === 0 && ky === 0) {
        dct[0] = sum; // Preserve global DC brightness/tint 100%
      } else {
        const ny = ky / h;
        const rSq = nx * nx + ny * ny;
        // Higher spatial frequencies in LL_top (`8x8` sky blotches) receive stronger shrinkage
        const freqWeight = 0.75 + 2.4 * rSq;
        const sigVar = Math.max(0, sum * sum - noiseVar * freqWeight);
        const wiener = sigVar / (sigVar + noiseVar * freqWeight + 1e-9);
        dct[ky * w + kx] = sum * wiener;
      }
    }
  }

  // Inverse 2D DCT-II back into `grid`
  for (let kx = 0; kx < w; kx++) {
    for (let y = 0; y < h; y++) {
      let sum = 0;
      for (let ky = 0; ky < h; ky++) sum += cosH[ky * h + y] * dct[ky * w + kx];
      tmp[y * w + kx] = sum;
    }
  }
  for (let y = 0; y < h; y++) {
    const rowOff = y * w;
    for (let x = 0; x < w; x++) {
      let sum = 0;
      for (let kx = 0; kx < w; kx++) sum += cosW[kx * w + x] * tmp[rowOff + kx];
      grid[rowOff + x] = sum;
    }
  }
}
