import { FmDemodulator, designKaiserLowPass } from '../filters';
import { getRowShiftMs } from '../rowShift';
import type { ImageBuffer } from '../types';
import {
  WEFAX_APT_START_COLOR_HZ,
  WEFAX_APT_START_IOC288_HZ,
  WEFAX_APT_START_IOC576_HZ,
  WEFAX_APT_STOP_HZ,
  WEFAX_FREQ_BLACK,
  WEFAX_FREQ_CENTER,
  WEFAX_FREQ_DEVIATION,
  WEFAX_FREQ_STORAGE_SCALE,
  WEFAX_FREQ_WHITE,
  WEFAX_MAX_LINES,
  WEFAX_PHASING_PULSE_RATIO,
  WEFAX_TARGET_STORE_RATE_HZ,
  getWefaxWidth,
  grayscaleToImageBuffer,
  rgbToImageBuffer,
} from './types';
import type {
  WefaxAutoSlantResult,
  WefaxColorLineShift,
  WefaxDecodedFrame,
  WefaxDecoderCallbacks,
  WefaxDecoderOptions,
  WefaxDecoderStatus,
  WefaxIoc,
  WefaxLpm,
  WefaxRedrawAdjustments,
  WefaxState,
} from './types';

const TWO_PI = 2 * Math.PI;
const MAX_PHASING_SLANT_PPM = 1000;
const MAX_WEFAX_AUTO_SLANT_DELTA_PPM = 600;
const MAX_WEFAX_TOTAL_SLANT_PPM = 3000;

function clampByte(v: number): number {
  return v <= 0 ? 0 : v >= 255 ? 255 : Math.round(v);
}

/** Maps demodulated WEFAX frequency (1500..2300 Hz) to 8-bit grayscale [0..255]. */
export function wefaxFreqToLevel(freqHz: number): number {
  const norm = (freqHz - WEFAX_FREQ_BLACK) / (WEFAX_FREQ_WHITE - WEFAX_FREQ_BLACK);
  return clampByte(norm * 255);
}

/**
 * Evaluates a single Goertzel bin magnitude-squared on a pre-windowed zero-mean buffer.
 */
function goertzelMagSq(samples: Float32Array, len: number, targetHz: number, sampleRate: number): number {
  const omega = (TWO_PI * targetHz) / sampleRate;
  const coeff = 2 * Math.cos(omega);
  let s1 = 0;
  let s2 = 0;
  for (let i = 0; i < len; i++) {
    const s0 = samples[i] + coeff * s1 - s2;
    s2 = s1;
    s1 = s0;
  }
  return s1 * s1 + s2 * s2 - coeff * s1 * s2;
}

/**
 * Sliding-window Hann-windowed Goertzel APT detector for 200 Hz (Color Start),
 * 300 Hz (IOC 576 Start), 675 Hz (IOC 288 Start), and 450 Hz (Stop) square-wave FM modulation.
 */
class AptToneDetector {
  readonly sampleRate: number;
  readonly winLen: number;
  readonly hopLen: number;

  private readonly hann: Float32Array;
  private readonly sumW: number;
  private readonly sumW2: number;
  private readonly ring: Float32Array;
  private readonly work: Float32Array;
  private ringPos = 0;
  private filled = 0;
  private hopCounter = 0;

  // Off-target reference bins including tight 405/495 Hz shoulders around 450 Hz Stop
  // and clean spacing around 200/300/675 Hz Start bins to reject broadband image textures.
  private static readonly REF_BINS = [135, 255, 375, 405, 495, 560, 780] as const;

  constructor(sampleRate: number) {
    this.sampleRate = sampleRate;
    this.winLen = Math.max(128, Math.round(0.1 * sampleRate)); // 100 ms window
    this.hopLen = Math.max(64, Math.round(0.05 * sampleRate)); // 50 ms hop
    this.hann = new Float32Array(this.winLen);
    let sw = 0;
    let sw2 = 0;
    for (let i = 0; i < this.winLen; i++) {
      const w = 0.5 * (1 - Math.cos((TWO_PI * i) / (this.winLen - 1)));
      this.hann[i] = w;
      sw += w;
      sw2 += w * w;
    }
    this.sumW = sw;
    this.sumW2 = sw2;
    this.ring = new Float32Array(this.winLen);
    this.work = new Float32Array(this.winLen);
  }

  reset(): void {
    this.ring.fill(WEFAX_FREQ_CENTER);
    this.ringPos = 0;
    this.filled = 0;
    this.hopCounter = 0;
  }

  /**
   * Pushes one demodulated frequency sample. Returns a classification every `hopLen` samples
   * (50 ms), or `undefined` between hops.
   */
  push(freqHz: number): 200 | 300 | 675 | 450 | null | undefined {
    this.ring[this.ringPos] = freqHz;
    if (++this.ringPos >= this.winLen) this.ringPos = 0;
    if (this.filled < this.winLen) this.filled++;

    if (++this.hopCounter < this.hopLen) return undefined;
    this.hopCounter = 0;
    if (this.filled < this.winLen) return null;

    return this.classifyWindow();
  }

  private classifyWindow(): 200 | 300 | 675 | 450 | null {
    const n = this.winLen;
    const ring = this.ring;
    const hann = this.hann;
    const work = this.work;
    let idx = this.ringPos;

    // 1. Normalize around 1900 Hz and compute DC mean
    let mean = 0;
    for (let i = 0; i < n; i++) {
      let x = (ring[idx] - WEFAX_FREQ_CENTER) / WEFAX_FREQ_DEVIATION;
      if (x < -1.5) x = -1.5;
      else if (x > 1.5) x = 1.5;
      work[i] = x;
      mean += x;
      if (++idx >= n) idx = 0;
    }
    mean /= n;

    // 2. Apply Hann window & measure total AC variance
    let weightedEnergy = 0;
    for (let i = 0; i < n; i++) {
      const xw = (work[i] - mean) * hann[i];
      work[i] = xw;
      weightedEnergy += xw * xw;
    }
    const varAc = weightedEnergy / this.sumW2;
    if (varAc < 0.08) return null;

    const invSumWSq = 1 / (this.sumW * this.sumW);
    const p200 = 2 * goertzelMagSq(work, n, WEFAX_APT_START_COLOR_HZ, this.sampleRate) * invSumWSq;
    const p300 = 2 * goertzelMagSq(work, n, WEFAX_APT_START_IOC576_HZ, this.sampleRate) * invSumWSq;
    const p450 = 2 * goertzelMagSq(work, n, WEFAX_APT_STOP_HZ, this.sampleRate) * invSumWSq;
    const p675 = 2 * goertzelMagSq(work, n, WEFAX_APT_START_IOC288_HZ, this.sampleRate) * invSumWSq;

    let maxRef = 0;
    for (let r = 0; r < AptToneDetector.REF_BINS.length; r++) {
      const pr = 2 * goertzelMagSq(work, n, AptToneDetector.REF_BINS[r], this.sampleRate) * invSumWSq;
      if (pr > maxRef) maxRef = pr;
    }

    // Identify dominant APT tone
    let domTone: 200 | 300 | 675 | 450 = 300;
    let domPower = p300;
    let secondPower = Math.max(p200, p450, p675, maxRef);

    if (p200 > domPower) {
      domTone = 200;
      domPower = p200;
      secondPower = Math.max(p300, p450, p675, maxRef);
    }
    if (p450 > domPower) {
      domTone = 450;
      domPower = p450;
      secondPower = Math.max(p200, p300, p675, maxRef);
    }
    if (p675 > domPower) {
      domTone = 675;
      domPower = p675;
      secondPower = Math.max(p200, p300, p450, maxRef);
    }

    // Normalized sinusoid amplitude (clean +-1 square wave fundamental = 4/pi ~= 1.273)
    const amp = Math.sqrt(2 * domPower);
    const tonality = domPower / (varAc + 1e-9);

    if (amp >= 0.42 && tonality >= 0.28 && domPower >= 3.5 * (secondPower + 1e-6)) {
      return domTone;
    }
    return null;
  }
}

/**
 * Anti-aliased symmetric FIR decimator from `demodRate` (~11-12 kHz) down to
 * compact `storeSampleRate` (~3.7-4.0 kHz) stored as 0.1 Hz `Int16` fixed-point.
 */
class CompactFreqDecimator {
  readonly decim: number;
  readonly inputRate: number;
  readonly outputRate: number;
  readonly groupDelayInSamples: number;

  private readonly taps: Float32Array;
  private readonly len: number;
  private readonly half: number;
  private readonly ring: Float32Array;
  private pos = 0;
  private counter = 0;

  constructor(inputRate: number) {
    this.inputRate = inputRate;
    this.decim = Math.max(1, Math.round(inputRate / WEFAX_TARGET_STORE_RATE_HZ));
    this.outputRate = inputRate / this.decim;
    if (this.decim === 1) {
      this.len = 1;
      this.half = 0;
      this.taps = new Float32Array([1]);
    } else {
      this.len = this.decim * 2 + 1; // e.g. 7-tap linear-phase FIR for decim=3
      this.half = (this.len - 1) >> 1;
      this.taps = designKaiserLowPass(0.42 * this.outputRate, inputRate, this.len, 2.0);
    }
    this.groupDelayInSamples = this.half;
    this.ring = new Float32Array(this.len);
    this.ring.fill(WEFAX_FREQ_CENTER);
  }

  reset(): void {
    this.ring.fill(WEFAX_FREQ_CENTER);
    this.pos = 0;
    this.counter = 0;
  }

  /** Converts an absolute `demodRate` sample index to the exact fractional `storeSampleRate` index. */
  demodToStoreIndex(demodAbsIdx: number): number {
    return (demodAbsIdx + this.groupDelayInSamples - (this.decim - 1)) / this.decim;
  }

  /**
   * Pushes one `demodRate` frequency sample. Returns the quantized `Int16` deci-Hz value
   * when a decimated output sample is ready, or `null` otherwise.
   */
  push(freqHz: number): number | null {
    this.ring[this.pos] = freqHz;
    if (++this.counter < this.decim) {
      if (++this.pos >= this.len) this.pos = 0;
      return null;
    }
    this.counter = 0;

    let acc: number;
    if (this.len === 1) {
      acc = freqHz;
    } else {
      let cIdx = this.pos - this.half;
      if (cIdx < 0) cIdx += this.len;
      acc = this.taps[this.half] * this.ring[cIdx];
      let idxA = this.pos;
      let idxB = this.pos + 1;
      if (idxB >= this.len) idxB = 0;
      for (let k = 0; k < this.half; k++) {
        acc += this.taps[k] * (this.ring[idxA] + this.ring[idxB]);
        if (--idxA < 0) idxA = this.len - 1;
        if (++idxB >= this.len) idxB = 0;
      }
    }

    if (++this.pos >= this.len) this.pos = 0;

    const clamped = acc < 600 ? 600 : acc > 3000 ? 3000 : acc;
    return Math.round(clamped * WEFAX_FREQ_STORAGE_SCALE);
  }
}

