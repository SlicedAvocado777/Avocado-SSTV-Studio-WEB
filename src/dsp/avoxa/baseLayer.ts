/**
 * Avoxa L0 Base Layer: power-allocated soft-analog transmission of the wavelet `LL` thumbnails.
 *
 * Every plane is decorrelated with a 2D DCT and split into radial frequency bands. The digital side info
 * (plane means + band levels, repeated in every beacon) lets both ends derive the same transmission plan:
 * - transmit power per coefficient follows `sqrt(variance)`, which minimizes the total error of a linear
 *   analog scheme; power is spent as extra copies (time diversity) rather than as amplitude peaks
 * - the receiver combines all copies and applies the matching LLSE estimate, so coefficients that never
 *   arrived (late join, fades) fall back to the band statistics instead of leaving holes
 */

import {
  dct2D,
  receivedBlockMean,
  scrambleBlockPower,
  scrambleFrameHadamard,
  unscrambleFrameHadamard,
} from './fft';
import { demapSoftAnalogSymbols, mapSoftAnalogSymbols } from './fec';
import { AVOXA_DATA_SYMBOLS, AVOXA_SOFT_DIMS_PER_FRAME, findGoldenCoprimeStep } from './modes';

/** Chroma error weight relative to luma: colour blotches in flat sky are far more visible than luma grain. */
const CHROMA_WEIGHT = 2.2;

const LUMA_BANDS = 7;
const CHROMA_BANDS = 5;
const MONO_BANDS = 12;
const BAND_CODE_BITS = 4;
// Band RMS relative to the plane size, log2 domain; code 0 = empty band
const BAND_LOG2_MIN = -6.6;
const BAND_LOG2_STEP = 0.87;
const LUMA_MEAN = { bits: 9, step: 0.5 } as const;
const CHROMA_MEAN = { bits: 8, step: 0.72 } as const;

export interface BasePlaneSpec {
  readonly width: number;
  readonly height: number;
}

export interface BaseLayerSpec {
  /** `LL` dimensions of luma and, in colour modes, the two chroma planes. */
  readonly planes: readonly BasePlaneSpec[];
  /** Amplitude gain of an `LL` coefficient over the plane value (`2^levels`). */
  readonly llGain: number;
}

export function getBaseLayerSpec(width: number, height: number, color: boolean, levels: number): BaseLayerSpec {
  const luma = { width: width >> levels, height: height >> levels };
  const chroma = { width: width >> (levels + 1), height: height >> (levels + 1) };
  return { planes: color ? [luma, chroma, chroma] : [luma], llGain: 1 << levels };
}

/** Quantized statistics shared by both ends. */
export interface BaseLayerSideInfo {
  readonly meanCodes: readonly number[];
  readonly bandCodes: ReadonlyArray<readonly number[]>;
}

const bandCount = (spec: BaseLayerSpec, plane: number): number =>
  spec.planes.length === 1 ? MONO_BANDS : plane === 0 ? LUMA_BANDS : CHROMA_BANDS;
const meanFormat = (plane: number): { readonly bits: number; readonly step: number } =>
  plane === 0 ? LUMA_MEAN : CHROMA_MEAN;

/** Radial band of every DCT coefficient (`255` = DC, which is sent digitally). */
function buildBandMap(plane: BasePlaneSpec, bands: number): Uint8Array {
  const { width, height } = plane;
  const size = Math.max(width, height);
  const edges = Array.from({ length: bands }, (_, b) => Math.pow(2 * size * size, (b + 1) / bands));
  const map = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const rSq = ((x / width) ** 2 + (y / height) ** 2) * size * size;
      let b = 0;
      while (b < bands - 1 && rSq >= edges[b]) b++;
      map[y * width + x] = b;
    }
  }
  map[0] = 255;
  return map;
}

const planeScale = (spec: BaseLayerSpec, p: number): number =>
  spec.llGain * Math.sqrt(spec.planes[p].width * spec.planes[p].height);

function bandRms(spec: BaseLayerSpec, side: BaseLayerSideInfo, p: number, band: number): number {
  const code = side.bandCodes[p][band];
  return code === 0 ? 0 : planeScale(spec, p) * Math.pow(2, BAND_LOG2_MIN + BAND_LOG2_STEP * (code - 1));
}

