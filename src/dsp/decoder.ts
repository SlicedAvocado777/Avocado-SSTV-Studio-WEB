import type {
  DecodedFrame,
  DecoderStatus,
  ImageBuffer,
  RedrawAdjustments,
  SstvModeSpec,
  SyncLockState,
} from './types';
import {
  FREQ_BLACK,
  FREQ_LEADER,
  FREQ_SYNC,
  FREQ_VIS_BIT_0,
  FREQ_VIS_BIT_1,
  HEADER_LEADER_MS,
  VIS_BIT_MS,
  VIS_TOTAL_BITS,
  computeVisEvenParity,
  freqToLevel,
  getDefaultPhaseOffsetMs,
  getFrameCount,
  getModeByVisCode,
} from './modes';
import { ExponentialMovingAverage, FmDemodulator } from './filters';
import { yCbCrToRgb } from './color';
import { getRowShiftMs } from './rowShift';

export interface DecoderCallbacks {
  onModeDetected?: (mode: SstvModeSpec, visDetected: boolean, visParityOk: boolean | null) => void;
  onScanLine?: (lineIndex: number, totalLines: number, image: ImageBuffer) => void;
  onFrameComplete?: (frame: DecodedFrame) => void;
}

export interface DecoderOptions {
  readonly sampleRate: number;
  readonly autoVis?: boolean;
  /** Optional fallback mode for immediate Free-run live scanning while waiting for VIS. */
  readonly freeRunMode?: SstvModeSpec | null;
  readonly callbacks?: DecoderCallbacks;
}

/**
 * Evaluates how closely `freqHz` matches the 1200 Hz sync pulse (in [-1, +1]).
 */
function syncAffinity(freqHz: number, syncTargetHz: number): number {
  const diff = Math.abs(freqHz - syncTargetHz);
  const s = 1 - diff / 180;
  return s < -1 ? -1 : s;
}

/**
 * Evaluates how clearly `freqHz` is above the 1350 Hz sync/video boundary (in [-1, +1]).
 */
function videoAffinity(freqHz: number, thresholdHz: number): number {
  const s = (freqHz - thresholdHz) / 180;
  return s < -1 ? -1 : s > 1 ? 1 : s;
}

interface SyncMatchResult {
  readonly found: boolean;
  readonly position: number;
  readonly syncScore: number;
  readonly inBandRatio: number;
  readonly postVid: number;
  readonly meanSyncFreq: number;
  readonly postMeanFreq: number;
  readonly usedComb?: boolean;
}

/**
 * Matched-filter horizontal sync pulse detector with sub-sample parabolic peak refinement.
 * Searches for a `syncSamples`-wide 1200 Hz pulse ending at `t` inside `[searchStart, searchEnd]`,
 * followed by a rising edge into porch/video (>= 1350 Hz), while rejecting broadband FM noise
 * and 1500 Hz dark image pixels via frequency-offset and contrast checks.
 */
function findSyncPulseInWindow(
  freqs: Float32Array,
  validLength: number,
  searchStart: number,
  searchEnd: number,
  syncSamples: number,
  edgeSamples: number,
  freqOffsetHz: number,
  minSyncScore = 0.45,
  minInBandRatio = 0.55,
  minPostVid = 0.15,
  maxFreqDevHz = 115,
): SyncMatchResult {
  const syncTarget = FREQ_SYNC + freqOffsetHz;
  const edgeThreshold = 1350 + freqOffsetHz;
  const w = Math.max(4, Math.round(syncSamples));
  const e = Math.max(3, Math.round(edgeSamples));

  const lo = Math.max(w + e, Math.floor(searchStart));
  const hi = Math.min(validLength - e - 1, Math.ceil(searchEnd));
  if (hi <= lo) {
    return {
      found: false,
      position: searchStart,
      syncScore: -1,
      inBandRatio: 0,
      postVid: -1,
      meanSyncFreq: 0,
      postMeanFreq: 0,
    };
  }

  // Build local prefix sums for O(1) window evaluation
  const bufStart = lo - w - e;
  const bufEnd = hi + e + 1;
  const span = bufEnd - bufStart;
  const prefSync = new Float64Array(span + 1);
  const prefVid = new Float64Array(span + 1);
  const prefFreq = new Float64Array(span + 1);
  const prefInBand = new Int32Array(span + 1);

  for (let i = 0; i < span; i++) {
    const f = freqs[bufStart + i];
    prefSync[i + 1] = prefSync[i] + syncAffinity(f, syncTarget);
    prefVid[i + 1] = prefVid[i] + videoAffinity(f, edgeThreshold);
    prefFreq[i + 1] = prefFreq[i] + f;
    prefInBand[i + 1] = prefInBand[i] + (Math.abs(f - syncTarget) <= 150 ? 1 : 0);
  }

  const invW = 1 / w;
  const invE = 1 / e;

  let bestT = lo;
  let bestCombined = -Infinity;
  let bestSyncAvg = -1;
  let bestInBandRatio = 0;
  let bestPostVid = -1;
  let bestSyncMean = 0;
  let bestPostMean = 0;

  const scores = new Float32Array(hi - lo + 1);

  for (let t = lo; t <= hi; t++) {
    const idx = t - bufStart;
    const syncAvg = (prefSync[idx] - prefSync[idx - w]) * invW;
    const postVid = (prefVid[idx + e] - prefVid[idx]) * invE;
    const preVid = (prefVid[idx - w] - prefVid[idx - w - e]) * invE;
    const inBandRatio = (prefInBand[idx] - prefInBand[idx - w]) * invW;
    const combined = syncAvg + 0.4 * postVid + 0.15 * preVid + 0.25 * inBandRatio;
    scores[t - lo] = combined;

    if (combined > bestCombined) {
      bestCombined = combined;
      bestT = t;
      bestSyncAvg = syncAvg;
      bestInBandRatio = inBandRatio;
      bestPostVid = postVid;
      bestSyncMean = (prefFreq[idx] - prefFreq[idx - w]) * invW;
      bestPostMean = (prefFreq[idx + e] - prefFreq[idx]) * invE;
    }
  }

  // Sub-sample parabolic interpolation around the peak
  let refinedPos = bestT;
  const localIdx = bestT - lo;
  if (localIdx > 0 && localIdx < scores.length - 1) {
    const yL = scores[localIdx - 1];
    const yC = scores[localIdx];
    const yR = scores[localIdx + 1];
    const denom = 2 * (yL - 2 * yC + yR);
    if (Math.abs(denom) > 1e-6) {
      const delta = (yL - yR) / denom;
      if (delta > -1 && delta < 1) {
        refinedPos = bestT + delta;
      }
    }
  }

  const found =
    bestSyncAvg >= minSyncScore &&
    bestInBandRatio >= minInBandRatio &&
    bestPostVid >= minPostVid &&
    bestPostMean >= Math.max(1330 + freqOffsetHz, bestSyncMean + 125) &&
    Math.abs(bestSyncMean - syncTarget) <= maxFreqDevHz;

  return {
    found,
    position: refinedPos,
    syncScore: bestSyncAvg,
    inBandRatio: bestInBandRatio,
    postVid: bestPostVid,
    meanSyncFreq: bestSyncMean,
    postMeanFreq: bestPostMean,
    usedComb: false,
  };
}

/** Most scan frames redrawn after sync was found again at a shifted position. */
const MAX_REALIGN_FRAMES = 32;
/** Lines averaged to find a moved sync in noise, and how clear the result must be. */
const FOLD_LINES = 10;
const FOLD_LINES_AT_END = 6;
const FOLD_MIN_SYNC = 0.2;
const FOLD_MIN_GAIN = 0.25;

const COMB_LINE_WEIGHTS = [0.46, 0.26, 0.17, 0.11] as const;

/**
 * Multi-line coherent comb-filtered sync detector for weak acoustic signals.
 * When single-line SNR is strong, returns the immediate single-line lock for crisp
 * glitch tracking; when single-line SNR is weak, folds up to 4 preceding scanlines
 * (`t - k * estLineSamples`) to boost sync pulse SNR by ~5 dB without phase wander.
 */
function findCombSyncPulseInWindow(
  freqs: Float32Array,
  validLength: number,
  expectedSyncEnd: number,
  winHalf: number,
  estLineSamples: number,
  maxHistoryLines: number,
  syncSamples: number,
  edgeSamples: number,
  freqOffsetHz: number,
): SyncMatchResult {
  const single = findSyncPulseInWindow(
    freqs,
    validLength,
    expectedSyncEnd - winHalf,
    expectedSyncEnd + winHalf,
    syncSamples,
    edgeSamples,
    freqOffsetHz,
    0.48,
    0.55,
    0.15,
    115,
  );

  // Fast path: strong clean single-line sync lock
  if (single.found && single.syncScore >= 0.64 && single.inBandRatio >= 0.64) {
    return single;
  }

  const maxK = Math.min(3, Math.max(0, maxHistoryLines));
  if (maxK === 0) {
    return single;
  }

  const syncTarget = FREQ_SYNC + freqOffsetHz;
  const edgeThreshold = 1350 + freqOffsetHz;
  const w = Math.max(4, Math.round(syncSamples));
  const e = Math.max(3, Math.round(edgeSamples));
  const lo = Math.max(w + e, Math.floor(expectedSyncEnd - winHalf));
  const hi = Math.min(validLength - e - 1, Math.ceil(expectedSyncEnd + winHalf));
  if (hi <= lo) return single;

  const numOffsets = hi - lo + 1;
  const combCombined = new Float64Array(numOffsets);
  const combSyncAvg = new Float64Array(numOffsets);
  const combInBand = new Float64Array(numOffsets);
  const combPostVid = new Float64Array(numOffsets);
  const combSyncMean = new Float64Array(numOffsets);
  const combPostMean = new Float64Array(numOffsets);
  let totalWeight = 0;
  let foldedLines = 0;

  const invW = 1 / w;
  const invE = 1 / e;

  for (let k = 0; k <= maxK; k++) {
    const shift = Math.round(k * estLineSamples);
    const kLo = lo - shift;
    const kHi = hi - shift;
    if (kLo < w + e || kHi >= validLength - e) break;

    const weight = COMB_LINE_WEIGHTS[k];
    totalWeight += weight;
    foldedLines++;

    const bufStart = kLo - w - e;
    const bufEnd = kHi + e + 1;
    const span = bufEnd - bufStart;
    const prefSync = new Float64Array(span + 1);
    const prefVid = new Float64Array(span + 1);
    const prefFreq = new Float64Array(span + 1);
    const prefInBand = new Int32Array(span + 1);

    for (let i = 0; i < span; i++) {
      const f = freqs[bufStart + i];
      prefSync[i + 1] = prefSync[i] + syncAffinity(f, syncTarget);
      prefVid[i + 1] = prefVid[i] + videoAffinity(f, edgeThreshold);
      prefFreq[i + 1] = prefFreq[i] + f;
      prefInBand[i + 1] = prefInBand[i] + (Math.abs(f - syncTarget) <= 150 ? 1 : 0);
    }

    for (let m = 0; m < numOffsets; m++) {
      const idx = kLo + m - bufStart;
      const sAvg = (prefSync[idx] - prefSync[idx - w]) * invW;
      const pVid = (prefVid[idx + e] - prefVid[idx]) * invE;
      const prVid = (prefVid[idx - w] - prefVid[idx - w - e]) * invE;
      const inB = (prefInBand[idx] - prefInBand[idx - w]) * invW;
      const sMean = (prefFreq[idx] - prefFreq[idx - w]) * invW;
      const pMean = (prefFreq[idx + e] - prefFreq[idx]) * invE;

      combSyncAvg[m] += weight * sAvg;
      combInBand[m] += weight * inB;
      combPostVid[m] += weight * pVid;
      combSyncMean[m] += weight * sMean;
      combPostMean[m] += weight * pMean;
      combCombined[m] += weight * (sAvg + 0.4 * pVid + 0.15 * prVid + 0.25 * inB);
    }
  }

  if (foldedLines < 2 || totalWeight <= 0) {
    return single;
  }

  const invWeight = 1 / totalWeight;
  let bestM = 0;
  let bestComb = -Infinity;
  for (let m = 0; m < numOffsets; m++) {
    combCombined[m] *= invWeight;
    if (combCombined[m] > bestComb) {
      bestComb = combCombined[m];
      bestM = m;
    }
  }

  let refinedPos = lo + bestM;
  if (bestM > 0 && bestM < numOffsets - 1) {
    const yL = combCombined[bestM - 1];
    const yC = combCombined[bestM];
    const yR = combCombined[bestM + 1];
    const denom = 2 * (yL - 2 * yC + yR);
    if (Math.abs(denom) > 1e-6) {
      const delta = (yL - yR) / denom;
      if (delta > -1 && delta < 1) {
        refinedPos += delta;
      }
    }
  }

  const normSyncAvg = combSyncAvg[bestM] * invWeight;
  const normInBand = combInBand[bestM] * invWeight;
  const normPostVid = combPostVid[bestM] * invWeight;
  const normSyncMean = combSyncMean[bestM] * invWeight;
  const normPostMean = combPostMean[bestM] * invWeight;

  // Folded noise floor is ~5 dB lower, allowing reliable detection of faint true sync pulses
  // while still strictly enforcing 1200 Hz center frequency and post-sync rising contrast.
  const combFound =
    normSyncAvg >= 0.28 &&
    normInBand >= 0.42 &&
    normPostVid >= 0.1 &&
    normPostMean >= Math.max(1320 + freqOffsetHz, normSyncMean + 115) &&
    Math.abs(normSyncMean - syncTarget) <= 115;

  if (!combFound) {
    return single;
  }

  return {
    found: true,
    position: refinedPos,
    syncScore: normSyncAvg,
    inBandRatio: normInBand,
    postVid: normPostVid,
    meanSyncFreq: normSyncMean,
    postMeanFreq: normPostMean,
    usedComb: !single.found,
  };
}