/**
 * Samples a single WEFAX grayscale scanline from the compact `Int16Array` (0.1 Hz units).
 * Uses linear interpolation when `samplesPerPixel <= 1.25` (preserving crisp 1-px IOC 576 lines)
 * and exact fractional box-averaging when oversampled (`samplesPerPixel > 1.25`).
 */
function sampleWefaxScanline(
  rawFreqDeciHz: Int16Array,
  validLen: number,
  rowStart: number,
  lineSamples: number,
  width: number,
  outRow: Uint8Array,
  outOffset = 0,
): void {
  if (validLen <= 0 || width <= 0) {
    outRow.fill(0, outOffset, outOffset + width);
    return;
  }

  const invScale = 1 / WEFAX_FREQ_STORAGE_SCALE;
  const maxIdx = validLen - 1;
  const spp = lineSamples / width;

  if (spp <= 1.25) {
    for (let x = 0; x < width; x++) {
      const pos = rowStart + (x + 0.5) * spp;
      let freq: number;
      if (pos <= 0) {
        freq = rawFreqDeciHz[0] * invScale;
      } else if (pos >= maxIdx) {
        freq = rawFreqDeciHz[maxIdx] * invScale;
      } else {
        const i0 = Math.floor(pos);
        const frac = pos - i0;
        freq = (rawFreqDeciHz[i0] * (1 - frac) + rawFreqDeciHz[i0 + 1] * frac) * invScale;
      }
      outRow[outOffset + x] = wefaxFreqToLevel(freq);
    }
  } else {
    // Exact fractional box-average integration over [x * spp, (x + 1) * spp]
    for (let x = 0; x < width; x++) {
      const a = rowStart + x * spp;
      const b = a + spp;
      if (b <= 0) {
        outRow[outOffset + x] = wefaxFreqToLevel(rawFreqDeciHz[0] * invScale);
        continue;
      }
      if (a >= maxIdx) {
        outRow[outOffset + x] = wefaxFreqToLevel(rawFreqDeciHz[maxIdx] * invScale);
        continue;
      }
      const start = Math.max(0, a);
      const end = Math.min(validLen, b);
      const iStart = Math.floor(start);
      const iEnd = Math.min(maxIdx, Math.floor(end));
      if (iStart === iEnd) {
        outRow[outOffset + x] = wefaxFreqToLevel(rawFreqDeciHz[iStart] * invScale);
        continue;
      }
      let sum = rawFreqDeciHz[iStart] * (iStart + 1 - start);
      let weight = iStart + 1 - start;
      for (let i = iStart + 1; i < iEnd; i++) {
        sum += rawFreqDeciHz[i];
        weight += 1;
      }
      const tailW = end - iEnd;
      if (tailW > 0) {
        sum += rawFreqDeciHz[iEnd] * tailW;
        weight += tailW;
      }
      const freq = (sum / Math.max(1e-6, weight)) * invScale;
      outRow[outOffset + x] = wefaxFreqToLevel(freq);
    }
  }
}

interface PhasingPulseCandidate {
  readonly found: boolean;
  /** Fractional offset [0, lineLen) inside the searched window corresponding to pulse center. */
  readonly centerOffset: number;
  /** +1 for standard white pulse on black body, -1 for inverted black pulse on white body. */
  readonly polarity: 1 | -1;
  readonly contrast: number;
  readonly uniformity: number;
}

/**
 * Searches a circular scanline window of length `lineLen` for a WMO 5% phasing pulse
 * (automatically handling both standard white-on-black and inverted black-on-white).
 */
function findPhasingPulseCircular(
  buf: Float32Array,
  winStart: number,
  lineLen: number,
): PhasingPulseCandidate {
  const pulseW = Math.max(8, Math.round(lineLen * WEFAX_PHASING_PULSE_RATIO));
  const bodyW = lineLen - pulseW;
  if (bodyW <= pulseW * 2) {
    return { found: false, centerOffset: 0, polarity: 1, contrast: 0, uniformity: 0 };
  }

  // Build normalized array + circular prefix sum of length lineLen + pulseW
  const norm = new Float32Array(lineLen);
  const prefix = new Float64Array(lineLen + pulseW + 1);
  let totalSum = 0;
  for (let i = 0; i < lineLen; i++) {
    let x = (buf[winStart + i] - WEFAX_FREQ_CENTER) / WEFAX_FREQ_DEVIATION;
    if (x < -1.5) x = -1.5;
    else if (x > 1.5) x = 1.5;
    norm[i] = x;
    totalSum += x;
    prefix[i + 1] = prefix[i] + x;
  }
  for (let i = 0; i < pulseW; i++) {
    prefix[lineLen + i + 1] = prefix[lineLen + i] + norm[i];
  }

  // Evaluate signed contrast(start) = pulseMean - bodyMean for every starting index
  const contrasts = new Float32Array(lineLen);
  let bestAbs = 0;
  let bestStart = 0;
  let bestContrast = 0;

  for (let s = 0; s < lineLen; s++) {
    const pulseSum = prefix[s + pulseW] - prefix[s];
    const pulseMean = pulseSum / pulseW;
    const bodyMean = (totalSum - pulseSum) / bodyW;
    const c = pulseMean - bodyMean;
    contrasts[s] = c;
    const ac = Math.abs(c);
    if (ac > bestAbs) {
      bestAbs = ac;
      bestStart = s;
      bestContrast = c;
    }
  }

  if (bestAbs < 1.0) {
    return { found: false, centerOffset: 0, polarity: 1, contrast: bestContrast, uniformity: 0 };
  }

  const polarity: 1 | -1 = bestContrast >= 0 ? 1 : -1;

  // Sub-sample peak centroid around bestStart over +-pulseW/3 where score >= 82% of peak
  const thresh = bestAbs * 0.82;
  const refineRadius = Math.max(4, Math.floor(pulseW * 0.35));
  let wSum = 0;
  let dSum = 0;
  for (let d = -refineRadius; d <= refineRadius; d++) {
    let idx = bestStart + d;
    if (idx < 0) idx += lineLen;
    else if (idx >= lineLen) idx -= lineLen;
    const v = contrasts[idx] * polarity;
    if (v >= thresh) {
      const w = v - thresh + 1e-4;
      wSum += w;
      dSum += d * w;
    }
  }
  const refinedStart = bestStart + (wSum > 0 ? dSum / wSum : 0);
  let centerOffset = refinedStart + (pulseW - 1) * 0.5;
  while (centerOffset < 0) centerOffset += lineLen;
  while (centerOffset >= lineLen) centerOffset -= lineLen;

  // Verify 95% body uniformity (5-sample smoothed to be robust at 15 dB SNR)
  const bestPulseSum = prefix[bestStart + pulseW] - prefix[bestStart];
  const bodyMean = (totalSum - bestPulseSum) / bodyW;
  if (Math.abs(bodyMean) < 0.4) {
    return { found: false, centerOffset, polarity, contrast: bestContrast, uniformity: 0 };
  }

  const guard = Math.max(4, Math.round(lineLen * 0.04));
  let checked = 0;
  let uniform = 0;
  for (let off = pulseW + guard; off < lineLen - guard; off += 3) {
    let acc = 0;
    for (let k = -2; k <= 2; k++) {
      let j = bestStart + off + k;
      while (j < 0) j += lineLen;
      while (j >= lineLen) j -= lineLen;
      acc += norm[j];
    }
    const smoothed = acc * 0.2;
    if (Math.abs(smoothed - bodyMean) <= 0.52) {
      uniform++;
    }
    checked++;
  }
  const uniformity = checked > 0 ? uniform / checked : 0;

  return {
    found: uniformity >= 0.72,
    centerOffset,
    polarity,
    contrast: bestContrast,
    uniformity,
  };
}

/**
 * Robust linear regression (Theil-Sen median slope + inlier OLS) over phasing pulse
 * `[lineIdx, absDemodSample]` points to estimate clock slant and extrapolated anchor.
 */
function fitPhasingTrajectory(
  points: ReadonlyArray<readonly [number, number]>,
  nominalLineSamples: number,
  demodRate: number,
): {
  slope: number;
  intercept: number;
  slantPpm: number;
  residualMadMs: number;
  inlierCount: number;
  totalCount: number;
} | null {
  if (points.length < 3) return null;
  const maxDev = nominalLineSamples * (MAX_PHASING_SLANT_PPM * 1e-6);

  const slopes: number[] = [];
  for (let i = 0; i < points.length; i++) {
    for (let j = i + 1; j < points.length; j++) {
      const df = points[j][0] - points[i][0];
      if (df >= 1) {
        const s = (points[j][1] - points[i][1]) / df;
        if (Math.abs(s - nominalLineSamples) <= maxDev) {
          slopes.push(s);
        }
      }
    }
  }
  if (slopes.length === 0) return null;
  slopes.sort((a, b) => a - b);
  const medSlope = slopes[slopes.length >> 1];

  const intercepts = points.map(([f, p]) => p - f * medSlope);
  intercepts.sort((a, b) => a - b);
  const medIntercept = intercepts[intercepts.length >> 1];

  // Refine with OLS over inliers within 3.0 ms of median trajectory
  const inlierTol = Math.max(4, (3.0 / 1000) * demodRate);
  const inliers: Array<readonly [number, number]> = [];
  let meanX = 0;
  let meanY = 0;
  for (const pt of points) {
    if (Math.abs(pt[1] - (medIntercept + pt[0] * medSlope)) <= inlierTol) {
      inliers.push(pt);
      meanX += pt[0];
      meanY += pt[1];
    }
  }
  if (inliers.length < 3) return null;
  meanX /= inliers.length;
  meanY /= inliers.length;

  let num = 0;
  let den = 0;
  for (const [x, y] of inliers) {
    const dx = x - meanX;
    num += dx * (y - meanY);
    den += dx * dx;
  }
  const rawSlope = den > 1e-6 ? num / den : medSlope;
  const clampedSlope = Math.max(
    nominalLineSamples - maxDev,
    Math.min(nominalLineSamples + maxDev, rawSlope),
  );
  const intercept = meanY - clampedSlope * meanX;

  const absRes = inliers.map(([x, y]) => Math.abs(y - (intercept + x * clampedSlope)));
  absRes.sort((a, b) => a - b);
  const residualMadMs = (absRes[absRes.length >> 1] / demodRate) * 1000;
  const slantPpm = ((clampedSlope / nominalLineSamples) - 1) * 1e6;

  return {
    slope: clampedSlope,
    intercept,
    slantPpm,
    residualMadMs,
    inlierCount: inliers.length,
    totalCount: points.length,
  };
}

/**
 * Streaming & offline WEFAX (HF Radiofax) Decoder.
 *
 * Independent from `SstvDecoder` so fixed-frame SSTV reception has zero regressions:
 * - Shares `FmDemodulator` configured cleanly for 1900 Hz +/- 400 Hz (1050 - 2750 Hz passband)
 * - Automatic APT 300 Hz (IOC 576) / 675 Hz (IOC 288) Start & 450 Hz Stop detection
 * - Automatic Phasing 5% pulse alignment (both normal & inverted polarity) + initial Slant fit
 * - Open-loop dynamic-height reception up to `maxLines` (default 2400)
 * - Compact ~4 kHz `Int16Array` raw frequency storage (~10 MB total for a 15-minute IOC 576 chart)
 */
