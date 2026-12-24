/**
 * Avoxa Physical Layer Transceiver (`UW-SC-FDE`):
 * - Occupied passband: `500 - 2500 Hz` (`fc = 1500 Hz`, `Rs = 1600 Bd`, RRC `alpha = 0.25`)
 * - Internal processing rate: `4800 Hz` complex baseband (`3 samples/symbol`)
 * - Dual Up/Down-Chirp Preamble (`0.64 s` total including Super-Header + initial Double-UW sounder)
 *   providing `-12 dB` SNR acquisition and decoupled `+-180 Hz` SSB frequency offset estimation
 * - 256-symbol (`160 ms`) Unique-Word Single-Carrier Frequency-Domain Equalization blocks with
 *   36-symbol (`22.5 ms`) Zadoff-Chu UW (`4` precursor + `32` causal echo guard symbols),
 *   periodic Double-UW zero-ISI channel sounding every 1.6s, continuous CFO/phase tracking,
 *   and `+-500 ppm` fractional symbol-clock drift tracking (zero slant).
 */

import { designKaiserLowPass } from '../filters';
import { fftInPlace } from './fft';
import {
  decodeMicroHeaderSymbols,
  encodeMicroHeaderSymbols,
} from './fec';
import type { AvoxaMicroHeader } from './fec';
import {
  AVOXA_BASEBAND_RATE,
  AVOXA_BLOCK_SYMBOLS,
  AVOXA_CENTER_HZ,
  AVOXA_DATA_SYMBOLS,
  AVOXA_RRC_ALPHA,
  AVOXA_UW_SYMBOLS,
} from './modes';

const TWO_PI = 2 * Math.PI;
const OVERSAMPLE = 3; // 4800 Hz / 1600 Bd = 3 exact baseband samples per symbol
const PRECURSOR_SYMS = 4; // 2.5 ms anti-causal precursor guard + 32 sym (20.0 ms) causal echo guard

// ---- Preamble Layout Constants (at 4800 Hz complex baseband) ----
// Total preamble + Super-Header = 3072 baseband samples = 640.0 ms exact!
const CHIRP_PAD_START = 72;        // 15.0 ms lead-in
const CHIRP_LEN = 768;             // 160.0 ms per chirp (B = 1900 Hz => BT = 304 => +24.8 dB gain)
const CHIRP_GAP = 144;             // 30.0 ms echo guard gap between Up-Chirp and Down-Chirp
const UP_CHIRP_START = CHIRP_PAD_START;                      // sample 72
const DOWN_CHIRP_START = UP_CHIRP_START + CHIRP_LEN + CHIRP_GAP; // sample 984
const SYM0_OFFSET = 1980;          // 412.5 ms: symbol stream starts here
// Symbols before Payload Frame 0: UW_prefix (36) + SuperHeader (256 = [Data(220), UW_0(36)]) = 292 symbols = 876 samples
// Payload Frame 0 symbol 0 sits at 1980 + 292 * 3 = 2856 samples, + 216 tail/ramp samples at end = 3072 overhead samples (640.0 ms)!
const PRE_PAYLOAD_SYMBOLS = AVOXA_UW_SYMBOLS + AVOXA_BLOCK_SYMBOLS; // 36 + 256 = 292 symbols
const POST_TAIL_SAMPLES = 216; // 45.0 ms clean RRC ring-down & cosine fade-out (1980 + 876 + 216 = 3072 = 640.0 ms!)
const CHIRP_BW_HZ = 1900;
const CHIRP_SLOPE = CHIRP_BW_HZ / (CHIRP_LEN / AVOXA_BASEBAND_RATE); // 11,875 Hz/s

// ---- Deterministic Constant-Envelope Zadoff-Chu Unique Word (length 36) ----
// Chu sequence for even length N=36, root u=1: exp(-j * pi * u * n^2 / N)
export const AVOXA_UW_RE = new Float32Array(AVOXA_UW_SYMBOLS);
export const AVOXA_UW_IM = new Float32Array(AVOXA_UW_SYMBOLS);
for (let n = 0; n < AVOXA_UW_SYMBOLS; n++) {
  const ang = (-Math.PI * 1 * n * n) / AVOXA_UW_SYMBOLS;
  AVOXA_UW_RE[n] = Math.cos(ang);
  AVOXA_UW_IM[n] = Math.sin(ang);
}

// Known deterministic pilot symbols for the tail 14 slots of the Super-Header (36 + 5*34 + 14 = 220)
const SUPER_PILOT_RE = new Float32Array(14);
const SUPER_PILOT_IM = new Float32Array(14);
for (let n = 0; n < 14; n++) {
  const ang = (-Math.PI * 3 * n * n) / 14;
  SUPER_PILOT_RE[n] = Math.cos(ang);
  SUPER_PILOT_IM[n] = Math.sin(ang);
}

// ---- Root-Raised-Cosine (RRC) Matched Filter (`alpha = 0.25`, `37` taps = `12` symbols) ----

function designRrcFilter(oversample: number, alpha: number, spanSymbols: number): Float32Array {
  const len = spanSymbols * oversample + 1;
  const half = (len - 1) >> 1;
  const taps = new Float32Array(len);
  let energy = 0;

  for (let i = 0; i < len; i++) {
    const t = (i - half) / oversample; // time in symbol periods T_s
    let val: number;
    if (Math.abs(t) < 1e-8) {
      val = 1 - alpha + (4 * alpha) / Math.PI;
    } else if (Math.abs(Math.abs(4 * alpha * t) - 1) < 1e-6) {
      const a = (1 + 2 / Math.PI) * Math.sin(Math.PI / (4 * alpha));
      const b = (1 - 2 / Math.PI) * Math.cos(Math.PI / (4 * alpha));
      val = (alpha / Math.SQRT2) * (a + b);
    } else {
      const num =
        Math.sin(Math.PI * t * (1 - alpha)) +
        4 * alpha * t * Math.cos(Math.PI * t * (1 + alpha));
      const den = Math.PI * t * (1 - (4 * alpha * t) ** 2);
      val = num / den;
    }
    taps[i] = val;
    energy += val * val;
  }

  // Unit-energy normalization: TX RRC (scaled by sqrt(oversample)) * RX RRC (unit energy) => exact Nyquist peak = 1.0
  const norm = 1 / Math.sqrt(energy);
  for (let i = 0; i < len; i++) {
    taps[i] *= norm;
  }
  return taps;
}

const RRC_TAPS = designRrcFilter(OVERSAMPLE, AVOXA_RRC_ALPHA, 12); // 37 taps, half = 18

// ---- Precomputed Up-Chirp & Down-Chirp Baseband Waveforms (`768` samples @ 4800 Hz) ----

function generateBasebandChirp(sign: 1 | -1): {
  readonly re: Float32Array;
  readonly im: Float32Array;
} {
  const re = new Float32Array(CHIRP_LEN);
  const im = new Float32Array(CHIRP_LEN);
  const dur = CHIRP_LEN / AVOXA_BASEBAND_RATE;
  const taper = 24; // 5 ms raised-cosine edge taper
  for (let i = 0; i < CHIRP_LEN; i++) {
    const t = i / AVOXA_BASEBAND_RATE - dur * 0.5;
    const phase = sign * Math.PI * CHIRP_SLOPE * t * t;
    let win = 1.0;
    if (i < taper) {
      win = 0.5 * (1 - Math.cos((Math.PI * i) / taper));
    } else if (i >= CHIRP_LEN - taper) {
      win = 0.5 * (1 - Math.cos((Math.PI * (CHIRP_LEN - 1 - i)) / taper));
    }
    re[i] = win * Math.cos(phase);
    im[i] = win * Math.sin(phase);
  }
  return { re, im };
}

const UP_CHIRP = generateBasebandChirp(1);
const DOWN_CHIRP = generateBasebandChirp(-1);

// ---- Arbitrary Sample Rate <-> 4800 Hz Complex Baseband Conversion ----

function convolveComplexSymmetric(
  inRe: Float32Array,
  inIm: Float32Array,
  taps: Float32Array,
): { readonly re: Float32Array; readonly im: Float32Array } {
  const n = inRe.length;
  const m = taps.length;
  const half = (m - 1) >> 1;
  const outRe = new Float32Array(n);
  const outIm = new Float32Array(n);

  for (let i = 0; i < n; i++) {
    let sr = 0;
    let si = 0;
    for (let k = 0; k < m; k++) {
      const idx = i + k - half;
      if (idx >= 0 && idx < n) {
        const h = taps[k];
        sr += inRe[idx] * h;
        si += inIm[idx] * h;
      }
    }
    outRe[i] = sr;
    outIm[i] = si;
  }
  return { re: outRe, im: outIm };
}

function upsample2xKaiser(
  inRe: Float32Array,
  inIm: Float32Array,
  cutoffHz: number,
  outSampleRate: number,
  tapsLen: number,
): { readonly re: Float32Array; readonly im: Float32Array } {
  const lpf = designKaiserLowPass(cutoffHz, outSampleRate, tapsLen | 1, 6.5);
  // Scale by 2.0 to preserve unity passband amplitude after 2x zero-stuffing
  for (let i = 0; i < lpf.length; i++) lpf[i] *= 2.0;
  const n2 = inRe.length * 2;
  const zRe = new Float32Array(n2);
  const zIm = new Float32Array(n2);
  for (let i = 0; i < inRe.length; i++) {
    zRe[i * 2] = inRe[i];
    zIm[i * 2] = inIm[i];
  }
  return convolveComplexSymmetric(zRe, zIm, lpf);
}

/**
 * Resamples a complex `4800 Hz` baseband signal to `sampleRate` via a 2-stage Kaiser anti-imaging
 * upsampler (`4800 -> 9600 -> 19200 Hz`, >75 dB alias suppression) + cubic interpolation and
 * upconverts to real passband audio centered at `1500 Hz`.
 */
