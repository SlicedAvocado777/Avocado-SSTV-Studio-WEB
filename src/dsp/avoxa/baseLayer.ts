/**
 * Avoxa L0 Base Layer: power-allocated soft-analog transmission of the wavelet `LL` thumbnails, or in the
 * all-analog modes of the full-size picture up to a cut-off frequency.
 *
 * Every plane is decorrelated with a 2D DCT and split into radial frequency bands. The digital side info
 * (plane means + band levels, repeated in every beacon) lets both ends derive the same transmission plan:
 * - transmit power per coefficient follows `sqrt(variance)`, which minimizes the total error of a linear
 *   analog scheme; power is spent as extra copies (time diversity) rather than as amplitude peaks
 * - the receiver combines all copies and applies the matching LLSE estimate, so coefficients that never
 *   arrived (late join, fades) fall back to the band statistics instead of leaving holes
 */

import { dct2D } from './dct';
import {
  receivedBlockMean,
  scrambleBlockPower,
  scrambleFrameHadamard,
  unscrambleFrameHadamard,
} from './fft';
import { demapSoftAnalogSymbols, mapSoftAnalogSymbols } from './fec';
import { AVOXA_DATA_SYMBOLS, AVOXA_SOFT_DIMS_PER_FRAME, findGoldenCoprimeStep } from './modes';
import { restoreBandLimited } from './restore';
import type { AvoxaModeSpec } from './types';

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
  /** Only frequencies inside this ellipse (lightness, colour) are sent; unset = all. */
  readonly cutoff?: readonly [number, number];
  /** Coarse structure gets more airtime than detail. */
  readonly coarsePriority?: boolean;
}

export function getBaseLayerSpec(
  width: number,
  height: number,
  mode: Pick<AvoxaModeSpec, 'color' | 'waveletLevels' | 'analogCutoff' | 'coarsePriority'>,
): BaseLayerSpec {
  const { color, analogCutoff: cutoff, coarsePriority } = mode;
  const levels = cutoff ? 0 : mode.waveletLevels;
  const luma = { width: width >> levels, height: height >> levels };
  const chroma = { width: width >> (levels + 1), height: height >> (levels + 1) };
  return { planes: color ? [luma, chroma, chroma] : [luma], llGain: 1 << levels, cutoff, coarsePriority };
}

/** Quantized statistics shared by both ends. */
export interface BaseLayerSideInfo {
  readonly meanCodes: readonly number[];
  readonly bandCodes: ReadonlyArray<readonly number[]>;
  /** All-analog modes only: the picture has long straight edges (see `AXIS_GAIN`). */
  readonly strongAxes: boolean;
}

const bandCount = (spec: BaseLayerSpec, plane: number): number =>
  spec.planes.length === 1 ? MONO_BANDS : plane === 0 ? LUMA_BANDS : CHROMA_BANDS;
const meanFormat = (plane: number): { readonly bits: number; readonly step: number } =>
  plane === 0 ? LUMA_MEAN : CHROMA_MEAN;

/** Band of coefficients that are not part of the analog transmission. */
const NOT_SENT = 255;

/** Radial band of every DCT coefficient of plane `p`; DC is sent digitally, so it has none. */
function buildBandMap(spec: BaseLayerSpec, p: number): Uint8Array {
  const { width, height } = spec.planes[p];
  const bands = bandCount(spec, p);
  const size = Math.max(width, height);
  const cutoff = spec.cutoff?.[p === 0 ? 0 : 1];
  const maxRSq = (cutoff ? cutoff * cutoff : 2) * size * size;
  const edges = Array.from({ length: bands }, (_, b) => Math.pow(maxRSq, (b + 1) / bands));
  const map = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const rSq = ((x / width) ** 2 + (y / height) ** 2) * size * size;
      let b = 0;
      while (b < bands - 1 && rSq >= edges[b]) b++;
      map[y * width + x] = cutoff && rSq > maxRSq ? NOT_SENT : b;
    }
  }
  map[0] = NOT_SENT;
  return map;
}

