import type { ImageBuffer, ResampleMethod } from './types';
import { clampByte } from './color';

export const DEFAULT_RESAMPLE_METHOD: ResampleMethod = 'lohalo';

export const RESAMPLE_METHOD_OPTIONS: ReadonlyArray<{
  readonly id: ResampleMethod;
  readonly label: string;
  readonly description: string;
}> = [
  {
    id: 'lohalo',
    label: 'LoHalo (Default)',
    description: 'Clamped EWA Robidoux · Crisp natural edges with minimal ringing and halo suppression',
  },
  {
    id: 'lanczos3',
    label: 'Lanczos3',
    description: 'High-sharpness windowed Sinc resampling',
  },
  {
    id: 'mitchell',
    label: 'Mitchell-Netravali (Bicubic)',
    description: 'Balanced smooth cubic filter (B=1/3, C=1/3)',
  },
  {
    id: 'area',
    label: 'Area / Box Averaging',
    description: 'Pure area integration · Zero ringing',
  },
];

/**
 * Keys cubic kernel parameterized by (B, C).
 * - Robidoux (EWA LoHalo): B = 12 / (19 + 9*sqrt(2)), C = 113 / (58 + 216*sqrt(2))
 * - Mitchell-Netravali:    B = 1/3, C = 1/3
 */
function keysCubic(x: number, b: number, c: number): number {
  const ax = x < 0 ? -x : x;
  if (ax < 1) {
    return (
      ((12 - 9 * b - 6 * c) * ax * ax * ax +
        (-18 + 12 * b + 6 * c) * ax * ax +
        (6 - 2 * b)) /
      6
    );
  }
  if (ax < 2) {
    return (
      ((-b - 6 * c) * ax * ax * ax +
        (6 * b + 30 * c) * ax * ax +
        (-12 * b - 48 * c) * ax +
        (8 * b + 24 * c)) /
      6
    );
  }
  return 0;
}

// Nicolas Robidoux's EWA Cubic coefficients used in GEGL LoHalo downsampling
const ROBIDOUX_B = 12 / (19 + 9 * Math.SQRT2); // ~0.3782157551
const ROBIDOUX_C = 113 / (58 + 216 * Math.SQRT2); // ~0.3108921224

function robidouxKernel(r: number): number {
  return keysCubic(r, ROBIDOUX_B, ROBIDOUX_C);
}

function mitchellKernel(x: number): number {
  return keysCubic(x, 1 / 3, 1 / 3);
}

function lanczos3Kernel(x: number): number {
  const ax = x < 0 ? -x : x;
  if (ax < 1e-8) return 1;
  if (ax >= 3) return 0;
  const px = Math.PI * ax;
  const px3 = px / 3;
  return (Math.sin(px) / px) * (Math.sin(px3) / px3);
}

/**
 * GEGL LoHalo-inspired Clamped EWA (Elliptical Weighted Average) Robidoux resampler.
 *
 * Key properties:
 * 1. True 2D elliptical radial support scaled by `max(1, srcDim / dstDim)` so high-ratio
 *    downscales (e.g. 960x720 -> 160x120) never alias or shimmer.
 * 2. Robidoux radial cubic kernel yields crisp, natural edges without diagonal ringing.
 * 3. Local halo-clamping bounds each output channel within the min/max of the inner
 *    contributing neighborhood, suppressing dark/bright ringing halos while preserving sharpness.
 */
