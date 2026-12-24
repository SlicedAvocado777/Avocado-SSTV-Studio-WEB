/**
 * Offline (two-pass) channel tracker for the Avoxa UW-SC-FDE receiver.
 *
 * Every block ends in a known 36-symbol Unique Word, so the whole transmission offers one channel
 * observation per 160 ms. Instead of estimating each block from its own two UWs, the short HF channel
 * is modelled as a first-order Gauss-Markov process and smoothed over ALL UWs (Kalman + RTS). Noise
 * variance, tap power profile and Doppler correlation are measured from the signal itself, so the same
 * code converges to long averaging on static channels and to fast tracking under Rayleigh fading.
 */

import { fftInPlace } from './fft';
import { AVOXA_BLOCK_SYMBOLS, AVOXA_UW_SYMBOLS } from './modes';

/** Symbol-spaced delays (`-1.9 ms .. +3.1 ms`) tracked per block on short-delay (HF / cable) channels. */
const TAPS = [-3, -2, -1, 0, 1, 2, 3, 4, 5] as const;
const K = TAPS.length;
const D = 2 * K; // real-valued state dimension [re(0..K-1), im(0..K-1)]
const MIN_TAP = TAPS[0];
const MAX_TAP = TAPS[K - 1];

/** One received UW copy: `36` symbol-spaced complex samples, and whether it directly follows another UW. */
export interface UwObservation {
  readonly re: Float64Array;
  readonly im: Float64Array;
  /** `true` for the 2nd half of a Double-UW sounder (its leading samples are free of data ISI). */
  readonly cyclic: boolean;
}

export interface TrackedChannel {
  /** Smoothed taps per UW index (`K` complex values each). */
  readonly tapsRe: readonly Float64Array[];
  readonly tapsIm: readonly Float64Array[];
  /** Total posterior tap variance per UW index (channel estimation error power). */
  readonly errVar: Float64Array;
  /** Additive noise variance per UW index. */
  readonly noiseVar: Float64Array;
  /** Mean carrier rotation per block in radians (residual CFO). */
  readonly rotationPerBlock: number;
}

interface NormalEquations {
  readonly gram: Float64Array; // D x D real representation of U^H U
  readonly rowStart: number;
  readonly rows: number;
}

function buildGram(uwRe: Float32Array, uwIm: Float32Array, rowStart: number, rowEnd: number): NormalEquations {
  const gram = new Float64Array(D * D);
  const N = AVOXA_UW_SYMBOLS;
  for (let i = 0; i < K; i++) {
    for (let j = 0; j < K; j++) {
      let re = 0;
      let im = 0;
      for (let s = rowStart; s < rowEnd; s++) {
        const a = (s - TAPS[i] + N) % N;
        const b = (s - TAPS[j] + N) % N;
        re += uwRe[a] * uwRe[b] + uwIm[a] * uwIm[b];
        im += uwRe[a] * uwIm[b] - uwIm[a] * uwRe[b];
      }
      gram[i * D + j] = re;
      gram[(i + K) * D + j + K] = re;
      gram[i * D + j + K] = -im;
      gram[(i + K) * D + j] = im;
    }
  }
  return { gram, rowStart, rows: rowEnd - rowStart };
}

/** In-place inverse of a symmetric positive-definite `D x D` matrix (Gauss-Jordan, no pivoting needed). */
function invertSpd(m: Float64Array): Float64Array {
  const a = m.slice();
  for (let c = 0; c < D; c++) {
    const p = 1 / a[c * D + c];
    a[c * D + c] = 1;
    for (let j = 0; j < D; j++) a[c * D + j] *= p;
    for (let r = 0; r < D; r++) {
      if (r === c) continue;
      const f = a[r * D + c];
      if (f === 0) continue;
      a[r * D + c] = 0;
      for (let j = 0; j < D; j++) a[r * D + j] -= f * a[c * D + j];
    }
  }
  return a;
}

