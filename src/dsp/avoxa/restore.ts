/**
 * Receiver-side restoration of a band-limited soft-analog picture.
 *
 * Only the low spatial frequencies are sent, each arriving with a known noise level. The cut-off leaves
 * ripples next to edges and the channel leaves grain. Both disappear by choosing, among all pictures whose
 * sent frequencies agree with the received ones within their noise, the one with the least total variation
 * (Huber-smoothed), where variation counts more in plain areas than in busy ones. Nothing is sharpened or
 * invented beyond that.
 *
 * Solved with ADMM: the DCT turns its costly step, a linear system over the whole picture, into one division
 * per frequency, so a few iterations are enough.
 */

import { FastDct2D } from './dct';

/** More iterations no longer change the picture visibly. */
const ITERATIONS = 8;
/** Time the preparation takes, in iterations; only used to report progress. */
const PREPARATION = 2;
/** Extrapolation of every step; anything below 2 converges, this is the usual sweet spot. */
const RELAXATION = 1.7;
/** Gradient, in multiples of the Huber smoothing, that a single step can remove at normal strength. */
const STEP = 8;
/**
 * Smoothing also fades large areas into each other. Frequencies up to about this fraction of the resolution
 * therefore follow the received values more closely.
 */
const CONTRAST_CUTOFF = 0.06;

/**
 * Smoothing in plain areas and in busy ones, relative to the requested strength. Less in busy areas keeps more
 * texture but also the ripples next to sharp edges.
 */
const PLAIN_AMOUNT = 6;
const BUSY_AMOUNT = 0.75;
/**
 * Scales at which structure is looked for: frequencies up to about `cutoff` (fraction of the resolution), and the
 * energy, in multiples of the noise, that makes an area half busy. Clouds and foliage rise above the noise at the
 * coarse scale; nets and tiles exist only at the fine one, where noise is even enough to notice them early.
 */
const STRUCTURE_SCALES = [
  { cutoff: 0.12, busyEnergy: 1.5 },
  { cutoff: Infinity, busyEnergy: 0.5 },
] as const;
/** Size of the judged surroundings: this fraction of the longer side in every direction. */
const SURROUNDINGS = 0.01;

const laplacian = (f: number, size: number): number => 4 * Math.sin((Math.PI * f) / (2 * size)) ** 2;

/** Replaces every value by the mean of the `2 * radius + 1` square around it. */
function boxBlur(values: Float32Array, width: number, height: number, radius: number): void {
  const span = (i: number, size: number): number => Math.min(size - 1, i + radius) - Math.max(0, i - radius) + 1;
  const line = new Float32Array(width);
  for (let y = 0; y < height; y++) {
    const row = values.subarray(y * width, (y + 1) * width);
    line.set(row);
    let sum = 0;
    for (let x = 0; x < Math.min(radius, width); x++) sum += line[x];
    for (let x = 0; x < width; x++) {
      if (x + radius < width) sum += line[x + radius];
      if (x > radius) sum -= line[x - radius - 1];
      row[x] = sum / span(x, width);
    }
  }
  // All columns at once, row by row
  const source = values.slice();
  const sums = new Float64Array(width);
  for (let y = 0; y < Math.min(radius, height); y++) for (let x = 0; x < width; x++) sums[x] += source[y * width + x];
  for (let y = 0; y < height; y++) {
    const enter = y + radius < height ? (y + radius) * width : -1;
    const leave = y > radius ? (y - radius - 1) * width : -1;
    const count = span(y, height);
    for (let x = 0; x < width; x++) {
      if (enter >= 0) sums[x] += source[enter + x];
      if (leave >= 0) sums[x] -= source[leave + x];
      values[y * width + x] = sums[x] / count;
    }
  }
}

/** Gradient energy around each pixel beyond what noise explains, in multiples of the noise. */
function structureEnergy(
  spectra: readonly Float32Array[],
  precisions: readonly Float32Array[],
  dct: FastDct2D,
  width: number,
  height: number,
  cutoff: number,
): Float32Array {
  const n = width * height;
  const energy = new Float32Array(n);
  const plane = new Float32Array(n);
  let noise = 0; // expected gradient energy of a pixel if there were nothing but noise
  spectra.forEach((spectrum, k) => {
    for (let fy = 0, i = 0; fy < height; fy++) {
      const curve = laplacian(fy, height);
      for (let fx = 0; fx < width; fx++, i++) {
        const precision = precisions[k][i];
        const rSq = (fx / width) ** 2 + (fy / height) ** 2;
        const gain = precision > 0 ? Math.exp(-rSq / (2 * cutoff * cutoff)) : 0;
        plane[i] = spectrum[i] * gain;
        if (gain > 0) noise += (gain * gain * (curve + laplacian(fx, width))) / (precision * n);
      }
    }
    dct.inverse(plane);
    for (let y = 0, i = 0; y < height; y++) {
      const down = y + 1 < height ? width : 0;
      for (let x = 0; x < width; x++, i++) {
        const gx = x + 1 < width ? plane[i + 1] - plane[i] : 0;
        const gy = plane[i + down] - plane[i];
        energy[i] += gx * gx + gy * gy;
      }
    }
  });
  const radius = Math.max(1, Math.round(SURROUNDINGS * Math.max(width, height)));
  boxBlur(energy, width, height, radius);
  boxBlur(energy, width, height, radius);
  const scale = 1 / Math.max(noise, 1e-9);
  for (let i = 0; i < n; i++) energy[i] = Math.max(0, energy[i] * scale - 1);
  return energy;
}

/**
 * How much to smooth each pixel. Noise shows most in skies and plain backgrounds, which bear strong smoothing;
 * in foliage or brickwork it hides, while the same smoothing would smear the texture.
 */
function smoothingAmounts(
  spectra: readonly Float32Array[],
  precisions: readonly Float32Array[],
  dct: FastDct2D,
  width: number,
  height: number,
): Float32Array {
  const structure = new Float32Array(width * height);
  for (const { cutoff, busyEnergy } of STRUCTURE_SCALES) {
    const energy = structureEnergy(spectra, precisions, dct, width, height, cutoff);
    for (let i = 0; i < structure.length; i++) structure[i] = Math.max(structure[i], energy[i] / busyEnergy);
  }
  return structure.map((s) => BUSY_AMOUNT + (PLAIN_AMOUNT - BUSY_AMOUNT) / (1 + s * s));
}

/**
 * Restores planes that share their edges (the two colour planes) together. `spectra` holds the received DCT
 * coefficients (raster `fy * width + fx`), `precisions` their inverse noise variances (`0` = not received).
 * `onProgress` reports the finished share (`0..1`).
 */
export function restoreBandLimited(
  spectra: readonly Float32Array[],
  precisions: readonly Float32Array[],
  width: number,
  height: number,
  strength: number,
  onProgress?: (progress: number) => void,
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

  const dct = new FastDct2D(width, height);
  const amounts = smoothingAmounts(spectra, precisions, dct, width, height);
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
  const report = (iterations: number): void => onProgress?.((PREPARATION + iterations) / (PREPARATION + ITERATIONS));
  report(0);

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
        // Small gradients shrink by a constant factor, larger ones (edges) by a constant amount
        const size = Math.sqrt(factor[x]);
        const step = STEP * amounts[row + x];
        factor[x] = size <= smoothing * (1 + step) ? 1 / (1 + step) : 1 - (smoothing * step) / size;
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
    report(iteration + 1);
  }
  return planes.map((plane) => plane.picture);
}