export class WefaxDecoder {
  readonly sampleRate: number;
  readonly demodSampleRate: number;
  readonly storeSampleRate: number;

  private readonly demod: FmDemodulator;
  private readonly aptDetector: AptToneDetector;
  private readonly decimator: CompactFreqDecimator;
  private readonly callbacks: WefaxDecoderCallbacks;
  private readonly maxLines: number;

  private autoApt: boolean;
  private ioc: WefaxIoc;
  private lpm: WefaxLpm;
  private color: boolean;

  private state: WefaxState = 'idle';
  private aptStartDetected = false;
  private aptStopDetected = false;
  private activeAptToneHz: number | null = null;

  // APT hysteresis counters (50 ms hops)
  private start200Score = 0;
  private start300Score = 0;
  private start675Score = 0;
  private latchedStartTone: 200 | 300 | 675 | null = null;
  private startEndMisses = 0;
  private stop450Score = 0;
  private stopConsecutiveMisses = 0;
  private stopFirstDemodAbs = -1;

  // Rolling demodulated frequency buffer (~4 s) for Phasing analysis
  private demodBuf: Float32Array;
  private demodBufLen = 0;
  private demodBufAbsStart = 0;
  private demodTotalSamples = 0;

  // Pre-roll ring of compact Int16 stored samples (1.6 lines at 60 LPM = ~1.6 s)
  private preRollRing: Int16Array;
  private preRollPos = 0;
  private preRollFilled = 0;
  private storeTotalSamples = 0;

  // Phasing state
  private phasingLocked = false;
  private phasingInverted = false;
  private phasingPolarity: 1 | -1 = 1;
  private phasingCursorAbs = 0;
  private phasingLineNum = 0;
  private phasingEstLineSamples = 0;
  private phasingPoints: Array<[number, number]> = [];
  private phasingAcqLastAbs = -1;
  private phasingAcqMatches = 0;
  private phasingWaitLines = 0;
  private phasingNonMonoStreak = 0;

  // Active reception state
  private slantPpm = 0;
  private rawStoreBuf = new Int16Array(0);
  private rawStoreLen = 0;
  private rawStoreAbsStart = 0;
  private anchorStoreSample = 0;
  private grayscaleBuf = new Uint8Array(0);
  private grayscaleCapRows = 0;
  private rgbBuf = new Uint8Array(0);
  private rgbCapRows = 0;
  private scratchR = new Uint8Array(0);
  private scratchG = new Uint8Array(0);
  private scratchB = new Uint8Array(0);
  private currentLine = 0;
  private lastCompletedFrame: WefaxDecodedFrame | null = null;

  constructor(options: WefaxDecoderOptions) {
    this.sampleRate = options.sampleRate;
    this.ioc = options.ioc ?? 576;
    this.lpm = options.lpm ?? 120;
    this.color = options.color ?? false;
    this.autoApt = options.autoApt ?? true;
    this.maxLines = Math.max(1, Math.min(WEFAX_MAX_LINES, options.maxLines ?? WEFAX_MAX_LINES));
    this.callbacks = options.callbacks ?? {};

    // Configure shared FmDemodulator around 1900 Hz with wide enough passband to preserve
    // both 675 Hz APT sidebands (1225 Hz & 2575 Hz) and crisp IOC 576 pixels.
    this.demod = new FmDemodulator(options.sampleRate, {
      centerFreqHz: WEFAX_FREQ_CENTER,
      highPassHz: 1050,
      lowPassHz: 2750,
      firCutoffHz: 850,
      firDurationMs: 1.6,
    });
    this.demodSampleRate = this.demod.outputSampleRate;
    this.aptDetector = new AptToneDetector(this.demodSampleRate);
    this.decimator = new CompactFreqDecimator(this.demodSampleRate);
    this.storeSampleRate = this.decimator.outputRate;

    // 4 seconds rolling demod buffer (fits >= 4 lines even at 60 LPM)
    this.demodBuf = new Float32Array(Math.ceil(this.demodSampleRate * 4.5));
    // 2.0 seconds pre-roll ring for Int16 stored frequencies (>= 1.5 lines even at 60 LPM)
    this.preRollRing = new Int16Array(Math.ceil(this.storeSampleRate * 2.0));
  }

  setConfig(config: { ioc?: WefaxIoc; lpm?: WefaxLpm; color?: boolean; autoApt?: boolean }): void {
    if (config.autoApt !== undefined) this.autoApt = config.autoApt;
    if (this.state === 'idle' || this.state === 'complete') {
      if (config.ioc !== undefined) this.ioc = config.ioc;
      if (config.lpm !== undefined) this.lpm = config.lpm;
      if (config.color !== undefined) this.color = config.color;
    } else {
      if (config.lpm !== undefined) this.lpm = config.lpm;
      if (config.ioc !== undefined && this.state === 'phasing') this.ioc = config.ioc;
      if (config.color !== undefined && this.state === 'phasing') this.color = config.color;
    }
    this.emitStatus();
  }

  getStatus(): WefaxDecoderStatus {
    return {
      state: this.state,
      ioc: this.ioc,
      lpm: this.lpm,
      color: this.color,
      width: getWefaxWidth(this.ioc),
      currentLine: this.currentLine,
      maxLines: this.maxLines,
      aptToneHz: this.activeAptToneHz,
      phasingLocked: this.phasingLocked,
      phasingLinesMatched: this.phasingPoints.length,
      phasingInverted: this.phasingInverted,
      slantPpm: this.slantPpm,
      stopDetected: this.aptStopDetected,
    };
  }

  getLastCompletedFrame(): WefaxDecodedFrame | null {
    return this.lastCompletedFrame;
  }

  reset(): void {
    this.demod.reset();
    this.aptDetector.reset();
    this.decimator.reset();
    this.state = 'idle';
    this.aptStartDetected = false;
    this.aptStopDetected = false;
    this.activeAptToneHz = null;
    this.start200Score = 0;
    this.start300Score = 0;
    this.start675Score = 0;
    this.latchedStartTone = null;
    this.startEndMisses = 0;
    this.stop450Score = 0;
    this.stopConsecutiveMisses = 0;
    this.stopFirstDemodAbs = -1;
    this.demodBufLen = 0;
    this.demodBufAbsStart = 0;
    this.demodTotalSamples = 0;
    this.preRollPos = 0;
    this.preRollFilled = 0;
    this.storeTotalSamples = 0;
    this.resetPhasingState();
    this.slantPpm = 0;
    this.rawStoreBuf = new Int16Array(0);
    this.rawStoreLen = 0;
    this.rawStoreAbsStart = 0;
    this.anchorStoreSample = 0;
    this.grayscaleBuf = new Uint8Array(0);
    this.grayscaleCapRows = 0;
    this.rgbBuf = new Uint8Array(0);
    this.rgbCapRows = 0;
    this.currentLine = 0;
    this.lastCompletedFrame = null;
    this.emitStatus();
  }

  /**
   * Manual Force Start: bypasses APT Start & Phasing and immediately begins scanning
   * from the current stream position (ideal for mid-broadcast tune-in + tap-to-align).
   */
  forceStart(options?: { ioc?: WefaxIoc; lpm?: WefaxLpm; color?: boolean }): void {
    if (options?.ioc !== undefined) this.ioc = options.ioc;
    if (options?.lpm !== undefined) this.lpm = options.lpm;
    if (options?.color !== undefined) this.color = options.color;
    this.aptStartDetected = false;
    this.aptStopDetected = false;
    this.latchedStartTone = null;
    this.start200Score = 0;
    this.start300Score = 0;
    this.start675Score = 0;
    this.stop450Score = 0;
    this.stopConsecutiveMisses = 0;
    this.stopFirstDemodAbs = -1;
    this.resetPhasingState();
    this.slantPpm = 0;
    this.beginReceivingAt(this.demodTotalSamples);
  }

  /**
   * Adjusts horizontal phase live while receiving (for "Tap to Align Left Edge"),
   * shifting the open-loop anchor and immediately re-rendering all decoded rows
   * from the retained Int16 raw frequency buffer without stopping reception.
   */
  adjustLivePhaseMs(deltaMs: number): {
    width: number;
    height: number;
    color: boolean;
    grayscale: Uint8Array;
    rgb?: Uint8Array;
  } | null {
    if (this.state !== 'receiving' || this.currentLine <= 0) return null;
    this.anchorStoreSample += (deltaMs / 1000) * this.storeSampleRate;
    const width = getWefaxWidth(this.ioc);
    const lineSamplesStore =
      (60 / this.lpm) * this.storeSampleRate * (1 + this.slantPpm * 1e-6);

    if (this.color) {
      if (this.scratchR.length !== width) {
        this.scratchR = new Uint8Array(width);
        this.scratchG = new Uint8Array(width);
        this.scratchB = new Uint8Array(width);
      }
      for (let y = 0; y < this.currentLine; y++) {
        const physBase = y * 3;
        sampleWefaxScanline(
          this.rawStoreBuf,
          this.rawStoreLen,
          this.anchorStoreSample + physBase * lineSamplesStore,
          lineSamplesStore,
          width,
          this.scratchR,
        );
        sampleWefaxScanline(
          this.rawStoreBuf,
          this.rawStoreLen,
          this.anchorStoreSample + (physBase + 1) * lineSamplesStore,
          lineSamplesStore,
          width,
          this.scratchG,
        );
        sampleWefaxScanline(
          this.rawStoreBuf,
          this.rawStoreLen,
          this.anchorStoreSample + (physBase + 2) * lineSamplesStore,
          lineSamplesStore,
          width,
          this.scratchB,
        );
        const rgbOff = y * width * 3;
        const grayOff = y * width;
        for (let x = 0; x < width; x++) {
          const r = this.scratchR[x];
          const g = this.scratchG[x];
          const b = this.scratchB[x];
          this.rgbBuf[rgbOff + x * 3] = r;
          this.rgbBuf[rgbOff + x * 3 + 1] = g;
          this.rgbBuf[rgbOff + x * 3 + 2] = b;
          this.grayscaleBuf[grayOff + x] = (77 * r + 150 * g + 29 * b) >> 8;
        }
      }
      return {
        width,
        height: this.currentLine,
        color: true,
        grayscale: this.grayscaleBuf.slice(0, width * this.currentLine),
        rgb: this.rgbBuf.slice(0, width * this.currentLine * 3),
      };
    }

    for (let y = 0; y < this.currentLine; y++) {
      const rowStart = this.anchorStoreSample + y * lineSamplesStore;
      sampleWefaxScanline(
        this.rawStoreBuf,
        this.rawStoreLen,
        rowStart,
        lineSamplesStore,
        width,
        this.grayscaleBuf,
        y * width,
      );
    }

    return {
      width,
      height: this.currentLine,
      color: false,
      grayscale: this.grayscaleBuf.slice(0, width * this.currentLine),
    };
  }

