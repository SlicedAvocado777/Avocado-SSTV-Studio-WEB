/**
 * Pure TypeScript Radix-2 FFT + Spectrum Analyzer for 800 Hz - 2600 Hz SSTV
 * spectrum and scrolling waterfall visualization (works for live mic, 1x file
 * playback, and internal software loopback without extra Web Audio routing).
 */

export interface SpectrumFrame {
  /** Normalized power spectrum bins in [0, 1] across [minFreqHz, maxFreqHz]. */
  readonly bins: Float32Array;
  readonly minFreqHz: number;
  readonly maxFreqHz: number;
  readonly peakFreqHz: number;
  readonly rmsDb: number;
  readonly peakDb: number;
  readonly clipping: boolean;
}

export class SstvSpectrumAnalyzer {
  readonly fftSize: number;
  readonly sampleRate: number;
  readonly minFreqHz: number;
  readonly maxFreqHz: number;
  readonly binCount: number;

  private readonly ring: Float32Array;
  private ringPos = 0;
  private readonly window: Float32Array;
  private readonly real: Float32Array;
  private readonly imag: Float32Array;
  private readonly startBin: number;
  private readonly endBin: number;
  private readonly bitRev: Uint32Array;
  private readonly cosTable: Float32Array;
  private readonly sinTable: Float32Array;

  constructor(
    sampleRate: number,
    options?: { fftSize?: number; minFreqHz?: number; maxFreqHz?: number },
  ) {
    this.sampleRate = sampleRate;
    this.fftSize = options?.fftSize ?? 2048;
    if ((this.fftSize & (this.fftSize - 1)) !== 0) {
      throw new Error('fftSize must be a power of 2');
    }
    this.minFreqHz = options?.minFreqHz ?? 800;
    this.maxFreqHz = options?.maxFreqHz ?? 2600;

    this.ring = new Float32Array(this.fftSize);
    this.window = new Float32Array(this.fftSize);
    this.real = new Float32Array(this.fftSize);
    this.imag = new Float32Array(this.fftSize);

    // Hann window
    for (let i = 0; i < this.fftSize; i++) {
      this.window[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (this.fftSize - 1)));
    }

    // Precompute bit-reversal & twiddle factors
    const n = this.fftSize;
    const bits = Math.round(Math.log2(n));
    this.bitRev = new Uint32Array(n);
    for (let i = 0; i < n; i++) {
      let rev = 0;
      let x = i;
      for (let b = 0; b < bits; b++) {
        rev = (rev << 1) | (x & 1);
        x >>= 1;
      }
      this.bitRev[i] = rev;
    }

    this.cosTable = new Float32Array(n / 2);
    this.sinTable = new Float32Array(n / 2);
    for (let i = 0; i < n / 2; i++) {
      const angle = (-2 * Math.PI * i) / n;
      this.cosTable[i] = Math.cos(angle);
      this.sinTable[i] = Math.sin(angle);
    }

    const hzPerBin = sampleRate / this.fftSize;
    this.startBin = Math.max(1, Math.floor(this.minFreqHz / hzPerBin));
    this.endBin = Math.min(this.fftSize / 2 - 1, Math.ceil(this.maxFreqHz / hzPerBin));
    this.binCount = Math.max(1, this.endBin - this.startBin + 1);
  }

  reset(): void {
    this.ring.fill(0);
    this.ringPos = 0;
  }

  /**
   * Pushes new mono PCM samples into the rolling window and computes an updated
   * SpectrumFrame across [minFreqHz, maxFreqHz] plus VU meter metrics.
   */
  pushSamples(samples: Float32Array): SpectrumFrame {
    const n = this.fftSize;
    let sumSq = 0;
    let peak = 0;

    for (let i = 0; i < samples.length; i++) {
      const s = samples[i];
      const abs = s < 0 ? -s : s;
      if (abs > peak) peak = abs;
      sumSq += s * s;

      this.ring[this.ringPos] = s;
      if (++this.ringPos >= n) this.ringPos = 0;
    }

    const rms = samples.length > 0 ? Math.sqrt(sumSq / samples.length) : 0;
    const rmsDb = rms > 1e-6 ? 20 * Math.log10(rms) : -100;
    const peakDb = peak > 1e-6 ? 20 * Math.log10(peak) : -100;
    const clipping = peak >= 0.985;

    // Copy windowed ring buffer into bit-reversed FFT input
    const bitRev = this.bitRev;
    let idx = this.ringPos;
    for (let i = 0; i < n; i++) {
      const rev = bitRev[i];
      this.real[rev] = this.ring[idx] * this.window[i];
      this.imag[rev] = 0;
      if (++idx >= n) idx = 0;
    }

    // Iterative Radix-2 Cooley-Tukey FFT
    const real = this.real;
    const imag = this.imag;
    const cosT = this.cosTable;
    const sinT = this.sinTable;

    for (let size = 2; size <= n; size <<= 1) {
      const half = size >> 1;
      const tableStep = n / size;
      for (let i = 0; i < n; i += size) {
        for (let j = 0, k = 0; j < half; j++, k += tableStep) {
          const idx1 = i + j;
          const idx2 = idx1 + half;
          const tRe = real[idx2] * cosT[k] - imag[idx2] * sinT[k];
          const tIm = real[idx2] * sinT[k] + imag[idx2] * cosT[k];
          real[idx2] = real[idx1] - tRe;
          imag[idx2] = imag[idx1] - tIm;
          real[idx1] += tRe;
          imag[idx1] += tIm;
        }
      }
    }

    // Extract dB-normalized bins in [minFreqHz, maxFreqHz] (-90 dB -> 0, -10 dB -> 1)
    const bins = new Float32Array(this.binCount);
    const normScale = 2 / (n * 0.5); // compensate FFT length & Hann coherent gain (0.5)
    let bestBin = this.startBin;
    let bestMagSq = -1;

    for (let b = this.startBin; b <= this.endBin; b++) {
      const re = real[b] * normScale;
      const im = imag[b] * normScale;
      const magSq = re * re + im * im;
      if (magSq > bestMagSq) {
        bestMagSq = magSq;
        bestBin = b;
      }
      const db = magSq > 1e-12 ? 10 * Math.log10(magSq) : -120;
      const norm = (db + 90) / 80;
      bins[b - this.startBin] = norm < 0 ? 0 : norm > 1 ? 1 : norm;
    }

    // Parabolic frequency interpolation around peak bin for sub-bin accuracy
    let refinedBin = bestBin;
    if (bestBin > this.startBin && bestBin < this.endBin) {
      const mL = Math.hypot(real[bestBin - 1], imag[bestBin - 1]);
      const mC = Math.hypot(real[bestBin], imag[bestBin]);
      const mR = Math.hypot(real[bestBin + 1], imag[bestBin + 1]);
      const denom = 2 * (mL - 2 * mC + mR);
      if (Math.abs(denom) > 1e-9) {
        const delta = (mL - mR) / denom;
        if (delta > -1 && delta < 1) {
          refinedBin = bestBin + delta;
        }
      }
    }

    const peakFreqHz = (refinedBin * this.sampleRate) / n;

    return {
      bins,
      minFreqHz: this.minFreqHz,
      maxFreqHz: this.maxFreqHz,
      peakFreqHz,
      rmsDb,
      peakDb,
      clipping,
    };
  }
}