const planeMean = (side: BaseLayerSideInfo, p: number): number => {
  const { bits, step } = meanFormat(p);
  return (side.meanCodes[p] - (1 << (bits - 1))) * step;
};

// ---- Side Info ----

export const BASE_SIDE_INFO_BITS = 94;

export function packBaseSideInfo(spec: BaseLayerSpec, side: BaseLayerSideInfo): Uint8Array {
  const bits = new Uint8Array(BASE_SIDE_INFO_BITS);
  let pos = 0;
  const put = (value: number, count: number): void => {
    for (let k = count - 1; k >= 0; k--) bits[pos++] = (value >>> k) & 1;
  };
  spec.planes.forEach((_, p) => {
    put(side.meanCodes[p], meanFormat(p).bits);
    for (const code of side.bandCodes[p]) put(code, BAND_CODE_BITS);
  });
  return bits;
}

export function unpackBaseSideInfo(spec: BaseLayerSpec, bits: Uint8Array): BaseLayerSideInfo {
  let pos = 0;
  const get = (count: number): number => {
    let v = 0;
    for (let k = 0; k < count; k++) v = (v << 1) | bits[pos++];
    return v;
  };
  const meanCodes: number[] = [];
  const bandCodes: number[][] = [];
  spec.planes.forEach((_, p) => {
    meanCodes.push(get(meanFormat(p).bits));
    bandCodes.push(Array.from({ length: bandCount(spec, p) }, () => get(BAND_CODE_BITS)));
  });
  return { meanCodes, bandCodes };
}

// ---- Transmission Plan ----

interface BasePlan {
  /** Global coefficient index (planes concatenated) sent in each analog slot; `-1` = unused. */
  readonly slots: Int32Array;
  /** Relative transmit power of each slot. */
  readonly power: Float32Array;
  /** Prior variance per coefficient. */
  readonly variance: Float32Array;
}

/** Derives the slot allocation from the side info alone, so encoder and decoder always agree. */
function buildBasePlan(spec: BaseLayerSpec, side: BaseLayerSideInfo, frames: number): BasePlan {
  const total = spec.planes.reduce((n, p) => n + p.width * p.height, 0);
  const slotCount = frames * AVOXA_SOFT_DIMS_PER_FRAME;
  const variance = new Float32Array(total);
  const group = new Int16Array(total).fill(-1);
  const demand: number[] = [];
  const members: number[] = [];
  let base = 0;
  spec.planes.forEach((plane, p) => {
    const bands = bandCount(spec, p);
    const map = buildBandMap(plane, bands);
    const first = demand.length;
    for (let b = 0; b < bands; b++) {
      demand.push(bandRms(spec, side, p, b) * (p === 0 ? 1 : CHROMA_WEIGHT));
      members.push(0);
    }
    for (let i = 0; i < map.length; i++) {
      if (map[i] === 255) continue;
      variance[base + i] = bandRms(spec, side, p, map[i]) ** 2;
      if (variance[base + i] <= 0) continue;
      group[base + i] = first + map[i];
      members[first + map[i]]++;
    }
    base += map.length;
  });

  // Visit coefficients in a golden-ratio order so a lost frame thins out all frequencies evenly
  const step = findGoldenCoprimeStep(total);
  const order: number[][] = demand.map(() => []);
  for (let j = 0, i = 0; j < total; j++, i = (i + step) % total) if (group[i] >= 0) order[group[i]].push(i);

  // Every coefficient once (strongest bands first if airtime is short), then extra copies wherever the
  // power per copy is highest
  const copies = new Uint16Array(total);
  const groupCopies = demand.map(() => 0);
  let left = slotCount;
  const active = demand.map((_, g) => g).filter((g) => members[g] > 0);
  while (left > 0 && active.length > 0) {
    let pick = -1;
    let pickValue = -1;
    for (const g of active) {
      const value = groupCopies[g] === 0 ? demand[g] * 1e6 : demand[g] / groupCopies[g];
      if (value > pickValue) {
        pickValue = value;
        pick = g;
      }
    }
    const grant = Math.min(left, members[pick]);
    for (let j = 0; j < grant; j++) copies[order[pick][j]]++;
    groupCopies[pick]++;
    left -= grant;
  }

  const slots = new Int32Array(slotCount).fill(-1);
  const power = new Float32Array(slotCount);
  let cursor = 0;
  for (let pass = 0; cursor < slotCount - left; pass++) {
    for (let j = 0, i = 0; j < total; j++, i = (i + step) % total) {
      if (copies[i] <= pass) continue;
      slots[cursor] = i;
      power[cursor] = demand[group[i]] / copies[i];
      cursor++;
    }
  }
  return { slots, power, variance };
}

