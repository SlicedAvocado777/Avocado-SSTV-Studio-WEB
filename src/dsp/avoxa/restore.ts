/**
 * Receiver-side restoration of a band-limited soft-analog picture.
 *
 * Only the low spatial frequencies are sent, each arriving with a known noise level. The cut-off leaves
 * ripples next to edges and the channel leaves grain. Both disappear by choosing, among all pictures whose
 * sent frequencies agree with the received ones within their noise, the one with the least total variation
 * (Huber-smoothed, primal-dual iteration). Nothing is sharpened or invented beyond that.
 */

import { FastDct2D, transpose } from './dct';

/** More iterations no longer change the picture visibly. */
export const RESTORE_ITERATIONS = 40;

/**
 * Restores planes that share their edges (the two colour planes) together. `spectra` holds the received DCT
 * coefficients (raster `fy * width + fx`), `precisions` their inverse noise variances (`0` = not received).
 * Yields after every iteration, so the caller can pause, report progress or give up.
 */
export function* restoreBandLimited(
  spectra: readonly Float32Array[],
  precisions: readonly Float32Array[],
  width: number,
  height: number,
  strength: number,
  iterations = RESTORE_ITERATIONS,
): Generator<void, Float32Array[]> {
  const n = width * height;
  let noiseEnergy = 0;
  const received: number[] = [];
  for (const precision of precisions) {
    for (const p of precision) {
      if (p <= 0) continue;
      noiseEnergy += 1 / p;
      received.push(p);
    }
  }
  if (received.length === 0) return spectra.map(() => new Float32Array(n));

  // The noisier the picture, the more smoothing; step sizes follow the typical coefficient precision
  const noise = Math.max(0.25, Math.sqrt(noiseEnergy / (n * spectra.length)));
  const limit = strength / noise;
  const smoothing = Math.max(0.5, noise);
  const median = Float64Array.from(received).sort()[received.length >> 1];
  const tau = 2.8 / Math.sqrt(median);
  const sigma = 1 / (8 * tau);
  const shrink = 1 / (1 + (sigma * smoothing) / limit);

  const dct = new FastDct2D(width, height);
  const planes = spectra.map((spectrum, k) => {
    const target = new Float32Array(n);
    const weight = new Float32Array(n);
    transpose(spectrum, target, width, height);
    transpose(precisions[k], weight, width, height);
    // Closed-form pull of each coefficient towards its received value: `x * keep + pull`
    const keep = new Float32Array(n);
    const pull = new Float32Array(n);
    const picture = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      keep[i] = 1 / (1 + tau * weight[i]);
      pull[i] = tau * weight[i] * target[i] * keep[i];
      picture[i] = weight[i] > 0 ? target[i] : 0;
    }
    dct.inverse(picture);
    return {
      keep,
      pull,
      picture,
      ahead: picture.slice(),
      next: new Float32Array(n),
      // Dual field of the gradient; stays 0 across the right and bottom border
      dualX: new Float32Array(n),
      dualY: new Float32Array(n),
    };
  });
  const magnitude = new Float32Array(n);

  for (let iteration = 0; iteration < iterations; iteration++) {
    magnitude.fill(0);
    for (const { ahead, dualX, dualY } of planes) {
      for (let y = 0, i = 0; y < height; y++) {
        const hasBelow = y + 1 < height;
        for (let x = 0; x < width; x++, i++) {
          const gx = x + 1 < width ? ahead[i + 1] - ahead[i] : 0;
          const gy = hasBelow ? ahead[i + width] - ahead[i] : 0;
          const dx = (dualX[i] + sigma * gx) * shrink;
          const dy = (dualY[i] + sigma * gy) * shrink;
          dualX[i] = dx;
          dualY[i] = dy;
          magnitude[i] += dx * dx + dy * dy;
        }
      }
    }
    const limitSq = limit * limit;
    for (let i = 0; i < n; i++) magnitude[i] = magnitude[i] > limitSq ? limit / Math.sqrt(magnitude[i]) : 1;

    for (const plane of planes) {
      const { picture, next, ahead, dualX, dualY, keep, pull } = plane;
      for (let i = 0; i < n; i++) {
        dualX[i] *= magnitude[i];
        dualY[i] *= magnitude[i];
      }
      for (let i = 0; i < n; i++) {
        const left = i > 0 ? dualX[i - 1] : 0;
        const above = i >= width ? dualY[i - width] : 0;
        next[i] = picture[i] + tau * (dualX[i] - left + dualY[i] - above);
      }
      dct.forward(next);
      for (let i = 0; i < n; i++) next[i] = next[i] * keep[i] + pull[i];
      dct.inverse(next);
      for (let i = 0; i < n; i++) {
        ahead[i] = 2 * next[i] - picture[i];
        picture[i] = next[i];
      }
    }
    yield;
  }
  return planes.map((plane) => plane.picture);
}
