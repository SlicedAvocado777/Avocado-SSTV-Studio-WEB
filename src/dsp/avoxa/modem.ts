/**
 * Avoxa Physical Layer Transceiver (`UW-SC-FDE`):
 * - Occupied passband: `500 - 2500 Hz` (`fc = 1500 Hz`, `Rs = 1600 Bd`, RRC `alpha = 0.25`)
 * - Internal processing rate: `4800 Hz` complex baseband (`3 samples/symbol`)
 * - Dual Up/Down-Chirp Preamble (`0.64 s` total including Super-Header + initial Double-UW sounder)
 *   providing `-12 dB` SNR acquisition and decoupled `+-180 Hz` SSB frequency offset estimation
 * - 256-symbol (`160 ms`) Unique-Word Single-Carrier Frequency-Domain Equalization blocks with
 *   36-symbol (`22.5 ms`) Zadoff-Chu UW (`4` precursor + `32` causal echo guard symbols) and periodic
 *   Double-UW zero-ISI channel sounding every 1.6 s
 * - Two-pass offline receiver: a global block-timing line (`+-1500 ppm` clock error, capture gaps
 *   re-anchored, slow clock wander straightened), then channel estimation from every UW of the transmission, either smoothed short-delay
 *   taps (HF fading, `channelTracker.ts`) or averaged 20 ms sounders (acoustic rooms)
 */

import { designKaiserLowPass } from '../filters';
import { fftInPlace } from './fft';
import { shortTapsToResponse, trackShortChannel } from './channelTracker';
import type { UwObservation } from './channelTracker';
import {
  decodeMicroHeaderSymbols,
  encodeMicroHeaderSymbols,
} from './fec';
import type { AvoxaMicroHeader } from './fec';
import {
  AVOXA_BASEBAND_RATE,
  AVOXA_BEACON_PERIOD,
  AVOXA_BLOCK_SYMBOLS,
  AVOXA_CENTER_HZ,
  AVOXA_DATA_SYMBOLS,
  AVOXA_PREAMBLE_SLOT,
  AVOXA_RRC_ALPHA,
  AVOXA_UW_SYMBOLS,
  fromAvoxaHeaderSlot,
  getAvoxaModeByHeader,
} from './modes';

const TWO_PI = 2 * Math.PI;

/**
 * Decodes a beacon header; its `beaconSlot` counts through the whole transmission. An unknown mode is a CRC-8
 * false alarm here: only a preamble may announce one.
 */
function decodeBeaconHeader(re: Float32Array, im: Float32Array): AvoxaMicroHeader | null {
  const header = decodeMicroHeaderSymbols(re, im, AVOXA_UW_SYMBOLS, 2);
  const mode = header && getAvoxaModeByHeader(header);
  if (!mode || header.beaconSlot === AVOXA_PREAMBLE_SLOT) return null;
  const beaconSlot = fromAvoxaHeaderSlot(mode, header);
  return beaconSlot < mode.beaconFrames ? { ...header, beaconSlot } : null;
}

/** Whether two beacon headers announce the same mode and aspect ratio. */
const sameFormat = (a: AvoxaMicroHeader, b: AvoxaMicroHeader): boolean =>
  getAvoxaModeByHeader(a) === getAvoxaModeByHeader(b) && a.aspectCode === b.aspectCode;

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
 * Passband audio (any sample rate) -> `4800 Hz` complex baseband, fed in chunks of any size. The output
 * does not depend on how the audio was cut, so live and offline reception see the same samples.
 */
export class AvoxaDownconverter {
  private readonly step: number;
  private readonly lpf: Float32Array;
  private readonly half: number;
  private mixRe = new Float32Array(0);
  private mixIm = new Float32Array(0);
  /** Absolute audio index of `mixRe[0]`, and number of audio samples / baseband samples so far. */
  private base = 0;
  private received = 0;
  private produced = 0;

  constructor(readonly sampleRate: number) {
    // Kaiser anti-aliasing LPF at 1350 Hz (passes +-1200 Hz signal+CFO flat, rejects 3000 Hz 2*fc image by >65 dB)
    const tapLen = Math.max(63, Math.round((sampleRate / AVOXA_BASEBAND_RATE) * 12) | 1);
    this.lpf = designKaiserLowPass(1350, sampleRate, tapLen, 6.0);
    this.half = (tapLen - 1) >> 1;
    this.step = sampleRate / AVOXA_BASEBAND_RATE;
  }

  push(audio: Float32Array): { readonly re: Float32Array; readonly im: Float32Array } {
    const keepFrom = Math.max(0, Math.floor(this.produced * this.step) - this.half - 1);
    const tail = Math.max(0, Math.min(this.mixRe.length, this.base + this.mixRe.length - keepFrom));
    const re = new Float32Array(tail + audio.length);
    const im = new Float32Array(tail + audio.length);
    re.set(this.mixRe.subarray(this.mixRe.length - tail));
    im.set(this.mixIm.subarray(this.mixIm.length - tail));
    for (let i = 0; i < audio.length; i++) {
      // Reduced modulo one second, so the carrier phase stays exact over hours of listening
      const ph = (-TWO_PI * ((AVOXA_CENTER_HZ * (this.received + i)) % this.sampleRate)) / this.sampleRate;
      const x = audio[i] * Math.SQRT2;
      re[tail + i] = x * Math.cos(ph);
      im[tail + i] = x * Math.sin(ph);
    }
    this.base = this.received - tail;
    this.received += audio.length;
    this.mixRe = re;
    this.mixIm = im;
    // Output sample m needs audio up to m * step + half + 1
    const ready = Math.floor((this.received - this.half - 2) / this.step) + 1;
    return this.produce(Math.max(0, ready - this.produced));
  }

  /** Emits the last samples of a finished recording (audio after its end counts as silence). */
  flush(): { readonly re: Float32Array; readonly im: Float32Array } {
    return this.produce(Math.max(0, Math.floor(this.received / this.step) - this.produced));
  }

  private produce(count: number): { readonly re: Float32Array; readonly im: Float32Array } {
    const outRe = new Float32Array(count);
    const outIm = new Float32Array(count);
    const { lpf, mixRe, mixIm } = this;
    for (let m = 0; m < count; m++) {
      const start = (this.produced + m) * this.step - this.half - this.base;
      const first = Math.floor(start);
      const f = start - first;
      let sr = 0;
      let si = 0;
      for (let k = 0; k < lpf.length; k++) {
        const i0 = first + k;
        if (i0 < 0 || i0 >= mixRe.length) continue;
        const i1 = Math.min(i0 + 1, mixRe.length - 1);
        sr += (mixRe[i0] * (1 - f) + mixRe[i1] * f) * lpf[k];
        si += (mixIm[i0] * (1 - f) + mixIm[i1] * f) * lpf[k];
      }
      outRe[m] = sr;
      outIm[m] = si;
    }
    this.produced += count;
    return { re: outRe, im: outIm };
  }
}

