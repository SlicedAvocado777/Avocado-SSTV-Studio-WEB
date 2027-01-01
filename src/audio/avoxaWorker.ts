/**
 * Dedicated worker for AVOXA encoding and live / offline decoding. Its receiver re-decodes the whole
 * transmission on every live update, so it must not share a thread with the spectrum and waterfall.
 */

import {
  AvoxaLiveDecoder,
  decodeAvoxaRecording,
  encodeAvoxa,
  encodeWav,
  reconstructAvoxaImage,
} from '../dsp';
import type {
  AvoxaAspectCode,
  AvoxaDecodedFrame,
  AvoxaDecoderStatus,
  AvoxaModeId,
  AvoxaRedrawAdjustments,
  BaseLayerState,
  ImageBuffer,
  ResampleMethod,
} from '../dsp';
import { AvoxaFrameCache } from './avoxaFrameCache';
import { packAvoxaFrame, unpackAvoxaFrame } from './rawFile';
import type { RawAvoxaInfo, RawPictureSettings } from './rawFile';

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
}

export interface SerializedAvoxaFrameSummary {
  readonly frameId: string;
  readonly modeId: AvoxaModeId;
  readonly image: ImageBuffer;
  readonly receivedFrames: number;
  readonly totalFrames: number;
  readonly estimatedSnrDb: number;
  readonly frequencyOffsetHz: number;
  readonly clockDriftPpm: number;
  readonly lateJoin: boolean;
}

export type AvoxaWorkerRequest =
  | { readonly type: 'encode'; readonly requestId: number; readonly job: AvoxaEncodeJob }
  | {
      readonly type: 'decodeOffline';
      readonly requestId: number;
      readonly samples: Float32Array;
      readonly sampleRate: number;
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
  | {
      readonly type: 'exportRaw';
      readonly requestId: number;
      readonly frameId: string;
      readonly info: RawAvoxaInfo;
      readonly settings: RawPictureSettings;
    }
  | { readonly type: 'importRaw'; readonly requestId: number; readonly bytes: Uint8Array }
  /** Starts listening from scratch at the given rate. */
  | { readonly type: 'rxInit'; readonly sampleRate: number }
  | { readonly type: 'rxPush'; readonly samples: Float32Array }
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
  /** The received data of these pictures had to make room: they can no longer be redrawn. */
  | { readonly type: 'framesDropped'; readonly frameIds: readonly string[] }
  | { readonly type: 'frameComplete'; readonly frame: SerializedAvoxaFrameSummary };

export interface AvoxaRawImportResult {
  readonly protocol: 'avoxa';
  readonly frame: SerializedAvoxaFrameSummary;
  readonly settings: RawPictureSettings;
}

export interface AvoxaOfflineResult {
  readonly frames: SerializedAvoxaFrameSummary[];
  /** The audio holds a transmission in a format this version does not know. */
  readonly unsupported: boolean;
}

/** Phones have little memory to spare: this holds 3 pictures of the largest mode or 6 up to 640x480. */
const frameCache = new AvoxaFrameCache(6, 72e6);
let frameSeq = 0;

let decoder: AvoxaLiveDecoder | null = null;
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

function cachedState(frameId: string): BaseLayerState {
  const state = frameCache.get(frameId);
  if (!state) throw new Error(`Frame not cached: ${frameId}`);
  return state;
}

function cacheState(state: BaseLayerState): string {
  const frameId = `avoxa-${Date.now()}-${++frameSeq}`;
  const frameIds = frameCache.add(frameId, state);
  if (frameIds.length > 0) post({ type: 'framesDropped', frameIds });
  return frameId;
}

async function importRaw(bytes: Uint8Array): Promise<AvoxaRawImportResult> {
  const { state, mode, info, settings } = await unpackAvoxaFrame(bytes);
  const { width: _width, height: _height, ...reception } = info;
  const image = reconstructAvoxaImage(state, settings);
  const frame = { ...reception, modeId: mode.id, image, frameId: cacheState(state) };
  return { protocol: 'avoxa', frame, settings };
}

function postFailure(requestId: number | undefined, err: unknown): void {
  post({ type: 'error', requestId, message: err instanceof Error ? err.message : String(err) });
}

function summarize(frame: AvoxaDecodedFrame): SerializedAvoxaFrameSummary {
  const frameId = cacheState(frame.retainedState);
  return {
    frameId,
    modeId: frame.mode.id,
    image: frame.image,
    receivedFrames: frame.receivedFrames,
    totalFrames: frame.totalFrames,
    estimatedSnrDb: frame.estimatedSnrDb,
    frequencyOffsetHz: frame.frequencyOffsetHz,
    clockDriftPpm: frame.clockDriftPpm,
    lateJoin: frame.lateJoin,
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
        post({ type: 'picture', picture: { image: frame.image } }, [frame.image.data.buffer]),
      onFrameComplete: (frame) => {
        const summary = summarize(frame);
        const { frameId, image } = summary;
        post({ type: 'picture', picture: { frameId, image } });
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
      let unsupported = false;
      const decoded = decodeAvoxaRecording(
        msg.samples,
        msg.sampleRate,
        (progress) => post({ type: 'progress', requestId: msg.requestId, progress }),
        () => {
          unsupported = true;
        },
      );
      const frames = decoded.map(summarize);
      const value: AvoxaOfflineResult = { frames, unsupported };
      post(
        { type: 'result', requestId: msg.requestId, value },
        frames.map((frame) => frame.image.data.buffer),
      );
      break;
    }
    case 'getBase':
      post({ type: 'result', requestId: msg.requestId, value: cachedState(msg.frameId) });
      break;
    case 'redraw': {
      const value = reconstructAvoxaImage(cachedState(msg.frameId), msg.adjustments);
      post({ type: 'result', requestId: msg.requestId, value }, [value.data.buffer]);
      break;
    }
    case 'exportRaw': {
      const { requestId } = msg;
      packAvoxaFrame(cachedState(msg.frameId), msg.info, msg.settings).then(
        (value) => post({ type: 'result', requestId, value }, [value.buffer]),
        (err: unknown) => postFailure(requestId, err),
      );
      break;
    }
    case 'importRaw': {
      const { requestId } = msg;
      importRaw(msg.bytes).then(
        (value) => post({ type: 'result', requestId, value }, [value.frame.image.data.buffer]),
        (err: unknown) => postFailure(requestId, err),
      );
      break;
    }
    case 'evict':
      frameCache.delete(msg.frameId);
      break;
    case 'rxInit':
      initReceiver(msg.sampleRate);
      break;
    case 'rxPush':
      decoder?.processSamples(msg.samples);
      postStatus();
      break;
    case 'rxFlush':
      decoder?.flush();
      postStatus();
      break;
    case 'rxStopAndCapture':
      decoder?.stopAndCapture();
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
    postFailure('requestId' in msg ? msg.requestId : undefined, err);
  }
};
