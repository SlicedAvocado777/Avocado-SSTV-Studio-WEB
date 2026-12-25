/**
 * Dedicated worker for AVOXA encoding and live / offline decoding. Its receiver re-decodes the whole
 * transmission on every live update, so it must not share a thread with the spectrum and waterfall.
 */

import {
  AvoxaLiveDecoder,
  decodeAvoxaRecording,
  encodeAvoxa,
  encodeWav,
  getAvoxaCoverage,
  reconstructAvoxaImage,
} from '../dsp';
import type {
  AvoxaAspectCode,
  AvoxaCoverage,
  AvoxaDecodedFrame,
  AvoxaDecoderStatus,
  AvoxaModeId,
  AvoxaRedrawAdjustments,
  AvoxaWaveletRetainedState,
  BaseLayerState,
  ImageBuffer,
  ResampleMethod,
} from '../dsp';

export interface AvoxaEncodeJob {
  readonly image: ImageBuffer;
  readonly modeId: AvoxaModeId;
  readonly aspectCode: AvoxaAspectCode;
  readonly includeVox: boolean;
  readonly sharpenStrength: number;
  readonly resampleMethod?: ResampleMethod;
  readonly sampleRate: number;
  readonly createWav: boolean;
}

export interface AvoxaEncodeJobResult {
  readonly samples: Float32Array;
  readonly wavBytes?: Uint8Array;
  readonly sampleRate: number;
  readonly durationMs: number;
}

/** One live picture: replaces the previous one, sharper. */
export interface AvoxaLivePicture {
  /** Set on the last picture of a transmission. */
  readonly frameId?: string;
  readonly image: ImageBuffer;
  readonly coverage: AvoxaCoverage;
}

export interface SerializedAvoxaFrameSummary {
  readonly frameId: string;
  readonly modeId: AvoxaModeId;
  readonly image: ImageBuffer;
  readonly receivedFrames: number;
  readonly totalFrames: number;
  readonly validL1Tiles: number;
  readonly totalL1Tiles: number;
  readonly estimatedSnrDb: number;
  readonly frequencyOffsetHz: number;
  readonly clockDriftPpm: number;
  readonly lateJoin: boolean;
  readonly isSoftwareLoopback: boolean;
  readonly isManualCapture: boolean;
}

export type AvoxaWorkerRequest =
  | { readonly type: 'encode'; readonly requestId: number; readonly job: AvoxaEncodeJob }
  | {
      readonly type: 'decodeOffline';
      readonly requestId: number;
      readonly samples: Float32Array;
      readonly sampleRate: number;
      readonly isSoftwareLoopback: boolean;
    }
  | {
      readonly type: 'redraw';
      readonly requestId: number;
      readonly frameId: string;
      readonly adjustments: AvoxaRedrawAdjustments;
    }
  /** Copies the received data of a frame for its restoration in another worker. */
  | { readonly type: 'getBase'; readonly requestId: number; readonly frameId: string }
  | { readonly type: 'evict'; readonly frameId: string }
  /** Starts listening from scratch at the given rate. */
  | { readonly type: 'rxInit'; readonly sampleRate: number }
  | {
      readonly type: 'rxPush';
      readonly samples: Float32Array;
      readonly isSoftwareLoopback: boolean;
    }
  | { readonly type: 'rxFlush' }
  | { readonly type: 'rxStopAndCapture' }
  | { readonly type: 'rxCancelDecode' };

export type AvoxaWorkerResponse =
  | { readonly type: 'result'; readonly requestId: number; readonly value: unknown }
  | { readonly type: 'progress'; readonly requestId: number; readonly progress: number }
  | { readonly type: 'error'; readonly requestId?: number; readonly message: string }
  | { readonly type: 'status'; readonly status: AvoxaDecoderStatus }
  | { readonly type: 'lock'; readonly status: AvoxaDecoderStatus }
  | { readonly type: 'picture'; readonly picture: AvoxaLivePicture }
  | { readonly type: 'unsupported' }
  | { readonly type: 'frameComplete'; readonly frame: SerializedAvoxaFrameSummary };

export interface AvoxaOfflineResult {
  readonly frames: SerializedAvoxaFrameSummary[];
  /** The audio holds a transmission in a format this version does not know. */
  readonly newerFormat: boolean;
}

/** Frames kept for lossless redraw; the largest mode needs about 10 MB each. */
const MAX_CACHED_FRAMES = 6;
const frameCache = new Map<string, AvoxaWaveletRetainedState>();
let frameSeq = 0;

let decoder: AvoxaLiveDecoder | null = null;
let isLoopback = false;
let isManualCapture = false;
let postedStatus: AvoxaDecoderStatus | null = null;

const workerScope = self as unknown as DedicatedWorkerGlobalScope;

function post(msg: AvoxaWorkerResponse, transfer: Transferable[] = []): void {
  workerScope.postMessage(msg, transfer);
}

function postStatus(): void {
  const status = decoder?.getStatus();
  if (!status || status === postedStatus) return;
  // The clock ticks with every audio chunk; the display only needs whole frames
  if (postedStatus && status.stage === postedStatus.stage && status.currentFrame === postedStatus.currentFrame) return;
  postedStatus = status;
  post({ type: 'status', status });
}

