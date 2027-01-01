/**
 * Dedicated DSP Web Worker offloading all SSTV encoding, real-time RX decoding,
 * fast offline audio file decoding, spectrum FFT, and lossless Slant/Phase redraw
 * from the browser main thread.
 */

import {
  DEFAULT_RESAMPLE_METHOD,
  SstvDecoder,
  WefaxDecoder,
  decodeSstvOffline,
  decodeWefaxOffline,
  encodeSstv,
  encodeWav,
  encodeWefax,
  estimateAutoSlant,
  estimateStraightSlant,
  estimateWefaxAutoSlant,
  getDefaultPhaseOffsetMs,
  getModeById,
  getWefaxWidth,
  redrawDecodedFrame,
  redrawWefaxFrame,
  resampleImage,
  sharpenImage,
  wefaxFrameToImageBuffer,
} from '../dsp';
import type {
  DecodedFrame,
  DecoderStatus,
  ImageBuffer,
  RedrawAdjustments,
  ResampleMethod,
  SstvKeptAdjustments,
  SstvModeSpec,
  WefaxDecodedFrame,
  WefaxDecoderStatus,
  WefaxIoc,
  WefaxKeptAdjustments,
  WefaxLpm,
  WefaxRedrawAdjustments,
  WefaxTimingPreset,
} from '../dsp';
import { SstvSpectrumAnalyzer } from './spectrum';
import type { SpectrumFrame } from './spectrum';
import { PROTOCOL_SPECTRUM_RANGE, unhandledProtocol } from './protocol';
import type { RadioProtocol } from './protocol';
import { packSstvFrame, packWefaxFrame, unpackSstvFrame, unpackWefaxFrame } from './rawFile';
import type { RawPictureSettings } from './rawFile';

// ---- Worker Request Messages ----
export type WorkerRequest =
  | {
      readonly type: 'encode';
      readonly requestId: number;
      readonly image: ImageBuffer;
      readonly modeId: string;
      readonly sampleRate: number;
      readonly includeVis: boolean;
      readonly includeVox: boolean;
      readonly sharpenStrength: number;
      readonly resampleMethod?: ResampleMethod;
      readonly createWav?: boolean;
    }
  | {
      readonly type: 'rxInit';
      readonly sampleRate: number;
      readonly autoVis: boolean;
      readonly freeRunModeId?: string | null;
    }
  | {
      readonly type: 'rxSetFreeRunMode';
      readonly modeId: string | null;
    }
  | {
      readonly type: 'rxPush';
      readonly samples: Float32Array;
    }
  | {
      readonly type: 'rxSetAutoVis';
      readonly enabled: boolean;
    }
  | {
      readonly type: 'rxForceStart';
      readonly modeId: string;
    }
  | {
      readonly type: 'rxStopAndCapture';
    }
  | {
      readonly type: 'rxCancelDecode';
    }
  | {
      readonly type: 'rxFlush';
    }
  | {
      readonly type: 'rxReset';
    }
  | {
      readonly type: 'decodeOffline';
      readonly requestId: number;
      readonly samples: Float32Array;
      readonly sampleRate: number;
      readonly manualModeId?: string;
    }
  | {
      readonly type: 'redrawFrame';
      readonly requestId: number;
      readonly frameId: string;
      readonly adjustments: RedrawAdjustments;
    }
  | {
      readonly type: 'autoSlant';
      readonly requestId: number;
      readonly frameId: string;
      readonly adjustments: SstvKeptAdjustments;
    }
  | {
      readonly type: 'evictFrame';
      readonly frameId: string;
    }
  | {
      readonly type: 'exportRaw';
      readonly requestId: number;
      readonly frameId: string;
      readonly settings: RawPictureSettings;
    }
  | {
      readonly type: 'importRaw';
      readonly requestId: number;
      readonly protocol: 'sstv' | 'wefax';
      readonly bytes: Uint8Array;
    }
  // ---- WEFAX Protocol Messages ----
  | {
      readonly type: 'encodeWefax';
      readonly requestId: number;
      readonly image: ImageBuffer;
      readonly ioc: WefaxIoc;
      readonly lpm: WefaxLpm;
      readonly color: boolean;
      readonly outputLines: number;
      readonly timingPreset: WefaxTimingPreset;
      readonly highContrast: boolean;
      readonly invertImage: boolean;
      readonly sharpenStrength: number;
      readonly resampleMethod?: ResampleMethod;
      readonly sampleRate: number;
      readonly createWav?: boolean;
    }
  | {
      readonly type: 'rxSetProtocol';
      readonly protocol: RadioProtocol;
      readonly sampleRate?: number;
      readonly wefaxIoc?: WefaxIoc;
      readonly wefaxLpm?: WefaxLpm;
      readonly wefaxColor?: boolean;
      readonly wefaxAutoApt?: boolean;
    }
  | {
      readonly type: 'wefaxConfigure';
      readonly ioc?: WefaxIoc;
      readonly lpm?: WefaxLpm;
      readonly color?: boolean;
      readonly autoApt?: boolean;
    }
  | {
      readonly type: 'wefaxForceStart';
      readonly ioc: WefaxIoc;
      readonly lpm: WefaxLpm;
      readonly color: boolean;
    }
  | {
      readonly type: 'wefaxStopAndCapture';
    }
  | {
      readonly type: 'wefaxCancelDecode';
    }
  | {
      readonly type: 'wefaxAdjustLivePhase';
      readonly deltaMs: number;
    }
  | {
      readonly type: 'wefaxReset';
    }
  | {
      readonly type: 'decodeWefaxOffline';
      readonly requestId: number;
      readonly samples: Float32Array;
      readonly sampleRate: number;
      readonly ioc: WefaxIoc;
      readonly lpm: WefaxLpm;
      readonly color: boolean;
      readonly autoApt: boolean;
      readonly forceManual?: boolean;
    }
  | {
      readonly type: 'redrawWefaxFrame';
      readonly requestId: number;
      readonly frameId: string;
      readonly adjustments: WefaxRedrawAdjustments;
    }
  | {
      readonly type: 'autoSlantWefax';
      readonly requestId: number;
      readonly frameId: string;
      readonly adjustments: WefaxKeptAdjustments;
    }
  | {
      readonly type: 'evictWefaxFrame';
      readonly frameId: string;
    };