/**
 * Reusable scratch state for decoding individual scanlines without per-line allocations.
 */
class ScanlineRenderer {
  private readonly ema = new ExponentialMovingAverage();
  private scratch = new Float32Array(16384);
  private robotEvenY = new Float32Array(512);
  private robotEvenCr = new Float32Array(512);
  private robotParityFlip = 0;
  private robotParityMismatchStreak = 0;

  reset(): void {
    this.robotParityFlip = 0;
    this.robotParityMismatchStreak = 0;
  }

  private ensureScratch(len: number): Float32Array {
    if (this.scratch.length < len) {
      this.scratch = new Float32Array(len + 1024);
    }
    return this.scratch;
  }

  private filterSegment(
    freqs: Float32Array,
    validLen: number,
    startIdx: number,
    length: number,
    pixelCount: number,
  ): Float32Array {
    const buf = this.ensureScratch(length);
    for (let i = 0; i < length; i++) {
      const srcIdx = startIdx + i;
      buf[i] =
        srcIdx < 0
          ? freqs[0]
          : srcIdx >= validLen
            ? freqs[validLen - 1]
            : freqs[srcIdx];
    }

    // Zero-phase bidirectional EMA matched to pixel bandwidth
    this.ema.setCutoff(pixelCount, 1.8 * length, 2);
    this.ema.reset(buf[0]);
    for (let i = 0; i < length; i++) {
      buf[i] = this.ema.step(buf[i]);
    }
    this.ema.reset(buf[length - 1]);
    for (let i = length - 1; i >= 0; i--) {
      buf[i] = this.ema.step(buf[i]);
    }
    return buf;
  }

  private sampleLinear(buf: Float32Array, len: number, pos: number): number {
    if (pos <= 0) return buf[0];
    if (pos >= len - 1) return buf[len - 1];
    const i0 = Math.floor(pos);
    const frac = pos - i0;
    return buf[i0] * (1 - frac) + buf[i0 + 1] * frac;
  }

  /**
   * Decodes one SSTV scan frame anchored at `syncEndSample` (trailing edge of horizontal sync)
   * with horizontal time scale `timeScale` (1.0 = nominal).
   */
  decodeFrame(
    mode: SstvModeSpec,
    freqs: Float32Array,
    validLen: number,
    internalSampleRate: number,
    syncEndSample: number,
    timeScale: number,
    freqOffsetHz: number,
    frameIdx: number,
    image: ImageBuffer,
  ): number {
    const spms = (internalSampleRate / 1000) * timeScale;
    const width = mode.width;
    const out = image.data;

    if (mode.colorEncoding === 'bw') {
      const y = frameIdx;
      if (y < 0 || y >= mode.height) return y;
      const startF = syncEndSample + mode.porchMs * spms;
      const chanLenF = mode.channelMs * spms;
      const startInt = Math.floor(startF);
      const lenInt = Math.max(4, Math.ceil(chanLenF) + 2);
      const filtered = this.filterSegment(freqs, validLen, startInt, lenInt, width);
      const fracOff = startF - startInt;
      const rowOff = y * width * 4;

      for (let x = 0; x < width; x++) {
        const pos = fracOff + ((x + 0.5) * chanLenF) / width;
        const lum = freqToLevel(this.sampleLinear(filtered, lenInt, pos) - freqOffsetHz);
        const o = rowOff + x * 4;
        out[o] = lum;
        out[o + 1] = lum;
        out[o + 2] = lum;
        out[o + 3] = 255;
      }
      return y;
    }

    if (mode.colorEncoding === 'gbr' && mode.isScottie) {
      const y = frameIdx;
      if (y < 0 || y >= mode.height) return y;
      const chanLenF = mode.channelMs * spms;
      // Relative to trailing edge of Sync (which lies between Blue and Red):
      // Red:   [+sep, +sep + chan]
      // Blue:  [-sync - chan, -sync]
      // Green: [-sync - chan - sep - chan, -sync - chan - sep]
      const redStart = syncEndSample + mode.separatorMs * spms;
      const blueStart = syncEndSample - (mode.syncMs + mode.channelMs) * spms;
      const greenStart =
        syncEndSample - (mode.syncMs + 2 * mode.channelMs + mode.separatorMs) * spms;

      const rowOff = y * width * 4;
      this.decodeChannelIntoRgba(
        freqs,
        validLen,
        greenStart,
        chanLenF,
        width,
        freqOffsetHz,
        out,
        rowOff,
        1,
      );
      this.decodeChannelIntoRgba(
        freqs,
        validLen,
        blueStart,
        chanLenF,
        width,
        freqOffsetHz,
        out,
        rowOff,
        2,
      );
      this.decodeChannelIntoRgba(
        freqs,
        validLen,
        redStart,
        chanLenF,
        width,
        freqOffsetHz,
        out,
        rowOff,
        0,
      );
      for (let x = 0; x < width; x++) out[rowOff + x * 4 + 3] = 255;
      return y;
    }

    if (mode.colorEncoding === 'gbr') {
      // Martin: Sync -> porch(sep) -> G -> sep -> B -> sep -> R -> sep
      const y = frameIdx;
      if (y < 0 || y >= mode.height) return y;
      const chanLenF = mode.channelMs * spms;
      const greenStart = syncEndSample + mode.porchMs * spms;
      const blueStart = greenStart + (mode.channelMs + mode.separatorMs) * spms;
      const redStart = blueStart + (mode.channelMs + mode.separatorMs) * spms;
      const rowOff = y * width * 4;

      this.decodeChannelIntoRgba(
        freqs,
        validLen,
        greenStart,
        chanLenF,
        width,
        freqOffsetHz,
        out,
        rowOff,
        1,
      );
      this.decodeChannelIntoRgba(
        freqs,
        validLen,
        blueStart,
        chanLenF,
        width,
        freqOffsetHz,
        out,
        rowOff,
        2,
      );
      this.decodeChannelIntoRgba(
        freqs,
        validLen,
        redStart,
        chanLenF,
        width,
        freqOffsetHz,
        out,
        rowOff,
        0,
      );
      for (let x = 0; x < width; x++) out[rowOff + x * 4 + 3] = 255;
      return y;
    }

    if (mode.colorEncoding === 'rgb') {
      // Wraase SC2: Sync -> porch -> R -> G -> B
      const y = frameIdx;
      if (y < 0 || y >= mode.height) return y;
      const chanLenF = mode.channelMs * spms;
      const redStart = syncEndSample + mode.porchMs * spms;
      const greenStart = redStart + chanLenF;
      const blueStart = greenStart + chanLenF;
      const rowOff = y * width * 4;

      this.decodeChannelIntoRgba(
        freqs,
        validLen,
        redStart,
        chanLenF,
        width,
        freqOffsetHz,
        out,
        rowOff,
        0,
      );
      this.decodeChannelIntoRgba(
        freqs,
        validLen,
        greenStart,
        chanLenF,
        width,
        freqOffsetHz,
        out,
        rowOff,
        1,
      );
      this.decodeChannelIntoRgba(
        freqs,
        validLen,
        blueStart,
        chanLenF,
        width,
        freqOffsetHz,
        out,
        rowOff,
        2,
      );
      for (let x = 0; x < width; x++) out[rowOff + x * 4 + 3] = 255;
      return y;
    }

    if (mode.colorEncoding === 'yuv-420') {
      // Robot 12 / 36 Color
      const y = frameIdx;
      if (y < 0 || y >= mode.height) return y;
      if (this.robotEvenY.length < width) {
        this.robotEvenY = new Float32Array(width);
        this.robotEvenCr = new Float32Array(width);
      }

      const yStart = syncEndSample + mode.porchMs * spms;
      const yLen = mode.channelMs * spms;
      const sepStart = yStart + yLen;
      const sepLen = Math.max(2, Math.round(mode.separatorMs * spms));
      const cStart = sepStart + (mode.separatorMs + mode.separatorPorchMs) * spms;
      const cLen = mode.chromaMs * spms;

      // Classify even (1500 Hz sep -> Cr) vs odd (2300 Hz sep -> Cb) with multi-line hysteresis
      // so weak-signal FM noise spikes on a 4.5ms separator never swap Cr/Cb into pink/green streaks.
      let sepSum = 0;
      let sepCnt = 0;
      const s0 = Math.max(0, Math.round(sepStart + sepLen * 0.15));
      const s1 = Math.min(validLen, Math.round(sepStart + sepLen * 0.85));
      for (let i = s0; i < s1; i++) {
        sepSum += freqs[i] - freqOffsetHz;
        sepCnt++;
      }
      const sepMean = sepCnt > 0 ? sepSum / sepCnt : FREQ_LEADER;

      if (frameIdx === 0) {
        this.robotParityFlip = sepMean > 2160 ? 1 : 0;
        this.robotParityMismatchStreak = 0;
      } else {
        const expectedEven = ((frameIdx + this.robotParityFlip) & 1) === 0;
        const clearlyInverted =
          (expectedEven && sepMean > 2140) || (!expectedEven && sepMean < 1660);
        if (clearlyInverted) {
          this.robotParityMismatchStreak++;
          if (this.robotParityMismatchStreak >= 4) {
            this.robotParityFlip ^= 1;
            this.robotParityMismatchStreak = 0;
          }
        } else {
          this.robotParityMismatchStreak = Math.max(0, this.robotParityMismatchStreak - 1);
        }
      }
      const isEven = ((frameIdx + this.robotParityFlip) & 1) === 0;

      const yVals = this.sampleChannelValues(freqs, validLen, yStart, yLen, width, freqOffsetHz);
      const cVals = this.sampleChannelValues(freqs, validLen, cStart, cLen, width, freqOffsetHz);

      if (isEven) {
        this.robotEvenY.set(yVals);
        this.robotEvenCr.set(cVals);
        // Immediate grayscale/partial preview on even line before odd line arrives
        const rowOff = y * width * 4;
        for (let x = 0; x < width; x++) {
          const [r, g, b] = yCbCrToRgb(yVals[x], 128, cVals[x]);
          const o = rowOff + x * 4;
          out[o] = r;
          out[o + 1] = g;
          out[o + 2] = b;
          out[o + 3] = 255;
        }
      } else {
        // Combine with previous even line's Cr
        const prevY = Math.max(0, y - 1);
        const prevRowOff = prevY * width * 4;
        const currRowOff = y * width * 4;
        for (let x = 0; x < width; x++) {
          const cr = this.robotEvenCr[x];
          const cb = cVals[x];
          const [r0, g0, b0] = yCbCrToRgb(this.robotEvenY[x], cb, cr);
          const o0 = prevRowOff + x * 4;
          out[o0] = r0;
          out[o0 + 1] = g0;
          out[o0 + 2] = b0;
          out[o0 + 3] = 255;

          const [r1, g1, b1] = yCbCrToRgb(yVals[x], cb, cr);
          const o1 = currRowOff + x * 4;
          out[o1] = r1;
          out[o1 + 1] = g1;
          out[o1 + 2] = b1;
          out[o1 + 3] = 255;
        }
      }
      return y;
    }

    if (mode.colorEncoding === 'yuv-422') {
      // Robot 24 / 72 Color
      const y = frameIdx;
      if (y < 0 || y >= mode.height) return y;
      const yStart = syncEndSample + mode.porchMs * spms;
      const yLen = mode.channelMs * spms;
      const sepGap = (mode.separatorMs + mode.separatorPorchMs) * spms;
      const crStart = yStart + yLen + sepGap;
      const cLen = mode.chromaMs * spms;
      const cbStart = crStart + cLen + sepGap;

      const yVals = this.sampleChannelValues(freqs, validLen, yStart, yLen, width, freqOffsetHz);
      const crVals = this.sampleChannelValues(freqs, validLen, crStart, cLen, width, freqOffsetHz);
      const cbVals = this.sampleChannelValues(freqs, validLen, cbStart, cLen, width, freqOffsetHz);
      const rowOff = y * width * 4;

      for (let x = 0; x < width; x++) {
        const [r, g, b] = yCbCrToRgb(yVals[x], cbVals[x], crVals[x]);
        const o = rowOff + x * 4;
        out[o] = r;
        out[o + 1] = g;
        out[o + 2] = b;
        out[o + 3] = 255;
      }
      return y;
    }

    if (mode.colorEncoding === 'pd-yuv') {
      // PD modes: 2 image rows per frame -> Y0, CrAvg, CbAvg, Y1
      const y0 = frameIdx * 2;
      if (y0 < 0 || y0 >= mode.height) return y0;
      const y1 = Math.min(mode.height - 1, y0 + 1);
      const chanLen = mode.channelMs * spms;
      const y0Start = syncEndSample + mode.porchMs * spms;
      const crStart = y0Start + chanLen;
      const cbStart = crStart + chanLen;
      const y1Start = cbStart + chanLen;

      const y0Vals = this.sampleChannelValues(freqs, validLen, y0Start, chanLen, width, freqOffsetHz);
      const crVals = this.sampleChannelValues(freqs, validLen, crStart, chanLen, width, freqOffsetHz);
      const cbVals = this.sampleChannelValues(freqs, validLen, cbStart, chanLen, width, freqOffsetHz);
      const y1Vals = this.sampleChannelValues(freqs, validLen, y1Start, chanLen, width, freqOffsetHz);

      const rowOff0 = y0 * width * 4;
      const rowOff1 = y1 * width * 4;
      for (let x = 0; x < width; x++) {
        const cb = cbVals[x];
        const cr = crVals[x];
        const [r0, g0, b0] = yCbCrToRgb(y0Vals[x], cb, cr);
        const o0 = rowOff0 + x * 4;
        out[o0] = r0;
        out[o0 + 1] = g0;
        out[o0 + 2] = b0;
        out[o0 + 3] = 255;

        const [r1, g1, b1] = yCbCrToRgb(y1Vals[x], cb, cr);
        const o1 = rowOff1 + x * 4;
        out[o1] = r1;
        out[o1 + 1] = g1;
        out[o1 + 2] = b1;
        out[o1 + 3] = 255;
      }
      return y1;
    }

    return frameIdx;
  }