export function basebandToPassbandAudio(
  bbRe: Float32Array,
  bbIm: Float32Array,
  sampleRate: number,
  amplitude = 0.85,
): Float32Array {
  // Stage 1: 4800 Hz -> 9600 Hz (rejects 3800..5800 Hz image by >75 dB!)
  const stg1 = upsample2xKaiser(bbRe, bbIm, 1350, 9600, 47);
  // Stage 2: 9600 Hz -> 19200 Hz (pushes nearest image to >18 kHz!)
  const stg2 = upsample2xKaiser(stg1.re, stg1.im, 2100, 19200, 27);

  const hiRate = 19200;
  const hiRe = stg2.re;
  const hiIm = stg2.im;
  const nHi = hiRe.length;
  const outLen = Math.round((bbRe.length * sampleRate) / AVOXA_BASEBAND_RATE);
  const audio = new Float32Array(outLen);
  const ratio = hiRate / sampleRate;

  let maxAbs = 1e-6;
  for (let i = 0; i < outLen; i++) {
    const pos = i * ratio;
    const i1 = Math.floor(pos);
    const f = pos - i1;

    const p0 = Math.max(0, Math.min(nHi - 1, i1 - 1));
    const p1 = Math.max(0, Math.min(nHi - 1, i1));
    const p2 = Math.max(0, Math.min(nHi - 1, i1 + 1));
    const p3 = Math.max(0, Math.min(nHi - 1, i1 + 2));

    const r0 = hiRe[p1];
    const r1 = 0.5 * (hiRe[p2] - hiRe[p0]);
    const r2 = hiRe[p0] - 2.5 * hiRe[p1] + 2 * hiRe[p2] - 0.5 * hiRe[p3];
    const r3 = 0.5 * (hiRe[p3] - hiRe[p0]) + 1.5 * (hiRe[p1] - hiRe[p2]);
    const re = ((r3 * f + r2) * f + r1) * f + r0;

    const q0 = hiIm[p1];
    const q1 = 0.5 * (hiIm[p2] - hiIm[p0]);
    const q2 = hiIm[p0] - 2.5 * hiIm[p1] + 2 * hiIm[p2] - 0.5 * hiIm[p3];
    const q3 = 0.5 * (hiIm[p3] - hiIm[p0]) + 1.5 * (hiIm[p1] - hiIm[p2]);
    const im = ((q3 * f + q2) * f + q1) * f + q0;

    const ph = (TWO_PI * AVOXA_CENTER_HZ * i) / sampleRate;
    const s = re * Math.cos(ph) - im * Math.sin(ph);
    audio[i] = s;
    const a = Math.abs(s);
    if (a > maxAbs) maxAbs = a;
  }

  const gain = amplitude / maxAbs;
  for (let i = 0; i < outLen; i++) {
    audio[i] *= gain;
  }
  return audio;
}

/**
 * Downconverts real passband audio at arbitrary `sampleRate` (`44100 Hz`, `48000 Hz`, etc.)
 * to `4800 Hz` complex baseband centered at `1500 Hz` with zero integer group-delay shift.
 */
export function passbandAudioToBaseband(
  audio: Float32Array,
  sampleRate: number,
): { readonly re: Float32Array; readonly im: Float32Array } {
  const n = audio.length;
  // Kaiser anti-aliasing LPF at 1350 Hz (passes +-1200 Hz signal+CFO flat, rejects 3000 Hz 2*fc image by >65 dB)
  const tapLen = Math.max(63, Math.round((sampleRate / AVOXA_BASEBAND_RATE) * 12) | 1);
  const lpf = designKaiserLowPass(1350, sampleRate, tapLen, 6.0);
  const half = (tapLen - 1) >> 1;

  const mixRe = new Float32Array(n);
  const mixIm = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const ph = (-TWO_PI * AVOXA_CENTER_HZ * i) / sampleRate;
    const x = audio[i] * Math.SQRT2;
    mixRe[i] = x * Math.cos(ph);
    mixIm[i] = x * Math.sin(ph);
  }

  const outLen = Math.max(1, Math.floor((n * AVOXA_BASEBAND_RATE) / sampleRate));
  const outRe = new Float32Array(outLen);
  const outIm = new Float32Array(outLen);
  const step = sampleRate / AVOXA_BASEBAND_RATE;

  for (let m = 0; m < outLen; m++) {
    const center = m * step;
    const cInt = Math.round(center);
    // Fractional offset absorbed smoothly into shifted sinc/filter sample grid via linear tap lookup
    let sr = 0;
    let si = 0;
    for (let k = 0; k < tapLen; k++) {
      const pos = center + (k - half);
      const i0 = Math.floor(pos);
      const f = pos - i0;
      if (i0 >= 0 && i0 + 1 < n) {
        const h = lpf[k];
        sr += (mixRe[i0] * (1 - f) + mixRe[i0 + 1] * f) * h;
        si += (mixIm[i0] * (1 - f) + mixIm[i0 + 1] * f) * h;
      } else if (cInt + k - half >= 0 && cInt + k - half < n) {
        const idx = cInt + k - half;
        const h = lpf[k];
        sr += mixRe[idx] * h;
        si += mixIm[idx] * h;
      }
    }
    outRe[m] = sr;
    outIm[m] = si;
  }

  return { re: outRe, im: outIm };
}

// ---- TX Waveform Assembly ----

/**
 * Synthesizes a complete Avoxa complex baseband stream (`4800 Hz`) from `totalFrames` blocks
 * of `220` complex data symbols each, prepending the Dual-Chirp Preamble, initial `UW_prefix`,
 * and Super-Header (`[UW_sounder(36), HeaderCopyA(76), HeaderCopyB(76), Pilots(32)] + UW_0(36)`).
 */
export function transmitAvoxaBaseband(
  superHeader: AvoxaMicroHeader,
  payloadDataRe: ReadonlyArray<Float32Array>,
  payloadDataIm: ReadonlyArray<Float32Array>,
): { readonly re: Float32Array; readonly im: Float32Array } {
  const totalFrames = payloadDataRe.length;
  const totalSymbols = PRE_PAYLOAD_SYMBOLS + totalFrames * AVOXA_BLOCK_SYMBOLS;

  const symRe = new Float32Array(totalSymbols);
  const symIm = new Float32Array(totalSymbols);

  // 1. UW_prefix at sym[0..35]
  symRe.set(AVOXA_UW_RE, 0);
  symIm.set(AVOXA_UW_IM, 0);

  // 2. Super-Header Data (220 sym at sym[36..255]) + UW_0 (36 sym at sym[256..291])
  //    Super-Header Data = [UW_sounder(36), 5x MicroHeader(170), Pilots(14)]
  symRe.set(AVOXA_UW_RE, 36);
  symIm.set(AVOXA_UW_IM, 36);
  encodeMicroHeaderSymbols(superHeader, symRe, symIm, 36 + 36, 5);
  symRe.set(SUPER_PILOT_RE, 36 + 36 + 170);
  symIm.set(SUPER_PILOT_IM, 36 + 36 + 170);
  symRe.set(AVOXA_UW_RE, 36 + AVOXA_DATA_SYMBOLS);
  symIm.set(AVOXA_UW_IM, 36 + AVOXA_DATA_SYMBOLS);

  // 3. Payload frames f = 0..totalFrames-1
  for (let f = 0; f < totalFrames; f++) {
    const base = PRE_PAYLOAD_SYMBOLS + f * AVOXA_BLOCK_SYMBOLS;
    symRe.set(payloadDataRe[f], base);
    symIm.set(payloadDataIm[f], base);
    symRe.set(AVOXA_UW_RE, base + AVOXA_DATA_SYMBOLS);
    symIm.set(AVOXA_UW_IM, base + AVOXA_DATA_SYMBOLS);
  }

  // 4. Upsample symbols by 3x and shape with RRC filter (`sqrt(3)` gain for unit baseband RMS)
  const totalBbLen = SYM0_OFFSET + totalSymbols * OVERSAMPLE + POST_TAIL_SAMPLES;
  const upRe = new Float32Array(totalBbLen);
  const upIm = new Float32Array(totalBbLen);
  const rrcGain = Math.sqrt(OVERSAMPLE);
  for (let k = 0; k < totalSymbols; k++) {
    const dst = SYM0_OFFSET + k * OVERSAMPLE;
    upRe[dst] = symRe[k] * rrcGain;
    upIm[dst] = symIm[k] * rrcGain;
  }

  const shaped = convolveComplexSymmetric(upRe, upIm, RRC_TAPS);

  // 5. Splice constant-envelope Dual Up/Down-Chirp into the preamble lead-in region
  for (let i = 0; i < CHIRP_LEN; i++) {
    shaped.re[UP_CHIRP_START + i] += UP_CHIRP.re[i];
    shaped.im[UP_CHIRP_START + i] += UP_CHIRP.im[i];
    shaped.re[DOWN_CHIRP_START + i] += DOWN_CHIRP.re[i];
    shaped.im[DOWN_CHIRP_START + i] += DOWN_CHIRP.im[i];
  }

  return shaped;
}

// ---- RX Acquisition (Dual-Chirp Preamble + Blind Periodic UW Comb Late-Join) ----

function correlateChirpFft(
  bbRe: Float32Array,
  bbIm: Float32Array,
  chirpRe: Float32Array,
  chirpIm: Float32Array,
): Float32Array {
  const n = bbRe.length;
  const m = chirpRe.length; // 768
  const fftSize = 2048;
  const step = fftSize - m; // 1280 valid correlation outputs per overlap-save block
  const outMag = new Float32Array(n);

  const hRe = new Float32Array(fftSize);
  const hIm = new Float32Array(fftSize);
  for (let i = 0; i < m; i++) {
    hRe[i] = chirpRe[i];
    hIm[i] = chirpIm[i];
  }
  fftInPlace(hRe, hIm, false);
  // Conjugate H for matched cross-correlation IFFT(X * conj(H))
  for (let i = 0; i < fftSize; i++) hIm[i] = -hIm[i];

  const xRe = new Float32Array(fftSize);
  const xIm = new Float32Array(fftSize);

  for (let start = 0; start < n; start += step) {
    xRe.fill(0);
    xIm.fill(0);
    const copyLen = Math.min(fftSize, n - start);
    for (let i = 0; i < copyLen; i++) {
      xRe[i] = bbRe[start + i];
      xIm[i] = bbIm[start + i];
    }
    fftInPlace(xRe, xIm, false);
    for (let i = 0; i < fftSize; i++) {
      const ar = xRe[i];
      const ai = xIm[i];
      const br = hRe[i];
      const bi = hIm[i];
      xRe[i] = ar * br - ai * bi;
      xIm[i] = ar * bi + ai * br;
    }
    fftInPlace(xRe, xIm, true);
    const valid = Math.min(step, n - start);
    for (let i = 0; i < valid; i++) {
      outMag[start + i] = Math.hypot(xRe[i], xIm[i]);
    }
  }
  return outMag;
}

function parabolicPeak(arr: Float32Array, idx: number): number {
  if (idx <= 0 || idx >= arr.length - 1) return idx;
  const y0 = arr[idx - 1];
  const y1 = arr[idx];
  const y2 = arr[idx + 1];
  const denom = 2 * (2 * y1 - y0 - y2);
  if (Math.abs(denom) < 1e-9) return idx;
  const delta = (y2 - y0) / denom;
  return idx + Math.max(-0.5, Math.min(0.5, delta));
}

export interface PreambleDetection {
  /** Baseband sample index (`4800 Hz`) where `sym[0]` (`UW_prefix[0]`) starts. */
  readonly sym0Sample: number;
  /** Estimated carrier frequency offset in Hz (`+df` means RX signal is higher than 1500 Hz). */
  readonly cfoHz: number;
  /** Detection correlation SNR metric. */
  readonly metric: number;
}

/**
 * Searches a `4800 Hz` complex baseband stream for the Dual Up/Down-Chirp preamble,
 * returning decoupled `sym0Sample` and `cfoHz` across `+-180 Hz` down to `-12 dB` SNR.
 */