// ---- Worker Response / Event Messages ----
export interface ScanLinePatch {
  readonly width: number;
  readonly height: number;
  readonly startRow: number;
  readonly rowCount: number;
  readonly rgba: Uint8ClampedArray;
}

export interface SerializedFrameSummary {
  readonly frameId: string;
  readonly mode: SstvModeSpec;
  readonly image: ImageBuffer;
  readonly visDetected: boolean;
  readonly visParityOk: boolean | null;
  readonly slantPpm: number;
  readonly phaseMs: number;
  readonly frequencyOffsetHz: number;
  readonly syncQuality: number;
  readonly decodedLines: number;
}

export interface WefaxScanLinePatch {
  readonly width: number;
  readonly startRow: number;
  readonly rowCount: number;
  readonly color?: boolean;
  readonly grayscale?: Uint8Array;
  readonly rgb?: Uint8Array;
  readonly isFullRedraw?: boolean;
}

export interface SerializedWefaxFrameSummary {
  readonly frameId: string;
  readonly ioc: WefaxIoc;
  readonly lpm: WefaxLpm;
  readonly color: boolean;
  readonly image: ImageBuffer;
  readonly aptStartDetected: boolean;
  readonly aptStopDetected: boolean;
  readonly phasingLocked: boolean;
  readonly phasingInverted: boolean;
  readonly slantPpm: number;
  readonly phaseMs: number;
}

export type RawImportResult =
  | {
      readonly protocol: 'sstv';
      readonly frame: SerializedFrameSummary;
      readonly settings: RawPictureSettings;
    }
  | {
      readonly protocol: 'wefax';
      readonly frame: SerializedWefaxFrameSummary;
      readonly settings: RawPictureSettings;
    };

export type WorkerResponse =
  | { readonly type: 'rawExported'; readonly requestId: number; readonly bytes: Uint8Array }
  | { readonly type: 'rawImported'; readonly requestId: number; readonly result: RawImportResult }
  /** The received signal of these pictures had to make room: they can no longer be redrawn. */
  | { readonly type: 'framesDropped'; readonly frameIds: readonly string[] }
  | {
      readonly type: 'encodeResult';
      readonly requestId: number;
      readonly samples: Float32Array;
      readonly wavBytes?: Uint8Array;
      readonly sampleRate: number;
      readonly durationMs: number;
      readonly mode: SstvModeSpec;
    }
  | {
      readonly type: 'spectrum';
      readonly frame: SpectrumFrame;
    }
  | {
      readonly type: 'rxStatus';
      readonly status: DecoderStatus;
    }
  | {
      readonly type: 'rxModeDetected';
      readonly mode: SstvModeSpec;
      readonly visDetected: boolean;
      readonly visParityOk: boolean | null;
    }
  | {
      readonly type: 'rxScanPatch';
      readonly patch: ScanLinePatch;
    }
  | {
      readonly type: 'rxFrameComplete';
      readonly frame: SerializedFrameSummary;
    }
  | {
      readonly type: 'offlineProgress';
      readonly requestId: number;
      readonly progress: number;
      readonly status: DecoderStatus;
    }
  | {
      readonly type: 'decodeOfflineResult';
      readonly requestId: number;
      readonly frame: SerializedFrameSummary | null;
    }
  | {
      readonly type: 'redrawResult';
      readonly requestId: number;
      readonly frameId: string;
      readonly image: ImageBuffer;
      readonly adjustments: RedrawAdjustments;
    }
  | {
      readonly type: 'autoSlantResult';
      readonly requestId: number;
      readonly frameId: string;
      readonly slantPpm: number;
      readonly phaseMs: number;
      readonly image: ImageBuffer;
    }
  | {
      readonly type: 'encodeWefaxResult';
      readonly requestId: number;
      readonly samples: Float32Array;
      readonly wavBytes?: Uint8Array;
      readonly sampleRate: number;
      readonly durationMs: number;
      readonly ioc: WefaxIoc;
      readonly lpm: WefaxLpm;
      readonly color: boolean;
      readonly width: number;
      readonly height: number;
    }
  | {
      readonly type: 'wefaxStatus';
      readonly status: WefaxDecoderStatus;
    }
  | {
      readonly type: 'wefaxScanPatch';
      readonly patch: WefaxScanLinePatch;
    }
  | {
      readonly type: 'wefaxFrameComplete';
      readonly frame: SerializedWefaxFrameSummary;
    }
  | {
      readonly type: 'wefaxOfflineProgress';
      readonly requestId: number;
      readonly progress: number;
      readonly status: WefaxDecoderStatus;
    }
  | {
      readonly type: 'decodeWefaxOfflineResult';
      readonly requestId: number;
      readonly frame: SerializedWefaxFrameSummary | null;
    }
  | {
      readonly type: 'redrawWefaxResult';
      readonly requestId: number;
      readonly frameId: string;
      readonly image: ImageBuffer;
      readonly adjustments: WefaxRedrawAdjustments;
    }
  | {
      readonly type: 'autoSlantWefaxResult';
      readonly requestId: number;
      readonly frameId: string;
      readonly slantPpm: number;
      readonly applied: boolean;
      readonly inlierPairs: number;
      readonly image: ImageBuffer;
    }
  | {
      readonly type: 'error';
      readonly requestId?: number;
      readonly message: string;
    };