function resampleLoHaloEwa(
  src: ImageBuffer,
  dstW: number,
  dstH: number,
): ImageBuffer {
  const { width: srcW, height: srcH, data: sData } = src;
  const out = new Uint8ClampedArray(dstW * dstH * 4);

  const scaleX = srcW / dstW;
  const scaleY = srcH / dstH;
  // Clamped EWA filter scales: never shrink below 1.0 (preserves reconstruction when upscaling)
  const rx = Math.max(1, scaleX);
  const ry = Math.max(1, scaleY);
  const invRx = 1 / rx;
  const invRy = 1 / ry;

  // Support radius R = 2.0 in scaled coordinates -> bounding box [cx - 2*rx, cx + 2*rx]
  const radX = 2 * rx;
  const radY = 2 * ry;

  for (let dy = 0; dy < dstH; dy++) {
    const cy = (dy + 0.5) * scaleY - 0.5;
    const yStart = Math.max(0, Math.ceil(cy - radY));
    const yEnd = Math.min(srcH - 1, Math.floor(cy + radY));
    const rowBase = dy * dstW * 4;

    for (let dx = 0; dx < dstW; dx++) {
      const cx = (dx + 0.5) * scaleX - 0.5;
      const xStart = Math.max(0, Math.ceil(cx - radX));
      const xEnd = Math.min(srcW - 1, Math.floor(cx + radX));

      let sumW = 0;
      let accR = 0;
      let accG = 0;
      let accB = 0;
      let accA = 0;

      // Track inner footprint min/max (r <= 1.0) for LoHalo anti-halo clamping
      let minR = 255;
      let maxR = 0;
      let minG = 255;
      let maxG = 0;
      let minB = 255;
      let maxB = 0;
      let hasInner = false;

      for (let sy = yStart; sy <= yEnd; sy++) {
        const ny = (sy - cy) * invRy;
        const ny2 = ny * ny;
        if (ny2 >= 4) continue;
        const srcRow = sy * srcW * 4;

        for (let sx = xStart; sx <= xEnd; sx++) {
          const nx = (sx - cx) * invRx;
          const r2 = nx * nx + ny2;
          if (r2 >= 4) continue;

          const r = Math.sqrt(r2);
          const w = robidouxKernel(r);
          const o = srcRow + sx * 4;
          const sr = sData[o];
          const sg = sData[o + 1];
          const sb = sData[o + 2];
          const sa = sData[o + 3];

          sumW += w;
          accR += w * sr;
          accG += w * sg;
          accB += w * sb;
          accA += w * sa;

          if (r2 <= 1.05) {
            hasInner = true;
            if (sr < minR) minR = sr;
            if (sr > maxR) maxR = sr;
            if (sg < minG) minG = sg;
            if (sg > maxG) maxG = sg;
            if (sb < minB) minB = sb;
            if (sb > maxB) maxB = sb;
          }
        }
      }

      const dstOff = rowBase + dx * 4;
      if (sumW > 1e-8) {
        const invW = 1 / sumW;
        let rVal = accR * invW;
        let gVal = accG * invW;
        let bVal = accB * invW;
        const aVal = accA * invW;

        // LoHalo anti-ringing: softly clamp overshoot to local inner footprint extrema
        if (hasInner) {
          if (rVal < minR) rVal = minR;
          else if (rVal > maxR) rVal = maxR;
          if (gVal < minG) gVal = minG;
          else if (gVal > maxG) gVal = maxG;
          if (bVal < minB) bVal = minB;
          else if (bVal > maxB) bVal = maxB;
        }

        out[dstOff] = clampByte(rVal);
        out[dstOff + 1] = clampByte(gVal);
        out[dstOff + 2] = clampByte(bVal);
        out[dstOff + 3] = clampByte(aVal);
      } else {
        const sx = Math.min(srcW - 1, Math.max(0, Math.round(cx)));
        const sy = Math.min(srcH - 1, Math.max(0, Math.round(cy)));
        const o = (sy * srcW + sx) * 4;
        out[dstOff] = sData[o];
        out[dstOff + 1] = sData[o + 1];
        out[dstOff + 2] = sData[o + 2];
        out[dstOff + 3] = sData[o + 3];
      }
    }
  }

  return { width: dstW, height: dstH, data: out };
}

/**
 * Separable 2-pass resampler (Horizontal -> Vertical) with downscale-aware
 * support scaling for Lanczos3 and Mitchell-Netravali.
 */