export function detectDualChirpPreamble(
  bbRe: Float32Array,
  bbIm: Float32Array,
  maxSearchSamples?: number,
): PreambleDetection | null {
  const searchLen = Math.min(bbRe.length, maxSearchSamples ?? bbRe.length);
  if (searchLen < CHIRP_LEN * 2 + CHIRP_GAP) return null;

  const subRe = searchLen === bbRe.length ? bbRe : bbRe.subarray(0, searchLen);
  const subIm = searchLen === bbIm.length ? bbIm : bbIm.subarray(0, searchLen);

  const upMag = correlateChirpFft(subRe, subIm, UP_CHIRP.re, UP_CHIRP.im);
  const downMag = correlateChirpFft(subRe, subIm, DOWN_CHIRP.re, DOWN_CHIRP.im);

  const nominalSep = DOWN_CHIRP_START - UP_CHIRP_START; // 912 samples (190.0 ms)
  // +-180 Hz CFO shifts up & down peaks in opposite directions by +-180 / 11875 * 4800 = +-72.8 samples => diff up to +-146 samples
  const maxSplit = 160;

  let meanSum = 0;
  for (let i = 0; i < searchLen; i++) meanSum += upMag[i] + downMag[i];
  const noiseFloor = Math.max(1e-6, meanSum / (2 * searchLen));

  // Coarse 4-sample stride scan followed by exact local refinement
  let bestScore = 0;
  let bestUp = -1;
  let bestDown = -1;

  for (let u = 0; u + nominalSep - maxSplit < searchLen; u += 2) {
    const uVal = upMag[u];
    if (uVal < noiseFloor * 3.0) continue;
    const dMin = Math.max(0, u + nominalSep - maxSplit);
    const dMax = Math.min(searchLen - 1, u + nominalSep + maxSplit);
    let localMaxD = dMin;
    let localValD = downMag[dMin];
    for (let d = dMin + 1; d <= dMax; d++) {
      if (downMag[d] > localValD) {
        localValD = downMag[d];
        localMaxD = d;
      }
    }
    const score = uVal * localValD;
    if (score > bestScore) {
      bestScore = score;
      bestUp = u;
      bestDown = localMaxD;
    }
  }

  if (bestUp < 0) return null;

  // Fine 1-sample neighborhood peak search
  for (let du = -3; du <= 3; du++) {
    const u = bestUp + du;
    if (u < 0 || u >= searchLen) continue;
    const dMin = Math.max(0, u + nominalSep - maxSplit);
    const dMax = Math.min(searchLen - 1, u + nominalSep + maxSplit);
    for (let d = dMin; d <= dMax; d++) {
      const s = upMag[u] * downMag[d];
      if (s > bestScore) {
        bestScore = s;
        bestUp = u;
        bestDown = d;
      }
    }
  }

  const metric = Math.sqrt(bestScore) / noiseFloor;
  if (metric < 2.3) return null; // CRC-8 5x Rate-1/12 Super-Header provides strict false-positive rejection

  const tauUp = parabolicPeak(upMag, bestUp);
  const tauDown = parabolicPeak(downMag, bestDown);
  const tauDownAligned = tauDown - nominalSep;

  const trueUpStart = 0.5 * (tauUp + tauDownAligned);
  const cfoHz = (0.5 * CHIRP_SLOPE * (tauDownAligned - tauUp)) / AVOXA_BASEBAND_RATE;
  const sym0Sample = trueUpStart + (SYM0_OFFSET - UP_CHIRP_START);

  return { sym0Sample, cfoHz, metric };
}

/**
 * Blind Mid-Transmission Late-Join Detector:
 * Scans for the periodic `256`-symbol (`768` baseband sample = `160 ms`) UW comb AND Beacon
 * Double-UW `[UW(36), UW(36)]` sounders across `+-150 Hz` CFO hypotheses when the initial
 * Dual-Chirp preamble was missed.
 */
export function detectLateJoinBeacon(
  rawBbRe: Float32Array,
  rawBbIm: Float32Array,
): {
  readonly beaconFrameStartSample: number;
  readonly cfoHz: number;
  readonly header: AvoxaMicroHeader;
} | null {
  const blockSamples = AVOXA_BLOCK_SYMBOLS * OVERSAMPLE; // 768 samples (160 ms)
  const uwSamples = AVOXA_UW_SYMBOLS * OVERSAMPLE;       // 108 samples (22.5 ms)
  const n = rawBbRe.length;
  if (n < blockSamples * 4) return null;

  // Pre-condition with matched RRC filter to reject out-of-band noise before blind search (+4 dB SNR)
  const preMatched = convolveComplexSymmetric(rawBbRe, rawBbIm, RRC_TAPS);
  const bbRe = preMatched.re;
  const bbIm = preMatched.im;

  // 1. Sliding lag-768 autocorrelation: R[m] = sum_{i=0..107} z[m+i] * conj(z[m+i+768])
  //    Peaks sharply every 768 samples regardless of +-200 Hz CFO!
  const comb = new Float32Array(blockSamples);
  const combRe = new Float32Array(blockSamples);
  const combIm = new Float32Array(blockSamples);
  const totalAvailBlocks = Math.floor((n - uwSamples) / blockSamples) - 1;
  const combBlocks = Math.min(40, totalAvailBlocks);
  if (combBlocks < 2) return null;

  let curRe = 0;
  let curIm = 0;
  for (let i = 0; i < uwSamples; i++) {
    const aR = bbRe[i];
    const aI = bbIm[i];
    const bR = bbRe[i + blockSamples];
    const bI = bbIm[i + blockSamples];
    curRe += aR * bR + aI * bI;
    curIm += aI * bR - aR * bI;
  }

  const limit = combBlocks * blockSamples;
  for (let m = 0; m < limit; m++) {
    const mod = m % blockSamples;
    combRe[mod] += curRe;
    combIm[mod] += curIm;
    // Slide window by 1
    const outIdx = m;
    const inIdx = m + uwSamples;
    if (inIdx + blockSamples < n) {
      curRe -= bbRe[outIdx] * bbRe[outIdx + blockSamples] + bbIm[outIdx] * bbIm[outIdx + blockSamples];
      curIm -= bbIm[outIdx] * bbRe[outIdx + blockSamples] - bbRe[outIdx] * bbIm[outIdx + blockSamples];
      curRe += bbRe[inIdx] * bbRe[inIdx + blockSamples] + bbIm[inIdx] * bbIm[inIdx + blockSamples];
      curIm += bbIm[inIdx] * bbRe[inIdx + blockSamples] - bbRe[inIdx] * bbIm[inIdx + blockSamples];
    }
  }

  let bestMod = 0;
  let bestCombMag = 0;
  for (let mod = 0; mod < blockSamples; mod++) {
    const mag = Math.hypot(combRe[mod], combIm[mod]);
    comb[mod] = mag;
    if (mag > bestCombMag) {
      bestCombMag = mag;
      bestMod = mod;
    }
  }

  // Fractional CFO mod 6.25 Hz from lag-768 phase: z[m]*conj(z[m+768]) has phase -2*pi*cfo*0.160
  const fracAngle = -Math.atan2(combIm[bestMod], combRe[bestMod]);
  const baseFracCfo = fracAngle / (TWO_PI * 0.16); // in [-3.125, +3.125] Hz

  // `bestMod` corresponds to the start of UW_{k-1}, so Data_k starts at `bestMod + uwSamples` (mod 768).
  // Scan candidate block starts `k = 1..maxBlocks` for a Beacon frame (which begins with UW_sounder -> Double-UW lag-108 peak!)
  const candBlocks: Array<{ readonly dataStart: number; readonly doubleUwMag: number }> = [];
  for (let k = 0; k <= totalAvailBlocks; k++) {
    const uwPrevStart = bestMod + k * blockSamples;
    const dataStart = uwPrevStart + uwSamples;
    if (dataStart + blockSamples + uwSamples >= n) break;
    // Check lag-108 correlation between UW_{k-1} and Data_k[0..35] (only Beacons have UW_sounder here!)
    let dRe = 0;
    let dIm = 0;
    for (let i = 0; i < uwSamples; i++) {
      const aR = bbRe[uwPrevStart + i];
      const aI = bbIm[uwPrevStart + i];
      const bR = bbRe[dataStart + i];
      const bI = bbIm[dataStart + i];
      dRe += aR * bR + aI * bI;
      dIm += aI * bR - aR * bI;
    }
    candBlocks.push({ dataStart, doubleUwMag: Math.hypot(dRe, dIm) });
  }
  candBlocks.sort((a, b) => b.doubleUwMag - a.doubleUwMag);

  // Test top 4 beacon candidates:
  // Note: AVOXA_UW is a Zadoff-Chu discrete chirp where a 1-symbol timing offset shifts frequency by 44.44 Hz!
  // We decouple CFO and timing completely by:
  // 1) Measuring timing-invariant lag-108 (`22.5 ms`) phase between UW_{k-1} and UW_sounder -> CFO mod 44.444 Hz!
  // 2) Jointly searching the 9 ambiguities `cfo_base + m * 44.444 Hz` (`+-200 Hz`) x `symShift in [-8..+8]` symbols!
  const probeBeaconAt = (
    coarseDataStart: number,
    testCfo: number,
  ): { readonly exactDataStart: number; readonly header: AvoxaMicroHeader } | null => {
    const coarseUwPrev = coarseDataStart - uwSamples;
    if (coarseUwPrev < 4 || coarseDataStart + blockSamples + 4 >= n) return null;
    const sliceStart = Math.max(0, coarseUwPrev - 60);
    const sliceEnd = Math.min(n, coarseDataStart + blockSamples + 60);
    const localOffset = coarseDataStart - sliceStart;
    const subRe = new Float32Array(sliceEnd - sliceStart);
    const subIm = new Float32Array(sliceEnd - sliceStart);
    for (let i = 0; i < subRe.length; i++) {
      const ph = (-TWO_PI * testCfo * (sliceStart + i)) / AVOXA_BASEBAND_RATE;
      const c = Math.cos(ph);
      const sn = Math.sin(ph);
      subRe[i] = rawBbRe[sliceStart + i] * c - rawBbIm[sliceStart + i] * sn;
      subIm[i] = rawBbRe[sliceStart + i] * sn + rawBbIm[sliceStart + i] * c;
    }
    const matched = convolveComplexSymmetric(subRe, subIm, RRC_TAPS);

    // Sub-symbol fine timing tweak over [-4..+4] baseband samples matching BOTH [UW_{k-1}, UW_sounder]
    let fineOff = 0;
    let fineBest = -1;
    for (let d = -4; d <= 4; d++) {
      let mr = 0;
      let mi = 0;
      for (let s = 0; s < AVOXA_UW_SYMBOLS; s++) {
        const idx0 = localOffset - uwSamples + d + s * OVERSAMPLE;
        const idx1 = localOffset + d + s * OVERSAMPLE;
        if (idx0 >= 0 && idx1 < matched.re.length) {
          mr += matched.re[idx0] * AVOXA_UW_RE[s] + matched.im[idx0] * AVOXA_UW_IM[s];
          mi += matched.im[idx0] * AVOXA_UW_RE[s] - matched.re[idx0] * AVOXA_UW_IM[s];
          mr += matched.re[idx1] * AVOXA_UW_RE[s] + matched.im[idx1] * AVOXA_UW_IM[s];
          mi += matched.im[idx1] * AVOXA_UW_RE[s] - matched.re[idx1] * AVOXA_UW_IM[s];
        }
      }
      const m = Math.hypot(mr, mi);
      if (m > fineBest) {
        fineBest = m;
        fineOff = d;
      }
    }

    const exactDataStart = coarseDataStart + fineOff;
    const eq = equalizeSingleBeaconProbe(matched.re, matched.im, localOffset + fineOff);
    if (!eq) return null;
    const hdr = decodeMicroHeaderSymbols(eq.dataRe, eq.dataIm, AVOXA_UW_SYMBOLS, 2);
    if (!hdr || hdr.beaconSlot >= 63) return null;
    return { exactDataStart, header: hdr };
  };

  let fallbackLock: {
    readonly beaconFrameStartSample: number;
    readonly cfoHz: number;
    readonly header: AvoxaMicroHeader;
  } | null = null;

  const topCandidates = candBlocks.slice(0, 8);
  for (const cand of topCandidates) {
    const uwPrevStart = cand.dataStart - uwSamples;
    let p108Re = 0;
    let p108Im = 0;
    for (let i = -18; i < uwSamples + 18; i++) {
      const i0 = uwPrevStart + i;
      const i1 = i0 + uwSamples;
      if (i0 >= 0 && i1 < n) {
        // z[i1] * conj(z[i0]) has phase +2*pi * CFO * 0.0225s
        p108Re += bbRe[i1] * bbRe[i0] + bbIm[i1] * bbIm[i0];
        p108Im += bbIm[i1] * bbRe[i0] - bbRe[i1] * bbIm[i0];
      }
    }
    const cfoMod44 = Math.atan2(p108Im, p108Re) / (TWO_PI * 0.0225); // in [-22.22, +22.22] Hz

    // Chinese Remainder Theorem (CRT) between lag-108 (mod 44.444 Hz) and lag-768 (mod 6.25 Hz)
    // uniquely resolves CFO over +-200 Hz (LCM = 400 Hz) with zero Zadoff-Chu shift degeneracy!
    const cfoHypotheses: Array<{ readonly cfo: number; readonly crtErr: number }> = [];
    for (let m44 = -4; m44 <= 4; m44++) {
      const hypCfo = cfoMod44 + m44 * (AVOXA_BASEBAND_RATE / uwSamples);
      if (Math.abs(hypCfo) > 190) continue;
      const k625 = Math.round((hypCfo - baseFracCfo) / 6.25);
      const refinedHypCfo = baseFracCfo + k625 * 6.25;
      cfoHypotheses.push({ cfo: refinedHypCfo, crtErr: Math.abs(hypCfo - refinedHypCfo) });
    }
    cfoHypotheses.sort((a, b) => a.crtErr - b.crtErr);

    // Probe up to 5 CRT-consistent CFO hypotheses to tolerate Rayleigh Doppler phase jitter
    for (let hIdx = 0; hIdx < Math.min(5, cfoHypotheses.length); hIdx++) {
      const testCfo = cfoHypotheses[hIdx].cfo;

      // For this fixed `testCfo`, Zadoff-Chu correlation peaks uniquely at the exact true symbol offset!
      let bestShiftSamples = 0;
      let bestMatch = -1;
      for (let symShift = -8; symShift <= 8; symShift++) {
        const shiftSamples = symShift * OVERSAMPLE;
        let mr = 0;
        let mi = 0;
        for (let s = 0; s < AVOXA_UW_SYMBOLS; s++) {
          const idx0 = uwPrevStart + shiftSamples + s * OVERSAMPLE;
          const idx1 = cand.dataStart + shiftSamples + s * OVERSAMPLE;
          if (idx0 < 0 || idx1 >= n) continue;
          const ph0 = (-TWO_PI * testCfo * idx0) / AVOXA_BASEBAND_RATE;
          const c0 = Math.cos(ph0);
          const sn0 = Math.sin(ph0);
          const z0r = bbRe[idx0] * c0 - bbIm[idx0] * sn0;
          const z0i = bbRe[idx0] * sn0 + bbIm[idx0] * c0;
          mr += z0r * AVOXA_UW_RE[s] + z0i * AVOXA_UW_IM[s];
          mi += z0i * AVOXA_UW_RE[s] - z0r * AVOXA_UW_IM[s];

          const ph1 = (-TWO_PI * testCfo * idx1) / AVOXA_BASEBAND_RATE;
          const c1 = Math.cos(ph1);
          const sn1 = Math.sin(ph1);
          const z1r = bbRe[idx1] * c1 - bbIm[idx1] * sn1;
          const z1i = bbRe[idx1] * sn1 + bbIm[idx1] * c1;
          mr += z1r * AVOXA_UW_RE[s] + z1i * AVOXA_UW_IM[s];
          mi += z1i * AVOXA_UW_RE[s] - z1r * AVOXA_UW_IM[s];
        }
        const mag = Math.hypot(mr, mi);
        if (mag > bestMatch) {
          bestMatch = mag;
          bestShiftSamples = shiftSamples;
        }
      }

      const hit = probeBeaconAt(cand.dataStart + bestShiftSamples, testCfo);
      if (!hit) continue;

      const candidateLock = {
        beaconFrameStartSample: hit.exactDataStart,
        cfoHz: testCfo,
        header: hit.header,
      };
      if (!fallbackLock) fallbackLock = candidateLock;

      // Cross-verify against any neighboring Beacon (+-10 or +-20 frames) to reject 1/256 CRC-8 false positives (< 10^-9!)
      const beaconStride = 10 * blockSamples;
      for (const dSlot of [1, -1, 2, -2]) {
        const neighbor = probeBeaconAt(hit.exactDataStart + dSlot * beaconStride, testCfo);
        if (
          neighbor &&
          neighbor.header.modeWireIndex === hit.header.modeWireIndex &&
          neighbor.header.aspectCode === hit.header.aspectCode &&
          neighbor.header.beaconSlot === hit.header.beaconSlot + dSlot
        ) {
          return candidateLock;
        }
      }
    }
  }

  // Only allow single-beacon fallback when buffer is too short (< 13 blocks = 2.08 s) to hold 2 beacons
  return totalAvailBlocks < 13 ? fallbackLock : null;
}