const frameSeed = (frame: number): number => 0x1000 + frame;

// ---- Encoder ----

export interface EncodedBaseLayer {
  readonly side: BaseLayerSideInfo;
  /** Writes the symbols of L0 frame `frame`. */
  readonly mapFrame: (frame: number, outRe: Float32Array, outIm: Float32Array) => void;
}

/** `planes[p]` holds the `LL` coefficients of plane `p` in raster order. */
export function encodeBaseLayer(
  spec: BaseLayerSpec,
  planes: readonly Float32Array[],
  frames: number,
): EncodedBaseLayer {
  const meanCodes: number[] = [];
  const bandCodes: number[][] = [];
  const spectrum = new Float32Array(planes.reduce((n, p) => n + p.length, 0));
  let base = 0;
  planes.forEach((plane, p) => {
    const { width, height } = spec.planes[p];
    const dct = dct2D(plane, width, height, false);
    spectrum.set(dct, base);
    base += dct.length;
    const { bits, step } = meanFormat(p);
    const mean = dct[0] / planeScale(spec, p);
    meanCodes.push(Math.max(0, Math.min((1 << bits) - 1, Math.round(mean / step) + (1 << (bits - 1)))));

    const bands = bandCount(spec, p);
    const map = buildBandMap(spec.planes[p], bands);
    const energy = new Float64Array(bands);
    const count = new Float64Array(bands);
    for (let i = 1; i < dct.length; i++) {
      energy[map[i]] += dct[i] * dct[i];
      count[map[i]]++;
    }
    bandCodes.push(
      Array.from(energy, (e, b) => {
        if (count[b] === 0 || e <= 0) return 0;
        const level = (Math.log2(Math.sqrt(e / count[b]) / planeScale(spec, p)) - BAND_LOG2_MIN) / BAND_LOG2_STEP;
        if (level < -1.5) return 0;
        return Math.max(1, Math.min((1 << BAND_CODE_BITS) - 1, 1 + Math.round(level)));
      }),
    );
  });

  const side = { meanCodes, bandCodes };
  const plan = buildBasePlan(spec, side, frames);
  return {
    side,
    mapFrame: (frame, outRe, outIm) => {
      const from = frame * AVOXA_SOFT_DIMS_PER_FRAME;
      const power = plan.power.subarray(from, from + AVOXA_SOFT_DIMS_PER_FRAME);
      const blockPower = scrambleBlockPower(power, frameSeed(frame));
      const chunk = new Float32Array(AVOXA_SOFT_DIMS_PER_FRAME);
      for (let s = 0; s < chunk.length; s++) {
        const i = plan.slots[from + s];
        if (i >= 0) chunk[s] = spectrum[i] * Math.sqrt(power[s] / (plan.variance[i] * blockPower[s]));
      }
      mapSoftAnalogSymbols(scrambleFrameHadamard(chunk, frameSeed(frame)), outRe, outIm, 0);
    },
  };
}

// ---- Decoder ----

/** Combined L0 observations: everything needed to (re)estimate the `LL` planes. */
export interface BaseLayerState {
  readonly spec: BaseLayerSpec;
  readonly means: readonly number[];
  /** Prior variance per DCT coefficient (planes concatenated). */
  readonly variance: Float32Array;
  /** Maximal-ratio combined, unbiased coefficient observations. */
  readonly observed: Float32Array;
  /** Inverse noise variance of `observed`; `0` = never received. */
  readonly precision: Float32Array;
}

export interface SoftFrame {
  readonly dataRe: Float32Array;
  readonly dataIm: Float32Array;
  readonly symbolSnr: Float32Array;
}