/**
 * Frames, caption bars and columns that span the picture put their energy into the purely horizontal and
 * vertical frequencies, 3..12 times above the rest of their band. Sent at the band's level those would be
 * clipped, which leaves stripes on plain backgrounds, so both ends expect this much more amplitude there.
 */
const AXIS_GAIN = 8;
/** The gain is used when these frequencies have this many times the power of their band. */
const STRONG_AXES_POWER = 6;

const axisGain = (side: Pick<BaseLayerSideInfo, 'strongAxes'>, plane: BasePlaneSpec, i: number): number =>
  side.strongAxes && (i < plane.width || i % plane.width === 0) ? AXIS_GAIN : 1;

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
  if (spec.cutoff) put(side.strongAxes ? 1 : 0, 1);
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
  return { meanCodes, bandCodes, strongAxes: spec.cutoff !== undefined && get(1) === 1 };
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

/** Steps in which a full-size picture sharpens on air: frequencies up to these fractions of the resolution. */
const PROGRESSIVE_STEPS = [0.15, 0.3, 0.45];
/** Repeats are spread over this last part of the transmission: late joiners still get all of them. */
const REPEAT_SPAN = 0.6;

/** Progressive step of every coefficient (planes concatenated). */
function buildStageMap(spec: BaseLayerSpec): Uint8Array {
  const stages = new Uint8Array(spec.planes.reduce((n, p) => n + p.width * p.height, 0));
  let i = 0;
  for (const { width, height } of spec.planes) {
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++, i++) {
        const r = Math.hypot(x / width, y / height);
        while (stages[i] < PROGRESSIVE_STEPS.length && r > PROGRESSIVE_STEPS[stages[i]]) stages[i]++;
      }
    }
  }
  return stages;
}

/**
 * Low frequencies first, so the live picture starts complete but blurred and then sharpens. Their repeats
 * are mixed evenly into the finer detail: that protects them against a fade during the opening and, within
 * a frame, lets them draw more transmit power than the detail around them.
 */
function orderProgressively(passes: readonly (readonly number[])[], stages: Uint8Array): number[] {
  const first: number[] = [];
  for (let stage = 0; stage <= PROGRESSIVE_STEPS.length; stage++) {
    for (const i of passes[0]) if (stages[i] === stage) first.push(i);
  }
  const repeats = passes.slice(1).flat();
  const total = first.length + repeats.length;
  const from = Math.min(first.length, Math.floor(total * (1 - REPEAT_SPAN)));
  const out = first.slice(0, from);
  for (let slot = from, sent = 0; slot < total; slot++) {
    const due = Math.floor(((slot + 1 - from) * repeats.length) / (total - from));
    out.push(sent < due ? repeats[sent++] : first[slot - sent]);
  }
  return out;
}

/** Rings that divide the spectrum of a plane for `coarseWeight`, narrower towards the centre. */
const COARSE_RINGS = 24;
/** Structure coarser than this (fraction of the resolution) gains most: its noise shows as blotches in plain areas. */
const COARSE_CUTOFF = 0.15;

/** Ring of the coefficient at `(x, y)`. Square roots are exact everywhere, so both ends always agree. */
function coarseRing({ width, height }: BasePlaneSpec, cutoff: number, x: number, y: number): number {
  const rSq = (x / width) ** 2 + (y / height) ** 2;
  return Math.min(COARSE_RINGS - 1, Math.floor(COARSE_RINGS * Math.sqrt(Math.sqrt(rSq / (cutoff * cutoff)))));
}

/** Extra airtime of a ring. `detail` is the lightness frequency that equals the cut-off of the plane. */
function coarseWeight(ring: number, detail: number): number {
  const r = Math.max(0.03, ((ring + 0.5) / COARSE_RINGS) ** 2 * detail);
  return Math.sqrt(Math.sqrt(1 + (COARSE_CUTOFF / r) ** 2));
}