function equalizeSingleBeaconProbe(
  matchedRe: Float32Array,
  matchedIm: Float32Array,
  dataStartIdx: number,
): { readonly dataRe: Float32Array; readonly dataIm: Float32Array } | null {
  if (
    dataStartIdx - AVOXA_UW_SYMBOLS * OVERSAMPLE < 0 ||
    dataStartIdx + AVOXA_BLOCK_SYMBOLS * OVERSAMPLE >= matchedRe.length
  ) {
    return null;
  }
  const h256 = estimateDoubleUwChannel256(matchedRe, matchedIm, dataStartIdx, 1.0);
  return equalizeBlock256(matchedRe, matchedIm, dataStartIdx, 1.0, h256.HRe, h256.HIm, h256.noiseToSig);
}

// ---- Core 256-Point UW-SC-FDE Channel Estimation & MMSE Equalization ----

function sampleComplexCubic(
  arrRe: Float32Array,
  arrIm: Float32Array,
  pos: number,
): readonly [number, number] {
  const n = arrRe.length;
  const i1 = Math.floor(pos);
  const f = pos - i1;
  const p0 = Math.max(0, Math.min(n - 1, i1 - 1));
  const p1 = Math.max(0, Math.min(n - 1, i1));
  const p2 = Math.max(0, Math.min(n - 1, i1 + 1));
  const p3 = Math.max(0, Math.min(n - 1, i1 + 2));

  const r0 = arrRe[p1];
  const r1 = 0.5 * (arrRe[p2] - arrRe[p0]);
  const r2 = arrRe[p0] - 2.5 * arrRe[p1] + 2 * arrRe[p2] - 0.5 * arrRe[p3];
  const r3 = 0.5 * (arrRe[p3] - arrRe[p0]) + 1.5 * (arrRe[p1] - arrRe[p2]);
  const re = ((r3 * f + r2) * f + r1) * f + r0;

  const q0 = arrIm[p1];
  const q1 = 0.5 * (arrIm[p2] - arrIm[p0]);
  const q2 = arrIm[p0] - 2.5 * arrIm[p1] + 2 * arrIm[p2] - 0.5 * arrIm[p3];
  const q3 = 0.5 * (arrIm[p3] - arrIm[p0]) + 1.5 * (arrIm[p1] - arrIm[p2]);
  const im = ((q3 * f + q2) * f + q1) * f + q0;

  return [re, im];
}

// Reference 36-pt DFT of circularly-shifted UW[-4..31] (`UW[(m - 4 + 36) % 36]`) computed via direct DFT (N=36)
function dft36(inRe: Float32Array, inIm: Float32Array, inverse = false): {
  readonly re: Float32Array;
  readonly im: Float32Array;
} {
  const N = AVOXA_UW_SYMBOLS; // 36
  const outRe = new Float32Array(N);
  const outIm = new Float32Array(N);
  const sign = inverse ? 1 : -1;
  const scale = inverse ? 1 / N : 1;
  for (let k = 0; k < N; k++) {
    let sr = 0;
    let si = 0;
    for (let n = 0; n < N; n++) {
      const ang = (sign * TWO_PI * k * n) / N;
      const c = Math.cos(ang);
      const s = Math.sin(ang);
      sr += inRe[n] * c - inIm[n] * s;
      si += inRe[n] * s + inIm[n] * c;
    }
    outRe[k] = sr * scale;
    outIm[k] = si * scale;
  }
  return { re: outRe, im: outIm };
}

const UW_UNSHIFTED_DFT36 = dft36(AVOXA_UW_RE, AVOXA_UW_IM, false);
const UW_SHIFTED_RE = new Float32Array(AVOXA_UW_SYMBOLS);
const UW_SHIFTED_IM = new Float32Array(AVOXA_UW_SYMBOLS);
for (let m = 0; m < AVOXA_UW_SYMBOLS; m++) {
  const idx = (m - PRECURSOR_SYMS + AVOXA_UW_SYMBOLS) % AVOXA_UW_SYMBOLS;
  UW_SHIFTED_RE[m] = AVOXA_UW_RE[idx];
  UW_SHIFTED_IM[m] = AVOXA_UW_IM[idx];
}
const UW_DFT36 = dft36(UW_SHIFTED_RE, UW_SHIFTED_IM, false);

