/**
 * Avoxa Top-Level 3-Layer HDA Image Encoder, Decoder, and Lossless Post-Decode Redraw Engine:
 * - Layer L0: Orthonormal 2D-DCT Whitened Walsh-Hadamard Soft-Analog `LL` Base (with multi-pass & Beacon
 *   maximal-ratio combining and frequency-domain SoftCast Wiener de-whitening / Late-Join interpolation)
 * - Layer L1: Spatially-Tiled `EZBC` Zero-Tree FEC Edge Packets (`pi/4-QPSK R3/4` Std / `pi/4-QPSK R1/2` DX)
 * - Layer L2: Wiener/LLSE-Weighted Soft-Analog Mid/High-Band Residual
 */

import { DEFAULT_RESAMPLE_METHOD, resampleImage } from '../resample';
import { sharpenImage } from '../sharpen';
import type { ImageBuffer } from '../types';
import { scrambleFrameHadamard, unscrambleFrameHadamard } from './fft';
import {
  decodeL1DigitalFrame,
  decodeMicroHeaderSymbols,
  demapSoftAnalogSymbols,
  encodeL1DigitalFrame,
  encodeMicroHeaderSymbols,
  mapSoftAnalogSymbols,
} from './fec';
import type { AvoxaMicroHeader } from './fec';
import {
  AVOXA_DATA_SYMBOLS,
  AVOXA_L1_BYTES_DX,
  AVOXA_L1_BYTES_STD,
  AVOXA_SOFT_DIMS_PER_FRAME,
  AVOXA_UW_SYMBOLS,
  findGoldenCoprimeStep,
  getAvoxaDimensions,
  getAvoxaFrameSchedule,
  getAvoxaModeById,
  getAvoxaModeByWireIndex,
  selectBestAvoxaAspect,
} from './modes';
import {
  AVOXA_UW_IM,
  AVOXA_UW_RE,
  basebandToPassbandAudio,
  passbandAudioToBaseband,
  receiveAvoxaBaseband,
  transmitAvoxaBaseband,
} from './modem';
import {
  decodeL1TilePacket,
  encodeL1TilePacket,
  getMacroTreeGrid,
} from './tileCoder';
import type {
  AvoxaAspectCode,
  AvoxaDecodedFrame,
  AvoxaEncodeOptions,
  AvoxaEncodeResult,
  AvoxaFrameScheduleEntry,
  AvoxaRedrawAdjustments,
  AvoxaWaveletRetainedState,
} from './types';
import type { DemodulatedFrameBlock } from './modem';
import {
  denoiseL0GridDctWiener,
  forwardWavelet2D,
  imageToOklabPlanes,
  inverseWavelet2D,
  oklabPlanesToImage,
} from './wavelet';

const BEACON_HEADER_SYMS = 68; // 2 copies * 34 symbols
const BEACON_SOFT_COMPLEX_SYMS = 116; // 220 - 36 (UW_sounder) - 68 (2x MicroHeader) = 116 complex = 232 real dims
const BEACON_SOFT_REAL_DIMS = BEACON_SOFT_COMPLEX_SYMS * 2; // 232 (128 + 64 + 32 + 8)
/** Perceptual chroma pre-emphasis (+6.8 dB) so 16x16 4:2:0 L0 chroma blocks never suffer rainbow sky blotches. */
const CHROMA_L0_PREEMP = 2.2;

/**
 * Partitions scheduled L1 frames into Late-Join-safe half-stream strided 4..5-frame time-diversity cohorts
 * (spaced ~1.0 to 4.0 seconds apart) so 0.35 Hz HF Watterson Rayleigh fades and QRN bursts are dispersed
 * across 4+ independent channel realizations with CSI-weighted Viterbi soft combining!
 */
function buildL1TimeCohorts(
  schedule: readonly AvoxaFrameScheduleEntry[],
): ReadonlyArray<ReadonlyArray<AvoxaFrameScheduleEntry>> {
  const l1All = schedule.filter((e) => e.role === 'l1');
  const mid = Math.ceil(l1All.length * 0.5);
  const halves = [l1All.slice(0, mid), l1All.slice(mid)];
  const result: AvoxaFrameScheduleEntry[][] = [];

  for (const half of halves) {
    if (half.length === 0) continue;
    const numCohorts = Math.max(1, Math.floor(half.length / 4));
    const groups: AvoxaFrameScheduleEntry[][] = Array.from({ length: numCohorts }, () => []);
    for (let i = 0; i < half.length; i++) {
      groups[i % numCohorts].push(half[i]);
    }
    result.push(...groups);
  }
  return result;
}