function mulVec(m: Float64Array, v: Float64Array): Float64Array {
  const out = new Float64Array(D);
  for (let i = 0; i < D; i++) {
    let s = 0;
    for (let j = 0; j < D; j++) s += m[i * D + j] * v[j];
    out[i] = s;
  }
  return out;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  values.sort((a, b) => a - b);
  return values[values.length >> 1];
}

/**
 * Jointly estimates the short-delay channel at every UW.
 * @param uws `uws[k]` lists every UW copy received around block boundary `k` (2 copies at beacons).
 */
export function trackShortChannel(
  uws: ReadonlyArray<readonly UwObservation[]>,
  uwRe: Float32Array,
  uwIm: Float32Array,
): TrackedChannel {
  const n = uws.length;
  // Rows whose whole tap window falls inside known UW symbols (a cyclic copy also knows its predecessor)
  const plain = buildGram(uwRe, uwIm, MAX_TAP, AVOXA_UW_SYMBOLS + MIN_TAP);
  const cyc = buildGram(uwRe, uwIm, 0, AVOXA_UW_SYMBOLS + MIN_TAP);

  const info: Float64Array[] = new Array(n); // sum U^H U
  const rhs: Float64Array[] = new Array(n); // sum U^H y
  const lsNoise = new Float64Array(n);
  const ls: Float64Array[] = new Array(n);

  for (let k = 0; k < n; k++) {
    const g = new Float64Array(D * D);
    const b = new Float64Array(D);
    let energy = 0;
    let rows = 0;
    for (const ob of uws[k]) {
      const eq = ob.cyclic ? cyc : plain;
      for (let i = 0; i < g.length; i++) g[i] += eq.gram[i];
      for (let r = 0; r < eq.rows; r++) {
        const s = eq.rowStart + r;
        const yr = ob.re[s];
        const yi = ob.im[s];
        energy += yr * yr + yi * yi;
        for (let i = 0; i < K; i++) {
          const q = (s - TAPS[i] + AVOXA_UW_SYMBOLS) % AVOXA_UW_SYMBOLS;
          b[i] += uwRe[q] * yr + uwIm[q] * yi;
          b[i + K] += uwRe[q] * yi - uwIm[q] * yr;
        }
      }
      rows += eq.rows;
    }
    const gReg = g.slice();
    for (let i = 0; i < D; i++) gReg[i * D + i] += 1e-6;
    const h = mulVec(invertSpd(gReg), b);
    let fit = 0;
    for (let i = 0; i < D; i++) fit += h[i] * b[i];
    lsNoise[k] = Math.max(1e-12, (energy - fit) / Math.max(1, rows - K));
    info[k] = g;
    rhs[k] = b;
    ls[k] = h;
  }

  // Local-median noise floor: follows receiver AGC, ignores isolated static crashes (which keep their own value)
  const noiseVar = new Float64Array(n);
  const obsNoise = new Float64Array(n);
  for (let k = 0; k < n; k++) {
    const win: number[] = [];
    for (let j = Math.max(0, k - 5); j <= Math.min(n - 1, k + 5); j++) win.push(lsNoise[j]);
    noiseVar[k] = median(win) * 1.02;
    obsNoise[k] = lsNoise[k] > 2.5 * noiseVar[k] ? lsNoise[k] : noiseVar[k];
  }

  // First pass: weakly regularized per-UW taps -> power profile + lag-1 correlation -> model parameters
  let prior = new Float64Array(K);
  let total = 0;
  for (let k = 0; k < n; k++) for (let i = 0; i < D; i++) total += ls[k][i] ** 2 / n;
  prior.fill(Math.max(1e-12, total / K));
  // Noise is independent between UWs, so the raw lag-1 correlation already gives the mean rotation
  let lagRe = 0;
  let lagIm = 0;
  for (let k = 1; k < n; k++) {
    for (let i = 0; i < K; i++) {
      lagRe += ls[k][i] * ls[k - 1][i] + ls[k][i + K] * ls[k - 1][i + K];
      lagIm += ls[k][i + K] * ls[k - 1][i] - ls[k][i] * ls[k - 1][i + K];
    }
  }
  let rho = 0.95;
  let theta = Math.atan2(lagIm, lagRe);
  let smooth: Float64Array[] = ls;
  let errVar: Float64Array = new Float64Array(n);

  for (let iter = 0; iter < 4; iter++) {
    const post = kalmanSmooth(info, rhs, obsNoise, prior, rho, theta);
    smooth = post.mean;
    errVar = post.trace;
    // EM-style refresh of tap power profile, Doppler correlation and mean rotation
    const nextPrior = new Float64Array(K);
    let c0 = 0;
    let c1r = 0;
    let c1i = 0;
    for (let k = 0; k < n; k++) {
      for (let i = 0; i < K; i++) {
        const p = smooth[k][i] ** 2 + smooth[k][i + K] ** 2 + post.diag[k][i] + post.diag[k][i + K];
        nextPrior[i] += p / n;
        c0 += p;
      }
      if (k > 0) {
        for (let i = 0; i < K; i++) {
          const ar = smooth[k][i];
          const ai = smooth[k][i + K];
          const br = smooth[k - 1][i];
          const bi = smooth[k - 1][i + K];
          c1r += ar * br + ai * bi;
          c1i += ai * br - ar * bi;
        }
        // Posterior cross-covariance (rotated frame) keeps rho unbiased when the smoother is uncertain
        c1r += post.cross[k] * Math.cos(theta);
        c1i += post.cross[k] * Math.sin(theta);
      }
    }
    theta = Math.atan2(c1i, c1r);
    rho = Math.min(0.9995, Math.max(0.5, (Math.hypot(c1r, c1i) / Math.max(1e-12, c0)) * (n / Math.max(1, n - 1))));
    const floor = 1e-4 * nextPrior.reduce((a, b) => a + b, 0);
    prior = nextPrior.map((p) => Math.max(floor, p));
  }

  return {
    tapsRe: smooth.map((h) => h.slice(0, K)),
    tapsIm: smooth.map((h) => h.slice(K)),
    errVar,
    noiseVar,
    rotationPerBlock: theta,
  };
}

