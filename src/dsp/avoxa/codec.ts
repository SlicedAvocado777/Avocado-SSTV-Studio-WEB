/**
 * Avoxa image encoder, decoder and post-decode redraw. The picture travels as soft-analog frequencies
 * (`baseLayer.ts`); only the headers and the picture statistics in the beacons are digital.
 */

import { VOX_TONE_MS, VOX_TONES_HZ } from '../modes';
import { DEFAULT_RESAMPLE_METHOD, resampleImage } from '../resample';
import { sharpenImage } from '../sharpen';
import type { ImageBuffer } from '../types';
import {
  decodeBaseLayer,
  encodeBaseLayer,
  estimateBasePlane,
  getBaseLayerSpec,
  packBaseSideInfo,
  restoreBasePlanes,
  unpackBaseSideInfo,
} from './baseLayer';
import type { BaseLayerState } from './baseLayer';
import {
  accumulateSideInfo,
  AVOXA_MICRO_HEADER_SYMS,
  AVOXA_SIDE_INFO_SYMS,
  decodeSideInfo,
  encodeMicroHeaderSymbols,
  encodeSideInfoSymbols,
} from './fec';
import type { AvoxaMicroHeader } from './fec';
import {
  AVOXA_DATA_SYMBOLS,
  AVOXA_PREAMBLE_SLOT,
  AVOXA_UW_SYMBOLS,
  countAvoxaBeacons,
  DEFAULT_AVOXA_MODE_ID,
  getAvoxaDimensions,
  getAvoxaModeByHeader,
  getAvoxaModeById,
  isAvoxaBeaconFrame,
  selectBestAvoxaAspect,
  toAvoxaHeaderSlot,
} from './modes';
import {
  AVOXA_MIN_USABLE_SNR_DB,
  AVOXA_UW_IM,
  AVOXA_UW_RE,
  basebandToPassbandAudio,
  passbandAudioToBaseband,
  receiveAvoxaBaseband,
  transmitAvoxaBaseband,
} from './modem';
import type { AvoxaModemRxResult, AvoxaStreamMeta, DemodulatedFrameBlock } from './modem';
import { imageToOklabPlanes, oklabPlanesToImage } from './oklab';
import type {
  AvoxaAspectCode,
  AvoxaDecodedFrame,
  AvoxaEncodeOptions,
  AvoxaEncodeResult,
  AvoxaRedrawAdjustments,
} from './types';

/** Beacon layout: `[UW sounder (36), 2x micro-header (68), picture statistics (116)]`. */
const BEACON_HEADER_COPIES = 2;
const BEACON_SIDE_INFO_AT = AVOXA_UW_SYMBOLS + BEACON_HEADER_COPIES * AVOXA_MICRO_HEADER_SYMS;

/** Same tone sequence as SSTV transmissions use to open a VOX. */
function prependVoxTones(signal: Float32Array, sampleRate: number, amplitude: number): Float32Array {
  const toneLength = Math.round((VOX_TONE_MS * sampleRate) / 1000);
  const out = new Float32Array(VOX_TONES_HZ.length * toneLength + signal.length);
  let phase = 0;
  VOX_TONES_HZ.forEach((hz, tone) => {
    for (let i = 0; i < toneLength; i++) {
      out[tone * toneLength + i] = amplitude * Math.sin(phase);
      phase += (2 * Math.PI * hz) / sampleRate;
    }
  });
  out.set(signal, VOX_TONES_HZ.length * toneLength);
  return out;
}

// ---- Encoder ----

