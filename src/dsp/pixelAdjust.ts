/**
 * Pure TypeScript pixel-domain geometry rescue for imported external images
 * (and fallback captures without retained FM frequency buffers).
 *
 * Capabilities:
 * - Continuous scanline Slant shear (`ppm`) + fractional Horizontal Roll (`px`) with
 *   circular wrap-around and linear interpolation (zero black borders, exact SSTV/WEFAX
 *   edge wrap continuity).
 * - Circular Vertical Row Roll applied strictly LAST.
 * - Optional `previewScale: 2` fast interactive path for smooth mobile slider dragging.
 * - Image-based Row Cross-Correlation Auto Slant estimator with anti-regression guardrails.
 *
 * Zero React/DOM dependencies.
 */

import type { ImageBuffer } from './types';

export interface PixelAdjustParams {
  readonly slantPpm: number;
  readonly horizontalShiftPx: number;
  readonly verticalShiftRows?: number;
  readonly previewScale?: 1 | 2;
}

export interface PixelAutoSlantResult {
  readonly slantPpm: number;
  readonly applied: boolean;
  readonly inlierPairs: number;
}

const MAX_PIXEL_AUTO_SLANT_PPM = 600;

/**
 * Applies continuous 1D scanline Slant shear (`ppm`) and fractional Horizontal Roll (`px`)
 * to an RGBA `ImageBuffer`, followed strictly LAST by circular vertical row roll.
 */
export function transformImagePixelDomain(
  source: ImageBuffer,
  params: PixelAdjustParams,
): ImageBuffer {
  const { width, height, data } = source;
  if (width <= 0 || height <= 0 || data.length < width * height * 4) {
    return { width, height, data: new Uint8ClampedArray(0) };
  }

  const scale = params.previewScale === 2 && width >= 4 && height >= 4 ? 2 : 1;
  const outW = scale === 2 ? Math.max(1, width >> 1) : width;
  const outH = scale === 2 ? Math.max(1, height >> 1) : height;
  const slantPpm = Number.isFinite(params.slantPpm) ? params.slantPpm : 0;
  const shiftPx = Number.isFinite(params.horizontalShiftPx) ? params.horizontalShiftPx : 0;
  const rawVShift = Number.isFinite(params.verticalShiftRows ?? 0)
    ? Math.trunc(params.verticalShiftRows ?? 0)
    : 0;
  const vShift =
    height > 1 ? ((rawVShift % height) + height) % height : 0;

  if (scale === 1 && slantPpm === 0 && shiftPx === 0 && vShift === 0) {
    return { width, height, data: new Uint8ClampedArray(data) };
  }

  const out = new Uint8ClampedArray(outW * outH * 4);
  const totalPixels = width * height;
  const dxPerRow = width * (slantPpm * 1e-6);

  // Fast integer-only path when slant & fractional shift are zero (pure vertical roll at 1x)
  if (scale === 1 && slantPpm === 0 && shiftPx === 0) {
    const rowBytes = width * 4;
    for (let y = 0; y < height; y++) {
      const srcY = (y + vShift) % height;
      const srcOff = srcY * rowBytes;
      out.set(data.subarray(srcOff, srcOff + rowBytes), y * rowBytes);
    }
    return { width: outW, height: outH, data: out };
  }

  for (let py = 0; py < outH; py++) {
    // Apply circular vertical roll strictly LAST (equivalent to mapping destination row py
    // from post-shear row `(py * scale + vShift) % height`).
    const shearY = (py * scale + vShift) % height;
    const rowBase = shearY * width + shearY * dxPerRow + shiftPx;
    const dstRowOff = py * outW * 4;

    for (let px = 0; px < outW; px++) {
      const srcX = px * scale;
      const linear = rowBase + srcX;
      let wrapped = linear % totalPixels;
      if (wrapped < 0) wrapped += totalPixels;

      const i0 = Math.floor(wrapped);
      const frac = wrapped - i0;
      const dstIdx = dstRowOff + px * 4;

      if (frac <= 1e-6) {
        const s0 = i0 * 4;
        out[dstIdx] = data[s0];
        out[dstIdx + 1] = data[s0 + 1];
        out[dstIdx + 2] = data[s0 + 2];
        out[dstIdx + 3] = data[s0 + 3];
      } else {
        const i1 = i0 + 1 < totalPixels ? i0 + 1 : 0;
        const s0 = i0 * 4;
        const s1 = i1 * 4;
        const w0 = 1 - frac;
        out[dstIdx] = Math.round(data[s0] * w0 + data[s1] * frac);
        out[dstIdx + 1] = Math.round(data[s0 + 1] * w0 + data[s1 + 1] * frac);
        out[dstIdx + 2] = Math.round(data[s0 + 2] * w0 + data[s1 + 2] * frac);
        out[dstIdx + 3] = Math.round(data[s0 + 3] * w0 + data[s1 + 3] * frac);
      }
    }
  }

  return { width: outW, height: outH, data: out };
}