// Retain decoded frames (with rawFrequencies) in Worker memory for < 10ms zero-copy Slant/Phase redraw
const MAX_CACHED_FRAMES = 16;
const MAX_CACHED_WEFAX_FRAMES = 4;
const frameCache = new Map<string, DecodedFrame>();
const wefaxFrameCache = new Map<string, WefaxDecodedFrame>();
let frameSeq = 0;

let activeRxProtocol: RadioProtocol = 'sstv';
let rxDecoder: SstvDecoder | null = null;
let wefaxDecoder: WefaxDecoder | null = null;
let rxSpectrum: SstvSpectrumAnalyzer | null = null;
let currentSampleRate = 48000;
let currentAutoVis = true;
let currentFreeRunModeId: string | null = null;
let currentWefaxIoc: WefaxIoc = 576;
let currentWefaxLpm: WefaxLpm = 120;
let currentWefaxColor = false;
let currentWefaxAutoApt = true;
let dirtyStartRow = -1;
let dirtyEndRow = -1;
let wefaxPendingRows: Array<{
  lineIndex: number;
  width: number;
  color: boolean;
  rowGrayscale: Uint8Array;
  rowRgb?: Uint8Array;
}> = [];

const workerScope = self as unknown as DedicatedWorkerGlobalScope;

function postMsg(msg: WorkerResponse, transfer: Transferable[] = []): void {
  workerScope.postMessage(msg, transfer);
}

function cacheAndSummarizeFrame(frame: DecodedFrame): { summary: SerializedFrameSummary; transfer: Transferable[] } {
  const frameId = `frame-${Date.now()}-${++frameSeq}`;
  frameCache.set(frameId, frame);
  if (frameCache.size > MAX_CACHED_FRAMES) {
    const oldestKey = frameCache.keys().next().value;
    if (oldestKey !== undefined) {
      frameCache.delete(oldestKey);
      postMsg({ type: 'framesDropped', frameIds: [oldestKey] });
    }
  }

  // Apply default Horizontal Phase offset (~1.8% of frame duration) for synced frames to push
  // the right-edge green sync/porch artifact outside the crop, while keeping unsynced Free-run
  // manual captures at 0.0 ms so they match the live screen until the user adjusts Phase/Slant.
  const isSyncedFrame = frame.visDetected || frame.syncQuality > 0;
  const defaultPhaseMs = isSyncedFrame ? getDefaultPhaseOffsetMs(frame.mode) : 0;
  const adjustedImage =
    defaultPhaseMs !== 0
      ? redrawDecodedFrame(frame, { slantPpm: frame.slantPpm, phaseMs: defaultPhaseMs })
      : frame.image;

  const rgbaCopy = new Uint8ClampedArray(adjustedImage.data);
  const summary: SerializedFrameSummary = {
    frameId,
    mode: frame.mode,
    image: {
      width: adjustedImage.width,
      height: adjustedImage.height,
      data: rgbaCopy,
    },
    visDetected: frame.visDetected,
    visParityOk: frame.visParityOk,
    slantPpm: frame.slantPpm,
    phaseMs: defaultPhaseMs,
    frequencyOffsetHz: frame.frequencyOffsetHz,
    syncQuality: frame.syncQuality,
    decodedLines: frame.decodedLines,
  };
  return { summary, transfer: [rgbaCopy.buffer] };
}

function cacheAndSummarizeWefaxFrame(frame: WefaxDecodedFrame): { summary: SerializedWefaxFrameSummary; transfer: Transferable[] } {
  const frameId = `wefax-${Date.now()}-${++frameSeq}`;
  wefaxFrameCache.set(frameId, frame);
  if (wefaxFrameCache.size > MAX_CACHED_WEFAX_FRAMES) {
    const oldestKey = wefaxFrameCache.keys().next().value;
    if (oldestKey !== undefined) {
      wefaxFrameCache.delete(oldestKey);
      postMsg({ type: 'framesDropped', frameIds: [oldestKey] });
    }
  }

  const rgbaImg = wefaxFrameToImageBuffer(frame);
  const summary: SerializedWefaxFrameSummary = {
    frameId,
    ioc: frame.ioc,
    lpm: frame.lpm,
    color: frame.color,
    image: rgbaImg,
    aptStartDetected: frame.aptStartDetected,
    aptStopDetected: frame.aptStopDetected,
    phasingLocked: frame.phasingLocked,
    phasingInverted: frame.phasingInverted,
    slantPpm: frame.slantPpm,
    phaseMs: frame.phaseMs,
  };
  return { summary, transfer: [rgbaImg.data.buffer] };
}