export function encodeAvoxa(inputImage: ImageBuffer, options: AvoxaEncodeOptions): AvoxaEncodeResult {
  const mode = getAvoxaModeById(options.mode ?? DEFAULT_AVOXA_MODE_ID);
  const aspectCode: AvoxaAspectCode =
    options.aspectCode ?? selectBestAvoxaAspect(inputImage.width, inputImage.height);
  const { width, height } = getAvoxaDimensions(mode.tier, aspectCode);

  let prepared =
    inputImage.width === width && inputImage.height === height
      ? inputImage
      : resampleImage(inputImage, width, height, options.resampleMethod ?? DEFAULT_RESAMPLE_METHOD);
  if (options.sharpenStrength && options.sharpenStrength > 0) {
    prepared = sharpenImage(prepared, options.sharpenStrength);
  }

  const { planeL, planeA, planeB } = imageToOklabPlanes(prepared);
  const spec = getBaseLayerSpec(width, height, mode);
  const base = encodeBaseLayer(spec, mode.color ? [planeL, planeA, planeB] : [planeL], mode.pictureFrames);
  const sideInfo = packBaseSideInfo(spec, base.side);

  const header = { modeWireIndex: mode.wireIndex, aspectCode };
  const payloadRe: Float32Array[] = [];
  const payloadIm: Float32Array[] = [];
  for (let f = 0; f < mode.totalFrames; f++) {
    const re = new Float32Array(AVOXA_DATA_SYMBOLS);
    const im = new Float32Array(AVOXA_DATA_SYMBOLS);
    const beacons = countAvoxaBeacons(f);
    if (isAvoxaBeaconFrame(f)) {
      re.set(AVOXA_UW_RE, 0);
      im.set(AVOXA_UW_IM, 0);
      const slot = toAvoxaHeaderSlot(beacons, mode.wireVariant);
      encodeMicroHeaderSymbols({ ...header, ...slot }, re, im, AVOXA_UW_SYMBOLS, BEACON_HEADER_COPIES);
      encodeSideInfoSymbols(sideInfo, re, im, BEACON_SIDE_INFO_AT);
    } else {
      base.mapFrame(f - beacons, re, im);
    }
    payloadRe.push(re);
    payloadIm.push(im);
  }

  const superHeader = { ...header, beaconSlot: AVOXA_PREAMBLE_SLOT, scaleCode: mode.wireVariant };
  const bb = transmitAvoxaBaseband(superHeader, payloadRe, payloadIm);
  const amplitude = options.amplitude ?? 0.85;
  const signal = basebandToPassbandAudio(bb.re, bb.im, options.sampleRate, amplitude);
  const samples = options.includeVox ? prependVoxTones(signal, options.sampleRate, amplitude) : signal;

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

// ---- Picture from received data ----

function planesToImage(state: BaseLayerState, planes: readonly Float32Array[]): ImageBuffer {
  const { width, height } = state.spec.planes[0];
  const noColor = (): Float32Array => new Float32Array((width >> 1) * (height >> 1));
  const [planeL, planeA = noColor(), planeB = noColor()] = planes;
  return oklabPlanesToImage({ width, height, planeL, planeA, planeB });
}

/** Quick picture from everything received so far, with slight ripples and grain. */
export function reconstructAvoxaImage(state: BaseLayerState, adjustments?: AvoxaRedrawAdjustments): ImageBuffer {
  return planesToImage(
    state,
    state.spec.planes.map((_, p) => estimateBasePlane(state, p, adjustments?.denoiseStrength)),
  );
}

/** Final picture without ripples and grain. Takes seconds, so `onProgress` reports the finished share (`0..1`). */
export function restoreAvoxaImage(
  state: BaseLayerState,
  adjustments?: AvoxaRedrawAdjustments,
  onProgress?: (progress: number) => void,
): ImageBuffer {
  return planesToImage(state, restoreBasePlanes(state, adjustments?.denoiseStrength, onProgress));
}

// ---- Decoder ----

/** What the receiver needs to know about the mode in a header (`null` = unknown format). */
export function getAvoxaStreamMeta(header: AvoxaMicroHeader): AvoxaStreamMeta | null {
  const mode = getAvoxaModeByHeader(header);
  return mode && { totalFrames: mode.totalFrames, isBeaconFrame: isAvoxaBeaconFrame };
}

/** Decodes the (first or strongest) transmission of a complete recording. */
export function decodeAvoxaOffline(audioSamples: Float32Array, sampleRate: number): AvoxaDecodedFrame | null {
  const { re, im } = passbandAudioToBaseband(audioSamples, sampleRate);
  return decodeReceivedAvoxa(receiveAvoxaBaseband(re, im, getAvoxaStreamMeta));
}

/** Blocks this far below the good ones of the same transmission hold next to nothing but noise. */
const MAX_SNR_BELOW_GOOD_DB = 9;

/**
 * Lowest SNR of a block that goes into the picture. During an outage the equalizer amplifies plain noise, which
 * is visible despite its low weight. The limit follows the better blocks (upper quartile), because in an evenly
 * weak transmission every block is needed.
 */
export function minPictureSnrDb(blockSnrsDb: readonly number[]): number {
  const sorted = [...blockSnrsDb].sort((a, b) => a - b);
  return Math.min(0, sorted[Math.floor(sorted.length * 0.75)] - MAX_SNR_BELOW_GOOD_DB);
}

/** Turns the blocks received so far into a picture: works for partial transmissions too. */
export function decodeReceivedAvoxa(rx: AvoxaModemRxResult | null): AvoxaDecodedFrame | null {
  if (!rx || rx.frames.length === 0) return null;
  const mode = getAvoxaModeByHeader(rx.header);
  if (!mode) return null;
  const aspectCode = (rx.header.aspectCode & 0x3) as AvoxaAspectCode;
  const { width, height } = getAvoxaDimensions(mode.tier, aspectCode);

  const pictureBlocks = new Array<DemodulatedFrameBlock | undefined>(mode.pictureFrames).fill(undefined);
  const sideInfoLlrs = new Float32Array(AVOXA_SIDE_INFO_SYMS * 2);
  const minSnrDb = minPictureSnrDb(rx.frames.map((blk) => blk.frameSnrDb));
  let receivedPictureFrames = 0;
  let usableFrames = 0;
  let sentFrames = 0;
  for (const blk of rx.frames) {
    const f = blk.frameIndex;
    if (f < 0 || f >= mode.totalFrames) continue;
    sentFrames = Math.max(sentFrames, f + 1);
    if (blk.frameSnrDb >= AVOXA_MIN_USABLE_SNR_DB) usableFrames++;
    if (isAvoxaBeaconFrame(f)) {
      accumulateSideInfo(sideInfoLlrs, blk.dataRe, blk.dataIm, BEACON_SIDE_INFO_AT, blk.symbolSnr);
    } else {
      if (blk.frameSnrDb >= minSnrDb) pictureBlocks[f - countAvoxaBeacons(f)] = blk;
      receivedPictureFrames++;
    }
  }

  const spec = getBaseLayerSpec(width, height, mode);
  const sideBits = decodeSideInfo(sideInfoLlrs);
  const retainedState = decodeBaseLayer(spec, sideBits && unpackBaseSideInfo(spec, sideBits), pictureBlocks);

  return {
    mode,
    aspectCode,
    image: reconstructAvoxaImage(retainedState),
    width,
    height,
    receivedFrames: rx.frames.length,
    usableFrames,
    lostFrames: sentFrames - usableFrames,
    receivedPictureFrames,
    baseReady: sideBits !== null && receivedPictureFrames > 0,
    totalFrames: mode.totalFrames,
    estimatedSnrDb: rx.estimatedSnrDb,
    frequencyOffsetHz: rx.frequencyOffsetHz,
    clockDriftPpm: rx.clockDriftPpm,
    lateJoin: rx.lateJoin,
    retainedState,
  };
}