  /**
   * Cancels the current in-progress WEFAX reception (whether auto-APT Phasing/Receiving
   * or manually force-started) WITHOUT emitting a completed frame and WITHOUT stopping
   * the streaming demodulator, returning immediately to `idle` waiting for the next APT Start.
   */
  cancelCurrentFrame(): void {
    this.aptDetector.reset();
    this.state = 'idle';
    this.aptStartDetected = false;
    this.aptStopDetected = false;
    this.activeAptToneHz = null;
    this.start200Score = 0;
    this.start300Score = 0;
    this.start675Score = 0;
    this.latchedStartTone = null;
    this.startEndMisses = 0;
    this.stop450Score = 0;
    this.stopConsecutiveMisses = 0;
    this.stopFirstDemodAbs = -1;
    this.resetPhasingState();
    this.slantPpm = 0;
    this.rawStoreBuf = new Int16Array(0);
    this.rawStoreLen = 0;
    this.rawStoreAbsStart = 0;
    this.anchorStoreSample = 0;
    this.grayscaleBuf = new Uint8Array(0);
    this.grayscaleCapRows = 0;
    this.rgbBuf = new Uint8Array(0);
    this.rgbCapRows = 0;
    this.currentLine = 0;
    this.emitStatus();
  }

  /**
   * Captures all rows decoded so far (even before APT Stop arrives) and emits `WefaxDecodedFrame`.
   */
  stopAndCapture(): WefaxDecodedFrame | null {
    if (this.state === 'receiving' && this.currentLine > 0) {
      return this.finalizeFrame(false);
    }
    return this.lastCompletedFrame;
  }

  /**
   * Feeds mono Float32 PCM audio ([-1, 1]) into the streaming WEFAX decoder.
   */
  processSamples(pcm: Float32Array): void {
    if (pcm.length === 0) return;
    const freqs = this.demod.process(pcm);
    if (freqs.length === 0) return;

    for (let i = 0; i < freqs.length; i++) {
      const f = freqs[i];
      const demodAbs = this.demodTotalSamples++;

      // 1. Append to rolling demodBuf for Phasing analysis
      if (this.demodBufLen >= this.demodBuf.length) {
        const drop = Math.floor(this.demodBuf.length * 0.4);
        this.demodBuf.copyWithin(0, drop, this.demodBufLen);
        this.demodBufLen -= drop;
        this.demodBufAbsStart += drop;
      }
      this.demodBuf[this.demodBufLen++] = f;

      // 2. Decimate into compact ~4 kHz Int16 stream (pre-roll ring or active frame store)
      const deciHz = this.decimator.push(f);
      if (deciHz !== null) {
        this.storeTotalSamples++;
        this.preRollRing[this.preRollPos] = deciHz;
        if (++this.preRollPos >= this.preRollRing.length) this.preRollPos = 0;
        if (this.preRollFilled < this.preRollRing.length) this.preRollFilled++;

        if (this.state === 'receiving') {
          this.appendRawStoreSample(deciHz);
        }
      }

      // 3. Run sliding APT tone detector (evaluates every 50 ms)
      const aptClass = this.aptDetector.push(f);
      if (aptClass !== undefined) {
        this.handleAptClassification(aptClass, demodAbs);
      }

      // 4. Advance active state machine
      if (this.state === 'phasing') {
        this.advancePhasing();
      } else if (this.state === 'receiving') {
        this.advanceReceiving();
      }
    }
  }

  /**
   * Flushes any trailing partial line / finalizes an active reception at EOF (for offline file decoding).
   */
  flush(): WefaxDecodedFrame | null {
    if (this.state === 'receiving') {
      // Pad 20 ms of black so the last decimated sample flushes cleanly
      const padCount = Math.ceil(0.02 * this.sampleRate);
      const pad = new Float32Array(padCount);
      this.processSamples(pad);
      if (this.state === 'receiving' && this.currentLine > 0) {
        return this.finalizeFrame(this.aptStopDetected);
      }
    }
    return this.lastCompletedFrame;
  }

  private resetPhasingState(): void {
    this.phasingLocked = false;
    this.phasingInverted = false;
    this.phasingPolarity = 1;
    this.phasingCursorAbs = 0;
    this.phasingLineNum = 0;
    this.phasingEstLineSamples = (60 / this.lpm) * this.demodSampleRate;
    this.phasingPoints = [];
    this.phasingAcqLastAbs = -1;
    this.phasingAcqMatches = 0;
    this.phasingWaitLines = 0;
    this.phasingNonMonoStreak = 0;
  }

  private handleAptClassification(tone: 200 | 300 | 675 | 450 | null, demodAbs: number): void {
    this.activeAptToneHz = tone;
    if (!this.autoApt) return;

    if (this.state === 'idle' || this.state === 'complete') {
      if (tone === WEFAX_APT_START_COLOR_HZ) {
        this.start200Score = Math.min(20, this.start200Score + 1);
        this.start300Score = Math.max(0, this.start300Score - 1);
        this.start675Score = Math.max(0, this.start675Score - 1);
      } else if (tone === WEFAX_APT_START_IOC576_HZ) {
        this.start300Score = Math.min(20, this.start300Score + 1);
        this.start200Score = Math.max(0, this.start200Score - 1);
        this.start675Score = Math.max(0, this.start675Score - 1);
      } else if (tone === WEFAX_APT_START_IOC288_HZ) {
        this.start675Score = Math.min(20, this.start675Score + 1);
        this.start200Score = Math.max(0, this.start200Score - 1);
        this.start300Score = Math.max(0, this.start300Score - 1);
      } else {
        this.start200Score = Math.max(0, this.start200Score - 1);
        this.start300Score = Math.max(0, this.start300Score - 1);
        this.start675Score = Math.max(0, this.start675Score - 1);
      }

      if (this.latchedStartTone === null) {
        if (this.start200Score >= 12) {
          this.latchedStartTone = 200;
          this.color = true;
          this.aptStartDetected = true;
          this.startEndMisses = 0;
          this.callbacks.onAptDetected?.(200, this.ioc, true);
          this.emitStatus();
        } else if (this.start300Score >= 12) {
          this.latchedStartTone = 300;
          this.ioc = 576;
          this.aptStartDetected = true;
          this.startEndMisses = 0;
          this.callbacks.onAptDetected?.(300, 576, this.color);
          this.emitStatus();
        } else if (this.start675Score >= 12) {
          this.latchedStartTone = 675;
          this.ioc = 288;
          this.aptStartDetected = true;
          this.startEndMisses = 0;
          this.callbacks.onAptDetected?.(675, 288, this.color);
          this.emitStatus();
        }
      } else {
        // Wait for APT Start tone to end so Phasing analysis starts cleanly
        if (tone === this.latchedStartTone) {
          this.startEndMisses = 0;
        } else {
          this.startEndMisses++;
          if (this.startEndMisses >= 3) {
            this.latchedStartTone = null;
            this.start200Score = 0;
            this.start300Score = 0;
            this.start675Score = 0;
            this.enterPhasing(demodAbs);
          }
        }
      }
    } else if (this.state === 'receiving') {
      if (tone === WEFAX_APT_STOP_HZ) {
        if (this.stopFirstDemodAbs < 0) {
          // 100 ms window ended at demodAbs -> Stop tone started ~100 ms earlier
          this.stopFirstDemodAbs = Math.max(0, demodAbs - this.aptDetector.winLen);
        }
        this.stopConsecutiveMisses = 0;
        this.stop450Score = Math.min(36, this.stop450Score + 1);
        // Require ~1.25s (25 hops) of sustained narrowband 450 Hz Stop tone
        // (well inside both 2.0s fast preset and 5.0s WMO Stop, immune to image texture bursts).
        if (this.stop450Score >= 25) {
          this.aptStopDetected = true;
          this.callbacks.onAptDetected?.(450, null);
          // Trim trailing Stop-tone scanlines, strictly capped at <= 2.0s so a stale marker
          // can never retroactively slice valid image rows.
          if (this.stopFirstDemodAbs > 0) {
            const stopStoreIdx = this.decimator.demodToStoreIndex(this.stopFirstDemodAbs);
            const stopRel = stopStoreIdx - this.rawStoreAbsStart;
            const lineSamplesStore =
              (60 / this.lpm) * this.storeSampleRate * (1 + this.slantPpm * 1e-6);
            const physLinesPerRow = this.color ? 3 : 1;
            const rawValidPhysLines = Math.max(
              0,
              Math.floor(
                (stopRel - this.anchorStoreSample + lineSamplesStore * 0.25) / lineSamplesStore,
              ),
            );
            const rawValidRows = Math.floor(rawValidPhysLines / physLinesPerRow);
            const maxTrimRows = Math.max(2, Math.ceil((2.0 * this.lpm) / (60 * physLinesPerRow)));
            const minAllowedRows = Math.max(0, this.currentLine - maxTrimRows);
            const clampedRows = Math.max(minAllowedRows, rawValidRows);
            if (clampedRows < this.currentLine) {
              this.currentLine = clampedRows;
            }
          }
          this.finalizeFrame(true);
        }
      } else {
        // Fast -2 decay on non-450 hops and reset start timestamp after 2 consecutive misses
        // so intermittent image texture can never lock an ancient `stopFirstDemodAbs`.
        this.stop450Score = Math.max(0, this.stop450Score - 2);
        this.stopConsecutiveMisses++;
        if (this.stop450Score === 0 || this.stopConsecutiveMisses >= 2) {
          this.stopFirstDemodAbs = -1;
        }
      }
    }
  }

  private enterPhasing(startDemodAbs: number): void {
    this.resetPhasingState();
    this.state = 'phasing';
    this.aptStopDetected = false;
    this.stop450Score = 0;
    this.stopConsecutiveMisses = 0;
    this.stopFirstDemodAbs = -1;
    this.phasingCursorAbs = startDemodAbs;
    this.phasingEstLineSamples = (60 / this.lpm) * this.demodSampleRate;
    this.emitStatus();
  }