// ---- Exact Shared 8-bit Dual-Scale Quantizer (`5 bits L0 RMS` + `3 bits L2 RMS`) ----

function packDualScaleCode(l0Rms: number, l2Rms: number): number {
  const c0 = Math.max(4, Math.min(16384, l0Rms));
  const q0 = Math.max(0, Math.min(31, Math.round((Math.log2(c0 / 4) / Math.log2(16384 / 4)) * 31)));
  const c2 = Math.max(0.25, Math.min(256, l2Rms));
  const q2 = Math.max(0, Math.min(7, Math.round((Math.log2(c2 / 0.25) / Math.log2(256 / 0.25)) * 7)));
  return ((q0 & 0x1f) << 3) | (q2 & 0x07);
}

function unpackDualScaleCode(scaleCode: number): {
  readonly l0Scale: number;
  readonly l2Scale: number;
} {
  const q0 = (scaleCode >>> 3) & 0x1f;
  const q2 = scaleCode & 0x07;
  const l0Scale = 4 * Math.pow(16384 / 4, q0 / 31);
  const l2Scale = 0.25 * Math.pow(256 / 0.25, q2 / 7);
  return { l0Scale, l2Scale };
}

// ---- Deterministic Subband Coefficient Gather / Scatter Maps ----

interface SubbandMaps {
  readonly l0Count: number;
  readonly lumaTopW: number;
  readonly lumaTopH: number;
  readonly chromaTopW: number;
  readonly chromaTopH: number;
  /** Interleaved golden-ratio order of L0 indices `0 .. l0Count - 1`. */
  readonly l0Perm: Int32Array;
  /** Target AC residual pointers for L2 (`planeId` in `[0,1,2]`, `flatIdx` into wavelet plane, `macroTreeIdx`). */
  readonly l2PlaneId: Uint8Array;
  readonly l2FlatIdx: Int32Array;
  readonly l2MacroTree: Int32Array;
}

function buildSubbandMaps(
  width: number,
  height: number,
  color: boolean,
  levels: 3 | 4,
  l2Capacity: number,
): SubbandMaps {
  const lumaTopW = width >> levels;
  const lumaTopH = height >> levels;
  const chromaTopW = color ? width >> (levels + 1) : 0;
  const chromaTopH = color ? height >> (levels + 1) : 0;

  const lumaL0 = lumaTopW * lumaTopH;
  const chromaL0 = chromaTopW * chromaTopH;
  const l0Count = color ? lumaL0 + 2 * chromaL0 : lumaL0;

  const step0 = findGoldenCoprimeStep(l0Count);
  const l0Perm = new Int32Array(l0Count);
  for (let i = 0; i < l0Count; i++) {
    l0Perm[i] = (i * step0) % l0Count;
  }

  // Gather candidate AC residual positions ordered from coarsest detail level (`lv = levels - 1`) down to `lv = 0`
  // prioritizing Luma before Chroma at each level, up to `l2Capacity`.
  const macroPx = 1 << (levels + 1);
  const gridW = width / macroPx;

  const candPlane: number[] = [];
  const candIdx: number[] = [];
  const candMt: number[] = [];

  const pushSubband = (
    pId: 0 | 1 | 2,
    pW: number,
    pH: number,
    lv: number,
    divShift: number,
    bx: 0 | 1,
    by: 0 | 1,
  ): void => {
    const subW = pW >> (lv + 1);
    const subH = pH >> (lv + 1);
    for (let y = 0; y < subH; y++) {
      const gy = divShift >= 0 ? y >> divShift : 0;
      const py = by * subH + y;
      for (let x = 0; x < subW; x++) {
        const gx = divShift >= 0 ? x >> divShift : 0;
        const px = bx * subW + x;
        candPlane.push(pId);
        candIdx.push(py * pW + px);
        candMt.push(gy * gridW + gx);
      }
    }
  };

  // Perceptual priority order for L2 residual: horizontal & vertical Luma edges (HL, LH) across
  // coarse & mid scales first, followed by Chroma HL/LH and diagonal HH bands!
  for (let lv = levels - 1; lv >= 0 && candIdx.length < l2Capacity * 2; lv--) {
    const divL = levels - lv;
    pushSubband(0, width, height, lv, divL, 1, 0); // Luma HL
    pushSubband(0, width, height, lv, divL, 0, 1); // Luma LH
    if (color && lv >= 1) {
      const cDiv = levels - 1 - lv;
      pushSubband(1, width >> 1, height >> 1, lv, cDiv, 1, 0);
      pushSubband(1, width >> 1, height >> 1, lv, cDiv, 0, 1);
      pushSubband(2, width >> 1, height >> 1, lv, cDiv, 1, 0);
      pushSubband(2, width >> 1, height >> 1, lv, cDiv, 0, 1);
    }
    pushSubband(0, width, height, lv, divL, 1, 1); // Luma HH
  }

  const actualL2 = Math.min(l2Capacity, candIdx.length);
  // Permute the selected `actualL2` positions with a golden-ratio step so each L2 frame samples across the whole screen
  const step2 = findGoldenCoprimeStep(actualL2);
  const l2PlaneId = new Uint8Array(l2Capacity);
  const l2FlatIdx = new Int32Array(l2Capacity).fill(-1);
  const l2MacroTree = new Int32Array(l2Capacity);

  for (let i = 0; i < actualL2; i++) {
    const src = (i * step2) % actualL2;
    l2PlaneId[i] = candPlane[src];
    l2FlatIdx[i] = candIdx[src];
    l2MacroTree[i] = candMt[src];
  }

  return {
    l0Count,
    lumaTopW,
    lumaTopH,
    chromaTopW,
    chromaTopH,
    l0Perm,
    l2PlaneId,
    l2FlatIdx,
    l2MacroTree,
  };
}

