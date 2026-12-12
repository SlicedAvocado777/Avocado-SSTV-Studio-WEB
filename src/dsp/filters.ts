/**
 * Pure TypeScript DSP filter & FM demodulation primitives.
 * Architecture inspired by xdsopl/robot36:
 * - Zero-th order modified Bessel function I_0 for Kaiser windowing
 * - Dynamic sample-rate linear-phase FIR low-pass design
 * - Real bandpass (1000 - 2500 Hz) + 1900 Hz I/Q quadrature mixer + polyphase
 *   decimating Kaiser FIR low-pass + exact complex conjugate atan2 FM discriminator
 * - Zero-phase bidirectional EMA low-pass filter for noise-suppressed scanline sampling
 */

const TWO_PI = 2 * Math.PI;

export function sinc(x: number): number {
  if (x === 0) return 1;
  const px = Math.PI * x;
  return Math.sin(px) / px;
}

/** Zero-th order modified Bessel function of the first kind I_0(x). */
export function besselI0(x: number): number {
  let sum = 1;
  let term = 1;
  const halfX = x * 0.5;
  for (let k = 1; k < 32; k++) {
    term *= halfX / k;
    const sq = term * term;
    sum += sq;
    if (sq < 1e-16 * sum) break;
  }
  return sum;
}

export function kaiserWindow(alpha: number, n: number, length: number): number {
  if (length <= 1) return 1;
  const r = (2 * n) / (length - 1) - 1;
  const arg = Math.PI * alpha * Math.sqrt(Math.max(0, 1 - r * r));
  return besselI0(arg) / besselI0(Math.PI * alpha);
}

/**
 * Designs a normalized symmetric Kaiser-windowed FIR low-pass filter.
 */
export function designKaiserLowPass(
  cutoffHz: number,
  sampleRate: number,
  length: number,
  alpha = 2.0,
): Float32Array {
  const len = length | 1; // ensure odd for exact integer group delay
  const taps = new Float32Array(len);
  const f = (2 * cutoffHz) / sampleRate;
  const half = (len - 1) / 2;
  let sum = 0;

  for (let i = 0; i < len; i++) {
    const x = i - half;
    const h = kaiserWindow(alpha, i, len) * f * sinc(f * x);
    taps[i] = h;
    sum += h;
  }

  if (sum !== 0) {
    for (let i = 0; i < len; i++) {
      taps[i] /= sum;
    }
  }
  return taps;
}

/**
 * 2nd-order Biquad section (Direct Form II Transposed) used for lightweight
 * input bandpass conditioning (1000 Hz - 2500 Hz) prior to I/Q mixing.
 */
export class BiquadFilter {
  private b0: number;
  private b1: number;
  private b2: number;
  private a1: number;
  private a2: number;
  private z1 = 0;
  private z2 = 0;

  constructor(b0: number, b1: number, b2: number, a1: number, a2: number) {
    this.b0 = b0;
    this.b1 = b1;
    this.b2 = b2;
    this.a1 = a1;
    this.a2 = a2;
  }

  static highPass(cutoffHz: number, sampleRate: number, q = Math.SQRT1_2): BiquadFilter {
    const w0 = (TWO_PI * cutoffHz) / sampleRate;
    const cosW0 = Math.cos(w0);
    const alpha = Math.sin(w0) / (2 * q);
    const a0 = 1 + alpha;
    return new BiquadFilter(
      (1 + cosW0) / (2 * a0),
      -(1 + cosW0) / a0,
      (1 + cosW0) / (2 * a0),
      (-2 * cosW0) / a0,
      (1 - alpha) / a0,
    );
  }

  static lowPass(cutoffHz: number, sampleRate: number, q = Math.SQRT1_2): BiquadFilter {
    const w0 = (TWO_PI * cutoffHz) / sampleRate;
    const cosW0 = Math.cos(w0);
    const alpha = Math.sin(w0) / (2 * q);
    const a0 = 1 + alpha;
    return new BiquadFilter(
      (1 - cosW0) / (2 * a0),
      (1 - cosW0) / a0,
      (1 - cosW0) / (2 * a0),
      (-2 * cosW0) / a0,
      (1 - alpha) / a0,
    );
  }

  process(x: number): number {
    const y = this.b0 * x + this.z1;
    this.z1 = this.b1 * x - this.a1 * y + this.z2;
    this.z2 = this.b2 * x - this.a2 * y;
    return y;
  }

  reset(): void {
    this.z1 = 0;
    this.z2 = 0;
  }
}

/**
 * Exponential Moving Average (1st-order IIR) matching xdsopl/robot36.
 * Applied forward + backward on a scanline buffer yields a zero-phase LPF.
 */
export class ExponentialMovingAverage {
  private alpha = 1;
  private prev = 0;