  private decodeChannelIntoRgba(
    freqs: Float32Array,
    validLen: number,
    startF: number,
    chanLenF: number,
    width: number,
    freqOffsetHz: number,
    out: Uint8ClampedArray,
    rowOff: number,
    rgbChannelIndex: 0 | 1 | 2,
  ): void {
    const startInt = Math.floor(startF);
    const lenInt = Math.max(4, Math.ceil(chanLenF) + 2);
    const filtered = this.filterSegment(freqs, validLen, startInt, lenInt, width);
    const fracOff = startF - startInt;
    for (let x = 0; x < width; x++) {
      const pos = fracOff + ((x + 0.5) * chanLenF) / width;
      const val = freqToLevel(this.sampleLinear(filtered, lenInt, pos) - freqOffsetHz);
      out[rowOff + x * 4 + rgbChannelIndex] = val;
    }
  }

  private sampleChannelValues(
    freqs: Float32Array,
    validLen: number,
    startF: number,
    chanLenF: number,
    width: number,
    freqOffsetHz: number,
  ): Float32Array {
    const startInt = Math.floor(startF);
    const lenInt = Math.max(4, Math.ceil(chanLenF) + 2);
    const filtered = this.filterSegment(freqs, validLen, startInt, lenInt, width);
    const fracOff = startF - startInt;
    const vals = new Float32Array(width);
    for (let x = 0; x < width; x++) {
      const pos = fracOff + ((x + 0.5) * chanLenF) / width;
      vals[x] = freqToLevel(this.sampleLinear(filtered, lenInt, pos) - freqOffsetHz);
    }
    return vals;
  }
}

const MAX_REALTIME_SLANT_PPM = 5000;

interface SegmentedSlopeResult {
  readonly slope: number;
  readonly inlierCount: number;
  readonly totalCount: number;
  readonly residualMad: number;
  readonly inliers: ReadonlyArray<readonly [number, number]>;
}

/**
 * Splits ordered `(frameIdx, pos)` points into continuous segments whenever a phase
 * step / audio buffer drop / wide re-lock discontinuity exceeds `stepBreakTol`,
 * preventing cross-discontinuity pairs from biasing slope estimation.
 */
function partitionContinuousSegments(
  points: ReadonlyArray<readonly [number, number]>,
  refSlope: number,
  stepBreakTol: number,
  driftAllowancePerFrame: number,
): Array<Array<readonly [number, number]>> {
  if (points.length === 0) return [];
  const sorted = [...points].sort((a, b) => a[0] - b[0]);
  const segments: Array<Array<readonly [number, number]>> = [[sorted[0]]];

  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1];
    const curr = sorted[i];
    const df = curr[0] - prev[0];
    if (df <= 0) continue;

    const expectedDelta = df * refSlope;
    const jump = Math.abs(curr[1] - prev[1] - expectedDelta);
    const allowed = stepBreakTol + df * driftAllowancePerFrame;
    if (jump > allowed) {
      segments.push([curr]);
    } else {
      segments[segments.length - 1].push(curr);
    }
  }

  return segments;
}

/**
 * Discontinuity-aware Theil-Sen + pooled within-segment demeaned OLS slope estimator.
 * Only pairs points within the same continuous segment, so a mid-frame audio drop or
 * sync re-lock (even at the exact midpoint of the image) cannot bias the estimated slope.
 */
function estimateSegmentedSlopeDetailed(
  points: ReadonlyArray<readonly [number, number]>,
  centerSlope: number,
  refSlope: number,
  maxAbsSlopeDev: number,
  spms: number,
  options?: { readonly recentLimit?: number },
): SegmentedSlopeResult | null {
  if (points.length < 3) return null;
  const recentLimit = options?.recentLimit;
  const subset =
    recentLimit !== undefined && points.length > recentLimit
      ? points.slice(points.length - recentLimit)
      : points;

  const stepBreakTol = Math.max(3, 3.5 * spms);
  const driftAllowancePerFrame = maxAbsSlopeDev * 1.2;
  const segments = partitionContinuousSegments(
    subset,
    refSlope,
    stepBreakTol,
    driftAllowancePerFrame,
  );

  // Collect intra-segment pairwise slopes only (never cross a phase jump / re-lock!)
  // Enforce longer minimum baseline span `minDx` when segments are long so weak-signal
  // 1-2ms sync jitter across adjacent lines cannot inject huge +-600ppm slant noise.
  const slopes: number[] = [];
  for (const seg of segments) {
    if (seg.length < 3) continue;
    const segSpan = seg[seg.length - 1][0] - seg[0][0];
    const minDx = segSpan >= 24 ? 10 : segSpan >= 12 ? 5 : 2;
    const step = seg.length > 48 ? Math.ceil(seg.length / 36) : seg.length > 24 ? 2 : 1;
    for (let i = 0; i < seg.length; i += step) {
      for (let j = i + 1; j < seg.length; j += step) {
        const dx = seg[j][0] - seg[i][0];
        if (dx >= minDx) {
          const s = (seg[j][1] - seg[i][1]) / dx;
          if (Math.abs(s - centerSlope) <= maxAbsSlopeDev) {
            slopes.push(s);
          }
        }
      }
    }
  }

  if (slopes.length === 0) return null;
  slopes.sort((a, b) => a - b);
  const medianSlope = slopes[slopes.length >> 1];

  // Refine with pooled within-segment demeaned OLS on inliers (invariant to per-segment intercepts!)
  const inlierTol = Math.max(3, 2.2 * spms);
  let num = 0;
  let den = 0;
  const allInliers: Array<readonly [number, number]> = [];
  const absResiduals: number[] = [];

  for (const seg of segments) {
    if (seg.length < 3) continue;
    const segIntercepts = seg.map(([x, y]) => y - x * medianSlope);
    segIntercepts.sort((a, b) => a - b);
    const segMedIntercept = segIntercepts[segIntercepts.length >> 1];

    const segInliers: Array<readonly [number, number]> = [];
    let meanX = 0;
    let meanY = 0;
    for (const pt of seg) {
      const err = Math.abs(pt[1] - (segMedIntercept + pt[0] * medianSlope));
      if (err <= inlierTol) {
        segInliers.push(pt);
        meanX += pt[0];
        meanY += pt[1];
      }
    }
    if (segInliers.length < 3) continue;
    meanX /= segInliers.length;
    meanY /= segInliers.length;

    for (const [x, y] of segInliers) {
      const dx = x - meanX;
      const dy = y - meanY;
      num += dx * dy;
      den += dx * dx;
      allInliers.push([x, y]);
    }
  }

  const rawSlope = den > 1e-6 && allInliers.length >= 3 ? num / den : medianSlope;
  const clampedSlope = Math.max(
    centerSlope - maxAbsSlopeDev,
    Math.min(centerSlope + maxAbsSlopeDev, rawSlope),
  );

  // Measure per-segment residual MAD using final refined slope
  for (const seg of segments) {
    if (seg.length < 3) continue;
    const segIntercepts = seg.map(([x, y]) => y - x * clampedSlope);
    segIntercepts.sort((a, b) => a - b);
    const segMed = segIntercepts[segIntercepts.length >> 1];
    for (const [x, y] of seg) {
      const err = Math.abs(y - (segMed + x * clampedSlope));
      if (err <= inlierTol) absResiduals.push(err);
    }
  }
  absResiduals.sort((a, b) => a - b);
  const residualMad =
    absResiduals.length > 0 ? absResiduals[absResiduals.length >> 1] : Number.POSITIVE_INFINITY;

  return {
    slope: clampedSlope,
    inlierCount: allInliers.length,
    totalCount: subset.length,
    residualMad,
    inliers: allInliers,
  };
}

/**
 * Robust segmented slope regression over `(frameIdx, syncPos)` pairs with
 * discontinuity isolation and outlier rejection.
 */
function estimateSlopeRegression(
  points: ReadonlyArray<readonly [number, number]>,
  nominalLineSamples: number,
  currentEst: number,
  spms: number,
  options?: { readonly global?: boolean; readonly maxPpm?: number },
): number | null {
  const maxPpm = options?.maxPpm ?? MAX_REALTIME_SLANT_PPM;
  const maxDev = nominalLineSamples * (maxPpm * 1e-6);
  const res = estimateSegmentedSlopeDetailed(
    points,
    nominalLineSamples,
    currentEst,
    maxDev,
    spms,
    { recentLimit: options?.global ? undefined : 64 },
  );
  if (!res || res.inlierCount < 3) return null;
  return res.slope;
}

/**
 * Streaming & offline SSTV Decoder with:
 * - Complex I/Q FM Demodulator (dynamic sample rate)
 * - Auto VIS header detection + Even Parity check
 * - Manual mode Force Start with automatic horizontal sync lock
 * - Matched-filter per-line Auto Sync + Narrow-window Flywheel + Dynamic Slant tracking
 * - Raw frequency buffer retention for lossless post-decode Slant/Phase redraw
 */
export class SstvDecoder {
  readonly sampleRate: number;
  readonly internalSampleRate: number;

  private readonly demod: FmDemodulator;
  private readonly renderer = new ScanlineRenderer();
  private readonly callbacks: DecoderCallbacks;
  private autoVis: boolean;

  // Idle rolling frequency buffer (~2.5 seconds) for header/VIS and pre-roll
  private idleBuf: Float32Array;
  private idleLen = 0;
  private readonly idleCapacity: number;

  // Moving average smoother & Schmitt state for header break detection
  private readonly smoothWin: number;
  private readonly smoothRing: Float32Array;
  private smoothPos = 0;
  private smoothSum = 0;
  private breakTriggerLow = false;
  private breakPulseSamples = 0;
  private pendingBreakEnds: number[] = [];

  // Active reception state
  private state: 'idle' | 'freerun' | 'receiving' | 'complete' = 'idle';
  private syncState: SyncLockState = 'searching';
  private mode: SstvModeSpec | null = null;
  private visDetected = false;
  private visParityOk: boolean | null = null;
  private image: ImageBuffer | null = null;

  // Free-run monitor state (live scan while waiting for VIS in background)
  private freeRunMode: SstvModeSpec | null = null;
  private readonly freeRunRenderer = new ScanlineRenderer();
  private freeRunImage: ImageBuffer | null = null;
  private freeRunBuf: Float32Array;
  private freeRunBufLen = 0;
  private readonly freeRunBufCapacity: number;
  private freeRunBufAbsStart = 0;
  private freeRunHistory = new Float32Array(0);
  private freeRunHistoryTotal = 0;
  private freeRunLineAbsSyncs = new Float64Array(0);
  private freeRunLineOrders = new Int32Array(0);
  private freeRunDecodedCount = 0;
  private freeRunFrameIdx = 0;
  private freeRunNextSync = 0;
  private freeRunCurrentLine = 0;

  // Frame frequency storage (monotonic indices for current frame)
  private frameFreqs = new Float32Array(0);
  private frameFreqLen = 0;
  private anchorSample = 0;
  private nominalLineSamples = 0;
  private estLineSamples = 0;
  private expectedSyncEnd = 0;
  private currentFrameIdx = 0;
  private totalFrames = 0;
  private currentLine = 0;
  private frequencyOffsetHz = 0;
  private slantPpm = 0;
  private lockedFrames = 0;
  private processedFrames = 0;
  private lockedSyncs: Array<[number, number]> = [];
  private lineSyncEnds: number[] = [];
  private consecutiveMisses = 0;
  private framesSinceWideSnap = 0;
  private framesSinceStrongSync = 0;
  private reacquireCandidate: { frameIdx: number; position: number; hits: number } | null = null;
  private manualSearchCursor = 0;
  private lastCompletedFrame: DecodedFrame | null = null;

  constructor(options: DecoderOptions) {
    this.sampleRate = options.sampleRate;
    this.autoVis = options.autoVis ?? true;
    this.callbacks = options.callbacks ?? {};
    this.demod = new FmDemodulator(options.sampleRate);
    this.internalSampleRate = this.demod.outputSampleRate;

    this.idleCapacity = Math.round(this.internalSampleRate * 2.5);
    this.idleBuf = new Float32Array(this.idleCapacity);

    this.freeRunBufCapacity = Math.round(this.internalSampleRate * 2.5);
    this.freeRunBuf = new Float32Array(this.freeRunBufCapacity);

    this.smoothWin = Math.max(5, Math.round(0.0025 * this.internalSampleRate) | 1);
    this.smoothRing = new Float32Array(this.smoothWin);
    this.smoothRing.fill(FREQ_LEADER);
    this.smoothSum = FREQ_LEADER * this.smoothWin;

    if (options.freeRunMode) {
      this.setFreeRunMode(options.freeRunMode);
    }
  }