  private advancePhasing(): void {
    const nomLine = (60 / this.lpm) * this.demodSampleRate;
    const availEndAbs = this.demodBufAbsStart + this.demodBufLen;

    while (this.state === 'phasing') {
      if (!this.phasingLocked) {
        // Phase A: Acquire phasing pulse & polarity across consecutive lines
        const winLen = Math.round(nomLine);
        if (availEndAbs < this.phasingCursorAbs + winLen + 4) return;

        const winStart = Math.round(this.phasingCursorAbs) - this.demodBufAbsStart;
        if (winStart < 0 || winStart + winLen > this.demodBufLen) {
          this.phasingCursorAbs = this.demodBufAbsStart;
          return;
        }

        const cand = findPhasingPulseCircular(this.demodBuf, winStart, winLen);
        this.phasingWaitLines++;

        if (cand.found) {
          this.phasingNonMonoStreak = 0;
          const absCenter = this.phasingCursorAbs + cand.centerOffset;
          if (this.phasingAcqLastAbs < 0) {
            this.phasingAcqLastAbs = absCenter;
            this.phasingPolarity = cand.polarity;
            this.phasingAcqMatches = 1;
            this.phasingPoints = [[0, absCenter]];
          } else {
            const delta = absCenter - this.phasingAcqLastAbs;
            const steps = Math.max(1, Math.round(delta / nomLine));
            const err = Math.abs(delta - steps * nomLine);
            if (cand.polarity === this.phasingPolarity && steps <= 2 && err <= nomLine * 0.018) {
              const prevIdx = this.phasingPoints[this.phasingPoints.length - 1][0];
              const nextIdx = prevIdx + steps;
              this.phasingPoints.push([nextIdx, absCenter]);
              this.phasingAcqLastAbs = absCenter;
              this.phasingAcqMatches++;

              if (this.phasingAcqMatches >= 3) {
                this.phasingLocked = true;
                this.phasingInverted = this.phasingPolarity < 0;
                this.phasingCursorAbs = absCenter;
                this.phasingLineNum = nextIdx;
                // Update rough line estimate from acquisition points
                const firstPt = this.phasingPoints[0];
                const span = nextIdx - firstPt[0];
                if (span >= 2) {
                  const est = (absCenter - firstPt[1]) / span;
                  const maxDev = nomLine * (MAX_PHASING_SLANT_PPM * 1e-6);
                  this.phasingEstLineSamples = Math.max(
                    nomLine - maxDev,
                    Math.min(nomLine + maxDev, est),
                  );
                }
                this.emitStatus();
                continue;
              }
            } else {
              // Restart acquisition from this cleaner pulse
              this.phasingAcqLastAbs = absCenter;
              this.phasingPolarity = cand.polarity;
              this.phasingAcqMatches = 1;
              this.phasingPoints = [[0, absCenter]];
            }
          }
        } else {
          // Check if the line has clearly departed from 95% monochrome phasing (e.g. image already started
          // even though weak/echoey phasing failed to lock). Require 4 consecutive non-monochrome lines
          // (1.5-2.0s @ 120 LPM) after at least 4s of phasing wait so brief room noise never exits early.
          const elapsedPhasingSec = this.phasingWaitLines * (60 / this.lpm);
          if (elapsedPhasingSec >= 4 && cand.uniformity < 0.65) {
            this.phasingNonMonoStreak++;
            if (this.phasingNonMonoStreak >= 4) {
              this.slantPpm = 0;
              // Rewind up to 3 lines within pre-roll so top image lines are recovered
              const rewindLines = Math.min(3, Math.floor((1.5 * this.lpm) / 60));
              this.beginReceivingAt(Math.max(0, this.phasingCursorAbs - rewindLines * nomLine));
              return;
            }
          } else {
            this.phasingNonMonoStreak = 0;
          }
        }

        this.phasingCursorAbs += nomLine;

        // Safety timeout: if 35 seconds pass after APT Start without finding any phasing pulse,
        // begin receiving anyway so we don't hang forever on a non-standard broadcast.
        if (this.phasingWaitLines * (60 / this.lpm) >= 35) {
          this.slantPpm = 0;
          this.beginReceivingAt(this.phasingCursorAbs);
          return;
        }
      } else {
        // Phase B: Locked onto x = 0! Track interior pulses until Phasing ends at exact row 0.
        const lineLen = this.phasingEstLineSamples;
        const lookahead = Math.ceil(lineLen * 1.12);
        if (availEndAbs < this.phasingCursorAbs + lookahead) return;

        const baseRel = Math.round(this.phasingCursorAbs) - this.demodBufAbsStart;
        if (baseRel < 0 || baseRel + lookahead > this.demodBufLen) {
          this.finishPhasingAndStartReceiving();
          return;
        }

        const pol = this.phasingPolarity;
        const bodyStart = baseRel + Math.round(lineLen * 0.05);
        const bodyEnd = baseRel + Math.round(lineLen * 0.95);
        const bodyLen = Math.max(1, bodyEnd - bodyStart);

        // 1. Check 95% body polarity & uniformity (5-sample smoothed)
        let bodySum = 0;
        for (let i = bodyStart; i < bodyEnd; i++) {
          let x = (this.demodBuf[i] - WEFAX_FREQ_CENTER) / WEFAX_FREQ_DEVIATION;
          if (x < -1.5) x = -1.5;
          else if (x > 1.5) x = 1.5;
          bodySum += x;
        }
        const bodyMean = bodySum / bodyLen;
        const bodyPolarityOk = bodyMean * -pol >= 0.42;

        let checked = 0;
        let uniform = 0;
        for (let i = bodyStart + 2; i < bodyEnd - 2; i += 3) {
          const avg5 =
            ((this.demodBuf[i - 2] +
              this.demodBuf[i - 1] +
              this.demodBuf[i] +
              this.demodBuf[i + 1] +
              this.demodBuf[i + 2]) *
              0.2 -
              WEFAX_FREQ_CENTER) /
            WEFAX_FREQ_DEVIATION;
          if (Math.abs(avg5 - bodyMean) <= 0.55) uniform++;
          checked++;
        }
        const bodyUniformOk = checked > 0 && uniform / checked >= 0.7;

        // 2. Check trailing half of pulse [97.8% .. 99.8%] right before next x = 0
        const trailStart = baseRel + Math.round(lineLen * 0.978);
        const trailEnd = baseRel + Math.round(lineLen * 0.998);
        let trailSum = 0;
        const trailCount = Math.max(1, trailEnd - trailStart);
        for (let i = trailStart; i < trailEnd; i++) {
          let x = (this.demodBuf[i] - WEFAX_FREQ_CENTER) / WEFAX_FREQ_DEVIATION;
          if (x < -1.5) x = -1.5;
          else if (x > 1.5) x = 1.5;
          trailSum += x;
        }
        const trailMean = trailSum / trailCount;
        const trailPulseOk = trailMean * pol >= 0.28;

        if (bodyPolarityOk && bodyUniformOk && trailPulseOk) {
          // Confirmed phasing line! Check if the pulse at cursor + lineLen is a clean interior pulse
          // (i.e. followed by background in [+104% .. +109%]) before adding to slant regression.
          const postStart = baseRel + Math.round(lineLen * 1.04);
          const postEnd = baseRel + Math.round(lineLen * 1.09);
          let postSum = 0;
          const postCount = Math.max(1, postEnd - postStart);
          for (let i = postStart; i < postEnd; i++) {
            let x = (this.demodBuf[i] - WEFAX_FREQ_CENTER) / WEFAX_FREQ_DEVIATION;
            if (x < -1.5) x = -1.5;
            else if (x > 1.5) x = 1.5;
            postSum += x;
          }
          const postIsBackground = (postSum / postCount) * -pol >= 0.42;

          let nextCursor = this.phasingCursorAbs + lineLen;
          if (postIsBackground) {
            const refined = this.refinePulseCenterNear(nextCursor, lineLen, pol);
            if (refined !== null) {
              this.phasingPoints.push([this.phasingLineNum + 1, refined]);
              nextCursor = refined;
              const fit = fitPhasingTrajectory(
                this.phasingPoints,
                nomLine,
                this.demodSampleRate,
              );
              if (fit && fit.residualMadMs <= 1.5) {
                this.phasingEstLineSamples = fit.slope;
              }
            }
          }

          this.phasingCursorAbs = nextCursor;
          this.phasingLineNum++;
        } else {
          // Phasing ended! Image row 0 begins right at `phasingCursorAbs`.
          this.finishPhasingAndStartReceiving();
          return;
        }
      }
    }
  }

  /**
   * Refines the center of a 5% phasing pulse within +-2% of `expectedCenterAbs`.
   */
  private refinePulseCenterNear(
    expectedCenterAbs: number,
    lineLen: number,
    polarity: 1 | -1,
  ): number | null {
    const pulseW = Math.max(8, Math.round(lineLen * WEFAX_PHASING_PULSE_RATIO));
    const halfW = Math.floor(pulseW * 0.5);
    const searchRadius = Math.max(6, Math.round(lineLen * 0.02));
    const centerRel = Math.round(expectedCenterAbs) - this.demodBufAbsStart;
    const minNeeded = centerRel - searchRadius - halfW - 2;
    const maxNeeded = centerRel + searchRadius + halfW + 2;
    if (minNeeded < 0 || maxNeeded >= this.demodBufLen) return null;

    let bestScore = -Infinity;
    let bestOffset = 0;
    const scores = new Float32Array(searchRadius * 2 + 1);

    for (let d = -searchRadius; d <= searchRadius; d++) {
      const c = centerRel + d;
      let sum = 0;
      for (let i = c - halfW; i < c - halfW + pulseW; i++) {
        let x = (this.demodBuf[i] - WEFAX_FREQ_CENTER) / WEFAX_FREQ_DEVIATION;
        if (x < -1.5) x = -1.5;
        else if (x > 1.5) x = 1.5;
        sum += x;
      }
      const s = (sum / pulseW) * polarity;
      scores[d + searchRadius] = s;
      if (s > bestScore) {
        bestScore = s;
        bestOffset = d;
      }
    }

    if (bestScore < 0.45) return null;

    // Centroid over scores >= 85% of peak to get sub-sample pulse center
    const thresh = bestScore * 0.85;
    let wSum = 0;
    let dSum = 0;
    for (let d = Math.max(-searchRadius, bestOffset - halfW); d <= Math.min(searchRadius, bestOffset + halfW); d++) {
      const v = scores[d + searchRadius];
      if (v >= thresh) {
        const w = v - thresh + 1e-4;
        wSum += w;
        dSum += d * w;
      }
    }
    const refinedOffset = wSum > 0 ? dSum / wSum : bestOffset;
    // Account for halfW integer truncation: box [c - halfW, c - halfW + pulseW) is centered at c - halfW + (pulseW - 1)/2
    const centerBias = (pulseW - 1) * 0.5 - halfW;
    return this.demodBufAbsStart + centerRel + refinedOffset + centerBias;
  }

  private finishPhasingAndStartReceiving(): void {
    const nomLine = (60 / this.lpm) * this.demodSampleRate;
    let startDemodAbs = this.phasingCursorAbs;
    this.slantPpm = 0;

    // Phasing Initial Slant Safety Valve:
    // Because the WEFAX image region runs open-loop (no per-line sync), only commit a non-zero
    // initial Slant when enough clean, consistent phasing pulses exist; otherwise conservatively
    // fall back to 0 ppm so a noisy short phasing preamble cannot skew a 15-minute chart.
    if (this.phasingPoints.length >= 5) {
      const fit = fitPhasingTrajectory(this.phasingPoints, nomLine, this.demodSampleRate);
      const spanLines =
        this.phasingPoints[this.phasingPoints.length - 1][0] - this.phasingPoints[0][0];
      if (fit && spanLines >= 4) {
        const inlierRatio = fit.inlierCount / Math.max(1, fit.totalCount);
        const maxAllowedMadMs = spanLines >= 10 ? 0.65 : 0.45;
        if (
          fit.inlierCount >= 5 &&
          inlierRatio >= 0.7 &&
          fit.residualMadMs <= maxAllowedMadMs
        ) {
          // Conservative damping when baseline is short (< 10 lines) or slightly jittery
          const baselineWeight = spanLines >= 10 ? 1.0 : Math.min(1, 0.78 + spanLines * 0.02);
          const noiseWeight =
            fit.residualMadMs <= 0.25 ? 1.0 : Math.max(0.45, 1 - fit.residualMadMs * 0.6);
          const damped = fit.slantPpm * baselineWeight * noiseWeight;
          this.slantPpm = Math.max(
            -MAX_PHASING_SLANT_PPM,
            Math.min(MAX_PHASING_SLANT_PPM, damped),
          );
          const extrapolated = fit.intercept + this.phasingLineNum * fit.slope;
          const maxShift = (2.5 / 1000) * this.demodSampleRate;
          if (Math.abs(extrapolated - startDemodAbs) <= maxShift) {
            startDemodAbs = extrapolated;
          }
        }
      }
    }

    this.callbacks.onPhasingLocked?.(this.slantPpm, this.phasingInverted);
    this.beginReceivingAt(startDemodAbs);
  }