  setCutoff(freq: number, rate: number, order = 2): void {
    const ratio = Math.min(0.499, Math.max(1e-6, freq / rate));
    const x = Math.cos(TWO_PI * ratio);
    const a1 = x - 1 + Math.sqrt(Math.max(0, x * (x - 4) + 3));
    this.alpha = Math.pow(Math.min(1, Math.max(1e-6, a1)), 1 / order);
  }

  reset(initial = 0): void {
    this.prev = initial;
  }

  step(input: number): number {
    this.prev = this.prev * (1 - this.alpha) + this.alpha * input;
    return this.prev;
  }
}

/**
 * Complex I/Q FM Demodulator with:
 * 1. Real 1000 Hz - 2500 Hz Butterworth bandpass pre-filter
 * 2. 1900 Hz Quadrature Mixer (NCO with periodic renormalization)
 * 3. Kaiser-windowed symmetric FIR baseband low-pass with polyphase decimation
 *    to ~11-12 kHz (zero aliasing, exact group delay compensation, 8x speedup)
 * 4. Complex conjugate phase-difference FM discriminator:
 *    dPhi = atan2(Q[n]*I[n-1] - I[n]*Q[n-1], I[n]*I[n-1] + Q[n]*Q[n-1])
 *    freq = 1900 + dPhi * internalSampleRate / (2 * PI)
 */
export interface FmDemodulatorOptions {
  readonly enableDecimation?: boolean;
  readonly centerFreqHz?: number;
  readonly highPassHz?: number;
  readonly lowPassHz?: number;
  readonly firCutoffHz?: number;
  readonly firDurationMs?: number;
}

export class FmDemodulator {
  readonly inputSampleRate: number;
  readonly decimation: number;
  readonly outputSampleRate: number;
  readonly centerFreqHz: number;
  readonly firLength: number;
  readonly groupDelayOutSamples: number;

  private readonly hpFilter: BiquadFilter;
  private readonly lpFilter: BiquadFilter;
  private readonly taps: Float32Array;
  private readonly halfLen: number;
  private readonly ringI: Float32Array;
  private readonly ringQ: Float32Array;
  private ringPos = 0;
  private decCounter = 0;

  // Quadrature NCO state for exp(-j * 2 * pi * 1900 / inputSampleRate)
  private oscRe = 1;
  private oscIm = 0;
  private readonly stepRe: number;
  private readonly stepIm: number;
  private oscCount = 0;

  // Previous filtered complex sample for conjugate phase difference + envelope click suppression
  private prevI = 1;
  private prevQ = 0;
  private envAvg = 0;
  private prevFreq = 1750;
  private readonly freqScale: number;

  constructor(inputSampleRate: number, options?: FmDemodulatorOptions) {
    this.inputSampleRate = inputSampleRate;
    const enableDec = options?.enableDecimation ?? true;
    this.centerFreqHz = options?.centerFreqHz ?? 1750;
    this.prevFreq = this.centerFreqHz;
    // Target internal sample rate ~11-12 kHz (e.g. 44100/4=11025, 48000/4=12000)
    this.decimation = enableDec ? Math.max(1, Math.floor(inputSampleRate / 11025)) : 1;
    this.outputSampleRate = inputSampleRate / this.decimation;

    // Stage 1: Bandpass conditioning (defaults 950 - 2550 Hz for SSTV; customizable for WEFAX)
    const highPassHz = options?.highPassHz ?? 950;
    const lowPassHz = options?.lowPassHz ?? 2550;
    this.hpFilter = BiquadFilter.highPass(highPassHz, inputSampleRate);
    this.lpFilter = BiquadFilter.lowPass(lowPassHz, inputSampleRate);

    // Stage 2: Kaiser-windowed FIR baseband LPF (defaults 2.0 ms / 830 Hz around centerFreqHz)
    const firDurationSec = (options?.firDurationMs ?? 2.0) / 1000;
    const firCutoffHz = options?.firCutoffHz ?? 830;
    this.firLength = Math.max(9, Math.round(firDurationSec * inputSampleRate) | 1);
    this.halfLen = (this.firLength - 1) >> 1;
    this.taps = designKaiserLowPass(firCutoffHz, inputSampleRate, this.firLength, 2.1);
    this.ringI = new Float32Array(this.firLength);
    this.ringQ = new Float32Array(this.firLength);
    this.groupDelayOutSamples = this.halfLen / this.decimation;

    // Quadrature local oscillator at -centerFreqHz
    const omega = (-TWO_PI * this.centerFreqHz) / inputSampleRate;
    this.stepRe = Math.cos(omega);
    this.stepIm = Math.sin(omega);

    this.freqScale = this.outputSampleRate / TWO_PI;
  }