  setAutoVis(enabled: boolean): void {
    this.autoVis = enabled;
  }

  /**
   * Enables or updates Free-run live monitor scanning while waiting for VIS.
   * Pass `null` to disable Free-run (returns to standard idle behavior).
   */
  setFreeRunMode(mode: SstvModeSpec | null): void {
    this.freeRunMode = mode;
    if (!mode) {
      if (this.state === 'freerun') {
        this.state = 'idle';
        this.freeRunImage = null;
        this.freeRunBufLen = 0;
      }
      return;
    }

    // If currently idle, complete, or already in freerun with a different mode, initialize freerun buffer
    if (this.state !== 'receiving') {
      const modeChanged = !this.freeRunImage || this.freeRunImage.width !== mode.width || this.freeRunImage.height !== mode.height;
      this.enterFreeRun(mode, modeChanged);
    }
  }

  private enterFreeRun(mode: SstvModeSpec, notifyReset: boolean): void {
    this.freeRunMode = mode;
    this.freeRunRenderer.reset();
    this.freeRunImage = {
      width: mode.width,
      height: mode.height,
      data: new Uint8ClampedArray(mode.width * mode.height * 4),
    };
    const spms = this.internalSampleRate / 1000;
    const totalFrames = getFrameCount(mode);
    const historyCap = Math.ceil((totalFrames + 6) * mode.frameMs * spms) + 2048;
    if (this.freeRunHistory.length !== historyCap) {
      this.freeRunHistory = new Float32Array(historyCap);
    }
    this.freeRunHistoryTotal = 0;
    this.freeRunLineAbsSyncs = new Float64Array(totalFrames);
    this.freeRunLineAbsSyncs.fill(Number.NaN);
    this.freeRunLineOrders = new Int32Array(totalFrames);
    this.freeRunLineOrders.fill(-1);
    this.freeRunDecodedCount = 0;

    this.freeRunBufLen = 0;
    this.freeRunBufAbsStart = 0;
    this.freeRunFrameIdx = 0;
    this.freeRunCurrentLine = 0;
    const preSamples = mode.isScottie
      ? (2 * (mode.channelMs + mode.separatorMs) + mode.syncMs) * spms
      : (mode.syncMs + 2) * spms;
    this.freeRunNextSync = Math.ceil(preSamples);
    this.state = 'freerun';
    this.syncState = 'searching';
    this.visDetected = false;
    this.visParityOk = null;
    if (notifyReset) {
      this.callbacks.onModeDetected?.(mode, false, null);
    }
  }

  getStatus(): DecoderStatus {
    if (this.state === 'freerun' && this.freeRunMode) {
      return {
        state: 'freerun',
        syncState: 'searching',
        mode: this.freeRunMode,
        visDetected: false,
        visParityOk: null,
        currentLine: this.freeRunCurrentLine,
        totalLines: this.freeRunMode.height,
        slantPpm: 0,
        frequencyOffsetHz: 0,
        syncQuality: 0,
      };
    }
    return {
      state: this.state,
      syncState: this.syncState,
      mode: this.mode,
      visDetected: this.visDetected,
      visParityOk: this.visParityOk,
      currentLine: this.currentLine,
      totalLines: this.mode ? this.mode.height : 0,
      slantPpm: this.slantPpm,
      frequencyOffsetHz: this.frequencyOffsetHz,
      syncQuality:
        this.processedFrames > 0 ? this.lockedFrames / this.processedFrames : 0,
    };
  }

  getCurrentImage(): ImageBuffer | null {
    if (this.state === 'freerun') return this.freeRunImage;
    return this.image;
  }

  getLastCompletedFrame(): DecodedFrame | null {
    return this.lastCompletedFrame;
  }

  reset(): void {
    this.demod.reset();
    this.renderer.reset();
    this.idleLen = 0;
    this.smoothRing.fill(FREQ_LEADER);
    this.smoothPos = 0;
    this.smoothSum = FREQ_LEADER * this.smoothWin;
    this.breakTriggerLow = false;
    this.breakPulseSamples = 0;
    this.pendingBreakEnds = [];
    this.state = 'idle';
    this.syncState = 'searching';
    this.mode = null;
    this.visDetected = false;
    this.visParityOk = null;
    this.image = null;
    this.frameFreqs = new Float32Array(0);
    this.frameFreqLen = 0;
    this.anchorSample = 0;
    this.currentFrameIdx = 0;
    this.totalFrames = 0;
    this.currentLine = 0;
    this.frequencyOffsetHz = 0;
    this.slantPpm = 0;
    this.lockedFrames = 0;
    this.processedFrames = 0;
    this.lockedSyncs = [];
    this.lineSyncEnds = [];
    this.consecutiveMisses = 0;
    this.framesSinceWideSnap = 0;
    this.framesSinceStrongSync = 0;
    this.reacquireCandidate = null;
    this.manualSearchCursor = 0;
    this.lastCompletedFrame = null;
    if (this.freeRunMode) {
      this.enterFreeRun(this.freeRunMode, true);
    }
  }

  /**
   * Manual Mode Force Start: immediately enters receiving state for `mode`
   * and searches for the next valid horizontal 1200 Hz sync pulse to lock x = 0.
   */
  forceStart(mode: SstvModeSpec): void {
    this.renderer.reset();
    this.mode = mode;
    this.visDetected = false;
    this.visParityOk = null;
    this.state = 'receiving';
    this.syncState = 'searching';
    this.totalFrames = getFrameCount(mode);
    this.nominalLineSamples = (mode.frameMs / 1000) * this.internalSampleRate;
    this.estLineSamples = this.nominalLineSamples;
    this.currentFrameIdx = 0;
    this.currentLine = 0;
    this.frequencyOffsetHz = 0;
    this.slantPpm = 0;
    this.lockedFrames = 0;
    this.processedFrames = 0;
    this.lockedSyncs = [];
    this.lineSyncEnds = [];
    this.consecutiveMisses = 0;
    this.framesSinceWideSnap = 0;
    this.framesSinceStrongSync = 0;
    this.reacquireCandidate = null;
    this.image = {
      width: mode.width,
      height: mode.height,
      data: new Uint8ClampedArray(mode.width * mode.height * 4),
    };

    const allocLen = Math.ceil(this.nominalLineSamples * (this.totalFrames + 4));
    this.frameFreqs = new Float32Array(allocLen);
    this.frameFreqLen = 0;
    this.manualSearchCursor = 0;
    this.anchorSample = 0;
    this.expectedSyncEnd = 0;
    this.callbacks.onModeDetected?.(mode, false, null);
  }

  /**
   * Captures the current reception early (when receiving) OR snapshots the live Free-run
   * rolling raw frequency buffer (when VIS was missed) so full lossless Slant & Phase
   * correction works on Manual Captures too.
   */
  stopAndCapture(): DecodedFrame | null {
    if (this.state === 'receiving' && this.mode && this.image) {
      return this.finalizeFrame();
    }
    if (
      this.state === 'freerun' &&
      this.freeRunMode &&
      this.freeRunImage &&
      this.freeRunDecodedCount > 0
    ) {
      return this.captureFreeRunFrame();
    }
    return this.lastCompletedFrame;
  }

  private captureFreeRunFrame(): DecodedFrame {
    const mode = this.freeRunMode!;
    const img = this.freeRunImage!;
    const totalFrames = getFrameCount(mode);
    const spms = this.internalSampleRate / 1000;
    const nominalLineSamples = mode.frameMs * spms;

    let minAbs = Infinity;
    let maxAbs = -Infinity;
    let minOrder = Infinity;
    let lastValidFrame = -1;
    let lastValidAbs = 0;
    for (let f = 0; f < totalFrames; f++) {
      const abs = this.freeRunLineAbsSyncs[f];
      const ord = this.freeRunLineOrders[f];
      if (!Number.isNaN(abs) && ord >= 0) {
        if (abs < minAbs) minAbs = abs;
        if (abs > maxAbs) maxAbs = abs;
        if (ord < minOrder) minOrder = ord;
        if (f > lastValidFrame) {
          lastValidFrame = f;
          lastValidAbs = abs;
        }
      }
    }

    const histCap = this.freeRunHistory.length;
    const histTotal = this.freeRunHistoryTotal;
    const earliestAvailable = Math.max(0, histTotal - histCap);

    // Reserve > 1 full scanline of pre/post raw frequency margin so Horizontal Phase can sweep
    // a full +-55% of a scanline (even across long modes) without hitting buffer edges.
    const marginSamples = Math.ceil(Math.max(nominalLineSamples * 1.25, 300 * spms));
    const extractStart = Math.max(earliestAvailable, Math.floor(minAbs - marginSamples));
    const extractEnd = Math.min(histTotal, Math.ceil(maxAbs + marginSamples));
    const extractLen = Math.max(0, extractEnd - extractStart);

    const rawFrequencies = new Float32Array(extractLen);
    if (extractLen > 0 && histCap > 0) {
      const startSlot = extractStart % histCap;
      const firstPart = Math.min(extractLen, histCap - startSlot);
      rawFrequencies.set(this.freeRunHistory.subarray(startSlot, startSlot + firstPart), 0);
      if (firstPart < extractLen) {
        rawFrequencies.set(this.freeRunHistory.subarray(0, extractLen - firstPart), firstPart);
      }
    }

    const lineSyncEnds = new Array<number>(totalFrames);
    const lineChronOrder = new Array<number>(totalFrames);
    for (let f = 0; f < totalFrames; f++) {
      const abs = this.freeRunLineAbsSyncs[f];
      const ord = this.freeRunLineOrders[f];
      if (!Number.isNaN(abs) && ord >= 0) {
        lineSyncEnds[f] = abs - extractStart;
        lineChronOrder[f] = ord - minOrder;
      } else if (f > 0 && lastValidFrame >= 0) {
        lineSyncEnds[f] = lastValidAbs - extractStart + (f - lastValidFrame) * nominalLineSamples;
        lineChronOrder[f] = f;
      } else {
        lineSyncEnds[f] = Math.max(0, minAbs - extractStart);
        lineChronOrder[f] = f;
      }
    }

    const frame: DecodedFrame = {
      mode,
      image: {
        width: img.width,
        height: img.height,
        data: new Uint8ClampedArray(img.data),
      },
      visDetected: false,
      visParityOk: null,
      slantPpm: 0,
      phaseMs: 0,
      frequencyOffsetHz: 0,
      syncQuality: 0,
      decodedLines: Math.min(mode.height, this.freeRunDecodedCount * mode.linesPerFrame),
      rawFrequencies,
      internalSampleRate: this.internalSampleRate,
      anchorSample: lineSyncEnds[0],
      lockedSyncs: [],
      lineSyncEnds,
      lineChronOrder,
    };

    this.lastCompletedFrame = frame;
    this.callbacks.onFrameComplete?.(frame);
    return frame;
  }

  /**
   * Aborts the current incomplete frame WITHOUT capturing or stopping audio,
   * clears scan progress, and returns immediately to Free-run (waiting for next VIS)
   * or idle so a new VIS header can be detected right away.
   */
  cancelCurrentFrame(): void {
    this.renderer.reset();
    this.idleLen = 0;
    this.pendingBreakEnds = [];
    this.breakTriggerLow = false;
    this.breakPulseSamples = 0;
    this.frameFreqLen = 0;
    this.anchorSample = 0;
    this.currentFrameIdx = 0;
    this.totalFrames = 0;
    this.currentLine = 0;
    this.frequencyOffsetHz = 0;
    this.slantPpm = 0;
    this.lockedFrames = 0;
    this.processedFrames = 0;
    this.lockedSyncs = [];
    this.lineSyncEnds = [];
    this.consecutiveMisses = 0;
    this.framesSinceWideSnap = 0;
    this.framesSinceStrongSync = 0;
    this.reacquireCandidate = null;
    this.manualSearchCursor = 0;
    this.visDetected = false;
    this.visParityOk = null;
    this.mode = null;
    this.image = null;

    if (this.freeRunMode && this.autoVis) {
      this.enterFreeRun(this.freeRunMode, true);
    } else {
      this.state = 'idle';
      this.syncState = 'searching';
    }
  }

  /**
   * Feeds a chunk of mono Float32 PCM audio ([-1, 1]) into the streaming decoder.
   */
  processSamples(pcm: Float32Array): void {
    if (pcm.length === 0) return;
    const freqs = this.demod.process(pcm);
    if (freqs.length === 0) return;
    this.processFrequencies(freqs);
  }

  /**
   * Flushes remaining filter / scanline lookahead buffers at the end of a finite file.
   */
  flush(): DecodedFrame | null {
    if (this.state === 'receiving' && this.mode) {
      // Feed 1.2 * frameMs (at least 180 ms) of neutral black tone so the final scanline finishes
      const padMs = Math.max(180, this.mode.frameMs * 1.15);
      const padSamples = Math.ceil((padMs / 1000) * this.internalSampleRate);
      const pad = new Float32Array(padSamples);
      pad.fill(FREQ_BLACK);
      this.processFrequencies(pad);
    }
    if (this.state === 'receiving' && this.mode) {
      return this.finalizeFrame();
    }
    return this.lastCompletedFrame;
  }