function flushWefaxScanPatches(): void {
  if (wefaxPendingRows.length === 0) return;
  // Emit contiguous runs of same width & color mode as compact patches
  let i = 0;
  while (i < wefaxPendingRows.length) {
    const first = wefaxPendingRows[i];
    const startRow = first.lineIndex;
    const width = first.width;
    const isColor = first.color && Boolean(first.rowRgb);
    let endIdx = i;
    while (
      endIdx + 1 < wefaxPendingRows.length &&
      wefaxPendingRows[endIdx + 1].width === width &&
      (wefaxPendingRows[endIdx + 1].color && Boolean(wefaxPendingRows[endIdx + 1].rowRgb)) ===
        isColor &&
      wefaxPendingRows[endIdx + 1].lineIndex === wefaxPendingRows[endIdx].lineIndex + 1
    ) {
      endIdx++;
    }
    const rowCount = endIdx - i + 1;
    if (isColor) {
      const rgb = new Uint8Array(width * rowCount * 3);
      for (let k = 0; k < rowCount; k++) {
        rgb.set(wefaxPendingRows[i + k].rowRgb!, k * width * 3);
      }
      postMsg(
        {
          type: 'wefaxScanPatch',
          patch: { width, startRow, rowCount, color: true, rgb },
        },
        [rgb.buffer],
      );
    } else {
      const grayscale = new Uint8Array(width * rowCount);
      for (let k = 0; k < rowCount; k++) {
        grayscale.set(wefaxPendingRows[i + k].rowGrayscale, k * width);
      }
      postMsg(
        {
          type: 'wefaxScanPatch',
          patch: { width, startRow, rowCount, color: false, grayscale },
        },
        [grayscale.buffer],
      );
    }
    i = endIdx + 1;
  }
  wefaxPendingRows = [];
}

/** Spectrum analyzer matching the current sample rate and the band of the active protocol. */
function ensureSpectrum(): SstvSpectrumAnalyzer {
  const { minHz, maxHz } = PROTOCOL_SPECTRUM_RANGE[activeRxProtocol];
  if (
    !rxSpectrum ||
    rxSpectrum.sampleRate !== currentSampleRate ||
    rxSpectrum.minFreqHz !== minHz
  ) {
    rxSpectrum = new SstvSpectrumAnalyzer(currentSampleRate, {
      fftSize: 2048,
      minFreqHz: minHz,
      maxFreqHz: maxHz,
    });
  }
  return rxSpectrum;
}

function initWefaxPipeline(
  sampleRate: number,
  ioc: WefaxIoc = currentWefaxIoc,
  lpm: WefaxLpm = currentWefaxLpm,
  autoApt: boolean = currentWefaxAutoApt,
  color: boolean = currentWefaxColor,
): void {
  currentSampleRate = sampleRate;
  currentWefaxIoc = ioc;
  currentWefaxLpm = lpm;
  currentWefaxAutoApt = autoApt;
  currentWefaxColor = color;
  wefaxPendingRows = [];
  ensureSpectrum();
  wefaxDecoder = new WefaxDecoder({
    sampleRate,
    ioc,
    lpm,
    color,
    autoApt,
    callbacks: {
      onScanLine: (ev) => {
        wefaxPendingRows.push(ev);
      },
      onFrameComplete: (frame) => {
        flushWefaxScanPatches();
        const { summary, transfer } = cacheAndSummarizeWefaxFrame(frame);
        postMsg({ type: 'wefaxFrameComplete', frame: summary }, transfer);
      },
    },
  });
  postMsg({ type: 'wefaxStatus', status: wefaxDecoder.getStatus() });
}

function initRxPipeline(
  sampleRate: number,
  autoVis: boolean,
  freeRunModeId: string | null = currentFreeRunModeId,
): void {
  currentSampleRate = sampleRate;
  currentAutoVis = autoVis;
  currentFreeRunModeId = freeRunModeId;
  dirtyStartRow = -1;
  dirtyEndRow = -1;
  rxSpectrum = null;
  ensureSpectrum();
  const freeRunSpec = freeRunModeId ? (getModeById(freeRunModeId) ?? null) : null;
  rxDecoder = new SstvDecoder({
    sampleRate,
    autoVis,
    freeRunMode: freeRunSpec,
    callbacks: {
      onModeDetected: (mode, visDetected, visParityOk) => {
        dirtyStartRow = -1;
        dirtyEndRow = -1;
        postMsg({ type: 'rxModeDetected', mode, visDetected, visParityOk });
      },
      onScanLine: (lineIndex) => {
        // Robot 36 updates prev row on odd lines; PD updates 2 rows per frame
        const mode = rxDecoder?.getStatus().mode;
        const firstAffected =
          mode && (mode.colorEncoding === 'yuv-420' || mode.linesPerFrame === 2)
            ? Math.max(0, lineIndex - 1)
            : lineIndex;
        if (dirtyStartRow < 0 || firstAffected < dirtyStartRow) {
          dirtyStartRow = firstAffected;
        }
        if (lineIndex > dirtyEndRow) {
          dirtyEndRow = lineIndex;
        }
      },
      onFrameComplete: (frame) => {
        flushDirtyScanPatch();
        const { summary, transfer } = cacheAndSummarizeFrame(frame);
        postMsg({ type: 'rxFrameComplete', frame: summary }, transfer);
      },
    },
  });
  postMsg({ type: 'rxStatus', status: rxDecoder.getStatus() });
}