function extractL0Vector(
  maps: SubbandMaps,
  waveL: Float32Array,
  waveA: Float32Array | null,
  waveB: Float32Array | null,
  strideW: number,
): Float32Array {
  const out = new Float32Array(maps.l0Count);
  let cursor = 0;
  for (let y = 0; y < maps.lumaTopH; y++) {
    const row = y * strideW;
    for (let x = 0; x < maps.lumaTopW; x++) {
      out[cursor++] = waveL[row + x];
    }
  }
  if (waveA && waveB) {
    const cw = strideW >> 1;
    for (let y = 0; y < maps.chromaTopH; y++) {
      const row = y * cw;
      for (let x = 0; x < maps.chromaTopW; x++) {
        out[cursor++] = waveA[row + x] * CHROMA_L0_PREEMP;
      }
    }
    for (let y = 0; y < maps.chromaTopH; y++) {
      const row = y * cw;
      for (let x = 0; x < maps.chromaTopW; x++) {
        out[cursor++] = waveB[row + x] * CHROMA_L0_PREEMP;
      }
    }
  }
  return out;
}

/**
 * Scatters received L0 coefficients into `LL_top`, smoothly inpaints any missing slots (35% Late-Join)
 * via 2D Laplace diffusion, and applies RX-only 2D-DCT empirical Wiener denoising using the exact
 * physical channel noise standard deviation `planeNoiseScale / sqrt(avgWeight)`.
 */
function scatterAndInpaintL0Plane(
  srcSlice: Float32Array,
  weightSlice: Float32Array,
  topW: number,
  topH: number,
  dstWave: Float32Array,
  strideW: number,
  planeNoiseScale: number,
  denoiseMultiplier: number,
): void {
  const count = topW * topH;
  const grid = new Float32Array(count);
  const known = new Uint8Array(count);
  let knownSum = 0;
  let knownCount = 0;
  let weightSum = 0;

  for (let i = 0; i < count; i++) {
    if (weightSlice[i] > 0) {
      const v = srcSlice[i] / weightSlice[i];
      grid[i] = v;
      known[i] = 1;
      knownSum += v;
      weightSum += weightSlice[i];
      knownCount++;
    }
  }

  const mean = knownCount > 0 ? knownSum / knownCount : 0.0;
  if (knownCount < count) {
    for (let i = 0; i < count; i++) {
      if (!known[i]) grid[i] = mean;
    }
    if (knownCount > 0) {
      const next = new Float32Array(grid);
      for (let iter = 0; iter < 28; iter++) {
        for (let y = 0; y < topH; y++) {
          for (let x = 0; x < topW; x++) {
            const idx = y * topW + x;
            if (known[idx]) continue;
            let s = 0;
            let c = 0;
            if (x > 0) { s += grid[idx - 1]; c++; }
            if (x + 1 < topW) { s += grid[idx + 1]; c++; }
            if (y > 0) { s += grid[idx - topW]; c++; }
            if (y + 1 < topH) { s += grid[idx + topW]; c++; }
            next[idx] = c > 0 ? s / c : mean;
          }
        }
        grid.set(next);
      }
    }
  }

  if (denoiseMultiplier > 0.01 && knownCount > 0) {
    const avgWeight = Math.max(0.25, weightSum / knownCount);
    const trueNoiseStd = (planeNoiseScale / Math.sqrt(avgWeight)) * denoiseMultiplier;
    denoiseL0GridDctWiener(grid, topW, topH, trueNoiseStd);
  }

  for (let y = 0; y < topH; y++) {
    const dstRow = y * strideW;
    const srcRow = y * topW;
    for (let x = 0; x < topW; x++) {
      dstWave[dstRow + x] = grid[srcRow + x];
    }
  }
}