function cachedState(frameId: string): AvoxaWaveletRetainedState {
  const state = frameCache.get(frameId);
  if (!state) throw new Error(`Frame not cached: ${frameId}`);
  return state;
}

function summarize(
  frame: AvoxaDecodedFrame,
  isSoftwareLoopback: boolean,
  manual = false,
): SerializedAvoxaFrameSummary {
  const frameId = `avoxa-${Date.now()}-${++frameSeq}`;
  frameCache.set(frameId, frame.retainedState);
  if (frameCache.size > MAX_CACHED_FRAMES) {
    frameCache.delete(frameCache.keys().next().value!);
  }
  return {
    frameId,
    modeId: frame.mode.id,
    image: frame.image,
    receivedFrames: frame.receivedFrames,
    totalFrames: frame.totalFrames,
    validL1Tiles: frame.validL1Tiles,
    totalL1Tiles: frame.totalL1Tiles,
    estimatedSnrDb: frame.estimatedSnrDb,
    frequencyOffsetHz: frame.frequencyOffsetHz,
    clockDriftPpm: frame.clockDriftPpm,
    lateJoin: frame.lateJoin,
    isSoftwareLoopback,
    isManualCapture: manual,
  };
}

function initReceiver(sampleRate: number): void {
  postedStatus = null;
  decoder = new AvoxaLiveDecoder({
    sampleRate,
    callbacks: {
      onLock: (status) => post({ type: 'lock', status }),
      onUnsupported: () => post({ type: 'unsupported' }),
      onUpdate: (frame) =>
        post(
          { type: 'picture', picture: { image: frame.image, coverage: getAvoxaCoverage(frame) } },
          [frame.image.data.buffer],
        ),
      onFrameComplete: (frame) => {
        const summary = summarize(frame, isLoopback, isManualCapture);
        const { frameId, image } = summary;
        post({ type: 'picture', picture: { frameId, image, coverage: getAvoxaCoverage(frame) } });
        post({ type: 'frameComplete', frame: summary }, [image.data.buffer]);
      },
    },
  });
  postStatus();
}

function handle(msg: AvoxaWorkerRequest): void {
  switch (msg.type) {
    case 'encode': {
      const { job } = msg;
      const encoded = encodeAvoxa(job.image, {
        sampleRate: job.sampleRate,
        mode: job.modeId,
        aspectCode: job.aspectCode,
        includeVox: job.includeVox,
        sharpenStrength: job.sharpenStrength,
        resampleMethod: job.resampleMethod,
      });
      const { samples, sampleRate, durationMs } = encoded;
      const wavBytes = job.createWav ? encodeWav(samples, sampleRate) : undefined;
      const value: AvoxaEncodeJobResult = { samples, wavBytes, sampleRate, durationMs };
      post(
        { type: 'result', requestId: msg.requestId, value },
        wavBytes ? [samples.buffer, wavBytes.buffer] : [samples.buffer],
      );
      break;
    }
    case 'decodeOffline': {
      let newerFormat = false;
      const decoded = decodeAvoxaRecording(
        msg.samples,
        msg.sampleRate,
        (progress) => post({ type: 'progress', requestId: msg.requestId, progress }),
        () => {
          newerFormat = true;
        },
      );
      const frames = decoded.map((frame) => summarize(frame, msg.isSoftwareLoopback));
      const value: AvoxaOfflineResult = { frames, newerFormat };
      post(
        { type: 'result', requestId: msg.requestId, value },
        frames.map((frame) => frame.image.data.buffer),
      );
      break;
    }
    case 'getBase': {
      const value: BaseLayerState = cachedState(msg.frameId).base;
      post({ type: 'result', requestId: msg.requestId, value });
      break;
    }
    case 'redraw': {
      const value = reconstructAvoxaImage(cachedState(msg.frameId), msg.adjustments);
      post({ type: 'result', requestId: msg.requestId, value }, [value.data.buffer]);
      break;
    }
    case 'evict':
      frameCache.delete(msg.frameId);
      break;
    case 'rxInit':
      initReceiver(msg.sampleRate);
      break;
    case 'rxPush':
      isLoopback = msg.isSoftwareLoopback;
      decoder?.processSamples(msg.samples);
      postStatus();
      break;
    case 'rxFlush':
      decoder?.flush();
      postStatus();
      break;
    case 'rxStopAndCapture':
      isManualCapture = true;
      try {
        decoder?.stopAndCapture();
      } finally {
        isManualCapture = false;
      }
      postStatus();
      break;
    case 'rxCancelDecode':
      decoder?.cancelCurrentFrame();
      postStatus();
      break;
  }
}

workerScope.onmessage = (event: MessageEvent<AvoxaWorkerRequest>) => {
  const msg = event.data;
  try {
    handle(msg);
  } catch (err) {
    post({
      type: 'error',
      requestId: 'requestId' in msg ? msg.requestId : undefined,
      message: err instanceof Error ? err.message : String(err),
    });
  }
};