function kalmanSmooth(
  info: readonly Float64Array[],
  rhs: readonly Float64Array[],
  obsNoise: Float64Array,
  prior: Float64Array,
  rho: number,
  theta: number,
): {
  readonly mean: Float64Array[];
  readonly trace: Float64Array;
  readonly diag: Float64Array[];
  readonly cross: Float64Array;
} {
  const n = info.length;
  // Work in a frame co-rotating with the mean residual CFO so the state transition is the real scalar rho
  const derot = (v: Float64Array, ang: number): Float64Array => {
    const c = Math.cos(ang);
    const s = Math.sin(ang);
    const out = new Float64Array(D);
    for (let i = 0; i < K; i++) {
      out[i] = v[i] * c - v[i + K] * s;
      out[i + K] = v[i] * s + v[i + K] * c;
    }
    return out;
  };
  // Per real dimension the complex noise N0 and complex tap power p both halve -> ratios are unchanged
  const pReal = new Float64Array(D);
  for (let i = 0; i < K; i++) pReal[i] = pReal[i + K] = prior[i] * 0.5;

  const mPred: Float64Array[] = new Array(n);
  const pPred: Float64Array[] = new Array(n);
  const mFilt: Float64Array[] = new Array(n);
  const pFilt: Float64Array[] = new Array(n);
  const q = 1 - rho * rho;

  for (let k = 0; k < n; k++) {
    const pp = new Float64Array(D * D);
    let mp = new Float64Array(D);
    if (k === 0) {
      for (let i = 0; i < D; i++) pp[i * D + i] = pReal[i];
    } else {
      for (let i = 0; i < D * D; i++) pp[i] = rho * rho * pFilt[k - 1][i];
      for (let i = 0; i < D; i++) pp[i * D + i] += q * pReal[i];
      mp = mFilt[k - 1].map((v) => v * rho);
    }
    const inv = invertSpd(pp);
    const w = 2 / obsNoise[k];
    const post = inv.slice();
    for (let i = 0; i < D * D; i++) post[i] += w * info[k][i];
    const pf = invertSpd(post);
    const b = derot(rhs[k], -theta * k);
    const v = mulVec(inv, mp);
    for (let i = 0; i < D; i++) v[i] += w * b[i];
    mPred[k] = mp;
    pPred[k] = inv; // keep the inverse: it is what the RTS gain needs
    mFilt[k] = mulVec(pf, v);
    pFilt[k] = pf;
  }

  const mean: Float64Array[] = new Array(n);
  const diag: Float64Array[] = new Array(n);
  const trace = new Float64Array(n);
  const cross = new Float64Array(n);
  let ms = mFilt[n - 1];
  let ps = pFilt[n - 1];
  for (let k = n - 1; k >= 0; k--) {
    if (k < n - 1) {
      // G = rho * Pf * Pp^-1 ; m = mf + G (ms+ - mp+) ; P = Pf + G (Ps+ - Pp+) G^T
      const G = new Float64Array(D * D);
      for (let i = 0; i < D; i++) {
        for (let j = 0; j < D; j++) {
          let s = 0;
          for (let l = 0; l < D; l++) s += pFilt[k][i * D + l] * pPred[k + 1][l * D + j];
          G[i * D + j] = rho * s;
        }
      }
      const dm = new Float64Array(D);
      for (let i = 0; i < D; i++) dm[i] = ms[i] - mPred[k + 1][i];
      const corr = mulVec(G, dm);
      // Cross covariance Cov(x_{k+1}, x_k) = Ps+ G^T (trace only)
      let tr = 0;
      const GP = new Float64Array(D * D);
      for (let i = 0; i < D; i++) {
        for (let j = 0; j < D; j++) {
          let s = 0;
          for (let l = 0; l < D; l++) s += G[i * D + l] * ps[l * D + j];
          GP[i * D + j] = s;
        }
        tr += GP[i * D + i];
      }
      cross[k + 1] = tr;
      // P = Pf - rho * G * Pf + G Ps G^T   (since G Pp+ G^T = rho G Pf)
      const p = new Float64Array(D * D);
      for (let i = 0; i < D; i++) {
        for (let j = 0; j < D; j++) {
          let s = pFilt[k][i * D + j];
          for (let l = 0; l < D; l++) s += GP[i * D + l] * G[j * D + l] - rho * G[i * D + l] * pFilt[k][l * D + j];
          p[i * D + j] = s;
        }
      }
      ps = p;
      ms = mFilt[k].map((v, i) => v + corr[i]);
    }
    const d = new Float64Array(D);
    let t = 0;
    for (let i = 0; i < D; i++) {
      d[i] = Math.max(0, ps[i * D + i]);
      t += d[i];
    }
    diag[k] = d;
    trace[k] = t;
    mean[k] = derot(ms, theta * k);
  }
  return { mean, trace, diag, cross };
}

/** Expands `K` symbol-spaced taps into a 256-bin frequency response. */
export function shortTapsToResponse(
  tapsRe: Float64Array,
  tapsIm: Float64Array,
): { readonly re: Float32Array; readonly im: Float32Array } {
  const re = new Float32Array(AVOXA_BLOCK_SYMBOLS);
  const im = new Float32Array(AVOXA_BLOCK_SYMBOLS);
  for (let i = 0; i < K; i++) {
    const bin = (TAPS[i] + AVOXA_BLOCK_SYMBOLS) % AVOXA_BLOCK_SYMBOLS;
    re[bin] = tapsRe[i];
    im[bin] = tapsIm[i];
  }
  fftInPlace(re, im, false);
  return { re, im };
}