/** Derives the slot allocation from the side info alone, so encoder and decoder always agree. */
function buildBasePlan(spec: BaseLayerSpec, side: BaseLayerSideInfo, frames: number): BasePlan {
  const total = spec.planes.reduce((n, p) => n + p.width * p.height, 0);
  const slotCount = frames * AVOXA_SOFT_DIMS_PER_FRAME;
  const variance = new Float32Array(total);
  const group = new Int16Array(total).fill(-1);
  const gain = new Float32Array(total).fill(1);
  const demand: number[] = [];
  const members: number[] = [];
  let base = 0;
  spec.planes.forEach((plane, p) => {
    const bands = bandCount(spec, p);
    const map = buildBandMap(spec, p);
    const first = demand.length;
    const cutoff = spec.coarsePriority ? spec.cutoff?.[p === 0 ? 0 : 1] : undefined;
    const rings = cutoff ? COARSE_RINGS : 1;
    for (let b = 0; b < bands; b++) {
      for (let ring = 0; ring < rings; ring++) {
        const weight = cutoff ? coarseWeight(ring, p === 0 ? cutoff : cutoff / 2) : 1;
        demand.push(bandRms(spec, side, p, b) * (p === 0 ? 1 : CHROMA_WEIGHT) * weight);
        members.push(0);
      }
    }
    for (let i = 0; i < map.length; i++) {
      if (map[i] === NOT_SENT) continue;
      gain[base + i] = axisGain(side, plane, i);
      variance[base + i] = (gain[base + i] * bandRms(spec, side, p, map[i])) ** 2;
      if (variance[base + i] <= 0) continue;
      const ring = cutoff ? coarseRing(plane, cutoff, i % plane.width, Math.floor(i / plane.width)) : 0;
      const g = first + map[i] * rings + ring;
      group[base + i] = g;
      members[g]++;
    }
    base += map.length;
  });

  // Visit coefficients in a golden-ratio order so a lost frame thins out all frequencies evenly
  const step = findGoldenCoprimeStep(total);
  const order: number[][] = demand.map(() => []);
  for (let j = 0, i = 0; j < total; j++, i = (i + step) % total) if (group[i] >= 0) order[group[i]].push(i);

  // Every coefficient once (strongest bands first if airtime is short), then extra copies wherever the
  // power per copy is highest. A progressive picture always repeats its first step, which includes
  // strong axes because their loss is most visible.
  const stages = spec.cutoff ? buildStageMap(spec) : null;
  const copies = new Uint16Array(total);
  let left = slotCount;
  if (stages) {
    for (let i = 0; i < total; i++) {
      if (gain[i] > 1) stages[i] = 0;
      if (group[i] >= 0 && stages[i] === 0) copies[i] = 1;
    }
    left -= copies.reduce((a, b) => a + b, 0);
  }
  const groupCopies = demand.map(() => 0);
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

  // The first copies, then all second copies, ...
  const passes: number[][] = [];
  for (let pass = 0, found = true; found; pass++) {
    const list: number[] = [];
    for (let j = 0, i = 0; j < total; j++, i = (i + step) % total) if (copies[i] > pass) list.push(i);
    found = list.length > 0;
    passes.push(list);
  }
  const sequence = stages ? orderProgressively(passes, stages) : passes.flat();

  const slots = new Int32Array(slotCount).fill(-1);
  const power = new Float32Array(slotCount);
  sequence.forEach((i, slot) => {
    slots[slot] = i;
    power[slot] = (gain[i] * demand[group[i]]) / copies[i];
  });
  return { slots, power, variance };
}

/** The live picture is decoded again and again with the same plan, so the receiver keeps the last one. */
let lastPlan: { readonly key: string; readonly plan: BasePlan } | null = null;

