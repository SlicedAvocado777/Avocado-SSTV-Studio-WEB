/**
 * Receiver-side restoration of a band-limited soft-analog picture.
 *
 * Only the low spatial frequencies are sent, each arriving with a known noise level. The cut-off leaves
 * ripples next to edges and the channel leaves grain. Both disappear by choosing, among all pictures whose
 * sent frequencies agree with the received ones within their noise, the one with the least total variation
 * (Huber-smoothed). Nothing is sharpened or invented beyond that.
 *
 * Solved with ADMM: the DCT turns its costly step, a linear system over the whole picture, into one division
 * per frequency, so a few iterations are enough.
 */

import { FastDct2D } from './dct';

/** More iterations no longer change the picture visibly. */
const ITERATIONS = 8;
/** Extrapolation of every step; anything below 2 converges, this is the usual sweet spot. */
const RELAXATION = 1.7;
/** Gradient, in multiples of the Huber smoothing, that a single step can remove. */
const STEP = 8;
/**
 * Smoothing also fades large areas into each other. Frequencies up to about this fraction of the resolution
 * therefore follow the received values more closely.
 */
const CONTRAST_CUTOFF = 0.06;

/**
 * Restores planes that share their edges (the two colour planes) together. `spectra` holds the received DCT
 * coefficients (raster `fy * width + fx`), `precisions` their inverse noise variances (`0` = not received).
 */
export function restoreBandLimited(
  spectra: readonly Float32Array[],
  precisions: readonly Float32Array[],
  width: number,
  height: number,
  strength: number,
): Float32Array[] {
  const n = width * height;
  let noiseEnergy = 0;
  for (const precision of precisions) for (const p of precision) if (p > 0) noiseEnergy += 1 / p;
  if (noiseEnergy === 0) return spectra.map(() => new Float32Array(n));

  // The noisier the picture, the more smoothing
  const noise = Math.max(0.25, Math.sqrt(noiseEnergy / (n * spectra.length)));
  const limit = strength / noise;
  const smoothing = Math.max(0.5, noise);
  const penalty = limit / (STEP * smoothing);
  // Gradients up to `knee` shrink by a constant factor, larger ones (edges) by a constant amount
  const knee = smoothing * (1 + STEP);
  const kneeFactor = 1 / (1 + STEP);
  const shrinkBy = smoothing * STEP;

  const dct = new FastDct2D(width, height);
  const laplacian = (f: number, size: number): number => 4 * Math.sin((Math.PI * f) / (2 * size)) ** 2;
  const planes = spectra.map((spectrum, k) => {
    // Closed-form solution per frequency: `x * gain + pull`
    const gain = new Float32Array(n);
    const pull = new Float32Array(n);
    const picture = new Float32Array(n);
    for (let fy = 0, i = 0; fy < height; fy++) {
      const curve = laplacian(fy, height);
      for (let fx = 0; fx < width; fx++, i++) {
        const contrast = i === 0 ? 1 : 1 + (CONTRAST_CUTOFF ** 2 * n) / (fx * fx + fy * fy);
        const weight = precisions[k][i] * contrast;
        const scale = 1 / (weight + penalty * (curve + laplacian(fx, width)));
        gain[i] = penalty * scale;
        pull[i] = weight * spectrum[i] * scale;
        if (weight > 0) picture[i] = spectrum[i];
      }
    }
    dct.inverse(picture);
    return {
      gain,
      pull,
      picture,
      // What the next step adds to the gradient
      carryX: new Float32Array(n),
      carryY: new Float32Array(n),
      gradientX: new Float32Array(width),
      gradientY: new Float32Array(width),
      above: new Float32Array(width),
    };
  });
  const factor = new Float32Array(width);

  for (let iteration = 0; iteration < ITERATIONS; iteration++) {
    const relax = iteration === 0 ? 1 : RELAXATION;
    for (const { above } of planes) above.fill(0);
    for (let y = 0; y < height; y++) {
      const row = y * width;
      const down = y + 1 < height ? width : 0;
      factor.fill(0);
      for (const { picture, carryX, carryY, gradientX, gradientY } of planes) {
        for (let x = 0; x < width; x++) {
          const i = row + x;
          const gx = x + 1 < width ? relax * (picture[i + 1] - picture[i]) + carryX[i] : 0;
          const gy = relax * (picture[i + down] - picture[i]) + carryY[i];
          gradientX[x] = gx;
          gradientY[x] = gy;
          factor[x] += gx * gx + gy * gy;
        }
      }
      for (let x = 0; x < width; x++) {
        const size = Math.sqrt(factor[x]);
        factor[x] = size <= knee ? kneeFactor : 1 - shrinkBy / size;
      }
      // Replaces the row by the negative divergence of the shrunk gradient; the rows below are still needed
      for (const { picture, carryX, carryY, gradientX, gradientY, above } of planes) {
        let left = 0;
        for (let x = 0; x < width; x++) {
          const i = row + x;
          const keep = 1 - RELAXATION * factor[x];
          carryX[i] = gradientX[x] * keep;
          carryY[i] = gradientY[x] * keep;
          const reflect = 2 * factor[x] - 1;
          const right = gradientX[x] * reflect;
          const below = gradientY[x] * reflect;
          picture[i] = left - right + above[x] - below;
          left = right;
          above[x] = below;
        }
      }
    }
    for (const { picture, gain, pull } of planes) {
      dct.forward(picture);
      for (let i = 0; i < n; i++) picture[i] = picture[i] * gain[i] + pull[i];
      dct.inverse(picture);
    }
  }
  return planes.map((plane) => plane.picture);
}
