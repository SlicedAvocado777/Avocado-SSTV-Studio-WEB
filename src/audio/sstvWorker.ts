/**
 * Dedicated DSP Web Worker offloading all SSTV encoding, real-time RX decoding,
 * fast offline audio file decoding, spectrum FFT, and lossless Slant/Phase redraw
 * from the browser main thread.
 */

import {
  DEFAULT_RESAMPLE_METHOD,
  SstvDecoder,
  decodeSstvOffline,
  encodeSstv,
  encodeWav,
  estimateAutoSlant,
  getDefaultPhaseOffsetMs,
  getModeById,
  redrawDecodedFrame,
  resampleImage,
  sharpenImage,
} from '../dsp';
import type {
  DecodedFrame,
  DecoderStatus,
  ImageBuffer,
  RedrawAdjustments,
  ResampleMethod,
  SstvModeSpec,
} from '../dsp';
import { SstvSpectrumAnalyzer } from './spectrum';
import type { SpectrumFrame } from './spectrum';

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
      readonly isSoftwareLoopback?: boolean;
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
      readonly verticalShiftRows?: number;
    }
  | {
      readonly type: 'evictFrame';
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
  readonly isSoftwareLoopback: boolean;
  readonly isManualCapture?: boolean;
}

export type WorkerResponse =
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
      readonly type: 'error';
      readonly requestId?: number;
      readonly message: string;
    };

// Retain decoded frames (with rawFrequencies) in Worker memory for < 10ms zero-copy Slant/Phase redraw
const MAX_CACHED_FRAMES = 16;
const frameCache = new Map<string, DecodedFrame>();
let frameSeq = 0;

let rxDecoder: SstvDecoder | null = null;
let rxSpectrum: SstvSpectrumAnalyzer | null = null;
let currentSampleRate = 48000;
let currentAutoVis = true;
let currentFreeRunModeId: string | null = null;
let activeLoopbackFlag = false;
let activeManualCaptureFlag = false;
let dirtyStartRow = -1;
let dirtyEndRow = -1;

const workerScope = self as unknown as DedicatedWorkerGlobalScope;

function postMsg(msg: WorkerResponse, transfer: Transferable[] = []): void {
  workerScope.postMessage(msg, transfer);
}

function cacheAndSummarizeFrame(
  frame: DecodedFrame,
  isSoftwareLoopback: boolean,
  isManualCapture = false,
): { summary: SerializedFrameSummary; transfer: Transferable[] } {
  const frameId = `frame-${Date.now()}-${++frameSeq}`;
  frameCache.set(frameId, frame);
  if (frameCache.size > MAX_CACHED_FRAMES) {
    const oldestKey = frameCache.keys().next().value;
    if (oldestKey !== undefined) frameCache.delete(oldestKey);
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
    isSoftwareLoopback,
    isManualCapture,
  };
  return { summary, transfer: [rgbaCopy.buffer] };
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
  rxSpectrum = new SstvSpectrumAnalyzer(sampleRate, {
    fftSize: 2048,
    minFreqHz: 800,
    maxFreqHz: 2600,
  });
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
        const { summary, transfer } = cacheAndSummarizeFrame(
          frame,
          activeLoopbackFlag,
          activeManualCaptureFlag,
        );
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

workerScope.onmessage = (event: MessageEvent<WorkerRequest>) => {
  const msg = event.data;
  try {
    switch (msg.type) {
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
        if (!rxDecoder || !rxSpectrum) {
          initRxPipeline(currentSampleRate, currentAutoVis);
        }
        activeLoopbackFlag = Boolean(msg.isSoftwareLoopback);
        const spec = rxSpectrum!.pushSamples(msg.samples);
        postMsg({ type: 'spectrum', frame: spec }, [spec.bins.buffer]);

        rxDecoder!.processSamples(msg.samples);
        flushDirtyScanPatch();
        postMsg({ type: 'rxStatus', status: rxDecoder!.getStatus() });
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
          activeManualCaptureFlag = true;
          try {
            rxDecoder.stopAndCapture();
          } finally {
            activeManualCaptureFlag = false;
          }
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
        if (rxDecoder) {
          rxDecoder.flush();
          flushDirtyScanPatch();
          postMsg({ type: 'rxStatus', status: rxDecoder.getStatus() });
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
          const { summary, transfer } = cacheAndSummarizeFrame(completed, false);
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
        const est = estimateAutoSlant(cached);
        const redrawn = redrawDecodedFrame(cached, {
          slantPpm: est.slantPpm,
          phaseMs: est.phaseMs,
          verticalShiftRows: msg.verticalShiftRows ?? 0,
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
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    postMsg({
      type: 'error',
      requestId: 'requestId' in msg ? msg.requestId : undefined,
      message,
    });
  }
};