export function passbandAudioToBaseband(
  audio: Float32Array,
  sampleRate: number,
): { readonly re: Float32Array; readonly im: Float32Array } {
  const converter = new AvoxaDownconverter(sampleRate);
  const body = converter.push(audio);
  const tail = converter.flush();
  const re = new Float32Array(body.re.length + tail.re.length);
  const im = new Float32Array(re.length);
  re.set(body.re);
  re.set(tail.re, body.re.length);
  im.set(body.im);
  im.set(tail.im, body.im.length);
  return { re, im };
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
    const hdr = decodeBeaconHeader(eq.dataRe, eq.dataIm);
    if (!hdr) return null;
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
          sameFormat(neighbor.header, hit.header) &&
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
  return equalizeBlock256(matchedRe, matchedIm, dataStartIdx, 1.0, h256.HRe, h256.HIm, h256.noiseVar);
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

const UW_SHIFTED_RE = new Float32Array(AVOXA_UW_SYMBOLS);
const UW_SHIFTED_IM = new Float32Array(AVOXA_UW_SYMBOLS);
for (let m = 0; m < AVOXA_UW_SYMBOLS; m++) {
  const idx = (m - PRECURSOR_SYMS + AVOXA_UW_SYMBOLS) % AVOXA_UW_SYMBOLS;
  UW_SHIFTED_RE[m] = AVOXA_UW_RE[idx];
  UW_SHIFTED_IM[m] = AVOXA_UW_IM[idx];
}
const UW_DFT36 = dft36(UW_SHIFTED_RE, UW_SHIFTED_IM, false);

/**
 * Exact Zero-ISI 36-tap (`[-4..+31]` symbols = `2.5 ms precursor + 20.0 ms causal echo`)
 * channel impulse response estimator using a back-to-back `[UW_{k-1}(36), UW_sounder(36)]` pair,
 * embedded into a `256-point` frequency-domain transfer function `H[0..255]`.
 */
const QUIET_TAPS = 12;
/** `E[mean of the 12 smallest of 36 unit exponentials]` (= 0.203): tap powers of pure noise are exponential. */
const QUIET_TAP_BIAS = (() => {
  let expected = 0;
  let sum = 0;
  for (let i = 0; i < QUIET_TAPS; i++) {
    expected += 1 / (AVOXA_UW_SYMBOLS - i);
    sum += expected;
  }
  return sum / QUIET_TAPS;
})();

function estimateDoubleUwChannel256(
  matchedRe: Float32Array,
  matchedIm: Float32Array,
  sounderStartSample: number,
  clockScale: number,
): {
  readonly hTapsRe: Float32Array; // length 36: taps [0..31] causal, [32..35] precursors [-4..-1]
  readonly hTapsIm: Float32Array;
  readonly rawTapsRe: Float32Array; // same taps before noise shrinkage
  readonly rawTapsIm: Float32Array;
  readonly HRe: Float32Array;
  readonly HIm: Float32Array;
  readonly noiseVar: number;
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
  // Mean of the quietest 12 taps, corrected for the order-statistic bias of picking the smallest 12 of 36
  let quietSum = 0;
  for (let i = 0; i < QUIET_TAPS; i++) quietSum += sortedPwr[i];
  const perTapNoise = quietSum / QUIET_TAPS / QUIET_TAP_BIAS;
  const estNoiseVar = perTapNoise * AVOXA_UW_SYMBOLS;

  const cleanTapsRe = new Float32Array(AVOXA_UW_SYMBOLS);
  const cleanTapsIm = new Float32Array(AVOXA_UW_SYMBOLS);
  let cleanSigPwr = 0;
  for (let i = 0; i < AVOXA_UW_SYMBOLS; i++) {
    // Always preserve main cursor neighborhood (0, 1, 2, 35); apply MMSE Wiener tap shrinkage elsewhere
    if (i <= 2 || i === 35) {
      cleanTapsRe[i] = h36.re[i];
      cleanTapsIm[i] = h36.im[i];
      cleanSigPwr += tapPwr[i];
    } else if (tapPwr[i] > perTapNoise) {
      const shrink = (tapPwr[i] - perTapNoise) / tapPwr[i];
      cleanTapsRe[i] = h36.re[i] * shrink;
      cleanTapsIm[i] = h36.im[i] * shrink;
      cleanSigPwr += tapPwr[i] * shrink * shrink;
    }
  }
  if (cleanSigPwr < 1e-12) {
    cleanTapsRe[0] = h36.re[0];
    cleanTapsIm[0] = h36.im[0];
    cleanSigPwr = Math.max(1e-12, tapPwr[0]);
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

  // `noiseVar` is absolute (same units as |H|^2) so equalization is independent of the input level
  const sigVar = Math.max(1e-12, cleanSigPwr - perTapNoise * 4);
  const noiseVar = Math.max(1e-4 * sigVar, Math.min(4.0 * sigVar, estNoiseVar));
  const snrDb = 10 * Math.log10(sigVar / noiseVar);

  return { hTapsRe: cleanTapsRe, hTapsIm: cleanTapsIm, rawTapsRe: h36.re, rawTapsIm: h36.im, HRe, HIm, noiseVar, snrDb };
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
  noiseVar: number,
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

  // MMSE 1-tap FDE: W[k] = conj(H[k]) / (|H[k]|^2 + N0), normalized by mean effective gain
  let gainAcc = 0;
  for (let k = 0; k < AVOXA_BLOCK_SYMBOLS; k++) {
    const hr = HRe[k];
    const hi = HIm[k];
    const magSq = hr * hr + hi * hi;
    const denom = magSq + noiseVar;
    const wr = hr / denom;
    const wi = -hi / denom;
    gainAcc += magSq / denom;

    const yr = yRe[k];
    const yi = yIm[k];
    yRe[k] = yr * wr - yi * wi;
    yIm[k] = yr * wi + yi * wr;
  }

  fftInPlace(yRe, yIm, true);

  // Unbiased MMSE amplitude restoration (`1 / mu`, needed for correct soft-analog radii)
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

/** Blocks below this SNR carry more noise than picture and count as lost. */
export const AVOXA_MIN_USABLE_SNR_DB = 3;

export interface DemodulatedFrameBlock {
  readonly frameIndex: number;
  readonly dataRe: Float32Array; // length 220
  readonly dataIm: Float32Array; // length 220
  /** Linear post-equalizer SNR of every data symbol (reliability weight for soft decoding). */
  readonly symbolSnr: Float32Array;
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

// ---- Two-Pass Stream Demodulation ----

export interface AvoxaStreamMeta {
  readonly totalFrames: number;
  readonly isBeaconFrame: (frameIndex: number) => boolean;
}

/** Share of channel power beyond 3 ms that marks an acoustic room channel rather than HF multipath. */
const LONG_ECHO_POWER_RATIO = 0.1;
const FIRST_LONG_TAP = 6;

function correlateUw(re: Float32Array, im: Float32Array): readonly [number, number] {
  let cr = 0;
  let ci = 0;
  for (let s = 0; s < AVOXA_UW_SYMBOLS; s++) {
    cr += re[s] * AVOXA_UW_RE[s] + im[s] * AVOXA_UW_IM[s];
    ci += im[s] * AVOXA_UW_RE[s] - re[s] * AVOXA_UW_IM[s];
  }
  return [cr / AVOXA_UW_SYMBOLS, ci / AVOXA_UW_SYMBOLS];
}

/** Largest TX/RX sound-card clock mismatch searched. A phone and a USB microphone measured 880 ppm apart. */
const MAX_CLOCK_PPM = 1500;
/** Half width of the delay-profile window examined around the block-timing line, in baseband samples. */
const PROFILE_HALF = 24;
/**
 * Largest dropped / repeated audio stretch that is re-anchored (`360` samples = 75 ms). Beyond half a block
 * (80 ms) a gap could not be told from a repetition.
 */
const MAX_JUMP = 360;
/** Peak moves below this (`2.5 ms`) are multipath, not a capture gap. */
const MIN_JUMP = 12;
const JUMP_WINDOW = 10;
/** A jump needs UW power this far above the average around it. Noise stays below 4, a signal at 0 dB reaches 18. */
const MIN_JUMP_PEAK = 5;
/** Slow clock wander followed around the block-timing line: largest deviation and its change per block, in samples. */
const WANDER_REACH = 80;
const WANDER_MAX_RATE = 4;
const WANDER_GRID = 0.5;
/** Cost of changing the wander rate by one grid step, relative to one full-strength UW. */
const WANDER_RATE_COST = 0.3;
/** Wander below this (`0.4 ms`) is left to the channel tracking. */
const MIN_WANDER = 2;

interface BlockTiming {
  /** First data sample of every block fully contained in the buffer. */
  readonly starts: Float64Array;
  /** RX samples per nominal sample. */
  readonly clockScale: number;
  /** First block of every gap-free stretch (`[0]` unless the capture dropped or repeated audio). */
  readonly segmentStarts: readonly number[];
  /** Same blocks on the straight line, for a signal straightened by `wander`. */
  readonly lineStarts: Float64Array;
  /** Slow arrival-time deviation from the line per block boundary, or `null` when there is none. */
  readonly wander: Float64Array | null;
}

/**
 * Pass 1: finds the block-timing line of the whole transmission.
 *
 * Sound-card clocks are constant over a transmission, so UW arrival times lie on a straight line. The UW
 * correlation power of all blocks is summed along candidate lines (clock error x offset) and the sharpest
 * wins. Unlike a tracking loop this cannot be pulled around by fading paths or noise. Dropped or repeated
 * audio buffers show up as a persistent jump of the profile peak and re-anchor the line.
 */
function estimateBlockTiming(
  matchedRe: Float32Array,
  matchedIm: Float32Array,
  anchorStartSample: number,
  startFrameIdx: number,
  totalFrames: number,
): BlockTiming | null {
  const n = matchedRe.length;
  const nominal = AVOXA_BLOCK_SYMBOLS * OVERSAMPLE;
  const uwSpan = AVOXA_UW_SYMBOLS * OVERSAMPLE;
  const anchor = Math.round(anchorStartSample);
  let count = 0;
  while (
    startFrameIdx + count < totalFrames &&
    anchor + count * nominal + (AVOXA_BLOCK_SYMBOLS + 2) * OVERSAMPLE < n
  ) {
    count++;
  }
  if (count === 0) return null;

  // UW correlation power around each block boundary k = 0..count (boundary k precedes block k)
  const slope = (MAX_CLOCK_PPM * 1e-6) * nominal;
  const profiles: Float32Array[] = [];
  const measure = (k: number, half: number): Float32Array => {
    const prof = new Float32Array(2 * half + 1);
    const center = anchor + k * nominal - uwSpan;
    for (let d = -half; d <= half; d++) {
      const base = center + d;
      if (base < 0 || base + uwSpan >= n) continue;
      let cr = 0;
      let ci = 0;
      for (let s = 0; s < AVOXA_UW_SYMBOLS; s++) {
        const i = base + s * OVERSAMPLE;
        cr += matchedRe[i] * AVOXA_UW_RE[s] + matchedIm[i] * AVOXA_UW_IM[s];
        ci += matchedIm[i] * AVOXA_UW_RE[s] - matchedRe[i] * AVOXA_UW_IM[s];
      }
      prof[d + half] = cr * cr + ci * ci;
    }
    return prof;
  };
  for (let k = 0; k <= count; k++) profiles.push(measure(k, Math.ceil(k * slope) + PROFILE_HALF + MAX_JUMP));
  const at = (k: number, d: number): number => {
    const prof = profiles[k];
    const x = d + ((prof.length - 1) >> 1);
    const i = Math.floor(x);
    if (i < 0 || i + 1 >= prof.length) return 0;
    const f = x - i;
    return prof[i] * (1 - f) + prof[i + 1] * f;
  };

  /** Sum of the profiles along a line, optionally relative to a `level` per block. */
  const lineProfile = (
    perBlock: number,
    from: number,
    to: number,
    offset: number,
    half: number,
    level?: readonly number[],
  ): Float64Array => {
    const acc = new Float64Array(2 * half + 1);
    for (let k = from; k <= to; k++) {
      const c = offset + k * perBlock;
      const scale = level ? 1 / level[k] : 1;
      for (let d = -half; d <= half; d++) acc[d + half] += scale * at(k, c + d);
    }
    return acc;
  };
  const peakOf = (acc: Float64Array): number => {
    let best = 0;
    for (let i = 1; i < acc.length; i++) if (acc[i] > acc[best]) best = i;
    return best;
  };

  // Line search in steps of one sample of accumulated drift at the last block, then parabolic refinement
  let bestSlope = 0;
  let bestVal = -1;
  const fine = 1.0 / Math.max(4, count);
  const scan = new Float64Array(2 * PROFILE_HALF + 1);
  for (let i = Math.ceil(-slope / fine); i <= slope / fine; i++) {
    scan.fill(0);
    for (let k = 0; k <= count; k++) {
      const prof = profiles[k];
      const first = ((prof.length - 1) >> 1) + Math.round(k * i * fine) - PROFILE_HALF;
      for (let d = 0; d < scan.length; d++) scan[d] += prof[first + d];
    }
    const v = scan[peakOf(scan)];
    if (v > bestVal) {
      bestVal = v;
      bestSlope = i * fine;
    }
  }
  const valueAt = (s: number): number => {
    const acc = lineProfile(s, 0, count, 0, PROFILE_HALF);
    return acc[peakOf(acc)];
  };
  bestVal = valueAt(bestSlope);
  const wide = 2 * fine;
  const vm = valueAt(bestSlope - wide);
  const vp = valueAt(bestSlope + wide);
  const den = vm - 2 * bestVal + vp;
  if (den < 0) bestSlope += Math.max(-wide, Math.min(wide, (0.5 * wide * (vm - vp)) / den));

  const profile = lineProfile(bestSlope, 0, count, 0, PROFILE_HALF);
  const offset = parabolicPeak(Float32Array.from(profile), peakOf(profile)) - PROFILE_HALF;

  // Capture gaps: the profile of the next blocks peaks far away from the line and barely on it. Every block
  // counts relative to its own average, so neither loud noise nor a stretch without signal looks like a jump
  const averageOf = (prof: Float32Array): number => {
    let sum = 0;
    let measured = 0;
    for (const v of prof) {
      sum += v;
      if (v > 0) measured++;
    }
    return measured > 0 ? sum / measured : 1;
  };
  const average = profiles.map(averageOf);
  const shift = new Float64Array(count + 1);
  const segmentStarts = [0];
  let jump = 0;
  for (let k = 1; k <= count; k++) {
    const last = Math.min(count, k + JUMP_WINDOW - 1);
    if (last - k + 1 >= 4) {
      // Several gaps add up and can leave the range measured at first
      for (let j = k; j <= last; j++) {
        const half = Math.ceil(Math.abs(offset + j * bestSlope + jump)) + MAX_JUMP + 2;
        if (2 * half + 1 > profiles[j].length) {
          profiles[j] = measure(j, half + MAX_JUMP);
          average[j] = averageOf(profiles[j]);
        }
      }
      const local = lineProfile(bestSlope, k, last, offset + jump, MAX_JUMP, average);
      let near = 0;
      for (let d = -MIN_JUMP; d <= MIN_JUMP; d++) near = Math.max(near, local[d + MAX_JUMP]);
      const pk = peakOf(local);
      const move = pk - MAX_JUMP;
      if (Math.abs(move) > MIN_JUMP && local[pk] > 2.5 * near && local[pk] > MIN_JUMP_PEAK * (last - k + 1)) {
        const moved = jump + parabolicPeak(Float32Array.from(local), pk) - MAX_JUMP;
        // The window sees the jump a few blocks ahead: the old timing holds up to where its UWs end
        let sum = 0;
        let best = 0;
        let begin = k;
        for (let j = k; j < last; j++) {
          const c = offset + j * bestSlope;
          sum += (at(j, c + jump) - at(j, c + moved)) / average[j];
          if (sum > best) {
            best = sum;
            begin = j + 1;
          }
        }
        for (; k < begin; k++) shift[k] = jump;
        jump = moved;
        // Boundary k is already displaced, so block k-1 straddles the gap and block k starts a new stretch
        if (k < count) segmentStarts.push(k);
      }
    }
    shift[k] = jump;
  }

  const starts = new Float64Array(count);
  const lineStarts = new Float64Array(count);
  let usable = 0;
  for (let k = 0; k < count; k++) {
    lineStarts[k] = anchor + k * (nominal + bestSlope) + offset;
    starts[k] = lineStarts[k] + shift[k];
    if (starts[k] + (AVOXA_BLOCK_SYMBOLS + 2) * OVERSAMPLE < n && starts[k] - uwSpan >= 2) usable = k + 1;
  }
  return {
    starts: starts.subarray(0, usable),
    clockScale: 1 + bestSlope / nominal,
    segmentStarts: segmentStarts.filter((k) => k < usable),
    lineStarts: lineStarts.subarray(0, usable),
    wander: findClockWander(count, (k, d) => at(k, offset + k * bestSlope + d)),
  };
}

/**
 * Audio devices run off-speed for the first seconds after playback or capture starts (a phone recording
 * measured 3600 ppm settling to 880 ppm within 4 s), which bends the block-timing line. Finds the smooth
 * path of largest UW correlation power around the line (Viterbi search over deviation and its rate).
 */
function findClockWander(count: number, power: (k: number, d: number) => number): Float64Array | null {
  const numD = Math.round((2 * WANDER_REACH) / WANDER_GRID) + 1;
  const numV = Math.round((2 * WANDER_MAX_RATE) / WANDER_GRID) + 1;
  const midV = (numV - 1) >> 1;
  const gains: Float32Array[] = [];
  let level = 0;
  for (let k = 0; k <= count; k++) {
    const g = Float32Array.from({ length: numD }, (_, i) => power(k, i * WANDER_GRID - WANDER_REACH));
    level += g.reduce((a, b) => Math.max(a, b), 0) / (count + 1);
    gains.push(g);
  }
  if (level <= 0) return null;

  // State = deviation index * numV + rate index; the rate changes by at most one grid step per block
  let score = new Float64Array(numD * numV);
  let next = new Float64Array(numD * numV);
  const from: Int8Array[] = [];
  for (let d = 0; d < numD; d++) score.fill(gains[0][d] / level, d * numV, (d + 1) * numV);
  for (let k = 1; k <= count; k++) {
    const back = new Int8Array(numD * numV);
    for (let d = 0; d < numD; d++) {
      const gain = Math.min(2, gains[k][d] / level);
      for (let v = 0; v < numV; v++) {
        const prevD = d - (v - midV);
        let best = -Infinity;
        if (prevD >= 0 && prevD < numD) {
          for (let step = -1; step <= 1; step++) {
            const u = v + step;
            if (u < 0 || u >= numV) continue;
            const s = score[prevD * numV + u] - (step === 0 ? 0 : WANDER_RATE_COST);
            if (s > best) {
              best = s;
              back[d * numV + v] = step;
            }
          }
        }
        next[d * numV + v] = best + gain;
      }
    }
    from.push(back);
    [score, next] = [next, score];
  }

  let state = 0;
  for (let i = 1; i < score.length; i++) if (score[i] > score[state]) state = i;
  const path = new Float64Array(count + 1);
  for (let k = count; k >= 0; k--) {
    const d = Math.floor(state / numV);
    const v = state % numV;
    path[k] = d * WANDER_GRID - WANDER_REACH;
    if (k > 0) state = (d - (v - midV)) * numV + v + from[k - 1][state];
  }
  if (path.every((d) => Math.abs(d) < MIN_WANDER)) return null;

  // Remove the grid steps: local straight-line fit over +-4 blocks
  return path.map((_, k) => {
    let n = 0, sx = 0, sy = 0, sxx = 0, sxy = 0;
    for (let j = Math.max(0, k - 4); j <= Math.min(count, k + 4); j++) {
      const x = j - k;
      n++;
      sx += x;
      sy += path[j];
      sxx += x * x;
      sxy += x * path[j];
    }
    const den = n * sxx - sx * sx;
    return den > 0 ? (sy * sxx - sx * sxy) / den : path[k];
  });
}

/** Largest clock error followed by the settling search (a phone recording reached ~10000 ppm for several seconds). */
const SETTLE_MAX_RATE = 12;
const SETTLE_RATE_GRID = 0.5;
/** Farthest arrival-time deviation followed by the settling search (`1400` samples = 290 ms). */
const SETTLE_REACH = 1400;
/** Cost of changing the clock rate by one grid step, relative to one full-strength UW. */
const SETTLE_TURN_COST = 0.05;

/**
 * Timing of a transmission recorded while the audio devices were still settling: no straight line fits, so
 * the arrival time is followed block by block from the preamble on (Viterbi search over arrival time and
 * clock rate). Much freer than `estimateBlockTiming`, so its result has to prove itself against that one.
 */
function trackSettlingClock(
  re: Float32Array,
  im: Float32Array,
  anchorStartSample: number,
  startFrameIdx: number,
  totalFrames: number,
  lockedBlock: number,
): BlockTiming | null {
  const nominal = AVOXA_BLOCK_SYMBOLS * OVERSAMPLE;
  const uwSpan = AVOXA_UW_SYMBOLS * OVERSAMPLE;
  const count = Math.min(totalFrames - startFrameIdx, Math.floor((re.length - anchorStartSample) / nominal));
  if (count < 12) return null;
  const numD = 2 * SETTLE_REACH + 1;
  const numV = 2 * Math.round(SETTLE_MAX_RATE / SETTLE_RATE_GRID) + 1;
  const midV = (numV - 1) >> 1;
  const gain = new Float32Array(numD);
  let score = new Float32Array(numD * numV);
  let next = new Float32Array(numD * numV);
  // The preamble or beacon fixes the boundary it was found at to within the delay spread
  const pin = (s: Float32Array): void => {
    s.fill(-1e9, 0, (SETTLE_REACH - PROFILE_HALF) * numV);
    s.fill(-1e9, (SETTLE_REACH + PROFILE_HALF + 1) * numV);
  };
  if (lockedBlock <= 0 || lockedBlock > count) pin(score);
  const from: Int8Array[] = [];
  const moveOf = (v: number, k: number): number => {
    // Half-sample rates: alternate between the two neighbouring whole steps
    const r = (v - midV) * SETTLE_RATE_GRID;
    return Math.floor(r * k + 0.25) - Math.floor(r * (k - 1) + 0.25);
  };
  for (let k = 1; k <= count; k++) {
    const center = Math.round(anchorStartSample) + k * nominal - uwSpan - SETTLE_REACH;
    let sum = 0;
    for (let d = 0; d < numD; d++) {
      const base = center + d;
      gain[d] = 0;
      if (base < 0 || base + uwSpan >= re.length) continue;
      let cr = 0;
      let ci = 0;
      let e = 0;
      for (let s = 0; s < AVOXA_UW_SYMBOLS; s++) {
        const x = re[base + s * OVERSAMPLE];
        const y = im[base + s * OVERSAMPLE];
        cr += x * AVOXA_UW_RE[s] + y * AVOXA_UW_IM[s];
        ci += y * AVOXA_UW_RE[s] - x * AVOXA_UW_IM[s];
        e += x * x + y * y;
      }
      gain[d] = (cr * cr + ci * ci) / (AVOXA_UW_SYMBOLS * e + 1e-12);
      sum += gain[d];
    }
    const floor = sum / numD;
    const back = new Int8Array(numD * numV);
    const moves = Int32Array.from({ length: numV }, (_, v) => moveOf(v, k));
    for (let d = 0; d < numD; d++) {
      const g = gain[d] - floor;
      for (let v = 0; v < numV; v++) {
        const prevD = d - moves[v];
        const at = d * numV + v;
        if (prevD < 0 || prevD >= numD) {
          next[at] = -1e9;
          continue;
        }
        const row = prevD * numV + v;
        let best = score[row];
        let step = 0;
        if (v > 0 && score[row - 1] - SETTLE_TURN_COST > best) {
          best = score[row - 1] - SETTLE_TURN_COST;
          step = -1;
        }
        if (v + 1 < numV && score[row + 1] - SETTLE_TURN_COST > best) {
          best = score[row + 1] - SETTLE_TURN_COST;
          step = 1;
        }
        back[at] = step;
        next[at] = best + g;
      }
    }
    from.push(back);
    [score, next] = [next, score];
    if (k === lockedBlock) pin(score);
  }
  let state = 0;
  for (let i = 1; i < score.length; i++) if (score[i] > score[state]) state = i;
  const raw = new Float64Array(count + 1);
  for (let k = count; k >= 0; k--) {
    const v = state % numV;
    const d = Math.floor(state / numV);
    raw[k] = d - SETTLE_REACH;
    if (k > 0) state = (d - moveOf(v, k)) * numV + v + from[k - 1][state];
  }
  const path = raw.map((_, k) => {
    // Local straight-line fit: the search only knows whole samples
    let n = 0;
    let sx = 0;
    let sy = 0;
    let sxx = 0;
    let sxy = 0;
    for (let j = Math.max(0, k - 4); j <= Math.min(count, k + 4); j++) {
      const x = j - k;
      n++;
      sx += x;
      sy += raw[j];
      sxx += x * x;
      sxy += x * raw[j];
    }
    return (sy * sxx - sx * sxy) / (n * sxx - sx * sx);
  });
  // The settled clock (median rate) is the line, everything else the deviation from it
  const rates = Array.from({ length: count }, (_, k) => path[k + 1] - path[k]).sort((a, b) => a - b);
  const slope = rates[count >> 1];
  const offset = path[count] - count * slope;
  const wander = path.map((p, k) => p - offset - k * slope);
  const starts = new Float64Array(count);
  const lineStarts = new Float64Array(count);
  let usable = 0;
  for (let k = 0; k < count; k++) {
    lineStarts[k] = Math.round(anchorStartSample) + k * (nominal + slope) + offset;
    starts[k] = lineStarts[k] + wander[k];
    const last = Math.max(starts[k], lineStarts[k]) + (AVOXA_BLOCK_SYMBOLS + 2) * OVERSAMPLE;
    const first = Math.min(starts[k], lineStarts[k]) - uwSpan;
    if (last < re.length && first >= 2) usable = k + 1;
  }
  return {
    starts: starts.subarray(0, usable),
    clockScale: 1 + slope / nominal,
    segmentStarts: [0],
    lineStarts: lineStarts.subarray(0, usable),
    wander,
  };
}

/**
 * Resamples the matched-filter output so that the arrival-time deviations `wander` disappear. The clock
 * also scaled the 1500 Hz carrier, so each time shift is undone together with its carrier phase.
 */
function straightenClock(
  re: Float32Array,
  im: Float32Array,
  timing: BlockTiming,
  wander: Float64Array,
): { readonly re: Float32Array; readonly im: Float32Array } {
  const outRe = new Float32Array(re.length);
  const outIm = new Float32Array(re.length);
  const step = AVOXA_BLOCK_SYMBOLS * OVERSAMPLE * timing.clockScale;
  const first = timing.lineStarts[0] - AVOXA_UW_SYMBOLS * OVERSAMPLE;
  for (let i = 0; i < re.length; i++) {
    // Linear between block boundaries; the first slope also covers the Super-Header before block 0
    const x = Math.max(-2, Math.min(wander.length - 1, (i - first) / step));
    const k = Math.max(0, Math.min(wander.length - 2, Math.floor(x)));
    const d = wander[k] + (x - k) * (wander[k + 1] - wander[k]);
    const [a, b] = sampleComplexCubic(re, im, i + d);
    const ph = (TWO_PI * AVOXA_CENTER_HZ * d) / AVOXA_BASEBAND_RATE;
    const c = Math.cos(ph);
    const s = Math.sin(ph);
    outRe[i] = a * c - b * s;
    outIm[i] = a * s + b * c;
  }
  return { re: outRe, im: outIm };
}

/** Residual carrier offset (`+-22 Hz` unambiguous) from both halves of every Double-UW sounder. */
function measureSounderCfo(
  re: Float32Array,
  im: Float32Array,
  starts: Float64Array,
  startFrameIdx: number,
  meta: AvoxaStreamMeta,
): number {
  const lag = AVOXA_UW_SYMBOLS * OVERSAMPLE;
  let cr = 0;
  let ci = 0;
  starts.forEach((start, k) => {
    if (!meta.isBeaconFrame(startFrameIdx + k)) return;
    const second = Math.round(start);
    if (second < lag) return;
    // The first symbols of the first copy still carry echoes of the data before it
    for (let i = second + 8 * OVERSAMPLE; i < second + lag; i++) {
      cr += re[i] * re[i - lag] + im[i] * im[i - lag];
      ci += im[i] * re[i - lag] - re[i] * im[i - lag];
    }
  });
  return (Math.atan2(ci, cr) * AVOXA_BASEBAND_RATE) / (TWO_PI * lag);
}

/**
 * Decides between the acoustic-room receiver (echoes beyond ~3.5 ms) and the short-delay HF tracker from
 * the delay profile averaged over every Double-UW sounder, counting only statistically significant taps.
 */
function hasLongEchoes(sounders: readonly SounderEstimate[]): boolean {
  if (sounders.length === 0) return false;
  const L = AVOXA_UW_SYMBOLS;
  const pdp = new Float64Array(L);
  for (const s of sounders) for (let i = 0; i < L; i++) pdp[i] += (s.re[i] ** 2 + s.im[i] ** 2) / sounders.length;
  const quiet = Array.from(pdp).sort((a, b) => a - b).slice(0, QUIET_TAPS);
  const spread = 1 / Math.sqrt(sounders.length);
  const floor = quiet.reduce((a, b) => a + b, 0) / QUIET_TAPS / Math.max(QUIET_TAP_BIAS, 1 - 1.1 * spread);
  let long = 0;
  let total = 0;
  for (let i = 0; i < L; i++) {
    const p = Math.max(0, pdp[i] - floor);
    total += p;
    if (i >= FIRST_LONG_TAP && i <= 31 && pdp[i] > floor * (1 + 3 * spread)) long += p;
  }
  return long > LONG_ECHO_POWER_RATIO * total;
}

interface SounderEstimate {
  /** Block index the sounder belongs to (`-1` = Super-Header). */
  readonly k: number;
  readonly re: Float32Array;
  readonly im: Float32Array;
  readonly noiseVar: number;
}

function collectSounders(
  matchedRe: Float32Array,
  matchedIm: Float32Array,
  timing: BlockTiming,
  startFrameIdx: number,
  meta: AvoxaStreamMeta,
): SounderEstimate[] {
  const { starts, clockScale } = timing;
  const out: SounderEstimate[] = [];
  const add = (k: number, pos: number): void => {
    if (pos - PRECURSOR_SYMS * OVERSAMPLE < 0 || pos + AVOXA_UW_SYMBOLS * OVERSAMPLE >= matchedRe.length) return;
    const e = estimateDoubleUwChannel256(matchedRe, matchedIm, pos, clockScale);
    out.push({ k, re: e.rawTapsRe, im: e.rawTapsIm, noiseVar: e.noiseVar });
  };
  if (startFrameIdx === 0) add(-1, starts[0] - AVOXA_BLOCK_SYMBOLS * OVERSAMPLE * clockScale);
  for (let k = 0; k < starts.length; k++) if (meta.isBeaconFrame(startFrameIdx + k)) add(k, starts[k]);
  return out;
}

interface EqualizedStream {
  readonly blocks: DemodulatedFrameBlock[];
  readonly rotationPerBlock: number;
}

/**
 * Pass 2 for HF / cable channels: the smoothed channel at the UWs on both sides of a block is linearly
 * interpolated, and the block is equalized in `SEGMENTS` time slices so fading inside it is followed.
 */
function equalizeShortChannelStream(
  matchedRe: Float32Array,
  matchedIm: Float32Array,
  starts: Float64Array,
  clockScale: number,
  startFrameIdx: number,
  meta: AvoxaStreamMeta,
): EqualizedStream {
  const SEGMENTS = 5;
  const symStep = OVERSAMPLE * clockScale;
  const numBlocks = starts.length;
  const sampleUw = (start: number, cyclic: boolean): UwObservation => {
    const re = new Float64Array(AVOXA_UW_SYMBOLS);
    const im = new Float64Array(AVOXA_UW_SYMBOLS);
    for (let s = 0; s < AVOXA_UW_SYMBOLS; s++) {
      const [a, b] = sampleComplexCubic(matchedRe, matchedIm, start + s * symStep);
      re[s] = a;
      im[s] = b;
    }
    return { re, im, cyclic };
  };
  // Boundary k = UW just before block k; boundary numBlocks = UW ending the last block
  const uws: UwObservation[][] = [];
  for (let k = 0; k <= numBlocks; k++) {
    const list = [
      k < numBlocks
        ? sampleUw(starts[k] - AVOXA_UW_SYMBOLS * symStep, false)
        : sampleUw(starts[k - 1] + AVOXA_DATA_SYMBOLS * symStep, false),
    ];
    if (k < numBlocks && meta.isBeaconFrame(startFrameIdx + k)) list.push(sampleUw(starts[k], true));
    uws.push(list);
  }
  const track = trackShortChannel(uws, AVOXA_UW_RE, AVOXA_UW_IM);
  const responses = track.tapsRe.map((re, k) => shortTapsToResponse(re, track.tapsIm[k]));

  const N = AVOXA_BLOCK_SYMBOLS;
  const blocks: DemodulatedFrameBlock[] = [];
  const yRe = new Float32Array(N);
  const yIm = new Float32Array(N);
  const xRe = new Float32Array(N);
  const xIm = new Float32Array(N);
  const wRe = new Float32Array(N);
  const wIm = new Float32Array(N);

  for (let k = 0; k < numBlocks; k++) {
    const inPow = new Float32Array(N);
    for (let m = 0; m < N; m++) {
      const [a, b] = sampleComplexCubic(matchedRe, matchedIm, starts[k] + (m - PRECURSOR_SYMS) * symStep);
      yRe[m] = a;
      yIm[m] = b;
      inPow[m] = a * a + b * b;
    }
    fftInPlace(yRe, yIm, false);

    const h0 = responses[k];
    const h1 = responses[k + 1];
    const errVar = 0.5 * (track.errVar[k] + track.errVar[k + 1]);
    const n0 = 0.5 * (track.noiseVar[k] + track.noiseVar[k + 1]) + errVar;
    const dataRe = new Float32Array(AVOXA_DATA_SYMBOLS);
    const dataIm = new Float32Array(AVOXA_DATA_SYMBOLS);
    const symbolSnr = new Float32Array(AVOXA_DATA_SYMBOLS);

    // Static crashes hit a few ms of the block: find them from received power in excess of signal + noise
    let p0 = 0;
    let p1 = 0;
    for (let q = 0; q < N; q++) {
      p0 += (h0.re[q] ** 2 + h0.im[q] ** 2) / N;
      p1 += (h1.re[q] ** 2 + h1.im[q] ** 2) / N;
    }

    for (let seg = 0; seg < SEGMENTS; seg++) {
      const from = Math.round((seg * AVOXA_DATA_SYMBOLS) / SEGMENTS);
      const to = Math.round(((seg + 1) * AVOXA_DATA_SYMBOLS) / SEGMENTS);
      const alpha = (0.5 * (from + to) + 18) / N;
      let g0r = 0, g0i = 0, g1r = 0, g1i = 0, wPow = 0, whPow = 0;
      for (let q = 0; q < N; q++) {
        const hr = (1 - alpha) * h0.re[q] + alpha * h1.re[q];
        const hi = (1 - alpha) * h0.im[q] + alpha * h1.im[q];
        const magSq = hr * hr + hi * hi;
        const den = magSq + n0;
        const wr = hr / den;
        const wi = -hi / den;
        wRe[q] = wr;
        wIm[q] = wi;
        wPow += (wr * wr + wi * wi) / N;
        whPow += (magSq / den) ** 2 / N;
        g0r += (wr * h0.re[q] - wi * h0.im[q]) / N;
        g0i += (wr * h0.im[q] + wi * h0.re[q]) / N;
        g1r += (wr * h1.re[q] - wi * h1.im[q]) / N;
        g1i += (wr * h1.im[q] + wi * h1.re[q]) / N;
        xRe[q] = yRe[q] * wr - yIm[q] * wi;
        xIm[q] = yRe[q] * wi + yIm[q] * wr;
      }
      fftInPlace(xRe, xIm, true);
      const gmr = (1 - alpha) * g0r + alpha * g1r;
      const gmi = (1 - alpha) * g0i + alpha * g1i;
      const isi = Math.max(0, whPow - gmr * gmr - gmi * gmi);
      for (let m = from; m < to; m++) {
        const a = (m + 18) / N;
        const gr = (1 - a) * g0r + a * g1r;
        const gi = (1 - a) * g0i + a * g1i;
        const gSq = Math.max(1e-9, gr * gr + gi * gi);
        const zr = xRe[m + PRECURSOR_SYMS];
        const zi = xIm[m + PRECURSOR_SYMS];
        dataRe[m] = (zr * gr + zi * gi) / gSq;
        dataIm[m] = (zi * gr - zr * gi) / gSq;
        // Local burst noise in excess of expected signal + noise power (+-5 symbols)
        let loc = 0;
        for (let j = m - 5; j <= m + 5; j++) loc += inPow[Math.max(0, Math.min(N - 1, j + PRECURSOR_SYMS))] / 11;
        const expected = (1 - a) * p0 + a * p1 + n0;
        const burst = loc > 2.6 * expected ? loc - expected : 0;
        symbolSnr[m] = gSq / Math.max(1e-9, isi + (n0 + burst) * wPow);
      }
    }
    blocks.push(makeBlock(startFrameIdx + k, dataRe, dataIm, symbolSnr));
  }
  return { blocks, rotationPerBlock: track.rotationPerBlock };
}

function makeBlock(
  frameIndex: number,
  dataRe: Float32Array,
  dataIm: Float32Array,
  symbolSnr: Float32Array,
): DemodulatedFrameBlock {
  let noise = 0;
  for (let m = 0; m < symbolSnr.length; m++) noise += 1 / Math.max(1e-4, symbolSnr[m]);
  const frameSnrDb = Math.max(-10, Math.min(42, -10 * Math.log10(noise / symbolSnr.length)));
  return { frameIndex, dataRe, dataIm, symbolSnr, frameSnrDb };
}

/**
 * Pass 2 for acoustic rooms (echoes up to 20 ms, longer than one UW can resolve next to data): the 36-tap
 * response comes from Double-UW sounders, averaged over neighbouring beacons, and the UWs around each
 * block track the common gain / phase in between.
 */
function equalizeLongEchoStream(
  matchedRe: Float32Array,
  matchedIm: Float32Array,
  starts: Float64Array,
  clockScale: number,
  startFrameIdx: number,
  /** Index of `starts[0]` in the numbering used by `sounders[].k`. */
  firstBlock: number,
  sounders: readonly SounderEstimate[],
): EqualizedStream {
  const numBlocks = starts.length;
  const blockStep = AVOXA_BLOCK_SYMBOLS * OVERSAMPLE * clockScale;

  const blocks: DemodulatedFrameBlock[] = [];
  let rotRe = 0;
  let rotIm = 0;
  const cache = new Map<number, ChannelResponse>();
  const channelNear = (k: number): ChannelResponse => {
    let ref = 0;
    for (let i = 1; i < sounders.length; i++) if (Math.abs(sounders[i].k - k) < Math.abs(sounders[ref].k - k)) ref = i;
    let hit = cache.get(ref);
    if (!hit) {
      hit = averageSounders(sounders, ref);
      cache.set(ref, hit);
    }
    return hit;
  };

  const errHistory: Array<{ readonly out: { dataRe: Float32Array; dataIm: Float32Array }; readonly mse: number; readonly gain: Float32Array }> = [];
  for (let k = 0; k < numBlocks; k++) {
    const ch = channelNear(firstBlock + k);
    const eq = equalizeBlock256(matchedRe, matchedIm, starts[k], clockScale, ch.HRe, ch.HIm, ch.noiseVar);
    const [cEndRe, cEndIm] = correlateUw(eq.uwRe, eq.uwIm);
    let cStartRe = cEndRe;
    let cStartIm = cEndIm;
    if ((k > 0 || firstBlock === 0) && starts[k] - blockStep - AVOXA_UW_SYMBOLS * OVERSAMPLE >= 2) {
      const prev = equalizeBlock256(matchedRe, matchedIm, starts[k] - blockStep, clockScale, ch.HRe, ch.HIm, ch.noiseVar);
      [cStartRe, cStartIm] = correlateUw(prev.uwRe, prev.uwIm);
      rotRe += cEndRe * cStartRe + cEndIm * cStartIm;
      rotIm += cEndIm * cStartRe - cEndRe * cStartIm;
    }
    // Error of the UW around its own mean gain (1 complex degree of freedom removed)
    let err = 0;
    for (let s = 0; s < AVOXA_UW_SYMBOLS; s++) {
      const er = eq.uwRe[s] - (cEndRe * AVOXA_UW_RE[s] - cEndIm * AVOXA_UW_IM[s]);
      const ei = eq.uwIm[s] - (cEndRe * AVOXA_UW_IM[s] + cEndIm * AVOXA_UW_RE[s]);
      err += (er * er + ei * ei) / (AVOXA_UW_SYMBOLS - 1);
    }
    const magStart = Math.hypot(cStartRe, cStartIm);
    const magEnd = Math.hypot(cEndRe, cEndIm);
    const phStart = Math.atan2(cStartIm, cStartRe);
    let dPh = Math.atan2(cEndIm, cEndRe) - phStart;
    while (dPh > Math.PI) dPh -= TWO_PI;
    while (dPh < -Math.PI) dPh += TWO_PI;

    const dataRe = new Float32Array(AVOXA_DATA_SYMBOLS);
    const dataIm = new Float32Array(AVOXA_DATA_SYMBOLS);
    const gain = new Float32Array(AVOXA_DATA_SYMBOLS);
    for (let m = 0; m < AVOXA_DATA_SYMBOLS; m++) {
      const alpha = (m + 18) / AVOXA_BLOCK_SYMBOLS;
      const mag = Math.max(0.05, (1 - alpha) * magStart + alpha * magEnd);
      const ph = phStart + alpha * dPh;
      const c = Math.cos(ph) / mag;
      const s = Math.sin(ph) / mag;
      dataRe[m] = eq.dataRe[m] * c + eq.dataIm[m] * s;
      dataIm[m] = eq.dataIm[m] * c - eq.dataRe[m] * s;
      gain[m] = mag;
    }
    errHistory.push({ out: { dataRe, dataIm }, mse: err, gain });
  }
  // 36 symbols give a noisy error estimate: pool it over neighbouring blocks (median, robust to crashes)
  for (let k = 0; k < numBlocks; k++) {
    const win: number[] = [];
    for (let j = Math.max(0, k - 3); j <= Math.min(numBlocks - 1, k + 3); j++) win.push(errHistory[j].mse);
    win.sort((a, b) => a - b);
    const pooled = win[win.length >> 1];
    const own = errHistory[k].mse;
    const mse = Math.max(1e-5, own > 2.5 * pooled ? own : pooled);
    const { out, gain } = errHistory[k];
    const symbolSnr = new Float32Array(AVOXA_DATA_SYMBOLS);
    for (let m = 0; m < AVOXA_DATA_SYMBOLS; m++) symbolSnr[m] = (gain[m] * gain[m]) / mse;
    blocks.push(makeBlock(startFrameIdx + k, out.dataRe, out.dataIm, symbolSnr));
  }
  return { blocks, rotationPerBlock: Math.atan2(rotIm, rotRe) };
}

interface ChannelResponse {
  readonly HRe: Float32Array;
  readonly HIm: Float32Array;
  readonly noiseVar: number;
}

/** Phase-aligned average of the sounders around `ref`, weighted by how similar they are to it, then Wiener-shrunk per tap. */
function averageSounders(
  list: readonly SounderEstimate[],
  ref: number,
): ChannelResponse {
  const L = AVOXA_UW_SYMBOLS;
  const r0 = list[ref];
  const sumRe = new Float64Array(L);
  const sumIm = new Float64Array(L);
  let wSum = 0;
  let wSqNoise = 0;
  let noiseVar = 0;
  let e0 = 0;
  for (let i = 0; i < L; i++) e0 += r0.re[i] ** 2 + r0.im[i] ** 2;
  for (let j = Math.max(0, ref - 3); j <= Math.min(list.length - 1, ref + 3); j++) {
    const s = list[j];
    let cr = 0, ci = 0, e = 0;
    for (let i = 0; i < L; i++) {
      cr += r0.re[i] * s.re[i] + r0.im[i] * s.im[i];
      ci += r0.im[i] * s.re[i] - r0.re[i] * s.im[i];
      e += s.re[i] ** 2 + s.im[i] ** 2;
    }
    const mag = Math.max(1e-12, Math.hypot(cr, ci));
    const coherence = (mag * mag) / Math.max(1e-18, e * e0);
    // A moved microphone decorrelates the room response: such sounders must not blur the estimate
    const w = j === ref ? 1 : Math.max(0, Math.min(1, (coherence - 0.7) / 0.2));
    if (w <= 0) continue;
    const g = mag / Math.max(1e-12, e); // gain-align (receiver AGC)
    const ur = (cr / mag) * g;
    const ui = (ci / mag) * g;
    for (let i = 0; i < L; i++) {
      sumRe[i] += w * (s.re[i] * ur - s.im[i] * ui);
      sumIm[i] += w * (s.re[i] * ui + s.im[i] * ur);
    }
    wSum += w;
    wSqNoise += w * w * s.noiseVar * g * g;
    noiseVar += w * s.noiseVar * g * g;
  }
  noiseVar /= wSum;
  const tapNoise = wSqNoise / (wSum * wSum) / L;
  const HRe = new Float32Array(AVOXA_BLOCK_SYMBOLS);
  const HIm = new Float32Array(AVOXA_BLOCK_SYMBOLS);
  let residual = 0;
  for (let i = 0; i < L; i++) {
    const re = sumRe[i] / wSum;
    const im = sumIm[i] / wSum;
    const p = re * re + im * im;
    const keep = Math.max(0, p - tapNoise) / Math.max(1e-18, p);
    residual += tapNoise * keep;
    const bin = i < 32 ? i : AVOXA_BLOCK_SYMBOLS - L + i;
    HRe[bin] = re * keep;
    HIm[bin] = im * keep;
  }
  fftInPlace(HRe, HIm, false);
  return { HRe, HIm, noiseVar: noiseVar + residual };
}

/** Residual carrier offset the equalizers follow on their own (half a turn per block is `3.1 Hz`). */
const MAX_TRACKED_CFO_HZ = 2.5;

/** Pass 2 for every gap-free stretch, with the equalizer that suits the echo length. */
function equalizeStream(
  re: Float32Array,
  im: Float32Array,
  timing: BlockTiming,
  startFrameIdx: number,
  meta: AvoxaStreamMeta,
): {
  readonly frames: DemodulatedFrameBlock[];
  readonly rotationSum: number;
  /** Sum of `log2(1 + SNR)` over all symbols: what the signal can carry as received. */
  readonly information: number;
} {
  const { starts, clockScale, segmentStarts } = timing;
  const sounders = collectSounders(re, im, timing, startFrameIdx, meta);
  const longEcho = hasLongEchoes(sounders);
  const frames: DemodulatedFrameBlock[] = [];
  let rotationSum = 0;
  segmentStarts.forEach((from, i) => {
    const part = starts.subarray(from, segmentStarts[i + 1] ?? starts.length);
    const firstFrame = startFrameIdx + from;
    const eq = longEcho
      ? equalizeLongEchoStream(re, im, part, clockScale, firstFrame, from, sounders)
      : equalizeShortChannelStream(re, im, part, clockScale, firstFrame, meta);
    frames.push(...eq.blocks);
    rotationSum += eq.rotationPerBlock * part.length;
  });
  let information = 0;
  for (const { symbolSnr } of frames) for (const snr of symbolSnr) information += Math.log2(1 + snr);
  return { frames, rotationSum, information };
}

/** Where a transmission starts in the buffer and how it is tuned. */
export interface AvoxaSignalLock {
  readonly header: AvoxaMicroHeader;
  readonly cfoHz: number;
  /** Baseband sample of the first data symbol of block `startFrameIdx`. */
  readonly anchorSample: number;
  readonly startFrameIdx: number;
  readonly lateJoin: boolean;
  /** Chirp correlation metric (`0` for Late-Join). */
  readonly preambleMetric: number;
}

/**
 * Finds a transmission: Dual-Chirp preamble first, then (unless `preambleOnly`) blind mid-stream
 * Late-Join. A lock always has a CRC-checked header; the chirp detector alone also "finds" noise.
 */
export function acquireAvoxaSignal(
  bbRe: Float32Array,
  bbIm: Float32Array,
  preambleOnly = false,
): AvoxaSignalLock | null {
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

      // A settling audio device runs up to 1% off-speed, which shifts the carrier by the same ratio and lets
      // the symbol timing slip within the header block: second try with the clock the offset implies
      let candHdr: AvoxaMicroHeader | null = null;
      for (const clock of [1.0, 1 - cfoHz / AVOXA_CENTER_HZ]) {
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
        const ch = estimateDoubleUwChannel256(matchedRefined.re, matchedRefined.im, superDataLocal, clock);
        const eqSuper = equalizeBlock256(
          matchedRefined.re,
          matchedRefined.im,
          superDataLocal,
          clock,
          ch.HRe,
          ch.HIm,
          ch.noiseVar,
        );
        candHdr = decodeMicroHeaderSymbols(
          eqSuper.dataRe,
          eqSuper.dataIm,
          AVOXA_UW_SYMBOLS,
          5,
        );
        if (candHdr && candHdr.beaconSlot === AVOXA_PREAMBLE_SLOT) break;
      }
      if (candHdr && candHdr.beaconSlot === AVOXA_PREAMBLE_SLOT) {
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
          const bHdr = decodeBeaconHeader(bEq.dataRe, bEq.dataIm);
          if (bHdr && bHdr.beaconSlot === bSlot) {
            const agree = decodedBeacons.find((prev) => sameFormat(prev, bHdr));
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
  if (!header) {
    if (preambleOnly) return null;
    const lj = detectLateJoinBeacon(bbRe, bbIm);
    if (!lj) return null;
    header = lj.header;
    cfoHz = lj.cfoHz;
    const beaconFrameIdx = lj.header.beaconSlot * 10 + 9;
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
  }

  return {
    header,
    cfoHz,
    anchorSample: anchorStartSample,
    startFrameIdx,
    lateJoin,
    preambleMetric: lateJoin || !chirpDet ? 0 : chirpDet.metric,
  };
}

/** Shifts baseband down by `cfoHz`. */
function derotate(re: Float32Array, im: Float32Array, cfoHz: number): { re: Float32Array; im: Float32Array } {
  const outRe = new Float32Array(re.length);
  const outIm = new Float32Array(re.length);
  for (let i = 0; i < re.length; i++) {
    const ph = (-TWO_PI * cfoHz * i) / AVOXA_BASEBAND_RATE;
    const c = Math.cos(ph);
    const s = Math.sin(ph);
    outRe[i] = re[i] * c - im[i] * s;
    outIm[i] = re[i] * s + im[i] * c;
  }
  return { re: outRe, im: outIm };
}

/** Demodulates and equalizes every block of a locked transmission that is in the buffer so far. */
export function receiveLockedAvoxa(
  bbRe: Float32Array,
  bbIm: Float32Array,
  lock: AvoxaSignalLock,
  modeMeta: AvoxaStreamMeta,
): AvoxaModemRxResult | null {
  const { header, startFrameIdx, lateJoin, anchorSample: anchorStartSample } = lock;
  let cfoHz = lock.cfoHz;

  // 3. Derotate the entire stream, matched-filter it once and find its block-timing line (pass 1)
  const matchedAt = (cfo: number) => {
    const { re, im } = derotate(bbRe, bbIm, cfo);
    return convolveComplexSymmetric(re, im, RRC_TAPS);
  };
  const align = (cfo: number) => {
    const matched = matchedAt(cfo);
    const timing = estimateBlockTiming(matched.re, matched.im, anchorStartSample, startFrameIdx, modeMeta.totalFrames);
    return timing && timing.starts.length > 0 ? { matched, timing } : null;
  };
  let aligned = align(cfoHz);
  if (!aligned) return null;
  // The preamble alone can be one block-phase turn (6.25 Hz) off, e.g. while the audio devices settle
  const cfoError = measureSounderCfo(aligned.matched.re, aligned.matched.im, aligned.timing.starts, startFrameIdx, modeMeta);
  if (Math.abs(cfoError) > MAX_TRACKED_CFO_HZ) {
    const corrected = align(cfoHz + cfoError);
    if (corrected) {
      cfoHz += cfoError;
      aligned = corrected;
    }
  }

  // 4. Second pass: channel estimation from every UW of the transmission, then equalization
  const { matched, timing } = aligned;
  let received = equalizeStream(matched.re, matched.im, timing, startFrameIdx, modeMeta);
  if (timing.wander) {
    // Fading paths can imitate clock wander, so the straightened signal has to prove itself
    const straight = straightenClock(matched.re, matched.im, timing, timing.wander);
    const line: BlockTiming = { ...timing, starts: timing.lineStarts, segmentStarts: [0] };
    const candidate = equalizeStream(straight.re, straight.im, line, startFrameIdx, modeMeta);
    if (candidate.information > 1.1 * received.information) received = candidate;
  }
  let used = timing;
  // Devices still settling: only tried when many blocks came out unusable, and it must clearly win
  const unusable = received.frames.filter((f) => f.frameSnrDb < AVOXA_MIN_USABLE_SNR_DB).length;
  if (unusable > 0.1 * received.frames.length) {
    const raw = matchedAt(lock.cfoHz);
    const lockedBlock = lateJoin ? header.beaconSlot * AVOXA_BEACON_PERIOD + 9 - startFrameIdx : 0;
    const settling = trackSettlingClock(raw.re, raw.im, anchorStartSample, startFrameIdx, modeMeta.totalFrames, lockedBlock);
    if (settling?.wander) {
      const line: BlockTiming = { ...settling, starts: settling.lineStarts };
      const straight = straightenClock(raw.re, raw.im, settling, settling.wander);
      const residual = measureSounderCfo(straight.re, straight.im, line.starts, startFrameIdx, modeMeta);
      const centered = derotate(straight.re, straight.im, residual);
      const candidate = equalizeStream(centered.re, centered.im, line, startFrameIdx, modeMeta);
      if (candidate.information > 1.2 * received.information) {
        received = candidate;
        used = settling;
        cfoHz = lock.cfoHz + residual;
      }
    }
  }
  const { frames, rotationSum } = received;
  const { starts, clockScale } = used;

  let snrAcc = 0;
  for (const fr of frames) snrAcc += fr.frameSnrDb;
  const avgSnrDb = snrAcc / frames.length;
  const finalCfoHz = cfoHz + rotationSum / starts.length / (TWO_PI * 0.16);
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

/**
 * Demodulates and equalizes an entire received Avoxa baseband stream (`4800 Hz`),
 * handling both normal Dual-Chirp preamble acquisition and blind mid-stream Late-Join!
 */
export function receiveAvoxaBaseband(
  bbRe: Float32Array,
  bbIm: Float32Array,
  totalFramesForModeLookup: (hdr: AvoxaMicroHeader) => AvoxaStreamMeta | null,
): AvoxaModemRxResult | null {
  const lock = acquireAvoxaSignal(bbRe, bbIm);
  const modeMeta = lock && totalFramesForModeLookup(lock.header);
  return modeMeta ? receiveLockedAvoxa(bbRe, bbIm, lock, modeMeta) : null;
}