function flushDirtyScanPatch(): void {
  if (!rxDecoder || dirtyStartRow < 0 || dirtyEndRow < dirtyStartRow) return;
  const img = rxDecoder.getCurrentImage();
  if (!img) {
    dirtyStartRow = -1;
    dirtyEndRow = -1;
    return;
  }

  const startRow = Math.max(0, dirtyStartRow);
  const endRow = Math.min(img.height - 1, dirtyEndRow);
  const rowCount = endRow - startRow + 1;
  const byteStart = startRow * img.width * 4;
  const byteEnd = (endRow + 1) * img.width * 4;
  const rgbaSlice = img.data.slice(byteStart, byteEnd);

  dirtyStartRow = -1;
  dirtyEndRow = -1;

  postMsg(
    {
      type: 'rxScanPatch',
      patch: {
        width: img.width,
        height: img.height,
        startRow,
        rowCount,
        rgba: rgbaSlice,
      },
    },
    [rgbaSlice.buffer],
  );
}

async function exportRaw(frameId: string, settings: RawPictureSettings): Promise<Uint8Array> {
  const frame = frameCache.get(frameId);
  if (frame) return packSstvFrame(frame, settings);
  const wefaxFrame = wefaxFrameCache.get(frameId);
  if (wefaxFrame) return packWefaxFrame(wefaxFrame, settings);
  throw new Error(`Frame not found in cache: ${frameId}`);
}

async function importRaw(
  protocol: 'sstv' | 'wefax',
  bytes: Uint8Array,
): Promise<{ readonly result: RawImportResult; readonly transfer: Transferable[] }> {
  if (protocol === 'sstv') {
    const { frame, settings } = await unpackSstvFrame(bytes);
    // The summary shows the picture as received, the file keeps it as adjusted
    const { summary } = cacheAndSummarizeFrame(frame);
    const image = { ...frame.image, data: frame.image.data.slice() };
    return {
      result: { protocol, frame: { ...summary, image }, settings },
      transfer: [image.data.buffer],
    };
  }
  const { frame, settings } = await unpackWefaxFrame(bytes);
  const { summary } = cacheAndSummarizeWefaxFrame(frame);
  const image = redrawWefaxFrame(frame, settings);
  return {
    result: { protocol, frame: { ...summary, image }, settings },
    transfer: [image.data.buffer],
  };
}

function postFailure(requestId: number | undefined, err: unknown): void {
  const message = err instanceof Error ? err.message : String(err);
  postMsg({ type: 'error', requestId, message });
}