// ---- Public Encoder API ----

export function encodeAvoxa(inputImage: ImageBuffer, options: AvoxaEncodeOptions): AvoxaEncodeResult {
  const mode = getAvoxaModeById(options.mode ?? 'avoxa_m24');
  const aspectCode: AvoxaAspectCode =
    options.aspectCode ?? selectBestAvoxaAspect(inputImage.width, inputImage.height);
  const { width, height } = getAvoxaDimensions(mode.tier, aspectCode);

  // 1. Resize input image to target dyadic dimensions (LoHalo default) + optional luminance pre-sharpen
  let prepared =
    inputImage.width === width && inputImage.height === height
      ? inputImage
      : resampleImage(inputImage, width, height, options.resampleMethod ?? DEFAULT_RESAMPLE_METHOD);
  if (options.sharpenStrength && options.sharpenStrength > 0) {
    prepared = sharpenImage(prepared, options.sharpenStrength);
  }

  // 2. Forward OKLab 4:2:0 / 4:0:0 + Multi-level 2D CDF 9/7 Wavelet Decomposition
  const planes = imageToOklabPlanes(prepared, mode.color);
  const waveL = planes.planeL;
  const waveA = planes.planeA;
  const waveB = planes.planeB;

  forwardWavelet2D(waveL, width, height, mode.waveletLevels);
  if (mode.color && waveA && waveB) {
    forwardWavelet2D(waveA, width >> 1, height >> 1, mode.waveletLevels);
    forwardWavelet2D(waveB, width >> 1, height >> 1, mode.waveletLevels);
  }

  const l2Capacity = mode.l2Frames * AVOXA_SOFT_DIMS_PER_FRAME;
  const maps = buildSubbandMaps(width, height, mode.color, mode.waveletLevels, l2Capacity);

  // 3. Extract L0 vector and compute L0 RMS
  const rawL0 = extractL0Vector(maps, waveL, waveA, waveB, width);
  let l0Sq = 0;
  for (let i = 0; i < rawL0.length; i++) l0Sq += rawL0[i] * rawL0[i];
  const rawL0Rms = Math.max(4.0, Math.sqrt(l0Sq / Math.max(1, rawL0.length)));

  // 4. Encode all L1 spatial tiles and compute exact TX-side L1 quantized reconstruction
  const reconL = new Float32Array(waveL.length);
  const reconA = mode.color && waveA ? new Float32Array(waveA.length) : null;
  const reconB = mode.color && waveB ? new Float32Array(waveB.length) : null;

  const isDx = mode.profile === 'dx';
  const l1PacketBytes = isDx ? AVOXA_L1_BYTES_DX : AVOXA_L1_BYTES_STD;
  const sliceSpec = {
    width,
    height,
    color: mode.color,
    levels: mode.waveletLevels,
    totalL1Tiles: mode.l1Frames,
  };

  const l1Packets: Uint8Array[] = new Array(mode.l1Frames);
  for (let t = 0; t < mode.l1Frames; t++) {
    l1Packets[t] = encodeL1TilePacket(
      sliceSpec,
      t,
      l1PacketBytes,
      waveL,
      waveA,
      waveB,
      reconL,
      reconA,
      reconB,
    );
  }

  // 5. Compute exact L2 residual vector `E = W - W_L1_recon` across prioritized AC subbands
  const rawL2 = new Float32Array(l2Capacity);
  const origPlanes = [waveL, waveA ?? waveL, waveB ?? waveL];
  const recPlanes = [reconL, reconA ?? reconL, reconB ?? reconL];
  let l2Sq = 0;
  for (let i = 0; i < l2Capacity; i++) {
    const fIdx = maps.l2FlatIdx[i];
    if (fIdx >= 0) {
      const pId = maps.l2PlaneId[i];
      const err = origPlanes[pId][fIdx] - recPlanes[pId][fIdx];
      rawL2[i] = err;
      l2Sq += err * err;
    }
  }
  const rawL2Rms = Math.max(0.25, Math.sqrt(l2Sq / Math.max(1, l2Capacity)));

  const scaleCode = packDualScaleCode(rawL0Rms, rawL2Rms);
  const { l0Scale, l2Scale } = unpackDualScaleCode(scaleCode);

  // 6. Assemble all payload frame symbol blocks according to the mode's deterministic schedule
  const schedule = getAvoxaFrameSchedule(mode);
  const payloadRe: Float32Array[] = new Array(mode.totalFrames);
  const payloadIm: Float32Array[] = new Array(mode.totalFrames);

  for (const entry of schedule) {
    const re = new Float32Array(AVOXA_DATA_SYMBOLS);
    const im = new Float32Array(AVOXA_DATA_SYMBOLS);

    if (entry.role === 'l0') {
      const basePermOffset = entry.targetIndex * AVOXA_SOFT_DIMS_PER_FRAME;
      const chunk = new Float32Array(AVOXA_SOFT_DIMS_PER_FRAME);
      for (let i = 0; i < AVOXA_SOFT_DIMS_PER_FRAME; i++) {
        const l0Idx = maps.l0Perm[(basePermOffset + i) % maps.l0Count];
        chunk[i] = rawL0[l0Idx] / l0Scale;
      }
      const scram = scrambleFrameHadamard(chunk, 0x1000 + entry.targetIndex);
      mapSoftAnalogSymbols(scram, re, im, 0);
    } else if (entry.role === 'beacon') {
      // [UW_sounder(36), 2x MicroHeader(68), Soft L0 Carousel(116 complex = 232 real)]
      re.set(AVOXA_UW_RE, 0);
      im.set(AVOXA_UW_IM, 0);
      const bHdr: AvoxaMicroHeader = {
        modeWireIndex: mode.wireIndex,
        aspectCode,
        beaconSlot: entry.roleSlot,
        scaleCode,
      };
      encodeMicroHeaderSymbols(bHdr, re, im, AVOXA_UW_SYMBOLS, 2);

      const basePermOffset = (entry.targetIndex * BEACON_SOFT_REAL_DIMS) % maps.l0Count;
      const chunk = new Float32Array(BEACON_SOFT_REAL_DIMS);
      for (let i = 0; i < BEACON_SOFT_REAL_DIMS; i++) {
        const l0Idx = maps.l0Perm[(basePermOffset + i) % maps.l0Count];
        chunk[i] = rawL0[l0Idx] / l0Scale;
      }
      const scram = scrambleFrameHadamard(chunk, 0x4000 + entry.targetIndex);
      mapSoftAnalogSymbols(scram, re, im, AVOXA_UW_SYMBOLS + BEACON_HEADER_SYMS);
    } else if (entry.role === 'l1') {
      // Populated below via 4-frame strided time-diversity symbol cohort interleaving
    } else {
      // entry.role === 'l2'
      const baseOffset = entry.targetIndex * AVOXA_SOFT_DIMS_PER_FRAME;
      const chunk = new Float32Array(AVOXA_SOFT_DIMS_PER_FRAME);
      for (let i = 0; i < AVOXA_SOFT_DIMS_PER_FRAME; i++) {
        const idx = baseOffset + i;
        if (idx < rawL2.length) {
          chunk[i] = rawL2[idx] / l2Scale;
        }
      }
      const scram = scrambleFrameHadamard(chunk, 0x8000 + entry.targetIndex);
      mapSoftAnalogSymbols(scram, re, im, 0);
    }

    payloadRe[entry.frameIndex] = re;
    payloadIm[entry.frameIndex] = im;
  }

  // Multiplex L1 pi/4-QPSK symbols across time-dispersed 4..5-frame cohorts (preserving index `s` even/odd phase!)
  for (const cohort of buildL1TimeCohorts(schedule)) {
    const C = cohort.length;
    const tileReList: Float32Array[] = new Array(C);
    const tileImList: Float32Array[] = new Array(C);
    for (let j = 0; j < C; j++) {
      const tRe = new Float32Array(AVOXA_DATA_SYMBOLS);
      const tIm = new Float32Array(AVOXA_DATA_SYMBOLS);
      const tileIdx = cohort[j].targetIndex;
      encodeL1DigitalFrame(l1Packets[tileIdx], tileIdx & 0x3, isDx, tRe, tIm, 0);
      tileReList[j] = tRe;
      tileImList[j] = tIm;
    }
    for (let k = 0; k < C; k++) {
      const fIdx = cohort[k].frameIndex;
      const dstRe = payloadRe[fIdx];
      const dstIm = payloadIm[fIdx];
      for (let s = 0; s < AVOXA_DATA_SYMBOLS; s++) {
        const j = (k + s) % C;
        dstRe[s] = tileReList[j][s];
        dstIm[s] = tileImList[j][s];
      }
    }
  }

  const superHeader: AvoxaMicroHeader = {
    modeWireIndex: mode.wireIndex,
    aspectCode,
    beaconSlot: 63,
    scaleCode,
  };

  const bb = transmitAvoxaBaseband(superHeader, payloadRe, payloadIm);
  const samples = basebandToPassbandAudio(
    bb.re,
    bb.im,
    options.sampleRate,
    options.amplitude ?? 0.85,
  );

  return {
    samples,
    sampleRate: options.sampleRate,
    durationMs: (samples.length * 1000) / options.sampleRate,
    mode,
    aspectCode,
    width,
    height,
  };
}