/**
 * Computes a horizontal-gradient vertical alignment coherence score on downsampled
 * luminance rows for a candidate `slantPpm` shift (higher = straighter vertical edges).
 */
function scorePixelSlantAlignment(
  grad: Float32Array,
  rowEnergy: Float32Array,
  dsW: number,
  activeRows: readonly number[],
  rowSpan: number,
  slantPpm: number,
): number {
  const shiftPerRow = dsW * (slantPpm * 1e-6);
  const deltaShift = shiftPerRow * rowSpan;
  const intShift = Math.floor(deltaShift);
  const frac = deltaShift - intShift;
  const w0 = 1 - frac;

  let scoreSum = 0;
  let pairCount = 0;
  const margin = Math.max(4, Math.ceil(Math.abs(deltaShift)) + 2);
  if (dsW <= margin * 2 + 4) return 0;

  for (let i = 0; i < activeRows.length; i++) {
    const r0 = activeRows[i];
    const r1 = r0 + rowSpan;
    if (r1 >= rowEnergy.length || rowEnergy[r1] <= 0) continue;

    const off0 = r0 * dsW;
    const off1 = r1 * dsW;
    let dot = 0;
    for (let x = margin; x < dsW - margin; x++) {
      const x1 = x + intShift;
      const g1 = grad[off1 + x1] * w0 + grad[off1 + x1 + 1] * frac;
      dot += grad[off0 + x] * g1;
    }
    const denom = Math.sqrt(rowEnergy[r0] * rowEnergy[r1]);
    if (denom > 1e-6) {
      scoreSum += dot / denom;
      pairCount++;
    }
  }
  return pairCount > 0 ? scoreSum / pairCount : 0;
}

/**
 * Estimates residual Slant (`ppm`) directly from an imported RGBA `ImageBuffer`
 * using horizontal-edge row cross-correlation, robust median inlier selection,
 * and a strict anti-regression alignment score guardrail.
 */
