/**
 * Avoxa Top-Level 3-Layer HDA Image Encoder, Decoder, and Lossless Post-Decode Redraw Engine:
 * - Layer L0: DCT-whitened, power-allocated soft-analog `LL` base (`baseLayer.ts`); its band statistics
 *   travel digitally in every beacon
 * - Layer L1: content-adaptive zero-tree FEC edge packets (`tileCoder.ts`, `pi/4-QPSK` R3/4 Std / R1/2 DX)
 * - Layer L2: LLSE-weighted soft-analog refinement of the coarse detail bands
 */

import { DEFAULT_RESAMPLE_METHOD, resampleImage } from '../resample';
import { sharpenImage } from '../sharpen';
import type { ImageBuffer } from '../types';
import {
  decodeBaseLayer,
  encodeBaseLayer,
  estimateBasePlane,
  getBaseLayerSpec,
  packBaseSideInfo,
  receiveSoftFrame,
  unpackBaseSideInfo,
} from './baseLayer';
import { scrambleFrameHadamard } from './fft';
import {
  accumulateSideInfo,
  AVOXA_SIDE_INFO_SYMS,
  decodeL1DigitalFrame,
  decodeSideInfo,
  encodeL1DigitalFrame,
  encodeMicroHeaderSymbols,
  encodeSideInfoSymbols,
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
  encodeL1Layer,
  getMacroTreeGrid,
  MACRO_TREE_COMPLETE,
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
  forwardWavelet2D,
  imageToOklabPlanes,
  inverseWavelet2D,
  oklabPlanesToImage,
} from './wavelet';

const BEACON_HEADER_SYMS = 68; // 2 copies * 34 symbols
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

// ---- 8-bit L2 RMS Quantizer (carried by the Super-Header and every beacon) ----

const packL2Scale = (rms: number): number =>
  Math.max(0, Math.min(255, Math.round((Math.log2(Math.max(1e-3, rms)) + 4) * 20)));
const unpackL2Scale = (code: number): number => Math.pow(2, code / 20 - 4);

// ---- Deterministic Subband Coefficient Gather / Scatter Maps ----

interface SubbandMaps {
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
  // Gather candidate AC residual positions from the coarsest detail level (`lv = levels - 1`) down to `lv = 0`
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

  // Coarse chroma detail first: L1 spends its bits on lightness edges, and what it leaves out of the
  // chroma planes shows up as colour blotches in flat areas
  for (let lv = levels - 1; lv >= 0 && candIdx.length < l2Capacity * 2; lv--) {
    if (color) {
      const chromaDiv = levels - 1 - lv;
      for (const p of [1, 2] as const) {
        pushSubband(p, width >> 1, height >> 1, lv, chromaDiv, 1, 0); // HL
        pushSubband(p, width >> 1, height >> 1, lv, chromaDiv, 0, 1); // LH
      }
    }
    const lumaDiv = levels - lv;
    pushSubband(0, width, height, lv, lumaDiv, 1, 0); // HL
    pushSubband(0, width, height, lv, lumaDiv, 0, 1); // LH
    pushSubband(0, width, height, lv, lumaDiv, 1, 1); // HH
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
    l2PlaneId,
    l2FlatIdx,
    l2MacroTree,
  };
}