workerScope.onmessage = (event: MessageEvent<WorkerRequest>) => {
  const msg = event.data;
  try {
    switch (msg.type) {
      case 'exportRaw': {
        const { requestId } = msg;
        exportRaw(msg.frameId, msg.settings).then(
          (bytes) => postMsg({ type: 'rawExported', requestId, bytes }, [bytes.buffer]),
          (err: unknown) => postFailure(requestId, err),
        );
        break;
      }
      case 'importRaw': {
        const { requestId } = msg;
        importRaw(msg.protocol, msg.bytes).then(
          ({ result, transfer }) => postMsg({ type: 'rawImported', requestId, result }, transfer),
          (err: unknown) => postFailure(requestId, err),
        );
        break;
      }
      case 'encode': {
        const mode = getModeById(msg.modeId);
        if (!mode) {
          postMsg({
            type: 'error',
            requestId: msg.requestId,
            message: `Unknown SSTV mode: ${msg.modeId}`,
          });
          return;
        }
        const method = msg.resampleMethod ?? DEFAULT_RESAMPLE_METHOD;
        const resized =
          msg.image.width === mode.width && msg.image.height === mode.height
            ? msg.image
            : resampleImage(msg.image, mode.width, mode.height, method);
        const prepared =
          msg.sharpenStrength > 0
            ? sharpenImage(resized, msg.sharpenStrength)
            : resized;
        const encoded = encodeSstv(prepared, mode, {
          sampleRate: msg.sampleRate,
          includeVis: msg.includeVis,
          includeVox: msg.includeVox,
          resampleMethod: method,
        });
        // Ensure owned ArrayBuffer before transfer
        const samples =
          encoded.samples.byteOffset === 0 &&
          encoded.samples.byteLength === encoded.samples.buffer.byteLength
            ? encoded.samples
            : new Float32Array(encoded.samples);
        const wavBytes = msg.createWav ? encodeWav(samples, msg.sampleRate) : undefined;
        const transfer: Transferable[] = [samples.buffer];
        if (wavBytes) transfer.push(wavBytes.buffer);

        postMsg(
          {
            type: 'encodeResult',
            requestId: msg.requestId,
            samples,
            wavBytes,
            sampleRate: encoded.sampleRate,
            durationMs: encoded.durationMs,
            mode: encoded.mode,
          },
          transfer,
        );
        break;
      }

      case 'rxInit': {
        initRxPipeline(msg.sampleRate, msg.autoVis, msg.freeRunModeId ?? null);
        break;
      }

      case 'rxSetFreeRunMode': {
        currentFreeRunModeId = msg.modeId;
        if (!rxDecoder) {
          initRxPipeline(currentSampleRate, currentAutoVis, msg.modeId);
        } else {
          const spec = msg.modeId ? (getModeById(msg.modeId) ?? null) : null;
          rxDecoder.setFreeRunMode(spec);
          postMsg({ type: 'rxStatus', status: rxDecoder.getStatus() });
        }
        break;
      }

      case 'rxPush': {
        const spectrum = ensureSpectrum();
        const spec = spectrum.pushSamples(msg.samples);
        postMsg({ type: 'spectrum', frame: spec }, [spec.bins.buffer]);

        switch (activeRxProtocol) {
          case 'avoxa':
            break; // decoded by avoxaWorker; only the spectrum is computed here
          case 'sstv':
            if (!rxDecoder) {
              initRxPipeline(currentSampleRate, currentAutoVis);
            }
            rxDecoder!.processSamples(msg.samples);
            flushDirtyScanPatch();
            postMsg({ type: 'rxStatus', status: rxDecoder!.getStatus() });
            break;
          case 'wefax':
            if (!wefaxDecoder) {
              initWefaxPipeline(currentSampleRate);
            }
            wefaxDecoder!.processSamples(msg.samples);
            flushWefaxScanPatches();
            postMsg({ type: 'wefaxStatus', status: wefaxDecoder!.getStatus() });
            break;
          default:
            unhandledProtocol(activeRxProtocol);
        }
        break;
      }

      case 'rxSetAutoVis': {
        currentAutoVis = msg.enabled;
        rxDecoder?.setAutoVis(msg.enabled);
        break;
      }

      case 'rxForceStart': {
        const mode = getModeById(msg.modeId);
        if (!mode) {
          postMsg({ type: 'error', message: `Unknown SSTV mode: ${msg.modeId}` });
          return;
        }
        if (!rxDecoder) initRxPipeline(currentSampleRate, currentAutoVis);
        dirtyStartRow = -1;
        dirtyEndRow = -1;
        rxDecoder!.forceStart(mode);
        postMsg({ type: 'rxStatus', status: rxDecoder!.getStatus() });
        break;
      }

      case 'rxStopAndCapture': {
        if (rxDecoder) {
          rxDecoder.stopAndCapture();
          postMsg({ type: 'rxStatus', status: rxDecoder.getStatus() });
        }
        break;
      }

      case 'rxCancelDecode': {
        dirtyStartRow = -1;
        dirtyEndRow = -1;
        if (rxDecoder) {
          rxDecoder.cancelCurrentFrame();
          postMsg({ type: 'rxStatus', status: rxDecoder.getStatus() });
        }
        break;
      }

      case 'rxFlush': {
        switch (activeRxProtocol) {
          case 'avoxa':
            break;
          case 'sstv':
            if (rxDecoder) {
              rxDecoder.flush();
              flushDirtyScanPatch();
              postMsg({ type: 'rxStatus', status: rxDecoder.getStatus() });
            }
            break;
          case 'wefax':
            if (wefaxDecoder) {
              wefaxDecoder.flush();
              flushWefaxScanPatches();
              postMsg({ type: 'wefaxStatus', status: wefaxDecoder.getStatus() });
            }
            break;
          default:
            unhandledProtocol(activeRxProtocol);
        }
        break;
      }

      case 'rxReset': {
        dirtyStartRow = -1;
        dirtyEndRow = -1;
        rxSpectrum?.reset();
        rxDecoder?.reset();
        if (rxDecoder) {
          postMsg({ type: 'rxStatus', status: rxDecoder.getStatus() });
        }
        break;
      }

      case 'decodeOffline': {
        const manualMode = msg.manualModeId ? getModeById(msg.manualModeId) : undefined;
        let completed: DecodedFrame | null = null;
        const offlineDec = new SstvDecoder({
          sampleRate: msg.sampleRate,
          autoVis: !manualMode,
          callbacks: {
            onFrameComplete: (f) => {
              completed = f;
            },
          },
        });
        if (manualMode) offlineDec.forceStart(manualMode);

        const chunkSize = 8192;
        const total = msg.samples.length;
        let lastReport = 0;

        for (let i = 0; i < total; i += chunkSize) {
          const end = Math.min(total, i + chunkSize);
          offlineDec.processSamples(msg.samples.subarray(i, end));
          if (completed) break;
          const progress = end / Math.max(1, total);
          if (progress - lastReport >= 0.04) {
            lastReport = progress;
            postMsg({
              type: 'offlineProgress',
              requestId: msg.requestId,
              progress,
              status: offlineDec.getStatus(),
            });
          }
        }

        if (!completed) {
          completed = offlineDec.flush() ?? decodeSstvOffline(msg.samples, msg.sampleRate, { manualMode });
        }

        if (completed) {
          const { summary, transfer } = cacheAndSummarizeFrame(completed);
          postMsg(
            { type: 'decodeOfflineResult', requestId: msg.requestId, frame: summary },
            transfer,
          );
        } else {
          postMsg({ type: 'decodeOfflineResult', requestId: msg.requestId, frame: null });
        }
        break;
      }

      case 'redrawFrame': {
        const cached = frameCache.get(msg.frameId);
        if (!cached) {
          postMsg({
            type: 'error',
            requestId: msg.requestId,
            message: `Frame not found in cache: ${msg.frameId}`,
          });
          return;
        }
        const redrawn = redrawDecodedFrame(cached, msg.adjustments);
        postMsg(
          {
            type: 'redrawResult',
            requestId: msg.requestId,
            frameId: msg.frameId,
            image: redrawn,
            adjustments: msg.adjustments,
          },
          [redrawn.data.buffer],
        );
        break;
      }

      case 'autoSlant': {
        const cached = frameCache.get(msg.frameId);
        if (!cached) {
          postMsg({
            type: 'error',
            requestId: msg.requestId,
            message: `Frame not found in cache: ${msg.frameId}`,
          });
          return;
        }
        const est = msg.adjustments.straighten
          ? estimateStraightSlant(cached)
          : estimateAutoSlant(cached);
        const redrawn = redrawDecodedFrame(cached, {
          ...msg.adjustments,
          slantPpm: est.slantPpm,
          phaseMs: est.phaseMs,
        });
        postMsg(
          {
            type: 'autoSlantResult',
            requestId: msg.requestId,
            frameId: msg.frameId,
            slantPpm: est.slantPpm,
            phaseMs: est.phaseMs,
            image: redrawn,
          },
          [redrawn.data.buffer],
        );
        break;
      }

      case 'evictFrame': {
        frameCache.delete(msg.frameId);
        break;
      }

      // ---- WEFAX Handlers ----
      case 'encodeWefax': {
        const targetWidth = getWefaxWidth(msg.ioc);
        const targetHeight = Math.max(1, msg.outputLines);
        const method = msg.resampleMethod ?? DEFAULT_RESAMPLE_METHOD;
        const resized =
          msg.image.width === targetWidth && msg.image.height === targetHeight
            ? msg.image
            : resampleImage(msg.image, targetWidth, targetHeight, method);
        const prepared =
          msg.sharpenStrength > 0 ? sharpenImage(resized, msg.sharpenStrength) : resized;
        const encoded = encodeWefax(prepared, {
          sampleRate: msg.sampleRate,
          ioc: msg.ioc,
          lpm: msg.lpm,
          color: msg.color,
          timingPreset: msg.timingPreset,
          highContrast: msg.highContrast,
          invertImage: msg.invertImage,
          resampleMethod: method,
        });
        const samples =
          encoded.samples.byteOffset === 0 &&
          encoded.samples.byteLength === encoded.samples.buffer.byteLength
            ? encoded.samples
            : new Float32Array(encoded.samples);
        const wavBytes = msg.createWav ? encodeWav(samples, msg.sampleRate) : undefined;
        const transfer: Transferable[] = [samples.buffer];
        if (wavBytes) transfer.push(wavBytes.buffer);

        postMsg(
          {
            type: 'encodeWefaxResult',
            requestId: msg.requestId,
            samples,
            wavBytes,
            sampleRate: encoded.sampleRate,
            durationMs: encoded.durationMs,
            ioc: encoded.ioc,
            lpm: encoded.lpm,
            color: encoded.color,
            width: encoded.width,
            height: encoded.height,
          },
          transfer,
        );
        break;
      }

      case 'rxSetProtocol': {
        const { protocol } = msg;
        activeRxProtocol = msg.protocol;
        if (msg.sampleRate) currentSampleRate = msg.sampleRate;
        if (msg.wefaxIoc) currentWefaxIoc = msg.wefaxIoc;
        if (msg.wefaxLpm) currentWefaxLpm = msg.wefaxLpm;
        if (msg.wefaxColor !== undefined) currentWefaxColor = msg.wefaxColor;
        if (msg.wefaxAutoApt !== undefined) currentWefaxAutoApt = msg.wefaxAutoApt;
        ensureSpectrum();
        switch (protocol) {
          case 'avoxa':
            break;
          case 'sstv':
            if (rxDecoder) {
              postMsg({ type: 'rxStatus', status: rxDecoder.getStatus() });
            }
            break;
          case 'wefax':
            if (!wefaxDecoder || wefaxDecoder.sampleRate !== currentSampleRate) {
              initWefaxPipeline(
                currentSampleRate,
                currentWefaxIoc,
                currentWefaxLpm,
                currentWefaxAutoApt,
                currentWefaxColor,
              );
            } else {
              wefaxDecoder.setConfig({
                ioc: currentWefaxIoc,
                lpm: currentWefaxLpm,
                color: currentWefaxColor,
                autoApt: currentWefaxAutoApt,
              });
              postMsg({ type: 'wefaxStatus', status: wefaxDecoder.getStatus() });
            }
            break;
          default:
            unhandledProtocol(protocol);
        }
        break;
      }

      case 'wefaxConfigure': {
        if (msg.ioc !== undefined) currentWefaxIoc = msg.ioc;
        if (msg.lpm !== undefined) currentWefaxLpm = msg.lpm;
        if (msg.color !== undefined) currentWefaxColor = msg.color;
        if (msg.autoApt !== undefined) currentWefaxAutoApt = msg.autoApt;
        if (!wefaxDecoder) {
          initWefaxPipeline(
            currentSampleRate,
            currentWefaxIoc,
            currentWefaxLpm,
            currentWefaxAutoApt,
            currentWefaxColor,
          );
        } else {
          wefaxDecoder.setConfig({
            ioc: msg.ioc,
            lpm: msg.lpm,
            color: msg.color,
            autoApt: msg.autoApt,
          });
          postMsg({ type: 'wefaxStatus', status: wefaxDecoder.getStatus() });
        }
        break;
      }

      case 'wefaxForceStart': {
        currentWefaxIoc = msg.ioc;
        currentWefaxLpm = msg.lpm;
        currentWefaxColor = msg.color;
        if (!wefaxDecoder) {
          initWefaxPipeline(
            currentSampleRate,
            msg.ioc,
            msg.lpm,
            currentWefaxAutoApt,
            msg.color,
          );
        }
        wefaxPendingRows = [];
        wefaxDecoder!.forceStart({ ioc: msg.ioc, lpm: msg.lpm, color: msg.color });
        postMsg({ type: 'wefaxStatus', status: wefaxDecoder!.getStatus() });
        break;
      }

      case 'wefaxStopAndCapture': {
        if (wefaxDecoder) {
          wefaxDecoder.stopAndCapture();
          postMsg({ type: 'wefaxStatus', status: wefaxDecoder.getStatus() });
        }
        break;
      }

      case 'wefaxCancelDecode': {
        wefaxPendingRows = [];
        if (wefaxDecoder) {
          wefaxDecoder.cancelCurrentFrame();
          postMsg({ type: 'wefaxStatus', status: wefaxDecoder.getStatus() });
        }
        break;
      }

      case 'wefaxAdjustLivePhase': {
        if (wefaxDecoder) {
          const rerendered = wefaxDecoder.adjustLivePhaseMs(msg.deltaMs);
          if (rerendered) {
            if (rerendered.color && rerendered.rgb) {
              postMsg(
                {
                  type: 'wefaxScanPatch',
                  patch: {
                    width: rerendered.width,
                    startRow: 0,
                    rowCount: rerendered.height,
                    color: true,
                    rgb: rerendered.rgb,
                    isFullRedraw: true,
                  },
                },
                [rerendered.rgb.buffer],
              );
            } else {
              postMsg(
                {
                  type: 'wefaxScanPatch',
                  patch: {
                    width: rerendered.width,
                    startRow: 0,
                    rowCount: rerendered.height,
                    color: false,
                    grayscale: rerendered.grayscale,
                    isFullRedraw: true,
                  },
                },
                [rerendered.grayscale.buffer],
              );
            }
          }
          postMsg({ type: 'wefaxStatus', status: wefaxDecoder.getStatus() });
        }
        break;
      }

      case 'wefaxReset': {
        wefaxPendingRows = [];
        rxSpectrum?.reset();
        wefaxDecoder?.reset();
        if (wefaxDecoder) {
          postMsg({ type: 'wefaxStatus', status: wefaxDecoder.getStatus() });
        }
        break;
      }

      case 'decodeWefaxOffline': {
        let completed: WefaxDecodedFrame | null = null;
        const offlineWefax = new WefaxDecoder({
          sampleRate: msg.sampleRate,
          ioc: msg.ioc,
          lpm: msg.lpm,
          color: msg.color,
          autoApt: msg.forceManual ? false : msg.autoApt,
          callbacks: {
            onFrameComplete: (f) => {
              completed = f;
            },
          },
        });
        if (msg.forceManual) {
          offlineWefax.forceStart({ ioc: msg.ioc, lpm: msg.lpm, color: msg.color });
        }

        const chunkSize = 8192;
        const total = msg.samples.length;
        let lastReport = 0;

        for (let i = 0; i < total; i += chunkSize) {
          const end = Math.min(total, i + chunkSize);
          offlineWefax.processSamples(msg.samples.subarray(i, end));
          if (completed) break;
          const progress = end / Math.max(1, total);
          if (progress - lastReport >= 0.04) {
            lastReport = progress;
            postMsg({
              type: 'wefaxOfflineProgress',
              requestId: msg.requestId,
              progress,
              status: offlineWefax.getStatus(),
            });
          }
        }

        if (!completed) {
          completed =
            offlineWefax.flush() ??
            decodeWefaxOffline(msg.samples, msg.sampleRate, {
              ioc: msg.ioc,
              lpm: msg.lpm,
              color: msg.color,
              autoApt: msg.autoApt,
              forceManual: msg.forceManual,
            });
        }

        if (completed && completed.height > 0) {
          const { summary, transfer } = cacheAndSummarizeWefaxFrame(completed);
          postMsg(
            { type: 'decodeWefaxOfflineResult', requestId: msg.requestId, frame: summary },
            transfer,
          );
        } else {
          postMsg({ type: 'decodeWefaxOfflineResult', requestId: msg.requestId, frame: null });
        }
        break;
      }

      case 'redrawWefaxFrame': {
        const cached = wefaxFrameCache.get(msg.frameId);
        if (!cached) {
          postMsg({
            type: 'error',
            requestId: msg.requestId,
            message: `WEFAX frame not found in cache: ${msg.frameId}`,
          });
          return;
        }
        const redrawn = redrawWefaxFrame(cached, msg.adjustments);
        postMsg(
          {
            type: 'redrawWefaxResult',
            requestId: msg.requestId,
            frameId: msg.frameId,
            image: redrawn,
            adjustments: msg.adjustments,
          },
          [redrawn.data.buffer],
        );
        break;
      }

      case 'autoSlantWefax': {
        const cached = wefaxFrameCache.get(msg.frameId);
        if (!cached) {
          postMsg({
            type: 'error',
            requestId: msg.requestId,
            message: `WEFAX frame not found in cache: ${msg.frameId}`,
          });
          return;
        }
        const est = estimateWefaxAutoSlant(cached);
        const redrawn = redrawWefaxFrame(cached, {
          ...msg.adjustments,
          slantPpm: est.slantPpm,
        });
        postMsg(
          {
            type: 'autoSlantWefaxResult',
            requestId: msg.requestId,
            frameId: msg.frameId,
            slantPpm: est.slantPpm,
            applied: est.applied,
            inlierPairs: est.inlierPairs,
            image: redrawn,
          },
          [redrawn.data.buffer],
        );
        break;
      }

      case 'evictWefaxFrame': {
        wefaxFrameCache.delete(msg.frameId);
        break;
      }
    }
  } catch (err) {
    postFailure('requestId' in msg ? msg.requestId : undefined, err);
  }
};