  private processFrequencies(freqs: Float32Array): void {
    let offset = 0;
    while (offset < freqs.length) {
      if (this.state !== 'receiving') {
        // Idle / Complete / Free-run: always run background Auto VIS detection if enabled,
        // and simultaneously paint live Free-run scanlines if freeRunMode is configured.
        const step = Math.min(freqs.length - offset, Math.max(256, Math.round(this.internalSampleRate * 0.05)));
        const chunk = freqs.subarray(offset, offset + step);
        offset += step;

        let visStarted = false;
        if (this.autoVis) {
          this.appendIdle(chunk);
          visStarted = this.tryDetectVisHeader();
        }

        if (visStarted) {
          // VIS detected! Immediately preempts Free-run and begins formal synced decode from row 0
          this.advanceActiveReception();
        } else if (this.state === 'freerun' && this.freeRunMode) {
          this.advanceFreeRun(chunk);
        } else if (!this.autoVis) {
          return;
        }
      } else {
        const chunk = freqs.subarray(offset);
        offset = freqs.length;
        this.appendFrameFreqs(chunk);
        this.advanceActiveReception();
      }
    }
  }

  private advanceFreeRun(chunk: Float32Array): void {
    const mode = this.freeRunMode;
    const img = this.freeRunImage;
    if (!mode || !img) return;

    // Mirror chunk into full-frame circular history ring for lossless Manual Capture rescue
    const histCap = this.freeRunHistory.length;
    if (histCap > 0 && chunk.length > 0) {
      if (chunk.length >= histCap) {
        const tail = chunk.subarray(chunk.length - histCap);
        const startSlot = (this.freeRunHistoryTotal + chunk.length - histCap) % histCap;
        const firstPart = Math.min(histCap, histCap - startSlot);
        this.freeRunHistory.set(tail.subarray(0, firstPart), startSlot);
        if (firstPart < histCap) {
          this.freeRunHistory.set(tail.subarray(firstPart), 0);
        }
      } else {
        const writePos = this.freeRunHistoryTotal % histCap;
        const firstPart = Math.min(chunk.length, histCap - writePos);
        this.freeRunHistory.set(chunk.subarray(0, firstPart), writePos);
        if (firstPart < chunk.length) {
          this.freeRunHistory.set(chunk.subarray(firstPart), 0);
        }
      }
      this.freeRunHistoryTotal += chunk.length;
    }

    // Append to rolling freeRunBuf
    const needed = this.freeRunBufLen + chunk.length;
    if (needed > this.freeRunBufCapacity) {
      const drop = Math.min(this.freeRunBufLen, needed - Math.floor(this.freeRunBufCapacity * 0.65));
      if (drop > 0) {
        this.freeRunBuf.copyWithin(0, drop, this.freeRunBufLen);
        this.freeRunBufLen -= drop;
        this.freeRunNextSync -= drop;
        this.freeRunBufAbsStart += drop;
      }
    }
    this.freeRunBuf.set(chunk, this.freeRunBufLen);
    this.freeRunBufLen += chunk.length;

    const spms = this.internalSampleRate / 1000;
    const frameSamples = mode.frameMs * spms;
    const postNeeded = mode.isScottie
      ? (mode.separatorMs + mode.channelMs + 4) * spms
      : (mode.frameMs - mode.syncMs + 4) * spms;
    const preNeeded = mode.isScottie
      ? (2 * (mode.channelMs + mode.separatorMs) + mode.syncMs) * spms
      : (mode.syncMs + 2) * spms;

    if (this.freeRunNextSync < preNeeded) {
      this.freeRunNextSync = Math.ceil(preNeeded);
    }

    const totalFrames = getFrameCount(mode);
    while (this.freeRunBufLen >= this.freeRunNextSync + postNeeded) {
      const frameIdx = this.freeRunFrameIdx;
      const absSync = this.freeRunBufAbsStart + this.freeRunNextSync;
      this.freeRunLineAbsSyncs[frameIdx] = absSync;
      this.freeRunLineOrders[frameIdx] = this.freeRunDecodedCount++;

      const lastRow = this.freeRunRenderer.decodeFrame(
        mode,
        this.freeRunBuf,
        this.freeRunBufLen,
        this.internalSampleRate,
        this.freeRunNextSync,
        1.0,
        0,
        frameIdx,
        img,
      );
      this.freeRunCurrentLine = Math.min(mode.height, lastRow + 1);
      this.callbacks.onScanLine?.(lastRow, mode.height, img);

      // Wrap smoothly back to row 0 at bottom of canvas (never triggers capture/confirm)
      this.freeRunFrameIdx = (frameIdx + 1) % totalFrames;
      this.freeRunNextSync += frameSamples;
    }
  }

  private appendIdle(chunk: Float32Array): void {
    const needed = this.idleLen + chunk.length;
    if (needed > this.idleCapacity) {
      const drop = Math.min(this.idleLen, needed - Math.floor(this.idleCapacity * 0.65));
      if (drop > 0) {
        this.idleBuf.copyWithin(0, drop, this.idleLen);
        this.idleLen -= drop;
        for (let i = this.pendingBreakEnds.length - 1; i >= 0; i--) {
          this.pendingBreakEnds[i] -= drop;
          if (this.pendingBreakEnds[i] < 0) {
            this.pendingBreakEnds.splice(i, 1);
          }
        }
      }
    }

    const startIdx = this.idleLen;
    const minBreak = Math.round(0.005 * this.internalSampleRate);
    const maxBreak = Math.round(0.022 * this.internalSampleRate);
    const smoothDelay = (this.smoothWin - 1) >> 1;

    for (let i = 0; i < chunk.length; i++) {
      const f = chunk[i];
      this.idleBuf[this.idleLen++] = f;

      this.smoothSum -= this.smoothRing[this.smoothPos];
      this.smoothRing[this.smoothPos] = f;
      this.smoothSum += f;
      if (++this.smoothPos >= this.smoothWin) this.smoothPos = 0;
      const smoothed = this.smoothSum / this.smoothWin;

      // Schmitt trigger around 1200 Hz break pulse
      if (!this.breakTriggerLow) {
        if (smoothed < 1360) {
          this.breakTriggerLow = true;
          this.breakPulseSamples = 1;
        }
      } else {
        if (smoothed > 1440) {
          if (this.breakPulseSamples >= minBreak && this.breakPulseSamples <= maxBreak) {
            const breakEnd = startIdx + i - smoothDelay;
            if (breakEnd > 0) {
              this.pendingBreakEnds.push(breakEnd);
            }
          }
          this.breakTriggerLow = false;
          this.breakPulseSamples = 0;
        } else {
          this.breakPulseSamples++;
        }
      }
    }
  }

  private tryDetectVisHeader(): boolean {
    if (this.pendingBreakEnds.length === 0) return false;

    const spms = this.internalSampleRate / 1000;
    const leaderSamples = Math.round(HEADER_LEADER_MS * spms);
    const visBitSamples = Math.round(VIS_BIT_MS * spms);
    const visTotalSamples = Math.round(VIS_BIT_MS * VIS_TOTAL_BITS * spms);
    // Need enough tail after VIS stop bit to detect PD's 20 ms line-0 sync pulse trailing edge
    const tailRequired = Math.round(60 * spms);

    while (this.pendingBreakEnds.length > 0) {
      const breakEnd = this.pendingBreakEnds[0];
      if (this.idleLen < breakEnd + leaderSamples + visTotalSamples + tailRequired) {
        return false; // wait for more samples
      }
      this.pendingBreakEnds.shift();

      const preStart = breakEnd - Math.round(95 * spms);
      const preEnd = breakEnd - Math.round(25 * spms);
      if (preStart < 0) continue;

      // 1. Verify 1st 1900 Hz leader before the 10 ms break
      const preLeaderMean = this.meanIdleRange(preStart, preEnd);
      if (Math.abs(preLeaderMean - FREQ_LEADER) > 130) continue;

      // 2. Measure 2nd 1900 Hz leader after the 10 ms break
      const postStart = breakEnd + Math.round(15 * spms);
      const postEnd = breakEnd + Math.round(240 * spms);
      const postLeaderMean = this.meanIdleRange(postStart, postEnd);
      if (Math.abs(postLeaderMean - FREQ_LEADER) > 130) continue;
      if (Math.abs(postLeaderMean - preLeaderMean) > 90) continue;

      const freqOffset = postLeaderMean - FREQ_LEADER;

      // 3. Locate falling edge from 1900 Hz leader into 1200 Hz VIS start bit
      const searchFrom = breakEnd + Math.round(240 * spms);
      const searchTo = breakEnd + Math.round(360 * spms);
      const fallThreshold = 1550 + freqOffset;
      const visStart = this.findSmoothedCrossing(searchFrom, searchTo, fallThreshold, false);
      if (visStart < 0) continue;

      // 4. Integrate each of the 10 VIS bits over its central [5ms .. 25ms] window
      const margin = Math.round(5 * spms);
      const bitFreqs = new Float32Array(VIS_TOTAL_BITS);
      for (let b = 0; b < VIS_TOTAL_BITS; b++) {
        const b0 = visStart + Math.round(b * visBitSamples) + margin;
        const b1 = visStart + Math.round((b + 1) * visBitSamples) - margin;
        bitFreqs[b] = this.meanIdleRange(b0, b1) - freqOffset;
      }

      // Validate Start (bit 0) and Stop (bit 9) are 1200 Hz
      if (Math.abs(bitFreqs[0] - FREQ_SYNC) > 110 || Math.abs(bitFreqs[9] - FREQ_SYNC) > 110) {
        continue;
      }

      // Decode 7 data bits (LSB first) + even parity bit
      let visByte = 0;
      let validBits = true;
      for (let i = 0; i < 8; i++) {
        const f = bitFreqs[i + 1];
        const d1 = Math.abs(f - FREQ_VIS_BIT_1);
        const d0 = Math.abs(f - FREQ_VIS_BIT_0);
        if (Math.min(d1, d0) > 115) {
          validBits = false;
          break;
        }
        if (f < FREQ_SYNC) {
          visByte |= 1 << i;
        }
      }
      if (!validBits) continue;

      const visCode = visByte & 0x7f;
      const parityBit = (visByte >> 7) & 1;
      const parityOk = computeVisEvenParity(visCode) === parityBit;
      if (!parityOk) {
        this.visParityOk = false;
        continue;
      }

      const mode = getModeByVisCode(visCode);
      if (!mode) continue;

      // 5. Find rising edge leaving 1200 Hz (end of VIS Stop bit + Line 0 Sync / Scottie Starting Sync)
      const visEnd = visStart + visTotalSamples;
      const riseFrom = visEnd - Math.round(15 * spms);
      const riseTo = Math.min(
        this.idleLen - 2,
        visEnd + Math.round((mode.syncMs + 22) * spms),
      );
      const riseThreshold = 1350 + freqOffset;
      const risingEdge = this.findSmoothedCrossing(riseFrom, riseTo, riseThreshold, true);
      if (risingEdge < 0) continue;

      // 6. Initialize frame reception, copying tail of idleBuf from (risingEdge - preRoll)
      this.startFrameFromVis(mode, risingEdge, freqOffset, parityOk);
      return true;
    }

    return false;
  }

  private meanIdleRange(start: number, end: number): number {
    const s = Math.max(0, start);
    const e = Math.min(this.idleLen, end);
    if (e <= s) return FREQ_LEADER;
    let sum = 0;
    for (let i = s; i < e; i++) sum += this.idleBuf[i];
    return sum / (e - s);
  }

  private findSmoothedCrossing(
    from: number,
    to: number,
    threshold: number,
    rising: boolean,
  ): number {
    const win = this.smoothWin;
    const half = (win - 1) >> 1;
    const start = Math.max(win, from);
    const end = Math.min(this.idleLen - 1, to);
    if (end <= start) return -1;

    let sum = 0;
    for (let i = start - win; i < start; i++) sum += this.idleBuf[i];
    for (let i = start; i <= end; i++) {
      sum += this.idleBuf[i] - this.idleBuf[i - win];
      const avg = sum / win;
      if (rising ? avg > threshold : avg < threshold) {
        return i - half;
      }
    }
    return -1;
  }

  private startFrameFromVis(
    mode: SstvModeSpec,
    risingEdgeInIdle: number,
    freqOffsetHz: number,
    parityOk: boolean,
  ): void {
    const spms = this.internalSampleRate / 1000;
    this.renderer.reset();
    this.mode = mode;
    this.visDetected = true;
    this.visParityOk = parityOk;
    this.state = 'receiving';
    this.syncState = 'locked';
    this.totalFrames = getFrameCount(mode);
    this.nominalLineSamples = (mode.frameMs / 1000) * this.internalSampleRate;
    this.estLineSamples = this.nominalLineSamples;
    this.currentFrameIdx = 0;
    this.currentLine = 0;
    this.frequencyOffsetHz = Math.max(-120, Math.min(120, freqOffsetHz));
    this.slantPpm = 0;
    this.lockedFrames = 0;
    this.processedFrames = 0;
    this.lockedSyncs = [];
    this.lineSyncEnds = [];
    this.consecutiveMisses = 0;
    this.framesSinceWideSnap = 0;
    this.framesSinceStrongSync = 0;
    this.reacquireCandidate = null;
    this.image = {
      width: mode.width,
      height: mode.height,
      data: new Uint8ClampedArray(mode.width * mode.height * 4),
    };

    const preRoll = Math.round(Math.max(40, mode.syncMs + 20) * spms);
    const copyStart = Math.max(0, risingEdgeInIdle - preRoll);
    const copyCount = this.idleLen - copyStart;

    const allocLen = Math.ceil(this.nominalLineSamples * (this.totalFrames + 3)) + preRoll + 2048;
    this.frameFreqs = new Float32Array(Math.max(allocLen, copyCount + 4096));
    this.frameFreqs.set(this.idleBuf.subarray(copyStart, this.idleLen), 0);
    this.frameFreqLen = copyCount;

    const risingInFrame = risingEdgeInIdle - copyStart;
    if (mode.isScottie) {
      // Rising edge is start of Line 0's (sep + G + sep + B + 9ms Sync)
      this.anchorSample =
        risingInFrame + (2 * (mode.separatorMs + mode.channelMs) + mode.syncMs) * spms;
    } else {
      // Rising edge is exact end of Line 0's horizontal sync pulse
      this.anchorSample = risingInFrame;
      this.lockedSyncs.push([0, this.anchorSample]);
    }
    this.expectedSyncEnd = this.anchorSample;

    // Clear idle buffer so we don't re-trigger the same header after frame ends
    this.idleLen = 0;
    this.pendingBreakEnds = [];
    this.callbacks.onModeDetected?.(mode, true, parityOk);
  }