// ---- Lossless Wavelet Reconstruction & Post-Decode Adjustment Redraw ----

/**
 * Reconstructs an RGBA `ImageBuffer` from retained Avoxa wavelet subband state in milliseconds,
 * applying optimal Wiener/LLSE residual weighting and optional DX soft denoising.
 */
export function reconstructAvoxaImage(
  state: AvoxaWaveletRetainedState,
  adjustments?: AvoxaRedrawAdjustments,
): ImageBuffer {
  const { width, height, color, levels } = state;
  const maps = buildSubbandMaps(width, height, color, levels, state.l2Residual.length);

  const workL = state.l1WaveletL.slice();
  const workA = color && state.l1WaveletA ? state.l1WaveletA.slice() : null;
  const workB = color && state.l1WaveletB ? state.l1WaveletB.slice() : null;

  // 1. Apply Wiener-weighted L2 soft residual onto valid Macro-Trees
  const snrLin = Math.pow(10, Math.max(-6, state.estimatedSnrDb) / 10);
  const mmseWeight = snrLin / (snrLin + 1.0);
  const userGain = adjustments?.residualGain ?? 1.0;
  const effL2Weight = Math.max(0, Math.min(1.6, userGain * mmseWeight));

  if (effL2Weight > 0.005) {
    const planes = [workL, workA ?? workL, workB ?? workL];
    for (let i = 0; i < state.l2Residual.length; i++) {
      if (!state.l2ReceivedMask[i]) continue;
      const fIdx = maps.l2FlatIdx[i];
      if (fIdx < 0) continue;
      const mt = maps.l2MacroTree[i];
      // Only add AC residual where the underlying digital L1 Macro-Tree was decoded cleanly
      if (state.validMacroTrees[mt]) {
        planes[maps.l2PlaneId[i]][fIdx] += effL2Weight * state.l2Residual[i];
      }
    }
  }

  // 2. Reconstruct L0 top-level `LL` coefficients with Laplace Late-Join inpainting + exact-scale RX 2D-DCT Wiener denoise
  const denoise = adjustments?.denoiseStrength ?? 0;
  const lumaAuto = Math.max(0, Math.min(1.15, (15.5 - state.estimatedSnrDb) / 10.5));
  const lumaMult = lumaAuto * 0.95 + denoise * 1.5;
  const lumaCount = maps.lumaTopW * maps.lumaTopH;
  scatterAndInpaintL0Plane(
    state.l0Coeffs.subarray(0, lumaCount),
    state.l0Weights.subarray(0, lumaCount),
    maps.lumaTopW,
    maps.lumaTopH,
    workL,
    width,
    state.l0Scale,
    lumaMult,
  );

  if (color && workA && workB) {
    const chromaCount = maps.chromaTopW * maps.chromaTopH;
    const chromaAuto = Math.max(0, Math.min(1.35, (17.5 - state.estimatedSnrDb) / 9.5));
    const chromaMult = chromaAuto * 1.2 + denoise * 1.6;
    const chromaNoiseScale = state.l0Scale / CHROMA_L0_PREEMP;
    scatterAndInpaintL0Plane(
      state.l0Coeffs.subarray(lumaCount, lumaCount + chromaCount),
      state.l0Weights.subarray(lumaCount, lumaCount + chromaCount),
      maps.chromaTopW,
      maps.chromaTopH,
      workA,
      width >> 1,
      chromaNoiseScale,
      chromaMult,
    );
    scatterAndInpaintL0Plane(
      state.l0Coeffs.subarray(lumaCount + chromaCount, lumaCount + 2 * chromaCount),
      state.l0Weights.subarray(lumaCount + chromaCount, lumaCount + 2 * chromaCount),
      maps.chromaTopW,
      maps.chromaTopH,
      workB,
      width >> 1,
      chromaNoiseScale,
      chromaMult,
    );
  }

  // 3. Inverse 2D CDF 9/7 Wavelet Transform + OKLab -> sRGB
  inverseWavelet2D(workL, width, height, levels);
  if (color && workA && workB) {
    inverseWavelet2D(workA, width >> 1, height >> 1, levels);
    inverseWavelet2D(workB, width >> 1, height >> 1, levels);
  }

  return oklabPlanesToImage({
    width,
    height,
    color,
    planeL: workL,
    planeA: workA,
    planeB: workB,
  });
}