/** Copies the top-left `LL` corner out of (`write = false`) or back into a wavelet plane. */
function copyLlCorner(ll: Float32Array, llWidth: number, plane: Float32Array, stride: number, write: boolean): void {
  for (let i = 0; i < ll.length; i += llWidth) {
    const row = (i / llWidth) * stride;
    if (write) plane.set(ll.subarray(i, i + llWidth), row);
    else ll.set(plane.subarray(row, row + llWidth), i);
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

  // 3. Encode the L0 base (`LL` thumbnails) as power-allocated soft-analog frames + digital side info
  const wavePlanes = waveA && waveB ? [waveL, waveA, waveB] : [waveL];
  const baseSpec = getBaseLayerSpec(width, height, mode.color, mode.waveletLevels);
  const llPlanes = wavePlanes.map((plane, p) => {
    const { width: llW, height: llH } = baseSpec.planes[p];
    const ll = new Float32Array(llW * llH);
    copyLlCorner(ll, llW, plane, p === 0 ? width : width >> 1, false);
    return ll;
  });
  const base = encodeBaseLayer(baseSpec, llPlanes, mode.l0Frames);
  const sideInfo = packBaseSideInfo(baseSpec, base.side);

  // 4. Encode the L1 layer (content-adaptive packets) with its exact decoder-side reconstruction
  const isDx = mode.profile === 'dx';
  const l1PacketBytes = isDx ? AVOXA_L1_BYTES_DX : AVOXA_L1_BYTES_STD;
  const sliceSpec = {
    width,
    height,
    color: mode.color,
    levels: mode.waveletLevels,
  };

  const { packets: l1Packets, recon: recPlanes } = encodeL1Layer(
    sliceSpec,
    mode.l1Frames,
    l1PacketBytes,
    wavePlanes,
  );

  // 5. Compute exact L2 residual vector `E = W - W_L1_recon` across prioritized AC subbands
  const rawL2 = new Float32Array(l2Capacity);
  let l2Sq = 0;
  for (let i = 0; i < l2Capacity; i++) {
    const fIdx = maps.l2FlatIdx[i];
    if (fIdx >= 0) {
      const pId = maps.l2PlaneId[i];
      const err = wavePlanes[pId][fIdx] - recPlanes[pId][fIdx];
      rawL2[i] = err;
      l2Sq += err * err;
    }
  }
  const scaleCode = packL2Scale(Math.sqrt(l2Sq / Math.max(1, l2Capacity)));
  const l2Scale = unpackL2Scale(scaleCode);

  // 6. Assemble all payload frame symbol blocks according to the mode's deterministic schedule
  const schedule = getAvoxaFrameSchedule(mode);
  const payloadRe: Float32Array[] = new Array(mode.totalFrames);
  const payloadIm: Float32Array[] = new Array(mode.totalFrames);

  for (const entry of schedule) {
    const re = new Float32Array(AVOXA_DATA_SYMBOLS);
    const im = new Float32Array(AVOXA_DATA_SYMBOLS);

    if (entry.role === 'l0') {
      base.mapFrame(entry.targetIndex, re, im);
    } else if (entry.role === 'beacon') {
      // [UW_sounder(36), 2x MicroHeader(68), L0 side info(116)]
      re.set(AVOXA_UW_RE, 0);
      im.set(AVOXA_UW_IM, 0);
      const bHdr: AvoxaMicroHeader = {
        modeWireIndex: mode.wireIndex,
        aspectCode,
        beaconSlot: entry.roleSlot,
        scaleCode,
      };
      encodeMicroHeaderSymbols(bHdr, re, im, AVOXA_UW_SYMBOLS, 2);
      encodeSideInfoSymbols(sideInfo, re, im, AVOXA_UW_SYMBOLS + BEACON_HEADER_SYMS);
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

  // 1. Add the (already LLSE-weighted) L2 soft residual onto valid Macro-Trees
  const l2Gain = Math.max(0, Math.min(1.6, adjustments?.residualGain ?? 1.0));
  if (l2Gain > 0.005) {
    const planes = [workL, workA ?? workL, workB ?? workL];
    for (let i = 0; i < state.l2Residual.length; i++) {
      if (!state.l2ReceivedMask[i]) continue;
      const fIdx = maps.l2FlatIdx[i];
      if (fIdx < 0) continue;
      const mt = maps.l2MacroTree[i];
      // Only add AC residual where the underlying digital L1 Macro-Tree was decoded cleanly
      if (state.validMacroTrees[mt]) {
        planes[maps.l2PlaneId[i]][fIdx] += l2Gain * state.l2Residual[i];
      }
    }
  }

  // 2. Estimate the L0 `LL` thumbnails from all received copies
  const denoise = adjustments?.denoiseStrength ?? 0;
  const work = workA && workB ? [workL, workA, workB] : [workL];
  work.forEach((plane, p) => {
    const ll = estimateBasePlane(state.base, p, denoise);
    copyLlCorner(ll, state.base.spec.planes[p].width, plane, p === 0 ? width : width >> 1, true);
  });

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
  const l2Scale = unpackL2Scale(rx.header.scaleCode);

  const schedule = getAvoxaFrameSchedule(mode);
  const l2Capacity = mode.l2Frames * AVOXA_SOFT_DIMS_PER_FRAME;

  const l0Blocks: Array<DemodulatedFrameBlock | undefined> = new Array(mode.l0Frames).fill(undefined);
  const sideInfoLlrs = new Float32Array(AVOXA_SIDE_INFO_SYMS * 2);

  const l1WaveletL = new Float32Array(width * height);
  const l1WaveletA = mode.color ? new Float32Array((width >> 1) * (height >> 1)) : null;
  const l1WaveletB = mode.color ? new Float32Array((width >> 1) * (height >> 1)) : null;

  const sliceSpec = {
    width,
    height,
    color: mode.color,
    levels: mode.waveletLevels,
  };
  const { totalMacroTrees } = getMacroTreeGrid(sliceSpec);
  const validMacroTrees = new Uint8Array(totalMacroTrees);
  const l1Planes = l1WaveletA && l1WaveletB ? [l1WaveletL, l1WaveletA, l1WaveletB] : [l1WaveletL];

  const l2Residual = new Float32Array(l2Capacity);
  const l2ReceivedMask = new Uint8Array(l2Capacity);

  const isDx = mode.profile === 'dx';
  const rxByFrame: Array<DemodulatedFrameBlock | undefined> = new Array(mode.totalFrames);
  let validL1Tiles = 0;

  for (const blk of rx.frames) {
    const f = blk.frameIndex;
    if (f < 0 || f >= schedule.length) continue;
    rxByFrame[f] = blk;
    const entry = schedule[f];

    if (entry.role === 'l0') {
      l0Blocks[entry.targetIndex] = blk;
    } else if (entry.role === 'beacon') {
      accumulateSideInfo(sideInfoLlrs, blk.dataRe, blk.dataIm, AVOXA_UW_SYMBOLS + BEACON_HEADER_SYMS, blk.symbolSnr);
    } else if (entry.role === 'l2') {
      // LLSE: the residual has (known) variance `l2Scale^2`
      const soft = receiveSoftFrame(blk, 0x8000 + entry.targetIndex);
      const baseOffset = entry.targetIndex * AVOXA_SOFT_DIMS_PER_FRAME;
      for (let i = 0; i < AVOXA_SOFT_DIMS_PER_FRAME && baseOffset + i < l2Capacity; i++) {
        const g = soft.gain[i];
        l2Residual[baseOffset + i] = (soft.values[i] * g * l2Scale) / (g * g + soft.noiseVar[i]);
        l2ReceivedMask[baseOffset + i] = 1;
      }
    }
  }

  const baseSpec = getBaseLayerSpec(width, height, mode.color, mode.waveletLevels);
  const sideBits = decodeSideInfo(sideInfoLlrs);
  const base = decodeBaseLayer(baseSpec, sideBits && unpackBaseSideInfo(baseSpec, sideBits), l0Blocks);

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
          symWeights[s] = Math.max(0.02, Math.min(100.0, blk.symbolSnr[s]));
        } else {
          tileRe[s] = 0;
          tileIm[s] = 0;
          symWeights[s] = 0;
        }
      }
      const dec = decodeL1DigitalFrame(tileRe, tileIm, isDx, 0, symWeights);
      if (dec && (dec.tileTag & 0x3) === (tileIdx & 0x3)) {
        if (decodeL1TilePacket(sliceSpec, dec.payload, l1Planes, validMacroTrees)) validL1Tiles++;
      }
    }
  }

  // L2 refines the L1 result, so it only applies where a Macro-Tree arrived completely
  for (let m = 0; m < totalMacroTrees; m++) validMacroTrees[m] = validMacroTrees[m] === MACRO_TREE_COMPLETE ? 1 : 0;

  const retainedState: AvoxaWaveletRetainedState = {
    width,
    height,
    color: mode.color,
    levels: mode.waveletLevels,
    base,
    l1WaveletL,
    l1WaveletA,
    l1WaveletB,
    validMacroTrees,
    l2Residual,
    l2ReceivedMask,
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