  private appendFrameFreqs(chunk: Float32Array): void {
    const needed = this.frameFreqLen + chunk.length;
    if (needed > this.frameFreqs.length) {
      const next = new Float32Array(Math.max(needed + 4096, Math.floor(this.frameFreqs.length * 1.5)));
      next.set(this.frameFreqs.subarray(0, this.frameFreqLen), 0);
      this.frameFreqs = next;
    }
    this.frameFreqs.set(chunk, this.frameFreqLen);
    this.frameFreqLen += chunk.length;
  }

  private advanceActiveReception(): void {
    const mode = this.mode;
    const image = this.image;
    if (!mode || !image) return;

    const spms = this.internalSampleRate / 1000;
    const syncSamples = mode.syncMs * spms;
    const edgeSamples = Math.max(4, Math.round(2.0 * spms));

    // Step A: Manual mode initial sync acquisition
    if (this.syncState === 'searching') {
      const minPreRoll = mode.isScottie
        ? Math.ceil((2 * mode.channelMs + 2 * mode.separatorMs + mode.syncMs) * spms)
        : Math.ceil((mode.syncMs + 4) * spms);
      const searchStart = Math.max(minPreRoll, this.manualSearchCursor);
      const searchEnd = this.frameFreqLen - edgeSamples - 4;
      if (searchEnd <= searchStart + Math.round(15 * spms)) return;

      const match = findSyncPulseInWindow(
        this.frameFreqs,
        this.frameFreqLen,
        searchStart,
        searchEnd,
        syncSamples,
        edgeSamples,
        this.frequencyOffsetHz,
        0.55,
        0.6,
        0.2,
      );

      if (!match.found) {
        // Advance search cursor leaving overlap for boundary sync pulses
        this.manualSearchCursor = Math.max(searchStart, searchEnd - Math.ceil(syncSamples * 2));
        return;
      }

      // Locked onto first horizontal sync pulse!
      this.syncState = 'locked';
      this.anchorSample = match.position;
      this.expectedSyncEnd = match.position;
      this.frequencyOffsetHz = Math.max(-120, Math.min(120, match.meanSyncFreq - FREQ_SYNC));
      this.lockedSyncs.push([0, match.position]);
    }

    // Step B: Decode scan frames as sufficient samples become available
    const postNeededMs = mode.isScottie
      ? mode.separatorMs + mode.channelMs + 4
      : mode.frameMs - mode.syncMs + 4;
    const winHalf = Math.max(
      8 * spms,
      Math.min(25 * spms, 0.055 * this.estLineSamples),
    );

    while (this.currentFrameIdx < this.totalFrames) {
      const postNeededSamples = postNeededMs * spms * (this.estLineSamples / this.nominalLineSamples);
      const readyThreshold = this.expectedSyncEnd + Math.max(postNeededSamples, winHalf + edgeSamples + 2);
      if (this.frameFreqLen < readyThreshold) break;

      let actualSyncEnd = this.expectedSyncEnd;

      // For frame 0 of non-Scottie VIS mode, we already locked on the exact rising edge.
      // For all subsequent frames (and Scottie frame 0), run matched-filter sync lock
      // with slew-rate protection and 2-line confirmed wide re-acquisition after deep flywheel.
      const shouldSearchSync = this.currentFrameIdx > 0 || (mode.isScottie && this.visDetected);

      if (shouldSearchSync) {
        const match = findCombSyncPulseInWindow(
          this.frameFreqs,
          this.frameFreqLen,
          this.expectedSyncEnd,
          winHalf,
          this.estLineSamples,
          Math.min(this.currentFrameIdx, this.framesSinceWideSnap),
          syncSamples,
          edgeSamples,
          this.frequencyOffsetHz,
        );

        this.processedFrames++;
        const rawErr = match.position - this.expectedSyncEnd;
        const suspiciousNoiseHit =
          match.found &&
          (match.usedComb
            ? Math.abs(rawErr) > 3.0 * spms && match.syncScore < 0.42
            : Math.abs(rawErr) > 3.5 * spms && match.syncScore < 0.72);

        if (match.found && !suspiciousNoiseHit) {
          this.syncState = 'locked';
          this.lockedFrames++;
          this.consecutiveMisses = 0;
          this.reacquireCandidate = null;
          this.framesSinceWideSnap++;

          const strongSingle =
            !match.usedComb && match.syncScore >= 0.65 && match.inBandRatio >= 0.65;
          this.framesSinceStrongSync = strongSingle ? 0 : this.framesSinceStrongSync + 1;
          const gain = strongSingle ? 0.78 : match.usedComb ? 0.2 : 0.34;
          const maxSlew = strongSingle
            ? Math.min(winHalf, 5.5 * spms)
            : match.usedComb
              ? Math.min(winHalf, 1.1 * spms)
              : Math.min(winHalf, 2.2 * spms);
          const step = Math.max(-maxSlew, Math.min(maxSlew, gain * rawErr));
          actualSyncEnd = this.expectedSyncEnd + step;

          // Only feed clean, single-line high-confidence locks into global slope regression
          // and require a solid >=10-point, >=16-line baseline before gently updating slant.
          if (
            !match.usedComb &&
            match.syncScore >= 0.6 &&
            match.inBandRatio >= 0.62 &&
            Math.abs(rawErr) <= 5.0 * spms
          ) {
            this.lockedSyncs.push([this.currentFrameIdx, match.position]);

            const spanFrames =
              this.lockedSyncs.length >= 2
                ? this.lockedSyncs[this.lockedSyncs.length - 1][0] - this.lockedSyncs[0][0]
                : 0;
            if (this.lockedSyncs.length >= 10 && spanFrames >= 16) {
              const newSlope = estimateSlopeRegression(
                this.lockedSyncs,
                this.nominalLineSamples,
                this.estLineSamples,
                spms,
                { global: true, maxPpm: MAX_REALTIME_SLANT_PPM },
              );
              if (newSlope !== null) {
                this.estLineSamples = this.estLineSamples * 0.55 + newSlope * 0.45;
                this.slantPpm =
                  ((this.estLineSamples - this.nominalLineSamples) / this.nominalLineSamples) * 1e6;
              }
            }
          }

          if (strongSingle && Math.abs(rawErr) <= 3.0 * spms) {
            const measuredOff = match.meanSyncFreq - FREQ_SYNC;
            if (Math.abs(measuredOff) <= 120) {
              this.frequencyOffsetHz = this.frequencyOffsetHz * 0.94 + measuredOff * 0.06;
            }
          }
        } else {
          // Flywheel coasting through weak signal / interference: preserve estLineSamples untouched!
          this.syncState = 'flywheel';
          actualSyncEnd = this.expectedSyncEnd;
          this.consecutiveMisses++;
          this.framesSinceWideSnap++;
          this.framesSinceStrongSync++;

          // Only run full-line wide re-acquisition after prolonged complete loss of sync (>= 6 lines),
          // VETO any wide jump if faint sync energy still exists at the current flywheel trajectory,
          // enforce strict true-1200Hz signature (<= 80 Hz dev, rejecting 1500 Hz dark image edges!),
          // and require 3 consistent line-spaced hits before snapping phase.
          if (this.consecutiveMisses >= 6) {
            const localProbe = findSyncPulseInWindow(
              this.frameFreqs,
              this.frameFreqLen,
              this.expectedSyncEnd - 4 * spms,
              this.expectedSyncEnd + 4 * spms,
              syncSamples,
              edgeSamples,
              this.frequencyOffsetHz,
              -1,
              0,
              -1,
              200,
            );
            const faintSyncStillAtCurrentPhase = localProbe.syncScore > 0.16;

            if (faintSyncStillAtCurrentPhase) {
              this.reacquireCandidate = null;
            } else {
              const wideLo = this.expectedSyncEnd - 0.52 * this.estLineSamples;
              const wideHi = Math.min(
                this.frameFreqLen - edgeSamples - 2,
                this.expectedSyncEnd + 0.52 * this.estLineSamples,
              );
              const wideMatch = findSyncPulseInWindow(
                this.frameFreqs,
                this.frameFreqLen,
                wideLo,
                wideHi,
                syncSamples,
                edgeSamples,
                this.frequencyOffsetHz,
                0.64,
                0.7,
                0.25,
                80,
              );

              if (wideMatch.found) {
                const prevCand = this.reacquireCandidate;
                if (prevCand !== null) {
                  const df = this.currentFrameIdx - prevCand.frameIdx;
                  if (df >= 1 && df <= 2) {
                    const expectedDelta = df * this.estLineSamples;
                    const spacingErr = Math.abs(
                      wideMatch.position - prevCand.position - expectedDelta,
                    );
                    const tol = Math.max(2.2 * spms, 0.014 * this.estLineSamples);
                    if (spacingErr <= tol) {
                      const nextHits = prevCand.hits + 1;
                      if (nextHits >= 3) {
                        // 3-line confirmed true 1200 Hz sync pulse: snap cleanly!
                        actualSyncEnd = wideMatch.position;
                        this.realignShiftedFrames(this.currentFrameIdx, wideMatch.position);
                        this.syncState = 'locked';
                        this.lockedFrames++;
                        this.consecutiveMisses = 0;
                        this.framesSinceWideSnap = 0;
                        this.framesSinceStrongSync = 0;
                        this.reacquireCandidate = null;
                        this.lockedSyncs.push([prevCand.frameIdx, prevCand.position]);
                        this.lockedSyncs.push([this.currentFrameIdx, wideMatch.position]);
                      } else {
                        this.reacquireCandidate = {
                          frameIdx: this.currentFrameIdx,
                          position: wideMatch.position,
                          hits: nextHits,
                        };
                      }
                    } else {
                      this.reacquireCandidate = {
                        frameIdx: this.currentFrameIdx,
                        position: wideMatch.position,
                        hits: 1,
                      };
                    }
                  } else {
                    this.reacquireCandidate = {
                      frameIdx: this.currentFrameIdx,
                      position: wideMatch.position,
                      hits: 1,
                    };
                  }
                } else {
                  this.reacquireCandidate = {
                    frameIdx: this.currentFrameIdx,
                    position: wideMatch.position,
                    hits: 1,
                  };
                }
              } else if (
                this.reacquireCandidate &&
                this.currentFrameIdx - this.reacquireCandidate.frameIdx > 2
              ) {
                this.reacquireCandidate = null;
              }
            }
          }
        }
      } else {
        this.processedFrames++;
        this.lockedFrames++;
        this.framesSinceWideSnap = 1;
      }

      // Noise can hide every single sync pulse: several lines together still show where sync moved to
      if (shouldSearchSync && this.framesSinceStrongSync >= 6) {
        const shiftedPos = this.findFoldedShift(this.currentFrameIdx, actualSyncEnd, FOLD_LINES);
        if (shiftedPos !== null) {
          this.realignShiftedFrames(this.currentFrameIdx, shiftedPos);
          actualSyncEnd = shiftedPos;
          this.consecutiveMisses = 0;
          this.framesSinceWideSnap = 0;
          this.framesSinceStrongSync = 0;
          this.reacquireCandidate = null;
        }
      }

      this.lineSyncEnds[this.currentFrameIdx] = actualSyncEnd;

      const timeScale = this.estLineSamples / this.nominalLineSamples;
      const lastRow = this.renderer.decodeFrame(
        mode,
        this.frameFreqs,
        this.frameFreqLen,
        this.internalSampleRate,
        actualSyncEnd,
        timeScale,
        this.frequencyOffsetHz,
        this.currentFrameIdx,
        image,
      );

      this.currentLine = Math.min(mode.height, lastRow + 1);
      this.callbacks.onScanLine?.(lastRow, mode.height, image);

      this.currentFrameIdx++;
      this.expectedSyncEnd = actualSyncEnd + this.estLineSamples;
    }

    if (this.currentFrameIdx >= this.totalFrames) {
      this.finalizeFrame();
    }
  }