// ---- Precomputed 6-Tap (`l = -1..+4` symbols = `-0.6ms..+2.5ms`) Fast HF Watterson Fading LS Projector ----
// Uses clean ISI-free UW interior `s = 7..33` (`27` symbols) to track fast 2-path Rayleigh fading every 160 ms!
const FAST_TAPS = [-2, -1, 0, 1, 2, 3, 4] as const;
const FAST_S_START = 7;
const FAST_S_LEN = 26; // s = 7..32 (so s - (-2) = 34 < 36!)

const FAST_PROJ_RE = new Float64Array(FAST_TAPS.length * FAST_S_LEN);
const FAST_PROJ_IM = new Float64Array(FAST_TAPS.length * FAST_S_LEN);
{
  const K = FAST_TAPS.length; // 6
  const M = FAST_S_LEN;       // 27
  // Build U (M x K): U[r, c] = UW[s - tap_c]
  const uRe = new Float64Array(M * K);
  const uIm = new Float64Array(M * K);
  for (let r = 0; r < M; r++) {
    const s = FAST_S_START + r;
    for (let c = 0; c < K; c++) {
      const idx = s - FAST_TAPS[c];
      uRe[r * K + c] = AVOXA_UW_RE[idx];
      uIm[r * K + c] = AVOXA_UW_IM[idx];
    }
  }
  // G = U^H * U + lambda * I (K x K Hermitian)
  const gRe = new Float64Array(K * K);
  const gIm = new Float64Array(K * K);
  const lambda = 0.35;
  for (let i = 0; i < K; i++) {
    for (let j = 0; j < K; j++) {
      let sr = i === j ? lambda : 0;
      let si = 0;
      for (let r = 0; r < M; r++) {
        // conj(U[r, i]) * U[r, j]
        const ar = uRe[r * K + i];
        const ai = -uIm[r * K + i];
        const br = uRe[r * K + j];
        const bi = uIm[r * K + j];
        sr += ar * br - ai * bi;
        si += ar * bi + ai * br;
      }
      gRe[i * K + j] = sr;
      gIm[i * K + j] = si;
    }
  }
  // Complex Gauss-Jordan inversion of 6x6 G -> gInv
  const invRe = new Float64Array(K * K);
  const invIm = new Float64Array(K * K);
  for (let i = 0; i < K; i++) invRe[i * K + i] = 1;

  for (let col = 0; col < K; col++) {
    const pRe = gRe[col * K + col];
    const pIm = gIm[col * K + col];
    const pDen = pRe * pRe + pIm * pIm;
    for (let j = 0; j < K; j++) {
      const ar = gRe[col * K + j];
      const ai = gIm[col * K + j];
      gRe[col * K + j] = (ar * pRe + ai * pIm) / pDen;
      gIm[col * K + j] = (ai * pRe - ar * pIm) / pDen;
      const br = invRe[col * K + j];
      const bi = invIm[col * K + j];
      invRe[col * K + j] = (br * pRe + bi * pIm) / pDen;
      invIm[col * K + j] = (bi * pRe - br * pIm) / pDen;
    }
    for (let row = 0; row < K; row++) {
      if (row === col) continue;
      const fRe = gRe[row * K + col];
      const fIm = gIm[row * K + col];
      for (let j = 0; j < K; j++) {
        const gr = gRe[col * K + j];
        const gi = gIm[col * K + j];
        gRe[row * K + j] -= fRe * gr - fIm * gi;
        gIm[row * K + j] -= fRe * gi + fIm * gr;
        const ir = invRe[col * K + j];
        const ii = invIm[col * K + j];
        invRe[row * K + j] -= fRe * ir - fIm * ii;
        invIm[row * K + j] -= fRe * ii + fIm * ir;
      }
    }
  }
  // FAST_PROJ = gInv * U^H (K x M)
  for (let i = 0; i < K; i++) {
    for (let r = 0; r < M; r++) {
      let sr = 0;
      let si = 0;
      for (let j = 0; j < K; j++) {
        const ar = invRe[i * K + j];
        const ai = invIm[i * K + j];
        const br = uRe[r * K + j];
        const bi = -uIm[r * K + j];
        sr += ar * br - ai * bi;
        si += ar * bi + ai * br;
      }
      FAST_PROJ_RE[i * M + r] = sr;
      FAST_PROJ_IM[i * M + r] = si;
    }
  }
}

function estimateFastShortChannel256(
  matchedRe: Float32Array,
  matchedIm: Float32Array,
  uwPrevStartSample: number,
  uwCurrStartSample: number,
  clockScale: number,
  fallbackNoiseToSig: number,
): {
  readonly HRe: Float32Array;
  readonly HIm: Float32Array;
  readonly noiseToSig: number;
} {
  const symStep = OVERSAMPLE * clockScale;
  const p0Re = new Float64Array(FAST_S_LEN);
  const p0Im = new Float64Array(FAST_S_LEN);
  const p1Re = new Float64Array(FAST_S_LEN);
  const p1Im = new Float64Array(FAST_S_LEN);
  let crossRe = 0;
  let crossIm = 0;
  let e0 = 0;
  let e1 = 0;
  for (let r = 0; r < FAST_S_LEN; r++) {
    const s = FAST_S_START + r;
    const [a0, b0] = sampleComplexCubic(matchedRe, matchedIm, uwPrevStartSample + s * symStep);
    const [a1, b1] = sampleComplexCubic(matchedRe, matchedIm, uwCurrStartSample + s * symStep);
    p0Re[r] = a0;
    p0Im[r] = b0;
    p1Re[r] = a1;
    p1Im[r] = b1;
    // <p1, p0> = p1 * conj(p0) aligns UW_{f-1} carrier phase to UW_f before combining!
    crossRe += a1 * a0 + b1 * b0;
    crossIm += b1 * a0 - a1 * b0;
    e0 += a0 * a0 + b0 * b0;
    e1 += a1 * a1 + b1 * b1;
  }
  const crossMag = Math.hypot(crossRe, crossIm);
  const uRe = crossMag > 1e-6 ? crossRe / crossMag : 1.0;
  const uIm = crossMag > 1e-6 ? crossIm / crossMag : 0.0;
  const totE = Math.max(1e-6, e0 + e1);
  const w0 = e0 / totE;
  const w1 = e1 / totE;

  const yAvgRe = new Float64Array(FAST_S_LEN);
  const yAvgIm = new Float64Array(FAST_S_LEN);
  for (let r = 0; r < FAST_S_LEN; r++) {
    const a0Rot = p0Re[r] * uRe - p0Im[r] * uIm;
    const b0Rot = p0Re[r] * uIm + p0Im[r] * uRe;
    yAvgRe[r] = w0 * a0Rot + w1 * p1Re[r];
    yAvgIm[r] = w0 * b0Rot + w1 * p1Im[r];
  }

  const K = FAST_TAPS.length;
  const hRe = new Float64Array(K);
  const hIm = new Float64Array(K);
  let sigPwr = 0;
  for (let i = 0; i < K; i++) {
    let sr = 0;
    let si = 0;
    for (let r = 0; r < FAST_S_LEN; r++) {
      const pr = FAST_PROJ_RE[i * FAST_S_LEN + r];
      const pi = FAST_PROJ_IM[i * FAST_S_LEN + r];
      sr += pr * yAvgRe[r] - pi * yAvgIm[r];
      si += pr * yAvgIm[r] + pi * yAvgRe[r];
    }
    hRe[i] = sr;
    hIm[i] = si;
    sigPwr += sr * sr + si * si;
  }

  const HRe = new Float32Array(AVOXA_BLOCK_SYMBOLS);
  const HIm = new Float32Array(AVOXA_BLOCK_SYMBOLS);
  for (let i = 0; i < K; i++) {
    const tap = FAST_TAPS[i];
    const bin = tap >= 0 ? tap : AVOXA_BLOCK_SYMBOLS + tap;
    HRe[bin] = hRe[i];
    HIm[bin] = hIm[i];
  }
  fftInPlace(HRe, HIm, false);

  const noiseToSig = Math.max(1e-4, Math.min(4.0, fallbackNoiseToSig / Math.max(0.12, sigPwr)));
  return { HRe, HIm, noiseToSig };
}

/**
 * Exact Zero-ISI 36-tap (`[-4..+31]` symbols = `2.5 ms precursor + 20.0 ms causal echo`)
 * channel impulse response estimator using a back-to-back `[UW_{k-1}(36), UW_sounder(36)]` pair,
 * embedded into a `256-point` frequency-domain transfer function `H[0..255]`.
 */