  private beginReceivingAt(anchorDemodAbs: number): void {
    this.state = 'receiving';
    this.currentLine = 0;
    this.stop450Score = 0;
    this.stopConsecutiveMisses = 0;
    this.stopFirstDemodAbs = -1;

    const width = getWefaxWidth(this.ioc);
    this.grayscaleCapRows = 128;
    this.grayscaleBuf = new Uint8Array(width * this.grayscaleCapRows);
    if (this.color) {
      this.rgbCapRows = 128;
      this.rgbBuf = new Uint8Array(width * this.rgbCapRows * 3);
      this.scratchR = new Uint8Array(width);
      this.scratchG = new Uint8Array(width);
      this.scratchB = new Uint8Array(width);
    } else {
      this.rgbCapRows = 0;
      this.rgbBuf = new Uint8Array(0);
    }

    // Seed growable Int16 rawStoreBuf with pre-roll ring samples so row 0 has > 1.2 lines
    // of valid negative-phase margin AND any already-decimated samples after anchorDemodAbs.
    const preCount = this.preRollFilled;
    const initialStoreCap = Math.max(
      preCount + 4096,
      Math.ceil(this.storeSampleRate * 30), // start with 30s (240 KB), grow dynamically
    );
    this.rawStoreBuf = new Int16Array(initialStoreCap);
    this.rawStoreLen = 0;

    if (preCount > 0) {
      const ringLen = this.preRollRing.length;
      const startSlot = (this.preRollPos - preCount + ringLen) % ringLen;
      const firstPart = Math.min(preCount, ringLen - startSlot);
      this.rawStoreBuf.set(this.preRollRing.subarray(startSlot, startSlot + firstPart), 0);
      if (firstPart < preCount) {
        this.rawStoreBuf.set(this.preRollRing.subarray(0, preCount - firstPart), firstPart);
      }
      this.rawStoreLen = preCount;
    }

    this.rawStoreAbsStart = this.storeTotalSamples - preCount;
    const anchorStoreAbs = this.decimator.demodToStoreIndex(anchorDemodAbs);
    this.anchorStoreSample = anchorStoreAbs - this.rawStoreAbsStart;

    this.emitStatus();
    this.advanceReceiving();
  }

  private appendRawStoreSample(valDeciHz: number): void {
    if (this.rawStoreLen >= this.rawStoreBuf.length) {
      // Grow by ~30s chunks (or 1.5x) to keep peak reallocation overhead minimal on mobile
      const growChunk = Math.ceil(this.storeSampleRate * 30);
      const nextCap = Math.max(this.rawStoreBuf.length + growChunk, Math.ceil(this.rawStoreBuf.length * 1.4));
      const nextBuf = new Int16Array(nextCap);
      nextBuf.set(this.rawStoreBuf);
      this.rawStoreBuf = nextBuf;
    }
    this.rawStoreBuf[this.rawStoreLen++] = valDeciHz;
  }

  private ensureGrayscaleRowCapacity(neededRows: number, width: number): void {
    if (neededRows <= this.grayscaleCapRows) return;
    const nextRows = Math.min(this.maxLines, Math.max(neededRows, this.grayscaleCapRows + 128));
    const nextBuf = new Uint8Array(width * nextRows);
    nextBuf.set(this.grayscaleBuf.subarray(0, this.currentLine * width));
    this.grayscaleBuf = nextBuf;
    this.grayscaleCapRows = nextRows;
  }

  private ensureRgbRowCapacity(neededRows: number, width: number): void {
    if (neededRows <= this.rgbCapRows) return;
    const nextRows = Math.min(this.maxLines, Math.max(neededRows, this.rgbCapRows + 128));
    const nextBuf = new Uint8Array(width * nextRows * 3);
    nextBuf.set(this.rgbBuf.subarray(0, this.currentLine * width * 3));
    this.rgbBuf = nextBuf;
    this.rgbCapRows = nextRows;
  }

  private advanceReceiving(): void {
    const width = getWefaxWidth(this.ioc);
    const lineSamplesStore =
      (60 / this.lpm) * this.storeSampleRate * (1 + this.slantPpm * 1e-6);

    if (this.color) {
      if (this.scratchR.length !== width) {
        this.scratchR = new Uint8Array(width);
        this.scratchG = new Uint8Array(width);
        this.scratchB = new Uint8Array(width);
      }

      while (this.state === 'receiving' && this.currentLine < this.maxLines) {
        const physBase = this.currentLine * 3;
        const rowEnd = this.anchorStoreSample + (physBase + 3) * lineSamplesStore;
        if (this.rawStoreLen < Math.ceil(rowEnd) + 2) break;

        this.ensureGrayscaleRowCapacity(this.currentLine + 1, width);
        this.ensureRgbRowCapacity(this.currentLine + 1, width);

        sampleWefaxScanline(
          this.rawStoreBuf,
          this.rawStoreLen,
          this.anchorStoreSample + physBase * lineSamplesStore,
          lineSamplesStore,
          width,
          this.scratchR,
        );
        sampleWefaxScanline(
          this.rawStoreBuf,
          this.rawStoreLen,
          this.anchorStoreSample + (physBase + 1) * lineSamplesStore,
          lineSamplesStore,
          width,
          this.scratchG,
        );
        sampleWefaxScanline(
          this.rawStoreBuf,
          this.rawStoreLen,
          this.anchorStoreSample + (physBase + 2) * lineSamplesStore,
          lineSamplesStore,
          width,
          this.scratchB,
        );

        const grayOff = this.currentLine * width;
        const rgbOff = grayOff * 3;
        for (let x = 0; x < width; x++) {
          const r = this.scratchR[x];
          const g = this.scratchG[x];
          const b = this.scratchB[x];
          this.rgbBuf[rgbOff + x * 3] = r;
          this.rgbBuf[rgbOff + x * 3 + 1] = g;
          this.rgbBuf[rgbOff + x * 3 + 2] = b;
          this.grayscaleBuf[grayOff + x] = (77 * r + 150 * g + 29 * b) >> 8;
        }

        const lineIndex = this.currentLine++;
        if (this.callbacks.onScanLine) {
          this.callbacks.onScanLine({
            lineIndex,
            width,
            color: true,
            rowGrayscale: this.grayscaleBuf.slice(grayOff, grayOff + width),
            rowRgb: this.rgbBuf.slice(rgbOff, rgbOff + width * 3),
          });
        }

        if (this.currentLine >= this.maxLines) {
          this.finalizeFrame(false);
          return;
        }
      }
      return;
    }

    while (this.state === 'receiving' && this.currentLine < this.maxLines) {
      const rowStart = this.anchorStoreSample + this.currentLine * lineSamplesStore;
      const rowEnd = rowStart + lineSamplesStore;
      if (this.rawStoreLen < Math.ceil(rowEnd) + 2) break;

      this.ensureGrayscaleRowCapacity(this.currentLine + 1, width);
      const rowOffset = this.currentLine * width;
      sampleWefaxScanline(
        this.rawStoreBuf,
        this.rawStoreLen,
        rowStart,
        lineSamplesStore,
        width,
        this.grayscaleBuf,
        rowOffset,
      );

      const lineIndex = this.currentLine++;
      if (this.callbacks.onScanLine) {
        const rowCopy = this.grayscaleBuf.slice(rowOffset, rowOffset + width);
        this.callbacks.onScanLine({ lineIndex, width, color: false, rowGrayscale: rowCopy });
      }

      if (this.currentLine >= this.maxLines) {
        this.finalizeFrame(false);
        return;
      }
    }
  }

  private finalizeFrame(stopDetected: boolean): WefaxDecodedFrame {
    const width = getWefaxWidth(this.ioc);
    const height = this.currentLine;
    const grayscale = this.grayscaleBuf.slice(0, width * height);
    const rgb = this.color ? this.rgbBuf.slice(0, width * height * 3) : undefined;
    const rawFreqDeciHz = this.rawStoreBuf.slice(0, this.rawStoreLen);

    const frame: WefaxDecodedFrame = {
      ioc: this.ioc,
      lpm: this.lpm,
      color: this.color,
      width,
      height,
      grayscale,
      rgb,
      colorLineShift: 0,
      aptStartDetected: this.aptStartDetected,
      aptStopDetected: stopDetected,
      phasingLocked: this.phasingLocked,
      phasingInverted: this.phasingInverted,
      slantPpm: this.slantPpm,
      phaseMs: 0,
      rawFreqDeciHz,
      storeSampleRate: this.storeSampleRate,
      anchorSample: this.anchorStoreSample,
    };

    this.lastCompletedFrame = frame;
    this.state = 'complete';
    this.aptStopDetected = stopDetected;
    this.emitStatus();
    this.callbacks.onFrameComplete?.(frame);
    return frame;
  }

  private emitStatus(): void {
    this.callbacks.onStatusChange?.(this.getStatus());
  }
}

/**
 * Lossless (or fast 2x interactive preview) post-decode WEFAX grayscale redraw from retained
 * compact `Int16Array` raw frequencies with custom Slant (ppm), Horizontal Phase (ms),
 * and optional `rowShifts`.
 */