function resampleSeparable(
  src: ImageBuffer,
  dstW: number,
  dstH: number,
  kernel: (x: number) => number,
  baseRadius: number,
): ImageBuffer {
  const { width: srcW, height: srcH, data: sData } = src;

  // Pass 1: Horizontal (srcW x srcH -> dstW x srcH) into Float32 RGBA
  const tmp = new Float32Array(dstW * srcH * 4);
  const scaleX = srcW / dstW;
  const filterScaleX = Math.max(1, scaleX);
  const invFilterScaleX = 1 / filterScaleX;
  const supportX = baseRadius * filterScaleX;

  // Precompute horizontal weights per dstX
  const hStarts = new Int32Array(dstW);
  const hCounts = new Int32Array(dstW);
  const maxTapsX = Math.ceil(supportX * 2) + 2;
  const hWeights = new Float32Array(dstW * maxTapsX);

  for (let dx = 0; dx < dstW; dx++) {
    const cx = (dx + 0.5) * scaleX - 0.5;
    const x0 = Math.max(0, Math.ceil(cx - supportX));
    const x1 = Math.min(srcW - 1, Math.floor(cx + supportX));
    hStarts[dx] = x0;
    const cnt = Math.max(0, x1 - x0 + 1);
    hCounts[dx] = cnt;
    let wSum = 0;
    const wBase = dx * maxTapsX;
    for (let k = 0; k < cnt; k++) {
      const w = kernel((x0 + k - cx) * invFilterScaleX);
      hWeights[wBase + k] = w;
      wSum += w;
    }
    if (wSum > 1e-8) {
      const inv = 1 / wSum;
      for (let k = 0; k < cnt; k++) hWeights[wBase + k] *= inv;
    }
  }

  for (let y = 0; y < srcH; y++) {
    const srcRow = y * srcW * 4;
    const tmpRow = y * dstW * 4;
    for (let dx = 0; dx < dstW; dx++) {
      const x0 = hStarts[dx];
      const cnt = hCounts[dx];
      const wBase = dx * maxTapsX;
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let k = 0; k < cnt; k++) {
        const w = hWeights[wBase + k];
        const o = srcRow + (x0 + k) * 4;
        r += w * sData[o];
        g += w * sData[o + 1];
        b += w * sData[o + 2];
        a += w * sData[o + 3];
      }
      const d = tmpRow + dx * 4;
      tmp[d] = r;
      tmp[d + 1] = g;
      tmp[d + 2] = b;
      tmp[d + 3] = a;
    }
  }

  // Pass 2: Vertical (dstW x srcH -> dstW x dstH)
  const out = new Uint8ClampedArray(dstW * dstH * 4);
  const scaleY = srcH / dstH;
  const filterScaleY = Math.max(1, scaleY);
  const invFilterScaleY = 1 / filterScaleY;
  const supportY = baseRadius * filterScaleY;

  for (let dy = 0; dy < dstH; dy++) {
    const cy = (dy + 0.5) * scaleY - 0.5;
    const y0 = Math.max(0, Math.ceil(cy - supportY));
    const y1 = Math.min(srcH - 1, Math.floor(cy + supportY));
    const cnt = Math.max(0, y1 - y0 + 1);
    const vWeights = new Float32Array(cnt);
    let wSum = 0;
    for (let k = 0; k < cnt; k++) {
      const w = kernel((y0 + k - cy) * invFilterScaleY);
      vWeights[k] = w;
      wSum += w;
    }
    if (wSum > 1e-8) {
      const inv = 1 / wSum;
      for (let k = 0; k < cnt; k++) vWeights[k] *= inv;
    }

    const outRow = dy * dstW * 4;
    for (let dx = 0; dx < dstW; dx++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let k = 0; k < cnt; k++) {
        const w = vWeights[k];
        const o = ((y0 + k) * dstW + dx) * 4;
        r += w * tmp[o];
        g += w * tmp[o + 1];
        b += w * tmp[o + 2];
        a += w * tmp[o + 3];
      }
      const d = outRow + dx * 4;
      out[d] = clampByte(r);
      out[d + 1] = clampByte(g);
      out[d + 2] = clampByte(b);
      out[d + 3] = clampByte(a);
    }
  }

  return { width: dstW, height: dstH, data: out };
}