export function redrawAvoxaFrame(
  frame: AvoxaDecodedFrame,
  adjustments: AvoxaRedrawAdjustments,
): ImageBuffer {
  return reconstructAvoxaImage(frame.retainedState, adjustments);
}

// ---- Offline & Complete Stream Decoder API ----

export function decodeAvoxaOffline(
  audioSamples: Float32Array,
  sampleRate: number,
): AvoxaDecodedFrame | null {
  const rxBb = passbandAudioToBaseband(audioSamples, sampleRate);

  const rx = receiveAvoxaBaseband(rxBb.re, rxBb.im, (hdr) => {
    const mode = getAvoxaModeByWireIndex(hdr.modeWireIndex);
    if (!mode) return null;
    const sched = getAvoxaFrameSchedule(mode);
    return {
      totalFrames: mode.totalFrames,
      isBeaconFrame: (f: number) => f >= 0 && f < sched.length && sched[f].role === 'beacon',
    };
  });

  if (!rx || rx.frames.length === 0) return null;

  const mode = getAvoxaModeByWireIndex(rx.header.modeWireIndex);
  if (!mode) return null;
  const aspectCode = (rx.header.aspectCode & 0x3) as AvoxaAspectCode;
  const { width, height } = getAvoxaDimensions(mode.tier, aspectCode);
  const { l0Scale, l2Scale } = unpackDualScaleCode(rx.header.scaleCode);

  const schedule = getAvoxaFrameSchedule(mode);
  const l2Capacity = mode.l2Frames * AVOXA_SOFT_DIMS_PER_FRAME;
  const maps = buildSubbandMaps(width, height, mode.color, mode.waveletLevels, l2Capacity);

  const l0Coeffs = new Float32Array(maps.l0Count);
  const l0Weights = new Float32Array(maps.l0Count);

  const l1WaveletL = new Float32Array(width * height);
  const l1WaveletA = mode.color ? new Float32Array((width >> 1) * (height >> 1)) : null;
  const l1WaveletB = mode.color ? new Float32Array((width >> 1) * (height >> 1)) : null;

  const sliceSpec = {
    width,
    height,
    color: mode.color,
    levels: mode.waveletLevels,
    totalL1Tiles: mode.l1Frames,
  };
  const { totalMacroTrees } = getMacroTreeGrid(sliceSpec);
  const validMacroTrees = new Uint8Array(totalMacroTrees);

  const l2Residual = new Float32Array(l2Capacity);
  const l2ReceivedMask = new Uint8Array(l2Capacity);

  const isDx = mode.profile === 'dx';
  const lumaL0Count = maps.lumaTopW * maps.lumaTopH;
  const rxByFrame: Array<DemodulatedFrameBlock | undefined> = new Array(mode.totalFrames);
  let validL1Tiles = 0;

  for (const blk of rx.frames) {
    const f = blk.frameIndex;
    if (f < 0 || f >= schedule.length) continue;
    rxByFrame[f] = blk;
    const entry = schedule[f];
    // SNR-weighted coherent maximal-ratio combining for multi-pass L0 + Beacons!
    const frameSnrWeight = Math.max(0.15, Math.min(25.0, Math.pow(10, blk.frameSnrDb / 10)));

    if (entry.role === 'l0') {
      const demap = demapSoftAnalogSymbols(blk.dataRe, blk.dataIm, 0, AVOXA_DATA_SYMBOLS);
      const chunk = unscrambleFrameHadamard(demap, 0x1000 + entry.targetIndex);
      const basePermOffset = entry.targetIndex * AVOXA_SOFT_DIMS_PER_FRAME;
      for (let i = 0; i < AVOXA_SOFT_DIMS_PER_FRAME; i++) {
        const l0Idx = maps.l0Perm[(basePermOffset + i) % maps.l0Count];
        const invGain = l0Idx >= lumaL0Count ? 1 / CHROMA_L0_PREEMP : 1.0;
        l0Coeffs[l0Idx] += chunk[i] * l0Scale * invGain * frameSnrWeight;
        l0Weights[l0Idx] += frameSnrWeight;
      }
    } else if (entry.role === 'beacon') {
      // Optional cross-check of beacon micro-header; always harvest the 232 L0 carousel coefficients!
      const bHdr = decodeMicroHeaderSymbols(blk.dataRe, blk.dataIm, AVOXA_UW_SYMBOLS, 2);
      if (bHdr && bHdr.modeWireIndex !== mode.wireIndex) continue;

      const demap = demapSoftAnalogSymbols(
        blk.dataRe,
        blk.dataIm,
        AVOXA_UW_SYMBOLS + BEACON_HEADER_SYMS,
        BEACON_SOFT_COMPLEX_SYMS,
      );
      const chunk = unscrambleFrameHadamard(demap, 0x4000 + entry.targetIndex);
      const basePermOffset = (entry.targetIndex * BEACON_SOFT_REAL_DIMS) % maps.l0Count;
      for (let i = 0; i < BEACON_SOFT_REAL_DIMS; i++) {
        const l0Idx = maps.l0Perm[(basePermOffset + i) % maps.l0Count];
        const invGain = l0Idx >= lumaL0Count ? 1 / CHROMA_L0_PREEMP : 1.0;
        l0Coeffs[l0Idx] += chunk[i] * l0Scale * invGain * frameSnrWeight;
        l0Weights[l0Idx] += frameSnrWeight;
      }
    } else if (entry.role === 'l2') {
      const demap = demapSoftAnalogSymbols(blk.dataRe, blk.dataIm, 0, AVOXA_DATA_SYMBOLS);
      const chunk = unscrambleFrameHadamard(demap, 0x8000 + entry.targetIndex);
      const baseOffset = entry.targetIndex * AVOXA_SOFT_DIMS_PER_FRAME;
      for (let i = 0; i < AVOXA_SOFT_DIMS_PER_FRAME; i++) {
        const idx = baseOffset + i;
        if (idx < l2Capacity) {
          l2Residual[idx] = chunk[i] * l2Scale;
          l2ReceivedMask[idx] = 1;
        }
      }
    }
  }

  // Demultiplex & CSI-weight L1 digital cohorts (recovers tiles across deep Watterson Rayleigh fades & partial Late-Join!)
  const tileRe = new Float32Array(AVOXA_DATA_SYMBOLS);
  const tileIm = new Float32Array(AVOXA_DATA_SYMBOLS);
  const symWeights = new Float32Array(AVOXA_DATA_SYMBOLS);
  for (const cohort of buildL1TimeCohorts(schedule)) {
    const C = cohort.length;
    let presentCount = 0;
    for (let k = 0; k < C; k++) {
      if (rxByFrame[cohort[k].frameIndex]) presentCount++;
    }
    if (presentCount === 0) continue;

    for (let j = 0; j < C; j++) {
      const tileIdx = cohort[j].targetIndex;
      for (let s = 0; s < AVOXA_DATA_SYMBOLS; s++) {
        const k = (((j - s) % C) + C) % C;
        const blk = rxByFrame[cohort[k].frameIndex];
        if (blk) {
          tileRe[s] = blk.dataRe[s];
          tileIm[s] = blk.dataIm[s];
          symWeights[s] = Math.max(0.1, Math.min(25.0, Math.pow(10, blk.frameSnrDb / 10)));
        } else {
          tileRe[s] = 0;
          tileIm[s] = 0;
          symWeights[s] = 0;
        }
      }
      const dec = decodeL1DigitalFrame(tileRe, tileIm, isDx, 0, symWeights);
      if (dec && (dec.tileTag & 0x3) === (tileIdx & 0x3)) {
        decodeL1TilePacket(
          sliceSpec,
          tileIdx,
          dec.payload,
          l1WaveletL,
          l1WaveletA,
          l1WaveletB,
          validMacroTrees,
        );
        validL1Tiles++;
      }
    }
  }

  const retainedState: AvoxaWaveletRetainedState = {
    width,
    height,
    color: mode.color,
    levels: mode.waveletLevels,
    l0Coeffs,
    l0Weights,
    l1WaveletL,
    l1WaveletA,
    l1WaveletB,
    validMacroTrees,
    l2Residual,
    l2ReceivedMask,
    l0Scale,
    estimatedSnrDb: rx.estimatedSnrDb,
  };

  const image = reconstructAvoxaImage(retainedState);
  const syncQuality = Math.min(
    1,
    mode.l1Frames > 0
      ? 0.25 + 0.75 * (validL1Tiles / mode.l1Frames)
      : rx.frames.length / mode.totalFrames,
  );

  return {
    mode,
    aspectCode,
    image,
    width,
    height,
    receivedFrames: rx.frames.length,
    totalFrames: mode.totalFrames,
    validL1Tiles,
    totalL1Tiles: mode.l1Frames,
    estimatedSnrDb: rx.estimatedSnrDb,
    frequencyOffsetHz: rx.frequencyOffsetHz,
    clockDriftPpm: rx.clockDriftPpm,
    lateJoin: rx.lateJoin,
    syncQuality,
    retainedState,
  };
}