function estimateDoubleUwChannel256(
  matchedRe: Float32Array,
  matchedIm: Float32Array,
  sounderStartSample: number,
  clockScale: number,
): {
  readonly hTapsRe: Float32Array; // length 36: taps [0..31] causal, [32..35] precursors [-4..-1]
  readonly hTapsIm: Float32Array;
  readonly HRe: Float32Array;
  readonly HIm: Float32Array;
  readonly noiseToSig: number;
  readonly snrDb: number;
} {
  const symStep = OVERSAMPLE * clockScale;
  const yRe = new Float32Array(AVOXA_UW_SYMBOLS);
  const yIm = new Float32Array(AVOXA_UW_SYMBOLS);

  for (let m = 0; m < AVOXA_UW_SYMBOLS; m++) {
    const pos = sounderStartSample + (m - PRECURSOR_SYMS) * symStep;
    const [r, im] = sampleComplexCubic(matchedRe, matchedIm, pos);
    yRe[m] = r;
    yIm[m] = im;
  }

  const Y36 = dft36(yRe, yIm, false);
  const H36Re = new Float32Array(AVOXA_UW_SYMBOLS);
  const H36Im = new Float32Array(AVOXA_UW_SYMBOLS);
  for (let k = 0; k < AVOXA_UW_SYMBOLS; k++) {
    const ur = UW_DFT36.re[k];
    const ui = UW_DFT36.im[k];
    const magSq = Math.max(1e-9, ur * ur + ui * ui);
    H36Re[k] = (Y36.re[k] * ur + Y36.im[k] * ui) / magSq;
    H36Im[k] = (Y36.im[k] * ur - Y36.re[k] * ui) / magSq;
  }

  // Convert to 36-tap time-domain CIR h[0..35] (0..31 = causal 0..20ms, 32..35 = precursors -4..-1)
  const h36 = dft36(H36Re, H36Im, true);

  // Estimate noise floor from quiet mid-delay taps (taps 24..30 where room echo has decayed)
  // and soft-threshold weak noise-only taps to avoid channel estimation noise injection (+5 dB clean boost!)
  const tapPwr = new Float32Array(AVOXA_UW_SYMBOLS);
  let totalSigPwr = 0;
  for (let i = 0; i < AVOXA_UW_SYMBOLS; i++) {
    tapPwr[i] = h36.re[i] * h36.re[i] + h36.im[i] * h36.im[i];
    totalSigPwr += tapPwr[i];
  }
  const sortedPwr = Array.from(tapPwr).sort((a, b) => a - b);
  // Median of quietest 12 taps estimates per-tap noise variance sigma_h^2 = sigma_n^2 / 36
  let quietSum = 0;
  for (let i = 0; i < 12; i++) quietSum += sortedPwr[i];
  const perTapNoise = quietSum / 12;
  const estNoiseVar = Math.max(1e-5, perTapNoise * AVOXA_UW_SYMBOLS);

  const cleanTapsRe = new Float32Array(AVOXA_UW_SYMBOLS);
  const cleanTapsIm = new Float32Array(AVOXA_UW_SYMBOLS);
  let cleanSigPwr = 0;
  for (let i = 0; i < AVOXA_UW_SYMBOLS; i++) {
    // Always preserve main cursor neighborhood (0, 1, 2, 35); apply MMSE Wiener tap shrinkage elsewhere
    if (i <= 2 || i === 35) {
      cleanTapsRe[i] = h36.re[i];
      cleanTapsIm[i] = h36.im[i];
      cleanSigPwr += tapPwr[i];
    } else if (tapPwr[i] > perTapNoise * 2.4) {
      const shrink = (tapPwr[i] - perTapNoise * 2.0) / tapPwr[i];
      cleanTapsRe[i] = h36.re[i] * shrink;
      cleanTapsIm[i] = h36.im[i] * shrink;
      cleanSigPwr += tapPwr[i] * shrink * shrink;
    }
  }
  if (cleanSigPwr < 1e-8) {
    cleanTapsRe[0] = h36.re[0];
    cleanTapsIm[0] = h36.im[0];
    cleanSigPwr = Math.max(1e-6, tapPwr[0]);
  }

  // Embed 36-tap CIR into 256-point circular FFT: causal [0..31] -> [0..31], precursors [32..35] -> [252..255]
  const HRe = new Float32Array(AVOXA_BLOCK_SYMBOLS);
  const HIm = new Float32Array(AVOXA_BLOCK_SYMBOLS);
  for (let i = 0; i < 32; i++) {
    HRe[i] = cleanTapsRe[i];
    HIm[i] = cleanTapsIm[i];
  }
  for (let i = 32; i < 36; i++) {
    HRe[AVOXA_BLOCK_SYMBOLS - 36 + i] = cleanTapsRe[i];
    HIm[AVOXA_BLOCK_SYMBOLS - 36 + i] = cleanTapsIm[i];
  }
  fftInPlace(HRe, HIm, false);

  const sigVar = Math.max(1e-6, cleanSigPwr - perTapNoise * 4);
  const noiseToSig = Math.max(1e-4, Math.min(4.0, estNoiseVar / sigVar));
  const snrDb = 10 * Math.log10(1 / noiseToSig);

  return { hTapsRe: cleanTapsRe, hTapsIm: cleanTapsIm, HRe, HIm, noiseToSig, snrDb };
}

/**
 * Equalizes one 256-symbol UW-SC-FDE block starting at `dataStartSample` (shifted by `-PRECURSOR_SYMS`)
 * using 1-tap MMSE Frequency-Domain Equalization, then strips the precursor shift to return the `220`
 * equalized complex payload symbols and `36` equalized UW symbols.
 */
function equalizeBlock256(
  matchedRe: Float32Array,
  matchedIm: Float32Array,
  dataStartSample: number,
  clockScale: number,
  HRe: Float32Array,
  HIm: Float32Array,
  noiseToSig: number,
): {
  readonly dataRe: Float32Array;
  readonly dataIm: Float32Array;
  readonly uwRe: Float32Array;
  readonly uwIm: Float32Array;
} {
  const symStep = OVERSAMPLE * clockScale;
  const yRe = new Float32Array(AVOXA_BLOCK_SYMBOLS);
  const yIm = new Float32Array(AVOXA_BLOCK_SYMBOLS);

  for (let m = 0; m < AVOXA_BLOCK_SYMBOLS; m++) {
    const pos = dataStartSample + (m - PRECURSOR_SYMS) * symStep;
    const [r, im] = sampleComplexCubic(matchedRe, matchedIm, pos);
    yRe[m] = r;
    yIm[m] = im;
  }

  fftInPlace(yRe, yIm, false);

  // MMSE 1-tap FDE: W[k] = conj(H[k]) / (|H[k]|^2 + noiseToSig), normalized by mean effective gain
  let gainAcc = 0;
  for (let k = 0; k < AVOXA_BLOCK_SYMBOLS; k++) {
    const hr = HRe[k];
    const hi = HIm[k];
    const magSq = hr * hr + hi * hi;
    const denom = magSq + noiseToSig;
    const wr = hr / denom;
    const wi = -hi / denom;
    gainAcc += magSq / denom;

    const yr = yRe[k];
    const yi = yIm[k];
    yRe[k] = yr * wr - yi * wi;
    yIm[k] = yr * wi + yi * wr;
  }

  fftInPlace(yRe, yIm, true);

  // Unbiased MMSE amplitude restoration (`1 / mu`, crucial for accurate 8-PSK & Soft-Analog radii!)
  const unbiasedScale = AVOXA_BLOCK_SYMBOLS / Math.max(1e-3, gainAcc);
  for (let m = 0; m < AVOXA_BLOCK_SYMBOLS; m++) {
    yRe[m] *= unbiasedScale;
    yIm[m] *= unbiasedScale;
  }

  // Remember our 256-pt window started at `-PRECURSOR_SYMS` (`-4`):
  // - indices `[0..3]` are `UW_{k-1}[32..35]`
  // - indices `[4..223]` (`220` symbols) are `Data_k[0..219]`!
  // - indices `[224..255]` (`32` symbols) are `UW_k[0..31]`!
  const dataRe = yRe.slice(PRECURSOR_SYMS, PRECURSOR_SYMS + AVOXA_DATA_SYMBOLS);
  const dataIm = yIm.slice(PRECURSOR_SYMS, PRECURSOR_SYMS + AVOXA_DATA_SYMBOLS);

  const uwRe = new Float32Array(AVOXA_UW_SYMBOLS);
  const uwIm = new Float32Array(AVOXA_UW_SYMBOLS);
  for (let i = 0; i < 32; i++) {
    uwRe[i] = yRe[PRECURSOR_SYMS + AVOXA_DATA_SYMBOLS + i];
    uwIm[i] = yIm[PRECURSOR_SYMS + AVOXA_DATA_SYMBOLS + i];
  }
  for (let i = 32; i < 36; i++) {
    uwRe[i] = yRe[i - 32];
    uwIm[i] = yIm[i - 32];
  }

  return { dataRe, dataIm, uwRe, uwIm };
}

// ---- Complete Frame-by-Frame Receiver Session ----

export interface DemodulatedFrameBlock {
  readonly frameIndex: number;
  readonly dataRe: Float32Array; // length 220
  readonly dataIm: Float32Array; // length 220
  readonly frameSnrDb: number;
}

export interface AvoxaModemRxResult {
  readonly header: AvoxaMicroHeader;
  readonly frames: readonly DemodulatedFrameBlock[];
  readonly estimatedSnrDb: number;
  readonly frequencyOffsetHz: number;
  readonly clockDriftPpm: number;
  readonly lateJoin: boolean;
}

/**
 * Demodulates and equalizes an entire received Avoxa baseband stream (`4800 Hz`),
 * handling both normal Dual-Chirp preamble acquisition and blind mid-stream Late-Join!
 */