export function redrawWefaxGrayscaleWithDims(
  frame: WefaxDecodedFrame,
  adjustments: WefaxRedrawAdjustments,
): { readonly width: number; readonly height: number; readonly grayscale: Uint8Array } {
  const { width, height, lpm, rawFreqDeciHz, storeSampleRate, anchorSample } = frame;
  const scale = adjustments.previewScale === 2 && width >= 4 && height >= 4 ? 2 : 1;
  const outW = scale === 2 ? Math.max(1, width >> 1) : width;
  const outH = scale === 2 ? Math.max(1, height >> 1) : height;
  const out = new Uint8Array(outW * outH);
  if (outW <= 0 || outH <= 0 || rawFreqDeciHz.length === 0) {
    return { width: outW, height: outH, grayscale: out };
  }

  const lineSamples = (60 / lpm) * storeSampleRate * (1 + adjustments.slantPpm * 1e-6);
  const phaseSamples = (adjustments.phaseMs / 1000) * storeSampleRate;
  const shiftSamples = (row: number): number =>
    (getRowShiftMs(adjustments.rowShifts, row) / 1000) * storeSampleRate;

  if (scale === 2) {
    // Fast interactive 2x preview: linear-sample outW points per every 2nd physical row (~4x fewer pixels,
    // skipping multi-sample box integration during active slider drag for < 3ms Worker latency on mobile).
    const validLen = rawFreqDeciHz.length;
    const maxIdx = validLen - 1;
    const invScale = 1 / WEFAX_FREQ_STORAGE_SCALE;
    const spp = lineSamples / outW;

    for (let py = 0; py < outH; py++) {
      const srcY = py * 2;
      const extraSamples = shiftSamples(srcY);
      const rowStart = anchorSample + phaseSamples + extraSamples + srcY * lineSamples;
      const rowOff = py * outW;

      for (let px = 0; px < outW; px++) {
        const pos = rowStart + (px + 0.5) * spp;
        let freq: number;
        if (pos <= 0) {
          freq = rawFreqDeciHz[0] * invScale;
        } else if (pos >= maxIdx) {
          freq = rawFreqDeciHz[maxIdx] * invScale;
        } else {
          const i0 = pos | 0;
          const frac = pos - i0;
          freq = (rawFreqDeciHz[i0] * (1 - frac) + rawFreqDeciHz[i0 + 1] * frac) * invScale;
        }
        out[rowOff + px] = wefaxFreqToLevel(freq);
      }
    }
    return { width: outW, height: outH, grayscale: out };
  }

  for (let y = 0; y < height; y++) {
    const extraSamples = shiftSamples(y);
    const rowStart = anchorSample + phaseSamples + extraSamples + y * lineSamples;
    sampleWefaxScanline(
      rawFreqDeciHz,
      rawFreqDeciHz.length,
      rowStart,
      lineSamples,
      width,
      out,
      y * width,
    );
  }
  return { width, height, grayscale: out };
}

export function redrawWefaxGrayscale(
  frame: WefaxDecodedFrame,
  adjustments: WefaxRedrawAdjustments,
): Uint8Array {
  return redrawWefaxGrayscaleWithDims(frame, { ...adjustments, previewScale: 1 }).grayscale;
}

/**
 * Lossless (or fast 2x interactive preview) post-decode Color WEFAX RGB redraw from retained
 * compact `Int16Array` raw frequencies with Slant (ppm), Horizontal Phase (ms),
 * optional `rowShifts`, and optional `colorLineShift` (0/1/2 physical scanline rotation).
 */
export function redrawWefaxRgbWithDims(
  frame: WefaxDecodedFrame,
  adjustments: WefaxRedrawAdjustments,
): { readonly width: number; readonly height: number; readonly rgb: Uint8Array } {
  const { width, height, lpm, rawFreqDeciHz, storeSampleRate, anchorSample } = frame;
  const scale = adjustments.previewScale === 2 && width >= 4 && height >= 4 ? 2 : 1;
  const outW = scale === 2 ? Math.max(1, width >> 1) : width;
  const outH = scale === 2 ? Math.max(1, height >> 1) : height;
  const out = new Uint8Array(outW * outH * 3);
  if (outW <= 0 || outH <= 0 || rawFreqDeciHz.length === 0) {
    return { width: outW, height: outH, rgb: out };
  }

  const lineSamples = (60 / lpm) * storeSampleRate * (1 + adjustments.slantPpm * 1e-6);
  const phaseSamples = (adjustments.phaseMs / 1000) * storeSampleRate;
  const shiftSamples = (row: number): number =>
    (getRowShiftMs(adjustments.rowShifts, row) / 1000) * storeSampleRate;
  const colorShift: WefaxColorLineShift = adjustments.colorLineShift ?? frame.colorLineShift ?? 0;

  if (scale === 2) {
    const validLen = rawFreqDeciHz.length;
    const maxIdx = validLen - 1;
    const invScale = 1 / WEFAX_FREQ_STORAGE_SCALE;
    const spp = lineSamples / outW;

    for (let py = 0; py < outH; py++) {
      const srcY = py * 2;
      const extraSamples = shiftSamples(srcY);
      const baseAnchor = anchorSample + phaseSamples + extraSamples;
      const physBase = srcY * 3 + colorShift;
      const rStart = baseAnchor + physBase * lineSamples;
      const gStart = baseAnchor + (physBase + 1) * lineSamples;
      const bStart = baseAnchor + (physBase + 2) * lineSamples;
      const rowOff = py * outW * 3;

      for (let px = 0; px < outW; px++) {
        const dx = (px + 0.5) * spp;
        const o = rowOff + px * 3;

        for (let ch = 0; ch < 3; ch++) {
          const pos = (ch === 0 ? rStart : ch === 1 ? gStart : bStart) + dx;
          let freq: number;
          if (pos <= 0) {
            freq = rawFreqDeciHz[0] * invScale;
          } else if (pos >= maxIdx) {
            freq = rawFreqDeciHz[maxIdx] * invScale;
          } else {
            const i0 = pos | 0;
            const frac = pos - i0;
            freq = (rawFreqDeciHz[i0] * (1 - frac) + rawFreqDeciHz[i0 + 1] * frac) * invScale;
          }
          out[o + ch] = wefaxFreqToLevel(freq);
        }
      }
    }
    return { width: outW, height: outH, rgb: out };
  }

  const tmpR = new Uint8Array(width);
  const tmpG = new Uint8Array(width);
  const tmpB = new Uint8Array(width);

  for (let y = 0; y < height; y++) {
    const extraSamples = shiftSamples(y);
    const baseAnchor = anchorSample + phaseSamples + extraSamples;
    const physBase = y * 3 + colorShift;

    sampleWefaxScanline(
      rawFreqDeciHz,
      rawFreqDeciHz.length,
      baseAnchor + physBase * lineSamples,
      lineSamples,
      width,
      tmpR,
    );
    sampleWefaxScanline(
      rawFreqDeciHz,
      rawFreqDeciHz.length,
      baseAnchor + (physBase + 1) * lineSamples,
      lineSamples,
      width,
      tmpG,
    );
    sampleWefaxScanline(
      rawFreqDeciHz,
      rawFreqDeciHz.length,
      baseAnchor + (physBase + 2) * lineSamples,
      lineSamples,
      width,
      tmpB,
    );

    const rowOff = y * width * 3;
    for (let x = 0; x < width; x++) {
      const o = rowOff + x * 3;
      out[o] = tmpR[x];
      out[o + 1] = tmpG[x];
      out[o + 2] = tmpB[x];
    }
  }
  return { width, height, rgb: out };
}

/**
 * Computes a horizontally downsampled 1D edge profile `g[x] = row[x+1] - row[x-1]`
 * and its L2 energy for a single row of `grayscale`.
 */
function buildRowEdgeProfile(
  grayscale: Uint8Array,
  width: number,
  rowIdx: number,
  ds: number,
  outWorkW: number,
  outEdges: Float32Array,
): number {
  const rowOff = rowIdx * width;
  const tmp = new Float32Array(outWorkW);
  if (ds === 1) {
    for (let x = 0; x < outWorkW; x++) {
      tmp[x] = grayscale[rowOff + x];
    }
  } else {
    const invDs = 1 / ds;
    for (let x = 0; x < outWorkW; x++) {
      let s = 0;
      const base = rowOff + x * ds;
      for (let k = 0; k < ds; k++) s += grayscale[base + k];
      tmp[x] = s * invDs;
    }
  }

  let energy = 0;
  outEdges[0] = 0;
  outEdges[outWorkW - 1] = 0;
  for (let x = 1; x < outWorkW - 1; x++) {
    const g = tmp[x + 1] - tmp[x - 1];
    outEdges[x] = g;
    energy += g * g;
  }
  return energy;
}

/**
 * Evaluates normalized cross-correlation between `eA[x]` and `eB[x + shift]` (integer or fractional shift).
 */
function evalEdgeNcc(
  eA: Float32Array,
  normA: number,
  eB: Float32Array,
  normB: number,
  shift: number,
  margin: number,
): number {
  const len = eA.length;
  const denom = normA * normB;
  if (denom <= 1e-6) return 0;

  const sFloor = Math.floor(shift);
  const frac = shift - sFloor;
  const xStart = Math.max(margin, -sFloor + 1);
  const xEnd = Math.min(len - margin, len - sFloor - 2);
  if (xEnd <= xStart) return 0;

  let dot = 0;
  if (Math.abs(frac) < 1e-4) {
    for (let x = xStart; x < xEnd; x++) {
      dot += eA[x] * eB[x + sFloor];
    }
  } else {
    const w0 = 1 - frac;
    const w1 = frac;
    for (let x = xStart; x < xEnd; x++) {
      const idx = x + sFloor;
      dot += eA[x] * (eB[idx] * w0 + eB[idx + 1] * w1);
    }
  }
  return dot / denom;
}

/**
 * Image-based One-Click WEFAX Auto Slant estimator (Two-stage Coarse -> Fine Multi-Lag
 * Horizontal-Edge Cross-Correlation + Robust Median/MAD + Anti-Regression Guardrail).
 *
 * - Operates directly on `frame.grayscale` (already rendered at `frame.slantPpm`) and returns
 *   the composed target `frame.slantPpm + residualDeltaPpm`.
 * - Strictly clamps residual search to `+-600 ppm` to prevent locking onto diagonal artwork.
 * - Excludes blank/low-contrast rows and resists mid-chart audio tears (local lags only).
 * - Verifies objective edge alignment improvement (`candidateScore >= baselineScore + 0.015`)
 *   so it can never degrade an already aligned or noisy chart.
 */