export function estimatePixelAutoSlant(source: ImageBuffer): PixelAutoSlantResult {
  const { width, height, data } = source;
  if (width < 32 || height < 24 || data.length < width * height * 4) {
    return { slantPpm: 0, applied: false, inlierPairs: 0 };
  }

  // Downsample width to ~480 px max for fast mobile execution (< 30 ms)
  const xStep = Math.max(1, Math.floor(width / 480));
  const dsW = Math.floor(width / xStep);
  if (dsW < 32) {
    return { slantPpm: 0, applied: false, inlierPairs: 0 };
  }

  // Compute horizontal luminance gradients per row
  const grad = new Float32Array(height * dsW);
  const rowEnergy = new Float32Array(height);
  const rowLum = new Float32Array(dsW);

  for (let y = 0; y < height; y++) {
    const rowOff = y * width * 4;
    for (let dx = 0; dx < dsW; dx++) {
      const idx = rowOff + dx * xStep * 4;
      rowLum[dx] = 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
    }
    const gOff = y * dsW;
    let energy = 0;
    for (let dx = 1; dx < dsW - 1; dx++) {
      const g = rowLum[dx + 1] - rowLum[dx - 1];
      grad[gOff + dx] = g;
      energy += g * g;
    }
    rowEnergy[y] = energy;
  }

  // Filter out flat/blank rows (require meaningful edge contrast)
  const energies = Array.from(rowEnergy).filter((e) => e > 0).sort((a, b) => a - b);
  if (energies.length < 16) {
    return { slantPpm: 0, applied: false, inlierPairs: 0 };
  }
  const energyFloor = Math.max(dsW * 8, energies[Math.floor(energies.length * 0.25)]);

  // Pick vertical row comparison span so +-600 ppm spans ~2..12 downsampled pixels
  const rowSpan = Math.max(4, Math.min(24, Math.round(height / 18)));
  const maxShiftPx = Math.min(
    Math.floor(dsW * 0.12),
    Math.max(3, Math.ceil(dsW * (MAX_PIXEL_AUTO_SLANT_PPM * 1e-6) * rowSpan) + 1),
  );
  const margin = maxShiftPx + 2;
  if (dsW <= margin * 2 + 8) {
    return { slantPpm: 0, applied: false, inlierPairs: 0 };
  }

  // Subsample candidate rows (up to ~140 pairs) for O(ms) runtime even on 2400-line images
  const candidateRows: number[] = [];
  for (let y = 0; y + rowSpan < height; y++) {
    if (rowEnergy[y] >= energyFloor && rowEnergy[y + rowSpan] >= energyFloor) {
      candidateRows.push(y);
    }
  }
  if (candidateRows.length < 8) {
    return { slantPpm: 0, applied: false, inlierPairs: 0 };
  }
  const stride = Math.max(1, Math.floor(candidateRows.length / 140));
  const activeRows: number[] = [];
  for (let i = 0; i < candidateRows.length; i += stride) {
    activeRows.push(candidateRows[i]);
  }

  const ppmEstimates: number[] = [];
  const corrLen = maxShiftPx * 2 + 1;
  const corrBuf = new Float32Array(corrLen);

  for (const r0 of activeRows) {
    const r1 = r0 + rowSpan;
    const off0 = r0 * dsW;
    const off1 = r1 * dsW;
    const denom = Math.sqrt(rowEnergy[r0] * rowEnergy[r1]);
    if (denom <= 1e-6) continue;

    let bestIdx = maxShiftPx;
    let bestVal = -Infinity;
    for (let s = -maxShiftPx; s <= maxShiftPx; s++) {
      let dot = 0;
      for (let x = margin; x < dsW - margin; x++) {
        dot += grad[off0 + x] * grad[off1 + x + s];
      }
      const norm = dot / denom;
      const ci = s + maxShiftPx;
      corrBuf[ci] = norm;
      if (norm > bestVal) {
        bestVal = norm;
        bestIdx = ci;
      }
    }

    // Require clear peak correlation
    if (bestVal < 0.25) continue;

    // Parabolic sub-pixel peak refinement
    let subShift = bestIdx - maxShiftPx;
    if (bestIdx > 0 && bestIdx < corrLen - 1) {
      const yL = corrBuf[bestIdx - 1];
      const yC = corrBuf[bestIdx];
      const yR = corrBuf[bestIdx + 1];
      const d = yL - 2 * yC + yR;
      if (Math.abs(d) > 1e-6) {
        const delta = Math.max(-0.5, Math.min(0.5, (0.5 * (yL - yR)) / d));
        subShift += delta;
      }
    }

    // Positive shift means row r1 moved right relative to r0, so undoing slant requires +ppm
    // wait: verify sign!
    // In transformImagePixelDomain: srcX(y) = x + y * width * (slantPpm * 1e-6).
    // If an image has a vertical edge shifted right by +subShift at r1 (i.e. feature is at x + subShift on row r1),
    // then reading dst(x, r1) from src(x + subShift, r1) straightens it!
    // Thus dxPerRow = subShift / rowSpan -> slantPpm = (subShift / (rowSpan * dsW)) * 1e6.
    const ppm = (subShift / (rowSpan * dsW)) * 1e6;
    if (Math.abs(ppm) <= MAX_PIXEL_AUTO_SLANT_PPM) {
      ppmEstimates.push(ppm);
    }
  }

  if (ppmEstimates.length < 6) {
    return { slantPpm: 0, applied: false, inlierPairs: 0 };
  }

  ppmEstimates.sort((a, b) => a - b);
  const medianPpm = ppmEstimates[ppmEstimates.length >> 1];

  // Collect tight inliers around median (within max(18 ppm, 0.35 dsPx over rowSpan))
  const ppmTol = Math.max(18, (0.35 / (rowSpan * dsW)) * 1e6);
  let inlierSum = 0;
  let inlierCount = 0;
  for (const p of ppmEstimates) {
    if (Math.abs(p - medianPpm) <= ppmTol) {
      inlierSum += p;
      inlierCount++;
    }
  }

  if (inlierCount < Math.max(5, Math.floor(ppmEstimates.length * 0.35))) {
    return { slantPpm: 0, applied: false, inlierPairs: inlierCount };
  }

  const candidatePpm = Math.max(
    -MAX_PIXEL_AUTO_SLANT_PPM,
    Math.min(MAX_PIXEL_AUTO_SLANT_PPM, inlierSum / inlierCount),
  );

  // Skip negligible sub-2 ppm tweaks
  if (Math.abs(candidatePpm) < 2) {
    return { slantPpm: 0, applied: false, inlierPairs: inlierCount };
  }

  // Objective anti-regression guardrail: candidate slant MUST strictly improve edge coherence
  const baseScore = scorePixelSlantAlignment(grad, rowEnergy, dsW, activeRows, rowSpan, 0);
  const candScore = scorePixelSlantAlignment(
    grad,
    rowEnergy,
    dsW,
    activeRows,
    rowSpan,
    candidatePpm,
  );
  if (candScore < baseScore + 0.015) {
    return { slantPpm: 0, applied: false, inlierPairs: inlierCount };
  }

  return {
    slantPpm: Math.round(candidatePpm * 10) / 10,
    applied: true,
    inlierPairs: inlierCount,
  };
}