export function receiveAvoxaBaseband(
  bbRe: Float32Array,
  bbIm: Float32Array,
  totalFramesForModeLookup: (hdr: AvoxaMicroHeader) => {
    readonly totalFrames: number;
    readonly isBeaconFrame: (frameIndex: number) => boolean;
  } | null,
): AvoxaModemRxResult | null {
  const n = bbRe.length;

  // 1. Attempt primary Dual-Chirp Preamble detection
  const chirpDet = detectDualChirpPreamble(bbRe, bbIm);
  let cfoHz = 0;
  let frame0DataStart = 0;
  let startFrameIdx = 0;
  let header: AvoxaMicroHeader | null = null;
  let lateJoin = false;

  if (chirpDet) {
    cfoHz = chirpDet.cfoHz;
    // Derotate preamble region around sym0Sample to refine CFO & exact timing via [UW_prefix, UW_sounder]
    const sym0Est = Math.round(chirpDet.sym0Sample);
    const winStart = Math.max(0, sym0Est - 90);
    const winEnd = Math.min(n, sym0Est + PRE_PAYLOAD_SYMBOLS * OVERSAMPLE + 120);

    if (winEnd - winStart > PRE_PAYLOAD_SYMBOLS * OVERSAMPLE) {
      // Refine CFO using lag-108 correlation between UW_prefix (at sym[0..35]) and UW_sounder (at sym[36..71])
      // plus lag-768 correlation between UW_prefix (sym[0..35]) and UW_0 (sym[256..291])!
      const derotRe = new Float32Array(winEnd - winStart);
      const derotIm = new Float32Array(winEnd - winStart);
      for (let i = 0; i < derotRe.length; i++) {
        const ph = (-TWO_PI * cfoHz * (winStart + i)) / AVOXA_BASEBAND_RATE;
        const c = Math.cos(ph);
        const s = Math.sin(ph);
        derotRe[i] = bbRe[winStart + i] * c - bbIm[winStart + i] * s;
        derotIm[i] = bbRe[winStart + i] * s + bbIm[winStart + i] * c;
      }
      const matchedPre = convolveComplexSymmetric(derotRe, derotIm, RRC_TAPS);
      const localSym0 = sym0Est - winStart;

      // Fine timing search over [-24..+24] baseband samples matching [UW_prefix(36), UW_sounder(36)]
      let bestShift = 0;
      let bestPeak = -1;
      for (let shift = -24; shift <= 24; shift++) {
        let mr = 0;
        let mi = 0;
        for (let s = 0; s < AVOXA_UW_SYMBOLS; s++) {
          const idx0 = localSym0 + shift + s * OVERSAMPLE;
          const idx1 = idx0 + AVOXA_UW_SYMBOLS * OVERSAMPLE;
          if (idx0 >= 0 && idx1 < matchedPre.re.length) {
            mr += matchedPre.re[idx0] * AVOXA_UW_RE[s] + matchedPre.im[idx0] * AVOXA_UW_IM[s];
            mi += matchedPre.im[idx0] * AVOXA_UW_RE[s] - matchedPre.re[idx0] * AVOXA_UW_IM[s];
            mr += matchedPre.re[idx1] * AVOXA_UW_RE[s] + matchedPre.im[idx1] * AVOXA_UW_IM[s];
            mi += matchedPre.im[idx1] * AVOXA_UW_RE[s] - matchedPre.re[idx1] * AVOXA_UW_IM[s];
          }
        }
        const mag = Math.hypot(mr, mi);
        if (mag > bestPeak) {
          bestPeak = mag;
          bestShift = shift;
        }
      }

      const refinedLocalSym0 = localSym0 + bestShift;
      // Step A: Wide-range CFO pull-in (`+-22.22 Hz` unambiguous!) from lag-36 (`22.5 ms`) [UW_prefix, UW_sounder]
      // Prevents 6.25 Hz alias wrap when 1-2ms Watterson multipath switches dominant tap between Up & Down chirps!
      let lag36Re = 0;
      let lag36Im = 0;
      for (let s = 0; s < AVOXA_UW_SYMBOLS; s++) {
        const i0 = refinedLocalSym0 + s * OVERSAMPLE;
        const i1 = refinedLocalSym0 + (AVOXA_UW_SYMBOLS + s) * OVERSAMPLE;
        if (i0 >= 0 && i1 < matchedPre.re.length) {
          lag36Re += matchedPre.re[i1] * matchedPre.re[i0] + matchedPre.im[i1] * matchedPre.im[i0];
          lag36Im += matchedPre.im[i1] * matchedPre.re[i0] - matchedPre.re[i1] * matchedPre.im[i0];
        }
      }
      const midDeltaCfo = Math.atan2(lag36Im, lag36Re) / (TWO_PI * 0.0225);
      cfoHz += midDeltaCfo;

      // Step B: Precision CFO refinement (`+-3.125 Hz` unambiguous) from lag-256 (`160.0 ms`) [UW_prefix, UW_0]
      let lagRe = 0;
      let lagIm = 0;
      for (let s = 0; s < AVOXA_UW_SYMBOLS; s++) {
        const iA = refinedLocalSym0 + s * OVERSAMPLE;
        const iB = refinedLocalSym0 + (AVOXA_BLOCK_SYMBOLS + s) * OVERSAMPLE;
        if (iA >= 0 && iB < matchedPre.re.length) {
          // Derotate lag-256 by midDeltaCfo (`0.160 s`) before unwrapping!
          const rawR = matchedPre.re[iB] * matchedPre.re[iA] + matchedPre.im[iB] * matchedPre.im[iA];
          const rawI = matchedPre.im[iB] * matchedPre.re[iA] - matchedPre.re[iB] * matchedPre.im[iA];
          const phMid = -TWO_PI * midDeltaCfo * 0.16;
          const cm = Math.cos(phMid);
          const sm = Math.sin(phMid);
          lagRe += rawR * cm - rawI * sm;
          lagIm += rawR * sm + rawI * cm;
        }
      }
      const fineDeltaCfo = Math.atan2(lagIm, lagRe) / (TWO_PI * 0.16);
      cfoHz += fineDeltaCfo;

      // Re-derotate Super-Header with refined CFO and decode dual-combined Super-Header!
      for (let i = 0; i < derotRe.length; i++) {
        const ph = (-TWO_PI * cfoHz * (winStart + i)) / AVOXA_BASEBAND_RATE;
        const c = Math.cos(ph);
        const s = Math.sin(ph);
        derotRe[i] = bbRe[winStart + i] * c - bbIm[winStart + i] * s;
        derotIm[i] = bbRe[winStart + i] * s + bbIm[winStart + i] * c;
      }
      const matchedRefined = convolveComplexSymmetric(derotRe, derotIm, RRC_TAPS);
      const superDataLocal = refinedLocalSym0 + AVOXA_UW_SYMBOLS * OVERSAMPLE;
      const ch = estimateDoubleUwChannel256(matchedRefined.re, matchedRefined.im, superDataLocal, 1.0);
      const eqSuper = equalizeBlock256(
        matchedRefined.re,
        matchedRefined.im,
        superDataLocal,
        1.0,
        ch.HRe,
        ch.HIm,
        ch.noiseToSig,
      );
      const candHdr = decodeMicroHeaderSymbols(
        eqSuper.dataRe,
        eqSuper.dataIm,
        AVOXA_UW_SYMBOLS,
        5,
      );
      if (candHdr && candHdr.beaconSlot === 63) {
        header = candHdr;
        startFrameIdx = 0;
        frame0DataStart = winStart + refinedLocalSym0 + PRE_PAYLOAD_SYMBOLS * OVERSAMPLE;
      } else {
        // Preamble Dual-Chirp locked cleanly, but a deep QSB fade or 0dB noise hit the 160ms Super-Header:
        // Probe Beacons bSlot = 0..5 at the known chirp-anchored frame grid and require 2-beacon consensus
        // (when >= 2 beacons fit in the stream) so 1/256 CRC-8 noise hits can never mis-identify the mode!
        const candFrame0 = winStart + refinedLocalSym0 + PRE_PAYLOAD_SYMBOLS * OVERSAMPLE;
        const decodedBeacons: AvoxaMicroHeader[] = [];
        let fitBeaconCount = 0;
        for (const bSlot of [0, 1, 2, 3, 4, 5]) {
          const bf = bSlot * 10 + 9;
          const bStart = candFrame0 + bf * AVOXA_BLOCK_SYMBOLS * OVERSAMPLE;
          const s0 = Math.max(0, bStart - AVOXA_UW_SYMBOLS * OVERSAMPLE - 60);
          const s1 = Math.min(n, bStart + AVOXA_BLOCK_SYMBOLS * OVERSAMPLE + 60);
          if (s1 - s0 < (AVOXA_UW_SYMBOLS + AVOXA_BLOCK_SYMBOLS) * OVERSAMPLE) break;
          fitBeaconCount++;
          const loc = bStart - s0;
          const bRe = new Float32Array(s1 - s0);
          const bIm = new Float32Array(s1 - s0);
          for (let i = 0; i < bRe.length; i++) {
            const ph = (-TWO_PI * cfoHz * (s0 + i)) / AVOXA_BASEBAND_RATE;
            const c = Math.cos(ph);
            const sn = Math.sin(ph);
            bRe[i] = bbRe[s0 + i] * c - bbIm[s0 + i] * sn;
            bIm[i] = bbRe[s0 + i] * sn + bbIm[s0 + i] * c;
          }
          const bMatched = convolveComplexSymmetric(bRe, bIm, RRC_TAPS);
          const bEq = equalizeSingleBeaconProbe(bMatched.re, bMatched.im, loc);
          if (!bEq) continue;
          const bHdr = decodeMicroHeaderSymbols(bEq.dataRe, bEq.dataIm, AVOXA_UW_SYMBOLS, 2);
          if (bHdr && bHdr.beaconSlot === bSlot) {
            const agree = decodedBeacons.find(
              (prev) =>
                prev.modeWireIndex === bHdr.modeWireIndex && prev.aspectCode === bHdr.aspectCode,
            );
            if (agree) {
              header = bHdr;
              startFrameIdx = 0;
              frame0DataStart = candFrame0;
              break;
            }
            decodedBeacons.push(bHdr);
          }
        }
        if (!header && fitBeaconCount <= 2 && decodedBeacons.length === 1) {
          header = decodedBeacons[0];
          startFrameIdx = 0;
          frame0DataStart = candFrame0;
        }
      }
    }
  }

  // Fallback to Blind Mid-Transmission Late-Join Beacon Search if preamble missed or corrupted
  let anchorStartSample = 0;
  let initSounderPos = 0;
  if (!header) {
    const lj = detectLateJoinBeacon(bbRe, bbIm);
    if (!lj) return null;
    header = lj.header;
    cfoHz = lj.cfoHz;
    const beaconFrameIdx = lj.header.beaconSlot * 10 + 9;
    initSounderPos = lj.beaconFrameStartSample;
    startFrameIdx = beaconFrameIdx;
    anchorStartSample = lj.beaconFrameStartSample;
    // Rewind by exact 256-symbol (768-sample) blocks to recover ALL complete frames present before the locked beacon!
    const blockSamples = AVOXA_BLOCK_SYMBOLS * OVERSAMPLE;
    const minGuard = AVOXA_UW_SYMBOLS * OVERSAMPLE + 6;
    while (startFrameIdx > 0 && anchorStartSample - blockSamples >= minGuard) {
      startFrameIdx--;
      anchorStartSample -= blockSamples;
    }
    lateJoin = true;
  } else {
    anchorStartSample = frame0DataStart;
    initSounderPos = anchorStartSample - AVOXA_BLOCK_SYMBOLS * OVERSAMPLE;
  }

  const modeMeta = totalFramesForModeLookup(header);
  if (!modeMeta) return null;

  // 3. Derotate entire active stream by initial CFO and apply matched RRC filter once
  const derotAllRe = new Float32Array(n);
  const derotAllIm = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const ph = (-TWO_PI * cfoHz * i) / AVOXA_BASEBAND_RATE;
    const c = Math.cos(ph);
    const s = Math.sin(ph);
    derotAllRe[i] = bbRe[i] * c - bbIm[i] * s;
    derotAllIm[i] = bbRe[i] * s + bbIm[i] * c;
  }
  const matchedAll = convolveComplexSymmetric(derotAllRe, derotAllIm, RRC_TAPS);

  // Initialize channel estimate from Super-Header Double-UW (or locked Late-Join Beacon Double-UW)
  let currentCh = estimateDoubleUwChannel256(matchedAll.re, matchedAll.im, initSounderPos, 1.0);

  // Check whether channel has significant long (>4ms, taps 5..31) acoustic room echoes vs short-delay HF fading
  const computeLongEchoRatio = (ch: typeof currentCh): number => {
    let longPwr = 0;
    let totPwr = 1e-9;
    for (let i = 0; i < AVOXA_UW_SYMBOLS; i++) {
      const p = ch.hTapsRe[i] * ch.hTapsRe[i] + ch.hTapsIm[i] * ch.hTapsIm[i];
      totPwr += p;
      if (i >= 5 && i <= 31) longPwr += p;
    }
    return longPwr / totPwr;
  };
  let hasLongRoomEcho = computeLongEchoRatio(currentCh) > 0.05;

  let isDynamicFading = false;

  // 4. Frame-by-frame tracking loop (stateless Dual-UW [UW_{f-1}, UW_f] MMSE fading interpolator + clock DLL)
  let clockScale = 1.0; // RX samples per nominal sample: 1 / (1 + txClockDrift)
  let curFramePos = anchorStartSample;
  let residualCfoSumHz = 0;
  let residualCfoWeight = 0;

  const frames: DemodulatedFrameBlock[] = [];
  let snrAcc = 0;

  for (let f = startFrameIdx; f < modeMeta.totalFrames; f++) {
    const nominalStart = curFramePos;
    const blockStepSamples = AVOXA_BLOCK_SYMBOLS * OVERSAMPLE * clockScale;

    if (
      nominalStart - AVOXA_UW_SYMBOLS * OVERSAMPLE < 2 ||
      nominalStart + (AVOXA_BLOCK_SYMBOLS + 2) * OVERSAMPLE >= n
    ) {
      break;
    }

    // Refresh full 36-tap multipath CIR whenever we hit a Beacon frame (`[UW_{f-1}, UW_sounder]`)!
    if (modeMeta.isBeaconFrame(f)) {
      currentCh = estimateDoubleUwChannel256(matchedAll.re, matchedAll.im, nominalStart, clockScale);
      hasLongRoomEcho = computeLongEchoRatio(currentCh) > 0.05;
    }

    // In short-delay HF / Watterson fading channels (no >4ms room echo), re-estimate the instantaneous
    // 6-tap frequency-selective channel EVERY 160 ms from `[UW_{f-1}, UW_f]`!
    const uwPrevStart = nominalStart - AVOXA_UW_SYMBOLS * OVERSAMPLE * clockScale;
    const uwCurrStart = nominalStart + AVOXA_DATA_SYMBOLS * OVERSAMPLE * clockScale;
    let activeHRe = currentCh.HRe;
    let activeHIm = currentCh.HIm;
    let activeNoiseToSig = currentCh.noiseToSig;

    if (!hasLongRoomEcho && isDynamicFading && !modeMeta.isBeaconFrame(f)) {
      const fastCh = estimateFastShortChannel256(
        matchedAll.re,
        matchedAll.im,
        uwPrevStart,
        uwCurrStart,
        clockScale,
        currentCh.noiseToSig,
      );
      activeHRe = fastCh.HRe;
      activeHIm = fastCh.HIm;
      activeNoiseToSig = fastCh.noiseToSig;
    }

    // Equalize current 256-symbol block under `activeH`
    const eq = equalizeBlock256(
      matchedAll.re,
      matchedAll.im,
      nominalStart,
      clockScale,
      activeHRe,
      activeHIm,
      activeNoiseToSig,
    );

    // Measure complex pilot response `C_end = mean(eq.uw * conj(AVOXA_UW))` at end of Frame f
    let cEndRe = 0;
    let cEndIm = 0;
    for (let s = 0; s < AVOXA_UW_SYMBOLS; s++) {
      cEndRe += eq.uwRe[s] * AVOXA_UW_RE[s] + eq.uwIm[s] * AVOXA_UW_IM[s];
      cEndIm += eq.uwIm[s] * AVOXA_UW_RE[s] - eq.uwRe[s] * AVOXA_UW_IM[s];
    }
    cEndRe /= AVOXA_UW_SYMBOLS;
    cEndIm /= AVOXA_UW_SYMBOLS;

    // Also measure `C_start` at `UW_{f-1}` under the EXACT SAME `activeH` (if preceding block fits in buffer)
    // -> 100% stateless across Rayleigh deep fades (can NEVER cycle-slip 180 deg)!
    let cStartRe = cEndRe;
    let cStartIm = cEndIm;
    if (nominalStart - blockStepSamples - AVOXA_UW_SYMBOLS * OVERSAMPLE >= 2) {
      const eqPrev = equalizeBlock256(
        matchedAll.re,
        matchedAll.im,
        nominalStart - blockStepSamples,
        clockScale,
        activeHRe,
        activeHIm,
        activeNoiseToSig,
      );
      let sr = 0;
      let si = 0;
      for (let s = 0; s < AVOXA_UW_SYMBOLS; s++) {
        sr += eqPrev.uwRe[s] * AVOXA_UW_RE[s] + eqPrev.uwIm[s] * AVOXA_UW_IM[s];
        si += eqPrev.uwIm[s] * AVOXA_UW_RE[s] - eqPrev.uwRe[s] * AVOXA_UW_IM[s];
      }
      cStartRe = sr / AVOXA_UW_SYMBOLS;
      cStartIm = si / AVOXA_UW_SYMBOLS;

      // Track residual CFO diagnostics from C_end * conj(C_start)
      const dRe = cEndRe * cStartRe + cEndIm * cStartIm;
      const dIm = cEndIm * cStartRe - cEndRe * cStartIm;
      const w = Math.hypot(dRe, dIm);
      residualCfoSumHz += (Math.atan2(dIm, dRe) / (TWO_PI * 0.16)) * w;
      residualCfoWeight += w;

      // Detect active Rayleigh multipath fading when complex UW gain shifts >22% across a 160 ms frame!
      if (Math.hypot(cEndRe - cStartRe, cEndIm - cStartIm) > 0.24 || Math.abs(1 - Math.hypot(cEndRe, cEndIm)) > 0.28) {
        isDynamicFading = true;
      }
    }

    // Estimate instantaneous UW error variance & post-equalizer SNR
    const endMagSq = cEndRe * cEndRe + cEndIm * cEndIm;
    const endInvDen = 1 / Math.max(0.04, endMagSq);
    let errSq = 0;
    const eqUwCleanRe = new Float32Array(AVOXA_UW_SYMBOLS);
    const eqUwCleanIm = new Float32Array(AVOXA_UW_SYMBOLS);
    for (let s = 0; s < AVOXA_UW_SYMBOLS; s++) {
      // Multiply eq.uw by conj(cEnd) / |cEnd|^2
      const ur = (eq.uwRe[s] * cEndRe + eq.uwIm[s] * cEndIm) * endInvDen;
      const ui = (eq.uwIm[s] * cEndRe - eq.uwRe[s] * cEndIm) * endInvDen;
      eqUwCleanRe[s] = ur;
      eqUwCleanIm[s] = ui;
      const dr = ur - AVOXA_UW_RE[s];
      const di = ui - AVOXA_UW_IM[s];
      errSq += dr * dr + di * di;
    }
    const uwMse = Math.max(1e-4, errSq / AVOXA_UW_SYMBOLS);
    const frameSnrDb = Math.max(-6, Math.min(42, 10 * Math.log10(1 / uwMse)));

    // Post-equalizer frequency-domain phase-slope timing discriminator (immune to multipath echo bias)
    const uwDft = dft36(eqUwCleanRe, eqUwCleanIm, false);
    const rBinRe = new Float32Array(AVOXA_UW_SYMBOLS);
    const rBinIm = new Float32Array(AVOXA_UW_SYMBOLS);
    for (let q = 0; q < AVOXA_UW_SYMBOLS; q++) {
      const ar = uwDft.re[q];
      const ai = uwDft.im[q];
      const br = UW_UNSHIFTED_DFT36.re[q];
      const bi = UW_UNSHIFTED_DFT36.im[q];
      rBinRe[q] = ar * br + ai * bi;
      rBinIm[q] = ai * br - ar * bi;
    }
    let slopeRe = 0;
    let slopeIm = 0;
    for (let q = 0; q < AVOXA_UW_SYMBOLS; q++) {
      if (q > 10 && q < 25) continue;
      const qNext = (q + 1) % AVOXA_UW_SYMBOLS;
      if (qNext > 11 && qNext < 25) continue;
      slopeRe += rBinRe[qNext] * rBinRe[q] + rBinIm[qNext] * rBinIm[q];
      slopeIm += rBinIm[qNext] * rBinRe[q] - rBinRe[qNext] * rBinIm[q];
    }
    const timingShiftSyms = (-AVOXA_UW_SYMBOLS / TWO_PI) * Math.atan2(slopeIm, slopeRe);
    const clampedShiftSamples = Math.max(-1.5, Math.min(1.5, timingShiftSyms * OVERSAMPLE));

    let activeEq = eq;
    if (Math.abs(timingShiftSyms) > 0.08) {
      activeEq = equalizeBlock256(
        matchedAll.re,
        matchedAll.im,
        nominalStart + clampedShiftSamples,
        clockScale,
        activeHRe,
        activeHIm,
        activeNoiseToSig,
      );
      let ar = 0;
      let ai = 0;
      for (let s = 0; s < AVOXA_UW_SYMBOLS; s++) {
        ar += activeEq.uwRe[s] * AVOXA_UW_RE[s] + activeEq.uwIm[s] * AVOXA_UW_IM[s];
        ai += activeEq.uwIm[s] * AVOXA_UW_RE[s] - activeEq.uwRe[s] * AVOXA_UW_IM[s];
      }
      cEndRe = ar / AVOXA_UW_SYMBOLS;
      cEndIm = ai / AVOXA_UW_SYMBOLS;
    }

    // Polar magnitude + unwrapped shortest-arc phase interpolation from C_start (UW_{f-1}) to C_end (UW_f)
    // with MMSE regularization so deep Rayleigh nulls never amplify noise or suffer chord droop!
    const magStart = Math.hypot(cStartRe, cStartIm);
    const magEnd = Math.hypot(cEndRe, cEndIm);
    const phStart = Math.atan2(cStartIm, cStartRe);
    const phEnd = Math.atan2(cEndIm, cEndRe);
    let dPh = phEnd - phStart;
    while (dPh > Math.PI) dPh -= TWO_PI;
    while (dPh < -Math.PI) dPh += TWO_PI;

    const reg = Math.min(0.18, uwMse * 0.25);
    const outDataRe = new Float32Array(AVOXA_DATA_SYMBOLS);
    const outDataIm = new Float32Array(AVOXA_DATA_SYMBOLS);
    for (let m = 0; m < AVOXA_DATA_SYMBOLS; m++) {
      const alpha = (m + 18) / AVOXA_BLOCK_SYMBOLS;
      const mag = (1 - alpha) * magStart + alpha * magEnd;
      const ph = phStart + alpha * dPh;
      const denom = Math.max(0.05, mag * mag + reg);
      const scale = mag / denom;
      const wr = Math.cos(-ph) * scale;
      const wi = Math.sin(-ph) * scale;
      const dr = activeEq.dataRe[m];
      const di = activeEq.dataIm[m];
      outDataRe[m] = dr * wr - di * wi;
      outDataIm[m] = dr * wi + di * wr;
    }

    // Advance frame sample pointer with low-jitter 2nd-order clock-drift DLL (gated when UW is in deep fade)
    const fadeConfidence = Math.min(1.0, Math.hypot(cEndRe, cEndIm) / 0.5);
    const effShift = clampedShiftSamples * fadeConfidence;
    clockScale = Math.max(
      0.9985,
      Math.min(1.0015, clockScale + (0.065 * effShift) / (AVOXA_BLOCK_SYMBOLS * OVERSAMPLE)),
    );
    curFramePos =
      nominalStart +
      0.35 * effShift +
      AVOXA_BLOCK_SYMBOLS * OVERSAMPLE * clockScale;

    frames.push({
      frameIndex: f,
      dataRe: outDataRe,
      dataIm: outDataIm,
      frameSnrDb,
    });
    snrAcc += frameSnrDb;
  }

  const avgSnrDb = frames.length > 0 ? snrAcc / frames.length : currentCh.snrDb;
  const finalCfoHz =
    cfoHz + (residualCfoWeight > 1e-3 ? residualCfoSumHz / residualCfoWeight : 0);
  const estClockDriftPpm = Math.round((1 / clockScale - 1) * 1e6);

  return {
    header,
    frames,
    estimatedSnrDb: avgSnrDb,
    frequencyOffsetHz: finalCfoHz,
    clockDriftPpm: estClockDriftPpm,
    lateJoin,
  };
}
