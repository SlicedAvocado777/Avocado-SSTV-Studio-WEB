/**
 * Deterministic 6-stage HF SSB + Acoustic Speaker-to-Mic Impaired Channel Simulator
 * and objective image quality metrics (PSNR, SSIM, 99.9% PAPR) for head-to-head
 * evaluation of Avoxa against Robot 36 and PD120.
 */

import { BiquadFilter } from '../filters';
import { rgbToBt601Luminance } from '../color';
import type { ImageBuffer } from '../types';

const TWO_PI = 2 * Math.PI;

export class SeededRng {
  private state: number;

  constructor(seed = 0x20261224) {
    this.state = seed >>> 0 || 1;
  }

  /** Uniform float in `[0, 1)`. */
  next(): number {
    let t = (this.state += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** Standard normal `N(0, 1)` sample via Box-Muller. */
  gaussian(): number {
    const u1 = Math.max(1e-12, this.next());
    const u2 = this.next();
    return Math.sqrt(-2 * Math.log(u1)) * Math.cos(TWO_PI * u2);
  }
}

export interface ChannelImpairmentConfig {
  readonly seed?: number;
  /** Equal-PEP normalization (99.9th percentile peak = 1.0) before impairments. Default true. */
  readonly equalPepNormalization?: boolean;
  /** Sample-rate clock drift in ppm (e.g. +150 = +0.015% RX faster clock). */
  readonly clockDriftPpm?: number;
  /** Extra clock error at the start that decays linearly to zero (audio devices settling after they start). */
  readonly clockSettle?: { readonly ppm: number; readonly seconds: number };
  /** Watterson 2-path HF Rayleigh fading parameters. */
  readonly fading?: {
    readonly secondPathGainLinear: number;
    readonly delayMs: number;
    readonly dopplerHz: number;
  };
  /** Acoustic speaker-to-mic multipath reflections, speaker harmonic THD, and slow phone AGC. */
  readonly acoustic?: {
    /** Echo taps as `[delayMs, linearGain]` pairs (e.g. `[[4.5, 0.32], [14.0, 0.20]]`). */
    readonly echoes: ReadonlyArray<readonly [number, number]>;
    /** Speaker 2nd/3rd harmonic distortion coefficient (e.g. 0.04 for ~4% THD). */
    readonly speakerThd?: number;
    /** Small speaker cone high-pass roll-off below ~450 Hz. */
    readonly bassRollOffHz?: number;
    /** Simulate smartphone mic slow envelope AGC. */
    readonly phoneAgc?: boolean;
  };
  /** Additive SSB VFO frequency tuning error in Hz (e.g. +80 Hz). */
  readonly frequencyOffsetHz?: number;
  /** Apply 300 - 2700 Hz non-linear-phase IIR SSB voice passband filter. Default true. */
  readonly ssbPassbandFilter?: boolean;
  /** Target SNR in dB referenced to a standard 3000 Hz SSB noise bandwidth (referenced to unit PEP). */
  readonly snrDb3kHz?: number;
  /** Impulsive atmospheric QRN bursts (`ratePerSec` bursts of `durationMs` at `+impulseDb` over noise). */
  readonly qrn?: {
    readonly ratePerSec: number;
    readonly durationMs: number;
    readonly impulseRmsMultiplier: number;
  };
  /** Slice off the initial fraction `[0..0.8]` of audio to test mid-transmission Late Join. */
  readonly lateJoinFraction?: number;
}

/**
 * Measures the 99.9% CCDF Peak-to-Average Power Ratio (PAPR) in dB over active signal samples.
 */
export function measurePaprDb(samples: Float32Array): {
  readonly paprDb: number;
  readonly pep999: number;
  readonly rms: number;
} {
  if (samples.length === 0) return { paprDb: 0, pep999: 1, rms: 1 };
  let sumSq = 0;
  let activeCount = 0;
  // Subsample up to 200k points for fast exact quantile sorting
  const stride = Math.max(1, Math.floor(samples.length / 200_000));
  const mags: number[] = [];

  for (let i = 0; i < samples.length; i++) {
    const v = samples[i];
    const sq = v * v;
    if (sq > 1e-8) {
      sumSq += sq;
      activeCount++;
    }
    if (i % stride === 0 && sq > 1e-8) {
      mags.push(Math.abs(v));
    }
  }

  if (activeCount === 0 || mags.length === 0) {
    return { paprDb: 0, pep999: 1, rms: 1 };
  }

  mags.sort((a, b) => a - b);
  const idx999 = Math.min(mags.length - 1, Math.floor(mags.length * 0.999));
  const pep999 = Math.max(1e-6, mags[idx999]);
  const rms = Math.sqrt(sumSq / activeCount);
  const paprDb = 20 * Math.log10(pep999 / Math.max(1e-9, rms));
  return { paprDb, pep999, rms };
}

/**
 * Applies fractional cubic resampling to simulate TX/RX soundcard sample-rate mismatch (`ppm`).
 */
function applyClockDrift(
  samples: Float32Array,
  sampleRate: number,
  ppm: number,
  settle?: ChannelImpairmentConfig['clockSettle'],
): Float32Array {
  if (Math.abs(ppm) < 1e-3 && !settle) return samples;
  const settleLen = settle ? settle.seconds * sampleRate : 1;
  const settleRate = settle ? settle.ppm * 1e-6 : 0;
  const ratio = 1 + ppm * 1e-6; // RX clock faster -> fewer samples or stretched step
  const outLen = Math.max(1, Math.floor(samples.length / ratio));
  const out = new Float32Array(outLen);
  const n = samples.length;

  for (let i = 0; i < outLen; i++) {
    const u = Math.min(i, settleLen);
    const pos = i * ratio + settleRate * (u - (u * u) / (2 * settleLen));
    const i1 = Math.floor(pos);
    const f = pos - i1;
    const p0 = samples[Math.max(0, Math.min(n - 1, i1 - 1))];
    const p1 = samples[Math.max(0, Math.min(n - 1, i1))];
    const p2 = samples[Math.max(0, Math.min(n - 1, i1 + 1))];
    const p3 = samples[Math.max(0, Math.min(n - 1, i1 + 2))];
    // Catmull-Rom cubic interpolation
    const c0 = p1;
    const c1 = 0.5 * (p2 - p0);
    const c2 = p0 - 2.5 * p1 + 2 * p2 - 0.5 * p3;
    const c3 = 0.5 * (p3 - p0) + 1.5 * (p1 - p2);
    out[i] = ((c3 * f + c2) * f + c1) * f + c0;
  }
  return out;
}

/**
 * Computes Discrete-Time Analytic Signal `x_a[n] = x[n] + j * H{x[n]}` using a 127-tap Kaiser
 * Hilbert transformer so single-sideband frequency shifts (`+df Hz`) and complex Rayleigh fading
 * behave identically to real RF SSB mixing without double-sideband image artifacts.
 */
function toAnalyticSignal(real: Float32Array): { readonly re: Float32Array; readonly im: Float32Array } {
  const taps = 127;
  const half = (taps - 1) >> 1;
  const h = new Float32Array(taps);
  for (let k = -half; k <= half; k++) {
    if ((k & 1) !== 0) {
      const win = 0.54 + 0.46 * Math.cos((Math.PI * k) / half);
      h[k + half] = (2 / (Math.PI * k)) * win;
    }
  }
  const n = real.length;
  const re = new Float32Array(n);
  const im = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    re[i] = real[i];
    let sum = 0;
    for (let k = 1; k <= half; k += 2) {
      const a = i - k >= 0 ? real[i - k] : 0;
      const b = i + k < n ? real[i + k] : 0;
      sum += h[k + half] * (a - b);
    }
    im[i] = sum;
  }
  return { re, im };
}

/**
 * Generates a smooth low-Doppler complex Gaussian fading process via filtered white Gaussian noise
 * sampled every 32 audio samples and linearly interpolated.
 */
function generateRayleighPath(
  length: number,
  sampleRate: number,
  dopplerHz: number,
  rng: SeededRng,
): { readonly gRe: Float32Array; readonly gIm: Float32Array } {
  const step = 64;
  const coarseLen = Math.ceil(length / step) + 2;
  const fsCoarse = sampleRate / step;
  const alpha = Math.min(0.5, (TWO_PI * Math.max(0.05, dopplerHz)) / fsCoarse);

  const cRe = new Float32Array(coarseLen);
  const cIm = new Float32Array(coarseLen);
  // Two-pole smoothing for realistic Gaussian-shaped Watterson Doppler spectrum
  let r1 = rng.gaussian() * Math.SQRT1_2;
  let i1 = rng.gaussian() * Math.SQRT1_2;
  let r2 = r1;
  let i2 = i1;
  const scale = Math.sqrt(alpha * (2 - alpha));

  let pwrSum = 0;
  for (let k = 0; k < coarseLen; k++) {
    r1 = (1 - alpha) * r1 + scale * rng.gaussian() * Math.SQRT1_2;
    i1 = (1 - alpha) * i1 + scale * rng.gaussian() * Math.SQRT1_2;
    r2 = (1 - alpha) * r2 + alpha * r1;
    i2 = (1 - alpha) * i2 + alpha * i1;
    cRe[k] = r2;
    cIm[k] = i2;
    pwrSum += r2 * r2 + i2 * i2;
  }
  const norm = 1 / Math.max(1e-6, Math.sqrt(pwrSum / coarseLen));
  for (let k = 0; k < coarseLen; k++) {
    cRe[k] *= norm;
    cIm[k] *= norm;
  }

  const gRe = new Float32Array(length);
  const gIm = new Float32Array(length);
  for (let n = 0; n < length; n++) {
    const pos = n / step;
    const idx = pos | 0;
    const frac = pos - idx;
    gRe[n] = cRe[idx] * (1 - frac) + cRe[idx + 1] * frac;
    gIm[n] = cIm[idx] * (1 - frac) + cIm[idx + 1] * frac;
  }
  return { gRe, gIm };
}

/**
 * Runs a transmitted audio waveform through the configured 6-stage HF + Acoustic channel impairment chain.
 */
export function simulateImpairedChannel(
  txSamples: Float32Array,
  sampleRate: number,
  config: ChannelImpairmentConfig,
): Float32Array {
  const rng = new SeededRng(config.seed ?? 0x20261224);

  // 0. Equal-PEP Fairness Normalization (99.9% peak = 1.0, simulating a PEP/ALC-limited SSB rig)
  let work: Float32Array = new Float32Array(txSamples.length);
  if (config.equalPepNormalization !== false) {
    const { pep999 } = measurePaprDb(txSamples);
    const gain = 1 / Math.max(1e-6, pep999);
    for (let i = 0; i < txSamples.length; i++) {
      // Soft limiter at +-1.15 simulating SSB ALC / speaker cone clipping ceiling
      const v = txSamples[i] * gain;
      work[i] = v > 1.15 ? 1.15 : v < -1.15 ? -1.15 : v;
    }
  } else {
    work.set(txSamples);
  }

  // 1. Clock Drift (Slant)
  if (config.clockDriftPpm || config.clockSettle) {
    work = applyClockDrift(work, sampleRate, config.clockDriftPpm ?? 0, config.clockSettle);
  }

  // 2. Watterson HF 2-Path Rayleigh Fading + 4. SSB Frequency Offset (in analytic RF domain)
  const needAnalytic = Boolean(config.fading) || Boolean(config.frequencyOffsetHz);
  if (needAnalytic) {
    const { re, im } = toAnalyticSignal(work);
    const n = work.length;
    const out = new Float32Array(n);
    const df = config.frequencyOffsetHz ?? 0;

    if (config.fading) {
      const p2Gain = config.fading.secondPathGainLinear;
      const p1Gain = 1 / Math.sqrt(1 + p2Gain * p2Gain);
      const p2Norm = p2Gain * p1Gain;
      const delaySamples = Math.round((config.fading.delayMs * sampleRate) / 1000);
      const path1 = generateRayleighPath(n, sampleRate, config.fading.dopplerHz, rng);
      const path2 = generateRayleighPath(n, sampleRate, config.fading.dopplerHz, rng);

      for (let i = 0; i < n; i++) {
        let yRe = p1Gain * (re[i] * path1.gRe[i] - im[i] * path1.gIm[i]);
        let yIm = p1Gain * (re[i] * path1.gIm[i] + im[i] * path1.gRe[i]);
        const j = i - delaySamples;
        if (j >= 0) {
          yRe += p2Norm * (re[j] * path2.gRe[i] - im[j] * path2.gIm[i]);
          yIm += p2Norm * (re[j] * path2.gIm[i] + im[j] * path2.gRe[i]);
        }
        const ph = (TWO_PI * df * i) / sampleRate;
        out[i] = yRe * Math.cos(ph) - yIm * Math.sin(ph);
      }
    } else {
      for (let i = 0; i < n; i++) {
        const ph = (TWO_PI * df * i) / sampleRate;
        out[i] = re[i] * Math.cos(ph) - im[i] * Math.sin(ph);
      }
    }
    work = out;
  }

  // 3. Acoustic Speaker-to-Mic Coupling (Bass roll-off, speaker THD, room echoes, phone AGC)
  if (config.acoustic) {
    const n = work.length;
    if (config.acoustic.bassRollOffHz) {
      const hp = BiquadFilter.highPass(config.acoustic.bassRollOffHz, sampleRate, 0.8);
      for (let i = 0; i < n; i++) {
        work[i] = hp.process(work[i]);
      }
    }
    if (config.acoustic.speakerThd) {
      const thd = config.acoustic.speakerThd;
      for (let i = 0; i < n; i++) {
        const x = work[i];
        work[i] = x + 0.65 * thd * x * x - 0.85 * thd * x * x * x;
      }
    }
    if (config.acoustic.echoes.length > 0) {
      const echoed = new Float32Array(n);
      const taps = config.acoustic.echoes.map(([ms, g]) => [
        Math.round((ms * sampleRate) / 1000),
        g,
      ] as const);
      for (let i = 0; i < n; i++) {
        let acc = work[i];
        for (const [d, g] of taps) {
          if (i >= d) acc += g * work[i - d];
        }
        echoed[i] = acc;
      }
      work = echoed;
    }
    if (config.acoustic.phoneAgc) {
      let env = 0.5;
      const att = Math.exp(-1 / (0.08 * sampleRate));
      const rel = Math.exp(-1 / (0.30 * sampleRate));
      for (let i = 0; i < n; i++) {
        const mag = Math.abs(work[i]);
        env = mag > env ? att * env + (1 - att) * mag : rel * env + (1 - rel) * mag;
        const agcGain = 0.65 / Math.max(0.18, env);
        work[i] *= Math.min(2.8, agcGain);
      }
    }
  }

  // 5. Minimum-Phase IIR SSB Voice Passband Filter (300 - 2700 Hz, 6th-order steep skirts + edge group delay)
  const ssbChain =
    config.ssbPassbandFilter !== false
      ? [
          BiquadFilter.highPass(300, sampleRate, 0.54),
          BiquadFilter.highPass(300, sampleRate, 1.31),
          BiquadFilter.lowPass(2700, sampleRate, 0.54),
          BiquadFilter.lowPass(2700, sampleRate, 1.31),
          BiquadFilter.lowPass(2750, sampleRate, 1.8),
        ]
      : [];

  // 6. Calibrated AWGN + Atmospheric QRN Impulses
  // Reference: for unit-PEP constant-envelope sinusoid (RMS = 1/sqrt(2), power = 0.5),
  // SNR in 3000 Hz SSB reference bandwidth defines noise PSD N0:
  // P_noise_3kHz = 0.5 * 10^(-snrDb / 10) => full-Nyquist white noise sigma = sqrt(P_noise_3kHz * (Fs/2) / 3000)
  let noiseSigmaFullBand = 0;
  if (config.snrDb3kHz !== undefined) {
    const pNoise3k = 0.5 * Math.pow(10, -config.snrDb3kHz / 10);
    noiseSigmaFullBand = Math.sqrt(pNoise3k * (sampleRate / 2 / 3000));
  }

  const n = work.length;
  if (noiseSigmaFullBand > 0 || ssbChain.length > 0) {
    let qrnRemaining = 0;
    const qrnProbPerSample = config.qrn ? config.qrn.ratePerSec / sampleRate : 0;
    const qrnSamples = config.qrn ? Math.round((config.qrn.durationMs * sampleRate) / 1000) : 0;
    const qrnMult = config.qrn?.impulseRmsMultiplier ?? 1;

    for (let i = 0; i < n; i++) {
      let s = work[i];
      if (noiseSigmaFullBand > 0) {
        if (qrnProbPerSample > 0 && qrnRemaining <= 0 && rng.next() < qrnProbPerSample) {
          qrnRemaining = qrnSamples;
        }
        const mult = qrnRemaining > 0 ? qrnMult : 1;
        if (qrnRemaining > 0) qrnRemaining--;
        s += rng.gaussian() * noiseSigmaFullBand * mult;
      }
      for (let f = 0; f < ssbChain.length; f++) {
        s = ssbChain[f].process(s);
      }
      work[i] = s;
    }
  }

  // 7. Optional Mid-Transmission Late Join Slicing
  if (config.lateJoinFraction && config.lateJoinFraction > 0 && config.lateJoinFraction < 0.9) {
    const cut = Math.floor(work.length * config.lateJoinFraction);
    work = work.slice(cut);
  }

  return work;
}

/**
 * Computes RGB Peak Signal-to-Noise Ratio (dB) between two identically-sized RGBA ImageBuffers.
 */
export function computeImagePsnr(ref: ImageBuffer, test: ImageBuffer): number {
  if (ref.width !== test.width || ref.height !== test.height) {
    throw new Error(`Dimension mismatch: ${ref.width}x${ref.height} vs ${test.width}x${test.height}`);
  }
  const pixels = ref.width * ref.height;
  let sumSq = 0;
  for (let i = 0; i < pixels * 4; i += 4) {
    const dr = ref.data[i] - test.data[i];
    const dg = ref.data[i + 1] - test.data[i + 1];
    const db = ref.data[i + 2] - test.data[i + 2];
    sumSq += dr * dr + dg * dg + db * db;
  }
  const mse = sumSq / (pixels * 3);
  if (mse <= 1e-9) return 99.0;
  return 10 * Math.log10((255 * 255) / mse);
}

/**
 * Computes mean Structural Similarity Index (SSIM) over `8x8` non-overlapping luminance windows.
 */
export function computeImageSsim(ref: ImageBuffer, test: ImageBuffer): number {
  if (ref.width !== test.width || ref.height !== test.height) {
    throw new Error(`Dimension mismatch: ${ref.width}x${ref.height} vs ${test.width}x${test.height}`);
  }
  const w = ref.width;
  const h = test.height;
  const c1 = (0.01 * 255) ** 2;
  const c2 = (0.03 * 255) ** 2;

  let ssimSum = 0;
  let blockCount = 0;

  for (let by = 0; by + 8 <= h; by += 8) {
    for (let bx = 0; bx + 8 <= w; bx += 8) {
      let sumX = 0;
      let sumY = 0;
      for (let dy = 0; dy < 8; dy++) {
        for (let dx = 0; dx < 8; dx++) {
          const idx = ((by + dy) * w + (bx + dx)) * 4;
          sumX += rgbToBt601Luminance(ref.data[idx], ref.data[idx + 1], ref.data[idx + 2]);
          sumY += rgbToBt601Luminance(test.data[idx], test.data[idx + 1], test.data[idx + 2]);
        }
      }
      const muX = sumX / 64;
      const muY = sumY / 64;
      let varX = 0;
      let varY = 0;
      let covXY = 0;
      for (let dy = 0; dy < 8; dy++) {
        for (let dx = 0; dx < 8; dx++) {
          const idx = ((by + dy) * w + (bx + dx)) * 4;
          const lx = rgbToBt601Luminance(ref.data[idx], ref.data[idx + 1], ref.data[idx + 2]) - muX;
          const ly = rgbToBt601Luminance(test.data[idx], test.data[idx + 1], test.data[idx + 2]) - muY;
          varX += lx * lx;
          varY += ly * ly;
          covXY += lx * ly;
        }
      }
      varX /= 63;
      varY /= 63;
      covXY /= 63;
      const num = (2 * muX * muY + c1) * (2 * covXY + c2);
      const den = (muX * muX + muY * muY + c1) * (varX + varY + c2);
      ssimSum += num / den;
      blockCount++;
    }
  }
  return blockCount > 0 ? ssimSum / blockCount : 0;
}