  /**
   * Averages the last lines along the tracked sync positions and looks for a sync pulse elsewhere in the line.
   * Returns the true sync end of line `frame` (tracked at `trackedPos`) if sync clearly moved.
   */
  private findFoldedShift(frame: number, trackedPos: number, lines: number): number | null {
    const mode = this.mode;
    if (!mode || this.framesSinceWideSnap < lines || frame < lines) return null;
    const spms = this.internalSampleRate / 1000;
    const w = Math.max(4, Math.round(mode.syncMs * spms));
    const e = Math.max(4, Math.round(2.0 * spms));
    const half = Math.round(0.5 * this.estLineSamples);
    const size = 2 * half + 1 + w + e;
    const syncTarget = FREQ_SYNC + this.frequencyOffsetHz;
    const sync = new Float64Array(size + 1);
    const video = new Float64Array(size + 1);
    for (let k = 0; k < lines; k++) {
      const pos = k === 0 ? trackedPos : this.lineSyncEnds[frame - k];
      const from = Math.round(pos) - half - w;
      for (let i = 0; i < size; i++) {
        const at = from + i;
        if (at < 0 || at >= this.frameFreqLen) continue;
        const f = this.frameFreqs[at];
        sync[i + 1] += syncAffinity(f, syncTarget) / lines;
        video[i + 1] += videoAffinity(f, 1350 + this.frequencyOffsetHz) / lines;
      }
    }
    for (let i = 0; i < size; i++) {
      sync[i + 1] += sync[i];
      video[i + 1] += video[i];
    }

    const nearby = 3.5 * spms;
    let near = -Infinity;
    let far = -Infinity;
    let farSync = 0;
    let shift = 0;
    for (let d = -half; d <= half; d++) {
      const end = d + half + w;
      const syncAvg = (sync[end] - sync[end - w]) / w;
      const score = syncAvg + (0.4 * (video[end + e] - video[end])) / e;
      if (Math.abs(d) <= nearby) {
        near = Math.max(near, score);
      } else if (score > far) {
        far = score;
        farSync = syncAvg;
        shift = d;
      }
    }
    return farSync >= FOLD_MIN_SYNC && far - near >= FOLD_MIN_GAIN ? trackedPos + shift : null;
  }

  /**
   * Lost or repeated capture audio shifts everything after it, but sync is only found again several lines
   * later. Once `refFrame` is known to end its sync at `refPos`, finds the line where the shift really began
   * and redraws the lines up to `refFrame` (exclusive) at their true position.
   */
  private realignShiftedFrames(refFrame: number, refPos: number): void {
    const mode = this.mode;
    const image = this.image;
    if (!mode || !image) return;
    const spms = this.internalSampleRate / 1000;
    const first = Math.max(1, refFrame - this.framesSinceWideSnap + 1, refFrame - MAX_REALIGN_FRAMES);
    const shiftedPos = (f: number): number => refPos - (refFrame - f) * this.estLineSamples;
    const syncStrength = (pos: number): number => {
      const probe = findSyncPulseInWindow(
        this.frameFreqs,
        this.frameFreqLen,
        pos - 2 * spms,
        pos + 2 * spms,
        mode.syncMs * spms,
        Math.max(4, Math.round(2.0 * spms)),
        this.frequencyOffsetHz,
      );
      return probe.syncScore + 0.4 * probe.postVid;
    };

    // Lines before the shift have their sync at the recorded position, lines after it at the shifted one
    let begin = first;
    let sum = 0;
    let best = 0;
    for (let f = first; f < refFrame; f++) {
      sum += syncStrength(this.lineSyncEnds[f]) - syncStrength(shiftedPos(f));
      if (sum > best) {
        best = sum;
        begin = f + 1;
      }
    }
    if (begin >= refFrame) return;

    for (let f = begin; f < refFrame; f++) this.lineSyncEnds[f] = shiftedPos(f);
    this.lockedSyncs = this.lockedSyncs.filter(([f]) => f < begin);

    // Robot 36 carries its Cr/Cb order from line to line, so it is redrawn from the top
    const redrawFrom = mode.colorEncoding === 'yuv-420' ? 0 : begin;
    if (redrawFrom === 0) this.renderer.reset();
    for (let f = redrawFrom; f < refFrame; f++) {
      const row = this.renderer.decodeFrame(
        mode,
        this.frameFreqs,
        this.frameFreqLen,
        this.internalSampleRate,
        this.lineSyncEnds[f],
        this.estLineSamples / this.nominalLineSamples,
        this.frequencyOffsetHz,
        f,
        image,
      );
      this.callbacks.onScanLine?.(row, mode.height, image);
    }
  }

  /** Repairs a shift so close to the end of the picture that reception ended before sync was found again. */
  private realignPictureEnd(): void {
    const mode = this.mode;
    if (!mode || this.framesSinceStrongSync < 3 || this.lineSyncEnds.length < this.currentFrameIdx) return;
    const spms = this.internalSampleRate / 1000;
    const edgeSamples = Math.max(4, Math.round(2.0 * spms));
    const half = 0.52 * this.estLineSamples;
    const end = this.currentFrameIdx;
    const hits: Array<readonly [number, number]> = [];
    for (let f = Math.max(1, end - this.consecutiveMisses); f < end; f++) {
      const match = findSyncPulseInWindow(
        this.frameFreqs,
        this.frameFreqLen,
        this.lineSyncEnds[f] - half,
        Math.min(this.frameFreqLen - edgeSamples - 2, this.lineSyncEnds[f] + half),
        mode.syncMs * spms,
        edgeSamples,
        this.frequencyOffsetHz,
        0.64,
        0.7,
        0.25,
        80,
      );
      if (match.found) hits.push([f, match.position]);
    }
    const tol = Math.max(2.2 * spms, 0.014 * this.estLineSamples);
    let bestPos = 0;
    let bestCount = 0;
    for (const [f, pos] of hits) {
      const agree = hits.filter(([g, p]) => Math.abs(p - pos - (g - f) * this.estLineSamples) <= tol).length;
      if (agree >= bestCount) {
        bestCount = agree;
        bestPos = pos + (end - f) * this.estLineSamples;
      }
    }
    if (bestCount >= 3) {
      this.realignShiftedFrames(end, bestPos);
      return;
    }
    const last = end - 1;
    const lastPos = this.findFoldedShift(last, this.lineSyncEnds[last], FOLD_LINES_AT_END);
    if (lastPos !== null) this.realignShiftedFrames(end, lastPos + this.estLineSamples);
  }

  private finalizeFrame(): DecodedFrame {
    this.realignPictureEnd();
    const mode = this.mode!;
    const image = this.image!;
    const trimmedFreqs = this.frameFreqs.slice(0, this.frameFreqLen);
    const spms = this.internalSampleRate / 1000;

    // Estimate global segmented slant across the whole frame instead of only the trailing 48 lines
    let finalSlantPpm = this.slantPpm;
    if (this.lockedSyncs.length >= 6) {
      const globalSlope = estimateSlopeRegression(
        this.lockedSyncs,
        this.nominalLineSamples,
        this.estLineSamples,
        spms,
        { global: true, maxPpm: MAX_REALTIME_SLANT_PPM },
      );
      if (globalSlope !== null) {
        finalSlantPpm =
          ((globalSlope - this.nominalLineSamples) / this.nominalLineSamples) * 1e6;
      }
    }

    // Pad lineSyncEnds if frame was stopped early via stopAndCapture()
    const totalFrames = this.totalFrames;
    const lineSyncEnds = new Array<number>(totalFrames);
    const fallbackStep = this.nominalLineSamples * (1 + finalSlantPpm * 1e-6);
    for (let f = 0; f < totalFrames; f++) {
      if (f < this.lineSyncEnds.length && Number.isFinite(this.lineSyncEnds[f])) {
        lineSyncEnds[f] = this.lineSyncEnds[f];
      } else if (f > 0) {
        lineSyncEnds[f] = lineSyncEnds[f - 1] + fallbackStep;
      } else {
        lineSyncEnds[f] = this.anchorSample;
      }
    }

    const frame: DecodedFrame = {
      mode,
      image: {
        width: image.width,
        height: image.height,
        data: new Uint8ClampedArray(image.data),
      },
      visDetected: this.visDetected,
      visParityOk: this.visParityOk,
      slantPpm: finalSlantPpm,
      phaseMs: 0,
      frequencyOffsetHz: this.frequencyOffsetHz,
      syncQuality:
        this.processedFrames > 0 ? this.lockedFrames / this.processedFrames : 0,
      decodedLines: this.currentLine,
      rawFrequencies: trimmedFreqs,
      internalSampleRate: this.internalSampleRate,
      anchorSample: this.anchorSample,
      lockedSyncs: [...this.lockedSyncs],
      lineSyncEnds,
    };

    this.lastCompletedFrame = frame;
    this.state = 'complete';
    this.callbacks.onFrameComplete?.(frame);

    // After formal decode finishes, seamlessly return to Free-run waiting for next VIS
    if (this.freeRunMode && this.autoVis) {
      this.enterFreeRun(this.freeRunMode, false);
    }
    return frame;
  }
}

/**
 * Computes the baseline per-frame sync-end sample position for frame `f`
 * (using the recorded live-synced trajectory when available).
 */
function getBaseSyncEnd(
  frame: DecodedFrame,
  f: number,
  nominalLineSamples: number,
): number {
  if (frame.lineSyncEnds && f < frame.lineSyncEnds.length && Number.isFinite(frame.lineSyncEnds[f])) {
    return frame.lineSyncEnds[f];
  }
  return frame.anchorSample + f * nominalLineSamples * (1 + frame.slantPpm * 1e-6);
}

/**
 * The frame without its line-by-line sync tracking. Manual captures without sync keep their line positions:
 * these are evenly spaced already and only record where the picture wrapped around.
 */
function withoutLineTracking(frame: DecodedFrame): DecodedFrame {
  return frame.lineChronOrder ? frame : { ...frame, lineSyncEnds: undefined };
}

function getChronOrder(frame: DecodedFrame, f: number): number {
  if (frame.lineChronOrder && f < frame.lineChronOrder.length) {
    return frame.lineChronOrder[f];
  }
  return f;
}

/**
 * Evaluates objective horizontal sync pulse alignment energy across `frame.rawFrequencies`
 * for a candidate `(slantPpm, phaseMs)` in the unified `redrawDecodedFrame()` coordinate space.
 */
function evaluateSyncAlignmentScore(
  frame: DecodedFrame,
  slantPpm: number,
  phaseMs: number,
): number {
  const { mode, rawFrequencies, internalSampleRate, frequencyOffsetHz } = frame;
  const totalFrames = getFrameCount(mode);
  if (totalFrames === 0 || rawFrequencies.length === 0) return -1;

  const spms = internalSampleRate / 1000;
  const nominalLineSamples = mode.frameMs * spms;
  const w = Math.max(4, Math.round(mode.syncMs * spms));
  const e = Math.max(3, Math.round(2.0 * spms));
  const syncTarget = FREQ_SYNC + frequencyOffsetHz;
  const edgeThreshold = 1350 + frequencyOffsetHz;

  const deltaPerFrame = nominalLineSamples * ((slantPpm - frame.slantPpm) * 1e-6);
  const phaseSamples = phaseMs * spms;

  const step = Math.max(1, Math.floor(totalFrames / 80));
  let totalScore = 0;
  let evaluated = 0;

  for (let f = 0; f < totalFrames; f += step) {
    const chronF = getChronOrder(frame, f);
    const syncEnd = Math.round(
      getBaseSyncEnd(frame, f, nominalLineSamples) + phaseSamples + chronF * deltaPerFrame,
    );
    if (syncEnd - w < 0 || syncEnd + e >= rawFrequencies.length) continue;

    let syncSum = 0;
    let inBand = 0;
    for (let i = syncEnd - w; i < syncEnd; i++) {
      const freq = rawFrequencies[i];
      syncSum += syncAffinity(freq, syncTarget);
      if (Math.abs(freq - syncTarget) <= 150) inBand++;
    }

    let postSum = 0;
    for (let i = syncEnd; i < syncEnd + e; i++) {
      postSum += videoAffinity(rawFrequencies[i], edgeThreshold);
    }

    totalScore += syncSum / w + 0.4 * (postSum / e) + 0.25 * (inBand / w);
    evaluated++;
  }

  return evaluated > 0 ? totalScore / evaluated : -1;
}

/**
 * Circularly shifts RGBA pixel rows vertically without introducing black borders:
 * `dstRow[y] = srcRow[((y + verticalShiftRows) % height + height) % height]`.
 * Applied as the final post-decode step so chronological Slant and Robot 36
 * even/odd chroma decoding are completely unaffected.
 */
export function rollImageRowsCircular(
  image: ImageBuffer,
  verticalShiftRows: number,
): ImageBuffer {
  const { width, height, data } = image;
  if (width <= 0 || height <= 1) {
    return { width, height, data: new Uint8ClampedArray(data) };
  }
  const shift = ((Math.trunc(verticalShiftRows) % height) + height) % height;
  if (shift === 0) {
    return { width, height, data: new Uint8ClampedArray(data) };
  }

  const rowBytes = width * 4;
  const splitByte = shift * rowBytes;
  const tailRowsBytes = (height - shift) * rowBytes;
  const rolled = new Uint8ClampedArray(data.length);
  rolled.set(data.subarray(splitByte), 0);
  rolled.set(data.subarray(0, splitByte), tailRowsBytes);

  return { width, height, data: rolled };
}

/**
 * Lossless post-decode redraw from retained raw frequency buffer with custom
 * Slant (ppm), Horizontal Phase (ms), and optional Vertical Roll (circular row shift).
 * Anchors to `frame.lineSyncEnds` and `frame.lineChronOrder` when present so applying
 * default/manual phase & slant offsets preserves live-synced per-line alignment and
 * straightens wrapped Free-run manual captures cleanly.
 */