export function estimateWefaxAutoSlant(frame: WefaxDecodedFrame): WefaxAutoSlantResult {
  const { width, height, grayscale } = frame;
  const noOp: WefaxAutoSlantResult = {
    slantPpm: frame.slantPpm,
    deltaSlantPpm: 0,
    applied: false,
    inlierPairs: 0,
  };

  if (width < 128 || height < 24 || grayscale.length < width * height) {
    return noOp;
  }

  // Stage-1 coarse (4x for IOC 576, 2x for IOC 288) + Stage-2 fine (2x for IOC 576, 1x for IOC 288)
  const fineDs = width > 1000 ? 2 : 1;
  const coarseDs = fineDs * 2;
  const fineW = Math.floor(width / fineDs);
  const coarseW = Math.floor(width / coarseDs);

  // In Color WEFAX (line-sequential R-G-B), each logical row advances by 3 physical scanlines.
  const physLinesPerRow = frame.color ? 3 : 1;

  // Two local lags adapted to chart height (resistant to mid-chart tears!)
  const maxShort = frame.color ? 6 : 12;
  const maxLong = frame.color ? 12 : 20;
  const lagShort = Math.max(frame.color ? 2 : 4, Math.min(maxShort, Math.round(height * 0.025)));
  const lagLong = Math.max(lagShort + 2, Math.min(maxLong, Math.round(height * 0.06)));
  const lags = lagLong < height - 4 ? [lagShort, lagLong] : [lagShort];

  const maxDeltaPpm = MAX_WEFAX_AUTO_SLANT_DELTA_PPM;
  const minEdgeEnergyPerPx = 45; // Rejects blank paper margins & flat bands

  interface CandidateEstimate {
    readonly row: number;
    readonly lag: number;
    readonly ppm: number;
    readonly ncc: number;
  }

  const estimates: CandidateEstimate[] = [];
  const evalPairs: Array<{
    readonly eA: Float32Array;
    readonly normA: number;
    readonly eB: Float32Array;
    readonly normB: number;
    readonly lag: number;
  }> = [];

  const coarseEdgeA = new Float32Array(coarseW);
  const coarseEdgeB = new Float32Array(coarseW);

  for (const lag of lags) {
    const usableRows = height - lag - 2;
    if (usableRows < 8) continue;
    const maxSamples = 64;
    const stride = Math.max(1, Math.floor(usableRows / maxSamples));

    const physLag = lag * physLinesPerRow;
    const maxCoarseLag = Math.max(
      2,
      Math.ceil(physLag * coarseW * (maxDeltaPpm * 1e-6)) + 1,
    );
    const coarseMargin = maxCoarseLag + 4;
    const fineMargin = Math.max(4, Math.ceil(physLag * fineW * (maxDeltaPpm * 1e-6)) + 6);
    const coarseScores = new Float32Array(maxCoarseLag * 2 + 1);

    for (let y = 1; y < height - lag - 1; y += stride) {
      const energyA = buildRowEdgeProfile(grayscale, width, y, coarseDs, coarseW, coarseEdgeA);
      if (energyA < minEdgeEnergyPerPx * coarseW) continue;
      const energyB = buildRowEdgeProfile(grayscale, width, y + lag, coarseDs, coarseW, coarseEdgeB);
      if (energyB < minEdgeEnergyPerPx * coarseW) continue;

      const normA = Math.sqrt(energyA);
      const normB = Math.sqrt(energyB);

      // Coarse pass over [-maxCoarseLag, +maxCoarseLag]
      let bestCoarse = -Infinity;
      let bestCoarseD = 0;
      for (let d = -maxCoarseLag; d <= maxCoarseLag; d++) {
        const s = evalEdgeNcc(coarseEdgeA, normA, coarseEdgeB, normB, d, coarseMargin);
        coarseScores[d + maxCoarseLag] = s;
        if (s > bestCoarse) {
          bestCoarse = s;
          bestCoarseD = d;
        }
      }
      if (bestCoarse < 0.28) continue;

      // Peak sharpness vs median score (rejects periodic repeating stripes / flat plateaus)
      const sortedScores = Array.from(coarseScores).sort((a, b) => a - b);
      const medScore = sortedScores[sortedScores.length >> 1];
      if (bestCoarse - medScore < 0.12) continue;

      // Fine pass on 2x higher resolution around coarse peak (+-3 fine pixels)
      const fineEdgeA = new Float32Array(fineW);
      const fineEdgeB = new Float32Array(fineW);
      const fineEnA = buildRowEdgeProfile(grayscale, width, y, fineDs, fineW, fineEdgeA);
      const fineEnB = buildRowEdgeProfile(grayscale, width, y + lag, fineDs, fineW, fineEdgeB);
      if (fineEnA < minEdgeEnergyPerPx * fineW || fineEnB < minEdgeEnergyPerPx * fineW) continue;

      const fineNormA = Math.sqrt(fineEnA);
      const fineNormB = Math.sqrt(fineEnB);
      const centerFineD = bestCoarseD * 2;
      const maxFineLag = Math.ceil(physLag * fineW * (maxDeltaPpm * 1e-6)) + 1;
      const dMin = Math.max(-maxFineLag, centerFineD - 3);
      const dMax = Math.min(maxFineLag, centerFineD + 3);

      let bestFine = -Infinity;
      let bestFineD = centerFineD;
      const fineMap = new Map<number, number>();
      for (let d = dMin; d <= dMax; d++) {
        const s = evalEdgeNcc(fineEdgeA, fineNormA, fineEdgeB, fineNormB, d, fineMargin);
        fineMap.set(d, s);
        if (s > bestFine) {
          bestFine = s;
          bestFineD = d;
        }
      }
      if (bestFine < 0.32) continue;

      // Sub-pixel parabolic refinement around bestFineD
      const sPrev = fineMap.get(bestFineD - 1);
      const sNext = fineMap.get(bestFineD + 1);
      let refinedD = bestFineD;
      if (sPrev !== undefined && sNext !== undefined) {
        const denom = 2 * (sPrev - 2 * bestFine + sNext);
        if (Math.abs(denom) > 1e-6) {
          const offset = Math.max(-0.5, Math.min(0.5, (sPrev - sNext) / denom));
          refinedD = bestFineD + offset;
        }
      }

      const estPpm = (refinedD / (physLag * fineW)) * 1e6;
      if (Math.abs(estPpm) <= maxDeltaPpm * 1.05) {
        estimates.push({ row: y, lag, ppm: estPpm, ncc: bestFine });
        if (evalPairs.length < 48) {
          evalPairs.push({
            eA: fineEdgeA,
            normA: fineNormA,
            eB: fineEdgeB,
            normB: fineNormB,
            lag,
          });
        }
      }
    }
  }

  // Guardrail 1: Minimum pair count & vertical span coverage
  const minPairs = height < 60 ? 6 : 12;
  if (estimates.length < minPairs) return noOp;

  let minRow = Infinity;
  let maxRow = -Infinity;
  for (const e of estimates) {
    if (e.row < minRow) minRow = e.row;
    if (e.row > maxRow) maxRow = e.row;
  }
  if ((maxRow - minRow) / Math.max(1, height - 1) < 0.25) {
    return noOp;
  }

  // Guardrail 2: Robust Median + MAD inlier consensus
  const sortedPpms = estimates.map((e) => e.ppm).sort((a, b) => a - b);
  const medianPpm = sortedPpms[sortedPpms.length >> 1];
  const absDevs = estimates.map((e) => Math.abs(e.ppm - medianPpm)).sort((a, b) => a - b);
  const madPpm = absDevs[absDevs.length >> 1];
  if (madPpm > 120) return noOp;

  const inlierTol = Math.max(35, 2.5 * madPpm);
  let wSum = 0;
  let pSum = 0;
  let inlierCount = 0;
  for (const e of estimates) {
    if (Math.abs(e.ppm - medianPpm) <= inlierTol) {
      const w = e.ncc * e.lag;
      wSum += w;
      pSum += e.ppm * w;
      inlierCount++;
    }
  }

  if (inlierCount < minPairs || inlierCount / estimates.length < 0.55 || wSum <= 0) {
    return noOp;
  }

  const rawDeltaPpm = pSum / wSum;
  const clampedDeltaPpm = Math.max(-maxDeltaPpm, Math.min(maxDeltaPpm, rawDeltaPpm));
  if (Math.abs(clampedDeltaPpm) < 12) {
    return noOp;
  }

  // Guardrail 3: Objective Anti-Regression Verification on fine edge pairs
  let baselineScore = 0;
  let candidateScore = 0;
  for (const pair of evalPairs) {
    const physLag = pair.lag * physLinesPerRow;
    const margin = Math.max(4, Math.ceil(physLag * fineW * (maxDeltaPpm * 1e-6)) + 6);
    baselineScore += evalEdgeNcc(pair.eA, pair.normA, pair.eB, pair.normB, 0, margin);
    const candShift = physLag * fineW * (clampedDeltaPpm * 1e-6);
    candidateScore += evalEdgeNcc(pair.eA, pair.normA, pair.eB, pair.normB, candShift, margin);
  }
  baselineScore /= Math.max(1, evalPairs.length);
  candidateScore /= Math.max(1, evalPairs.length);

  if (candidateScore < baselineScore + 0.015) {
    return noOp;
  }

  const targetSlantPpm = Math.max(
    -MAX_WEFAX_TOTAL_SLANT_PPM,
    Math.min(MAX_WEFAX_TOTAL_SLANT_PPM, frame.slantPpm + clampedDeltaPpm),
  );

  return {
    slantPpm: targetSlantPpm,
    deltaSlantPpm: targetSlantPpm - frame.slantPpm,
    applied: true,
    inlierPairs: inlierCount,
  };
}

/** Adds the pixels of the picture as it was received, drawn again from the signal. */
export function withRedrawnPixels(
  signal: Omit<WefaxDecodedFrame, 'grayscale' | 'rgb'>,
): WefaxDecodedFrame {
  const frame: WefaxDecodedFrame = { ...signal, grayscale: new Uint8Array() };
  const settings = { slantPpm: frame.slantPpm, phaseMs: 0 };
  if (!frame.color) return { ...frame, grayscale: redrawWefaxGrayscale(frame, settings) };
  const { rgb } = redrawWefaxRgbWithDims(frame, settings);
  const grayscale = new Uint8Array(frame.width * frame.height);
  for (let i = 0; i < grayscale.length; i++) {
    grayscale[i] = (77 * rgb[i * 3] + 150 * rgb[i * 3 + 1] + 29 * rgb[i * 3 + 2]) >> 8;
  }
  return { ...frame, grayscale, rgb };
}

/**
 * Lossless post-decode WEFAX RGBA redraw returning a standard `ImageBuffer`
 * suitable for Canvas rendering, PNG/JPG export, or test metrics comparison.
 */
export function redrawWefaxFrame(
  frame: WefaxDecodedFrame,
  adjustments: WefaxRedrawAdjustments,
): ImageBuffer {
  if (frame.color) {
    const res = redrawWefaxRgbWithDims(frame, adjustments);
    return rgbToImageBuffer(res.rgb, res.width, res.height);
  }
  const res = redrawWefaxGrayscaleWithDims(frame, adjustments);
  return grayscaleToImageBuffer(res.grayscale, res.width, res.height);
}

/**
 * Convenience helper for offline decoding of a full WEFAX PCM buffer.
 */
export function decodeWefaxOffline(
  pcm: Float32Array,
  sampleRate: number,
  options?: {
    ioc?: WefaxIoc;
    lpm?: WefaxLpm;
    color?: boolean;
    autoApt?: boolean;
    forceManual?: boolean;
    maxLines?: number;
    chunkSize?: number;
  },
): WefaxDecodedFrame | null {
  let completed: WefaxDecodedFrame | null = null;
  const decoder = new WefaxDecoder({
    sampleRate,
    ioc: options?.ioc ?? 576,
    lpm: options?.lpm ?? 120,
    color: options?.color ?? false,
    autoApt: options?.forceManual ? false : (options?.autoApt ?? true),
    maxLines: options?.maxLines,
    callbacks: {
      onFrameComplete: (f) => {
        completed = f;
      },
    },
  });

  if (options?.forceManual) {
    decoder.forceStart({ ioc: options?.ioc, lpm: options?.lpm, color: options?.color });
  }

  const chunkSize = options?.chunkSize ?? 4096;
  for (let i = 0; i < pcm.length; i += chunkSize) {
    decoder.processSamples(pcm.subarray(i, Math.min(pcm.length, i + chunkSize)));
    if (completed) break;
  }

  if (!completed) {
    completed = decoder.flush();
  }
  return completed;
}