  reset(): void {
    this.hpFilter.reset();
    this.lpFilter.reset();
    this.ringI.fill(0);
    this.ringQ.fill(0);
    this.ringPos = 0;
    this.decCounter = 0;
    this.oscRe = 1;
    this.oscIm = 0;
    this.oscCount = 0;
    this.prevI = 1;
    this.prevQ = 0;
    this.envAvg = 0;
    this.prevFreq = this.centerFreqHz;
  }

  /**
   * Demodulates a chunk of mono PCM samples into instantaneous frequency (Hz)
   * at `outputSampleRate`. Returns a newly sized Float32Array of frequencies.
   */
  process(pcm: Float32Array): Float32Array {
    const n = pcm.length;
    const maxOut = Math.ceil((n + this.decCounter) / this.decimation) + 1;
    const out = new Float32Array(maxOut);
    let outIdx = 0;

    const taps = this.taps;
    const len = this.firLength;
    const half = this.halfLen;
    const ringI = this.ringI;
    const ringQ = this.ringQ;
    const stepRe = this.stepRe;
    const stepIm = this.stepIm;
    const dec = this.decimation;
    const center = this.centerFreqHz;
    const freqScale = this.freqScale;

    let pos = this.ringPos;
    let decCnt = this.decCounter;
    let oRe = this.oscRe;
    let oIm = this.oscIm;
    let oCnt = this.oscCount;
    let pI = this.prevI;
    let pQ = this.prevQ;
    let env = this.envAvg;
    let lastFreq = this.prevFreq;

    for (let i = 0; i < n; i++) {
      // 1. Real bandpass pre-filter (1000 - 2500 Hz)
      const bp = this.lpFilter.process(this.hpFilter.process(pcm[i]));

      // 2. Mix down by 1900 Hz to complex baseband (I, Q)
      const nextRe = oRe * stepRe - oIm * stepIm;
      const nextIm = oRe * stepIm + oIm * stepRe;
      oRe = nextRe;
      oIm = nextIm;
      if (++oCnt >= 1024) {
        const invMag = 1 / Math.hypot(oRe, oIm);
        oRe *= invMag;
        oIm *= invMag;
        oCnt = 0;
      }

      ringI[pos] = bp * oRe;
      ringQ[pos] = bp * oIm;

      // 3. Polyphase decimation: evaluate symmetric FIR only every `dec` samples
      if (++decCnt >= dec) {
        decCnt = 0;

        // Symmetric FIR convolution around newest sample at `pos`
        let centerIdx = pos - half;
        if (centerIdx < 0) centerIdx += len;
        const centerTap = taps[half];
        let accI = centerTap * ringI[centerIdx];
        let accQ = centerTap * ringQ[centerIdx];

        let idxA = pos;
        let idxB = pos + 1;
        if (idxB >= len) idxB = 0;

        for (let k = 0; k < half; k++) {
          const tap = taps[k];
          accI += tap * (ringI[idxA] + ringI[idxB]);
          accQ += tap * (ringQ[idxA] + ringQ[idxB]);
          if (--idxA < 0) idxA = len - 1;
          if (++idxB >= len) idxB = 0;
        }

        // 4. Exact conjugate phase difference: atan2(Q[n]*I[n-1] - I[n]*Q[n-1], I[n]*I[n-1] + Q[n]*Q[n-1])
        const cross = accQ * pI - accI * pQ;
        const dot = accI * pI + accQ * pQ;
        const dPhi = dot === 0 && cross === 0 ? 0 : Math.atan2(cross, dot);
        pI = accI;
        pQ = accQ;

        let rawFreq = center + dPhi * freqScale;
        if (rawFreq < 600) rawFreq = 600;
        else if (rawFreq > 3000) rawFreq = 3000;

        // Envelope-gated FM threshold click suppression:
        // Completely transparent (conf = 1) when envelope >= 35% of local average,
        // while muting violent phase-wrap spikes at instantaneous destructive-noise nulls.
        const mag = Math.hypot(accI, accQ);
        env = mag > env ? env * 0.9 + mag * 0.1 : env * 0.998 + mag * 0.002;
        let freq = rawFreq;
        if (env > 1e-9) {
          const ratio = mag / (env * 0.35);
          if (ratio < 1) {
            const conf = ratio * ratio;
            freq = lastFreq + conf * (rawFreq - lastFreq);
          }
        }
        lastFreq = freq;
        out[outIdx++] = freq;
      }

      if (++pos >= len) pos = 0;
    }

    this.ringPos = pos;
    this.decCounter = decCnt;
    this.oscRe = oRe;
    this.oscIm = oIm;
    this.oscCount = oCnt;
    this.prevI = pI;
    this.prevQ = pQ;
    this.envAvg = env;
    this.prevFreq = lastFreq;

    return outIdx === out.length ? out : out.subarray(0, outIdx);
  }
}