export function redrawDecodedFrame(
  received: DecodedFrame,
  adjustments: RedrawAdjustments,
): ImageBuffer {
  const frame = adjustments.straighten ? withoutLineTracking(received) : received;
  const { mode, rawFrequencies, internalSampleRate } = frame;
  const renderer = new ScanlineRenderer();
  const out: ImageBuffer = {
    width: mode.width,
    height: mode.height,
    data: new Uint8ClampedArray(mode.width * mode.height * 4),
  };

  const spms = internalSampleRate / 1000;
  const nominalLineSamples = mode.frameMs * spms;
  const timeScale = 1 + adjustments.slantPpm * 1e-6;
  const deltaPerFrame = nominalLineSamples * ((adjustments.slantPpm - frame.slantPpm) * 1e-6);
  const phaseSamples = adjustments.phaseMs * spms;
  const freqOffset = adjustments.frequencyOffsetHz ?? frame.frequencyOffsetHz;
  const totalFrames = getFrameCount(mode);

  for (let f = 0; f < totalFrames; f++) {
    const baseSync = getBaseSyncEnd(frame, f, nominalLineSamples);
    const chronF = getChronOrder(frame, f);
    const shiftSamples = getRowShiftMs(adjustments.rowShifts, f * mode.linesPerFrame) * spms;
    const syncEnd = baseSync + phaseSamples + shiftSamples + chronF * deltaPerFrame;
    renderer.decodeFrame(
      mode,
      rawFrequencies,
      rawFrequencies.length,
      internalSampleRate,
      syncEnd,
      timeScale,
      freqOffset,
      f,
      out,
    );
  }

  // Strictly apply circular vertical row roll LAST after full RGBA scanline decode
  // so Robot 36 even/odd chroma pairing and chronological Slant remain untouched.
  const vShift = adjustments.verticalShiftRows ?? 0;
  if (vShift !== 0 && mode.height > 1) {
    const normalizedShift = ((Math.trunc(vShift) % mode.height) + mode.height) % mode.height;
    if (normalizedShift !== 0) {
      return rollImageRowsCircular(out, normalizedShift);
    }
  }

  return out;
}

/**
 * One-click automatic global Slant & Horizontal Phase estimation over a completed frame's
 * raw frequency buffer in the exact same coordinate space as `redrawDecodedFrame()`.
 *
 * Guardrails:
 * - Uses full-frame discontinuity-aware segmented regression (never trailing-48-line only).
 * - Refuses to extrapolate extreme slant/phase when sync coverage or inlier consensus is low.
 * - Clamps slant/phase within safe bounds (or full +-52% line width for unsynced Free-run captures)
 *   and verifies objective sync alignment energy so Auto Slant can never degrade an aligned frame.
 */
export function estimateAutoSlant(
  frame: DecodedFrame,
): { slantPpm: number; phaseMs: number } {
  const { mode, rawFrequencies, internalSampleRate, frequencyOffsetHz } = frame;
  const spms = internalSampleRate / 1000;
  const nominalLineSamples = mode.frameMs * spms;
  const totalFrames = getFrameCount(mode);
  const safeFallback = { slantPpm: frame.slantPpm, phaseMs: 0 };

  if (totalFrames < 8 || rawFrequencies.length === 0) {
    return safeFallback;
  }

  const isUnsyncedFreeRun = !frame.visDetected && frame.syncQuality === 0;
  const minRequiredPoints = Math.max(12, Math.floor(totalFrames * 0.25));
  let points: ReadonlyArray<readonly [number, number]> = frame.lockedSyncs;

  // If live decode had low/no sync count (e.g. unsynced Free-run Manual Capture),
  // perform a disciplined offline sync pass across rawFrequencies in chronological order.
  if (points.length < minRequiredPoints) {
    const collected: Array<[number, number]> = [];
    const syncSamples = mode.syncMs * spms;
    const edgeSamples = Math.max(4, Math.round(2.0 * spms));
    const winHalf = Math.min(30 * spms, nominalLineSamples * 0.08);
    let estLine = nominalLineSamples * (1 + frame.slantPpm * 1e-6);

    // Traverse visual frames in chronological order (handles wrapped Free-run captures cleanly)
    const orderedFrames = Array.from({ length: totalFrames }, (_, idx) => idx).sort(
      (a, b) => getChronOrder(frame, a) - getChronOrder(frame, b),
    );
    let cursor = getBaseSyncEnd(frame, orderedFrames[0], nominalLineSamples);
    let misses = isUnsyncedFreeRun ? 4 : 0;

    for (let k = 0; k < orderedFrames.length; k++) {
      const f = orderedFrames[k];
      const basePos = getBaseSyncEnd(frame, f, nominalLineSamples);
      const searchCenter = collected.length > 0 ? cursor : basePos;
      const searchHalf =
        misses >= 4
          ? nominalLineSamples * 0.52
          : winHalf;
      const m = findSyncPulseInWindow(
        rawFrequencies,
        rawFrequencies.length,
        searchCenter - searchHalf,
        searchCenter + searchHalf,
        syncSamples,
        edgeSamples,
        frequencyOffsetHz,
        isUnsyncedFreeRun ? 0.58 : 0.52,
        isUnsyncedFreeRun ? 0.65 : 0.6,
        0.2,
        isUnsyncedFreeRun ? 85 : 115,
      );
      if (m.found) {
        collected.push([f, m.position]);
        misses = 0;
        const chronPts: Array<[number, number]> = collected.map(([vf, p]) => [
          getChronOrder(frame, vf),
          p,
        ]);
        const s = estimateSlopeRegression(chronPts, nominalLineSamples, estLine, spms, {
          global: false,
          maxPpm: MAX_REALTIME_SLANT_PPM,
        });
        if (s !== null) estLine = s;
        cursor = m.position + estLine;
      } else {
        misses++;
        cursor = searchCenter + estLine;
      }
    }
    if (collected.length > points.length) {
      points = collected;
    }
  }

  // Guardrail 1: Minimum sync count & vertical frame span coverage
  if (points.length < minRequiredPoints) {
    return safeFallback;
  }

  let minC = Infinity;
  let maxC = -Infinity;
  for (const [fIdx] of points) {
    const c = getChronOrder(frame, fIdx);
    if (c < minC) minC = c;
    if (c > maxC) maxC = c;
  }
  const spanRatio = (maxC - minC) / Math.max(1, totalFrames - 1);
  if (spanRatio < 0.35) {
    return safeFallback;
  }

  // Fit residual `(chronF, pos - baseSyncEnd(fIdx))` directly in `redrawDecodedFrame()` coordinates.
  const residuals: Array<[number, number]> = points.map(([fIdx, pos]) => [
    getChronOrder(frame, fIdx),
    pos - getBaseSyncEnd(frame, fIdx, nominalLineSamples),
  ]);

  const maxResidualSlopeDev = nominalLineSamples * (MAX_REALTIME_SLANT_PPM * 1e-6);
  const resFit = estimateSegmentedSlopeDetailed(
    residuals,
    0,
    0,
    maxResidualSlopeDev,
    spms,
  );
  if (!resFit) {
    return safeFallback;
  }

  // Guardrail 2: Require strong inlier consensus and tight residual MAD
  const inlierRatio = resFit.inlierCount / Math.max(1, resFit.totalCount);
  if (
    resFit.inlierCount < minRequiredPoints ||
    inlierRatio < 0.55 ||
    resFit.residualMad > 2.5 * spms
  ) {
    return safeFallback;
  }

  const deltaSlantPpm = (resFit.slope / nominalLineSamples) * 1e6;
  const candSlantPpm = Math.max(
    -MAX_REALTIME_SLANT_PPM,
    Math.min(MAX_REALTIME_SLANT_PPM, frame.slantPpm + deltaSlantPpm),
  );
  const clampedDeltaPerFrame = nominalLineSamples * ((candSlantPpm - frame.slantPpm) * 1e-6);

  // Median residual intercept over inliers -> relative phase correction
  const intercepts: number[] = [];
  for (const [chronF, resid] of resFit.inliers) {
    intercepts.push(resid - chronF * clampedDeltaPerFrame);
  }
  if (intercepts.length === 0) {
    return safeFallback;
  }
  intercepts.sort((a, b) => a - b);
  let rawPhaseMs = intercepts[intercepts.length >> 1] / spms;

  // Wrap phase into [-frameMs/2, +frameMs/2] for unsynced Free-run captures
  if (isUnsyncedFreeRun) {
    const halfFrame = mode.frameMs * 0.5;
    while (rawPhaseMs > halfFrame) rawPhaseMs -= mode.frameMs;
    while (rawPhaseMs < -halfFrame) rawPhaseMs += mode.frameMs;
  }

  // Guardrail 3: Clamp phase offset to safe bounds
  const maxPhaseMs = isUnsyncedFreeRun
    ? mode.frameMs * 0.52
    : Math.min(8.0, mode.frameMs * 0.05);
  const candPhaseMs = Math.max(-maxPhaseMs, Math.min(maxPhaseMs, rawPhaseMs));

  // Guardrail 4: Objective anti-regression check on raw sync pulses
  const baselineScore = evaluateSyncAlignmentScore(frame, frame.slantPpm, 0);
  const candidateScore = evaluateSyncAlignmentScore(frame, candSlantPpm, candPhaseMs);
  const requiredGain = isUnsyncedFreeRun ? 0.05 : 0.005;
  if (candidateScore < baselineScore + requiredGain) {
    return safeFallback;
  }

  // Skip negligible adjustments that don't meaningfully improve alignment
  if (Math.abs(candSlantPpm - frame.slantPpm) < 8 && Math.abs(candPhaseMs) < 0.15) {
    return safeFallback;
  }

  return { slantPpm: candSlantPpm, phaseMs: candPhaseMs };
}

/** Least lead of the best line over the average one: below it, noise alone explains the result. */
const MIN_STRAIGHT_SYNC_GAIN = 0.12;

/**
 * Slant and phase for a straightened picture. All sync pulses lie on one straight line then, so their sum along
 * every possible line shows the right one even where noise hides each single pulse.
 */
export function estimateStraightSlant(frame: DecodedFrame): { slantPpm: number; phaseMs: number } {
  const { mode, rawFrequencies, internalSampleRate, frequencyOffsetHz } = frame;
  const spms = internalSampleRate / 1000;
  const lineSamples = mode.frameMs * spms;
  const lines = getFrameCount(mode);
  const size = rawFrequencies.length;
  const receivedLines = Math.min(lines, (size - frame.anchorSample) / lineSamples);
  const defaultPhaseMs = getDefaultPhaseOffsetMs(mode);
  const unchanged = { slantPpm: frame.slantPpm, phaseMs: defaultPhaseMs };
  if (receivedLines < 8) return unchanged;

  const sync = new Float64Array(size + 1);
  for (let i = 0; i < size; i++) {
    sync[i + 1] = sync[i] + syncAffinity(rawFrequencies[i], FREQ_SYNC + frequencyOffsetHz);
  }
  const w = Math.max(4, Math.round(mode.syncMs * spms));
  const e = Math.max(4, Math.round(2.0 * spms));
  /** `offset`: first line, `drift`: extra distance to the last line, both in samples. */
  const score = (offset: number, drift: number, lineStep: number, atEdge: boolean): number => {
    const pitch = lineSamples + drift / (lines - 1);
    let sum = 0;
    for (let f = 0; f < lines; f += lineStep) {
      const end = Math.round(frame.anchorSample + offset + f * pitch);
      if (end < w || end + e > size) continue;
      sum += (sync[end] - sync[end - w]) / w;
      if (atEdge) sum += (2 * sync[end] - sync[end - e] - sync[end + e]) / e;
    }
    return (sum * lineStep) / receivedLines;
  };

  // The header gives the position of the first line; without it, sync may be anywhere in the line
  const offsetLimit = frame.visDetected ? 8 * spms : 0.5 * lineSamples;
  const lineStep = frame.visDetected ? 1 : Math.max(1, Math.floor(lines / 100));
  const driftLimit = (lines - 1) * lineSamples * MAX_REALTIME_SLANT_PPM * 1e-6;
  const coarseStep = Math.max(1.5, mode.syncMs / 4) * spms;
  let best = { offset: 0, drift: 0, score: -Infinity };
  let sum = 0;
  let count = 0;
  for (let drift = -driftLimit; drift <= driftLimit; drift += coarseStep) {
    for (let offset = -offsetLimit; offset <= offsetLimit; offset += coarseStep) {
      const value = score(offset, drift, lineStep, false);
      sum += value;
      count++;
      if (value > best.score) best = { offset, drift, score: value };
    }
  }
  if (best.score - sum / count < MIN_STRAIGHT_SYNC_GAIN) return unchanged;

  best = { ...best, score: score(best.offset, best.drift, 1, true) };
  for (let step = coarseStep; step > 0.04 * spms; step /= 2) {
    for (let improved = true; improved; ) {
      improved = false;
      for (const [a, b] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, -1], [-1, 1], [1, -2], [-1, 2]]) {
        const offset = best.offset + a * step;
        const drift = best.drift + b * step;
        const value = score(offset, drift, 1, true);
        if (value > best.score) {
          best = { offset, drift, score: value };
          improved = true;
        }
      }
    }
  }
  return {
    slantPpm: (best.drift / ((lines - 1) * lineSamples)) * 1e6,
    phaseMs: defaultPhaseMs + best.offset / spms,
  };
}

/**
 * Convenience helper for offline decoding of a full PCM buffer.
 */
export function decodeSstvOffline(
  pcm: Float32Array,
  sampleRate: number,
  options?: { manualMode?: SstvModeSpec; chunkSize?: number },
): DecodedFrame | null {
  let completed: DecodedFrame | null = null;
  const decoder = new SstvDecoder({
    sampleRate,
    autoVis: !options?.manualMode,
    callbacks: {
      onFrameComplete: (frame) => {
        completed = frame;
      },
    },
  });

  if (options?.manualMode) {
    decoder.forceStart(options.manualMode);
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