/**
 * Exact 2D Area / Box Averaging with fractional boundary coverage weights.
 * Zero ringing; smoothly degrades to bilinear when upscaling.
 */
function resampleArea(
  src: ImageBuffer,
  dstW: number,
  dstH: number,
): ImageBuffer {
  const { width: srcW, height: srcH, data: sData } = src;
  const out = new Uint8ClampedArray(dstW * dstH * 4);
  const scaleX = srcW / dstW;
  const scaleY = srcH / dstH;

  // For upscaling on either axis, box filter becomes thin -> use Mitchell for clean interpolation
  if (scaleX < 1 || scaleY < 1) {
    return resampleSeparable(src, dstW, dstH, mitchellKernel, 2);
  }

  for (let dy = 0; dy < dstH; dy++) {
    const sy0 = dy * scaleY;
    const sy1 = (dy + 1) * scaleY;
    const iy0 = Math.floor(sy0);
    const iy1 = Math.min(srcH - 1, Math.floor(sy1 - 1e-9));
    const outRow = dy * dstW * 4;

    for (let dx = 0; dx < dstW; dx++) {
      const sx0 = dx * scaleX;
      const sx1 = (dx + 1) * scaleX;
      const ix0 = Math.floor(sx0);
      const ix1 = Math.min(srcW - 1, Math.floor(sx1 - 1e-9));

      let areaSum = 0;
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;

      for (let sy = iy0; sy <= iy1; sy++) {
        const wy = Math.min(sy + 1, sy1) - Math.max(sy, sy0);
        if (wy <= 0) continue;
        const srcRow = sy * srcW * 4;

        for (let sx = ix0; sx <= ix1; sx++) {
          const wx = Math.min(sx + 1, sx1) - Math.max(sx, sx0);
          if (wx <= 0) continue;
          const w = wx * wy;
          const o = srcRow + sx * 4;
          areaSum += w;
          r += w * sData[o];
          g += w * sData[o + 1];
          b += w * sData[o + 2];
          a += w * sData[o + 3];
        }
      }

      const d = outRow + dx * 4;
      if (areaSum > 1e-9) {
        const inv = 1 / areaSum;
        out[d] = clampByte(r * inv);
        out[d + 1] = clampByte(g * inv);
        out[d + 2] = clampByte(b * inv);
        out[d + 3] = clampByte(a * inv);
      }
    }
  }

  return { width: dstW, height: dstH, data: out };
}

/**
 * Pure TypeScript high-quality image resampler shared identically by both
 * TX Preview and TX Encoder (true WYSIWYG).
 */
export function resampleImage(
  src: ImageBuffer,
  targetWidth: number,
  targetHeight: number,
  method: ResampleMethod = DEFAULT_RESAMPLE_METHOD,
): ImageBuffer {
  const dstW = Math.max(1, Math.round(targetWidth));
  const dstH = Math.max(1, Math.round(targetHeight));

  if (src.width === dstW && src.height === dstH) {
    return {
      width: dstW,
      height: dstH,
      data: new Uint8ClampedArray(src.data),
    };
  }

  switch (method) {
    case 'lohalo':
      return resampleLoHaloEwa(src, dstW, dstH);
    case 'lanczos3':
      return resampleSeparable(src, dstW, dstH, lanczos3Kernel, 3);
    case 'mitchell':
      return resampleSeparable(src, dstW, dstH, mitchellKernel, 2);
    case 'area':
      return resampleArea(src, dstW, dstH);
  }
}