function receiverPlan(spec: BaseLayerSpec, side: BaseLayerSideInfo, frames: number): BasePlan {
  const key = JSON.stringify([spec, side, frames]);
  if (lastPlan?.key !== key) lastPlan = { key, plan: buildBasePlan(spec, side, frames) };
  return lastPlan.plan;
}

const frameSeed = (frame: number): number => 0x1000 + frame;

// ---- Encoder ----

export interface EncodedBaseLayer {
  readonly side: BaseLayerSideInfo;
  /** Writes the symbols of L0 frame `frame`. */
  readonly mapFrame: (frame: number, outRe: Float32Array, outIm: Float32Array) => void;
}

/** Mean power of the purely horizontal and vertical frequencies, relative to the others in their band. */
function hasStrongAxes(dct: Float32Array, map: Uint8Array, bands: number, width: number): boolean {
  const energy = new Float64Array(bands);
  const count = new Float64Array(bands);
  const onAxis = (i: number): boolean => i < width || i % width === 0;
  for (let i = 0; i < dct.length; i++) {
    if (map[i] === NOT_SENT || onAxis(i)) continue;
    energy[map[i]] += dct[i] * dct[i];
    count[map[i]]++;
  }
  let sum = 0;
  let n = 0;
  for (let i = 0; i < dct.length; i++) {
    if (map[i] === NOT_SENT || !onAxis(i) || energy[map[i]] === 0) continue;
    sum += (dct[i] * dct[i] * count[map[i]]) / energy[map[i]];
    n++;
  }
  return n > 0 && sum / n > STRONG_AXES_POWER;
}

/** `planes[p]` holds the `LL` coefficients of plane `p` in raster order. */
export function encodeBaseLayer(
  spec: BaseLayerSpec,
  planes: readonly Float32Array[],
  frames: number,
): EncodedBaseLayer {
  const meanCodes: number[] = [];
  const bandCodes: number[][] = [];
  let strongAxes = false;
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
    const map = buildBandMap(spec, p);
    if (p === 0 && spec.cutoff) strongAxes = hasStrongAxes(dct, map, bands, width);
    const energy = new Float64Array(bands);
    const count = new Float64Array(bands);
    for (let i = 0; i < dct.length; i++) {
      if (map[i] === NOT_SENT) continue;
      energy[map[i]] += (dct[i] / axisGain({ strongAxes }, spec.planes[p], i)) ** 2;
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

  const side = { meanCodes, bandCodes, strongAxes };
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
  const plan = receiverPlan(spec, side, frames.length);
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

/** Total-variation strength of the restoration without extra noise reduction. */
const RESTORE_STRENGTH = 0.4;

/**
 * All planes of a band-limited base (`spec.cutoff`), without the ripples and grain that `estimateBasePlane`
 * leaves. Meant for the finished picture: it takes too long for live updates.
 */
export function restoreBasePlanes(state: BaseLayerState, denoiseStrength = 0): Float32Array[] {
  let base = 0;
  const parts = state.spec.planes.map(({ width, height }, p) => {
    const n = width * height;
    const spectrum = state.observed.slice(base, base + n);
    const precision = state.precision.slice(base, base + n);
    base += n;
    // The digital mean is as good as exact
    spectrum[0] = state.means[p] * planeScale(state.spec, p);
    precision[0] = precision.reduce((a, b) => Math.max(a, b), 0);
    return { width, height, spectrum, precision };
  });
  const planes: Float32Array[] = [];
  // Lightness alone, then both colour planes together so that their edges coincide
  for (const group of [parts.slice(0, 1), parts.slice(1)]) {
    if (group.length === 0) continue;
    const restored = restoreBandLimited(
      group.map((g) => g.spectrum),
      group.map((g) => g.precision),
      group[0].width,
      group[0].height,
      RESTORE_STRENGTH + Math.max(0, denoiseStrength),
    );
    planes.push(...restored);
  }
  return planes;
}