/** `null` side info (no beacon survived) yields a neutral grey base under whatever L1 detail arrived. */
export function decodeBaseLayer(
  spec: BaseLayerSpec,
  side: BaseLayerSideInfo | null,
  frames: ReadonlyArray<SoftFrame | undefined>,
): BaseLayerState {
  const total = spec.planes.reduce((n, p) => n + p.width * p.height, 0);
  const observed = new Float32Array(total);
  const precision = new Float32Array(total);
  if (!side) {
    return { spec, means: spec.planes.map(() => 0), variance: new Float32Array(total), observed, precision };
  }
  const plan = buildBasePlan(spec, side, frames.length);
  frames.forEach((blk, frame) => {
    if (!blk) return;
    const from = frame * AVOXA_SOFT_DIMS_PER_FRAME;
    const power = plan.power.subarray(from, from + AVOXA_SOFT_DIMS_PER_FRAME);
    const blockPower = scrambleBlockPower(power, frameSeed(frame));
    const rx = receiveSoftFrame(blk, frameSeed(frame));
    for (let s = 0; s < power.length; s++) {
      const i = plan.slots[from + s];
      if (i < 0) continue;
      const gain = rx.gain[s] * Math.sqrt(power[s] / (plan.variance[i] * blockPower[s]));
      const weight = gain / rx.noiseVar[s];
      observed[i] += rx.values[s] * weight;
      precision[i] += gain * weight;
    }
  });
  for (let i = 0; i < total; i++) if (precision[i] > 0) observed[i] /= precision[i];
  return { spec, means: spec.planes.map((_, p) => planeMean(side, p)), variance: plan.variance, observed, precision };
}

/**
 * Descrambles one soft-analog frame. Each output is `gain * sent + noise`, with the gain and noise
 * variance (for unit-variance input) of its Hadamard block.
 */
export function receiveSoftFrame(
  blk: SoftFrame,
  seed: number,
): { readonly values: Float32Array; readonly gain: Float32Array; readonly noiseVar: Float32Array } {
  const demap = demapSoftAnalogSymbols(blk.dataRe, blk.dataIm, 0, AVOXA_DATA_SYMBOLS, blk.symbolSnr);
  const values = unscrambleFrameHadamard(demap.values, seed);
  // Symbols of a block may differ in reliability (static crash): the spread acts as extra noise
  const perDim = new Float32Array(AVOXA_SOFT_DIMS_PER_FRAME);
  for (let s = 0; s < perDim.length; s++) perDim[s] = demap.reliability[s >> 1];
  const gain = receivedBlockMean(perDim, seed);
  const noiseVar = new Float32Array(perDim.length);
  // Residual error `mean(r (1 - r))` plus spread `mean(r^2) - mean(r)^2`
  for (let s = 0; s < perDim.length; s++) noiseVar[s] = Math.max(1e-7, gain[s] - gain[s] * gain[s]);
  return { values, gain, noiseVar };
}

/**
 * LLSE estimate of the `LL` coefficients of plane `p`. The band prior is refined by the locally received
 * power, which keeps real structure and suppresses noise in empty parts of the spectrum.
 */
export function estimateBasePlane(state: BaseLayerState, p: number, denoiseStrength = 0): Float32Array {
  const { width, height } = state.spec.planes[p];
  let base = 0;
  for (let k = 0; k < p; k++) base += state.spec.planes[k].width * state.spec.planes[k].height;
  const n = width * height;
  const prior = state.variance.subarray(base, base + n);
  const observed = state.observed.subarray(base, base + n);
  const precision = state.precision.subarray(base, base + n);
  const noiseBoost = 1 + 5 * Math.max(0, denoiseStrength);

  // Received power relative to what prior + noise predict
  const ratio = new Float32Array(n).fill(-1);
  for (let i = 1; i < n; i++) {
    if (precision[i] > 0 && prior[i] > 0) ratio[i] = observed[i] ** 2 / (prior[i] + noiseBoost / precision[i]);
  }
  const spectrum = new Float32Array(n);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (ratio[i] < 0) continue;
      let sum = 1;
      let count = 1;
      for (let v = Math.max(0, y - 2); v <= Math.min(height - 1, y + 2); v++) {
        for (let u = Math.max(0, x - 2); u <= Math.min(width - 1, x + 2); u++) {
          const r = ratio[v * width + u];
          if (r < 0) continue;
          sum += r;
          count++;
        }
      }
      const noise = noiseBoost / precision[i];
      const received = (sum / count) * (prior[i] + noise);
      spectrum[i] = observed[i] * Math.max(0, 1 - noise / received);
    }
  }
  spectrum[0] = state.means[p] * planeScale(state.spec, p);
  return dct2D(spectrum, width, height, true);
}
