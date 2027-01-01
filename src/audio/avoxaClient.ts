import type { AvoxaDecoderStatus, AvoxaRedrawAdjustments, BaseLayerState, ImageBuffer } from '../dsp';
import { AvoxaRestoreQueue } from './avoxaRestoreQueue';
import AvoxaRestoreWorkerCtor from './avoxaRestoreWorker?worker';
import type {
  AvoxaEncodeJob,
  AvoxaEncodeJobResult,
  AvoxaLivePicture,
  AvoxaOfflineResult,
  AvoxaRawImportResult,
  AvoxaWorkerRequest,
  AvoxaWorkerResponse,
  SerializedAvoxaFrameSummary,
} from './avoxaWorker';
import AvoxaWorkerCtor from './avoxaWorker?worker';
import type { RawAvoxaInfo, RawPictureSettings } from './rawFile';

/** A received picture; `restoring` announces a call of `onRestored`. */
export type AvoxaReceivedFrame = SerializedAvoxaFrameSummary & { readonly restoring: boolean };

export interface AvoxaWorkerHandlers {
  readonly onStatus: (status: AvoxaDecoderStatus) => void;
  readonly onLock: (status: AvoxaDecoderStatus) => void;
  readonly onPicture: (picture: AvoxaLivePicture) => void;
  readonly onUnsupported: () => void;
  readonly onFrameComplete: (frame: AvoxaReceivedFrame) => void;
  /** Finished share (`0..1`) of the restoration that is running. */
  readonly onRestoreProgress: (frameId: string, progress: number) => void;
  /** The restored version of a received picture; `null` if the restoration was cancelled or failed. */
  readonly onRestored: (frameId: string, image: ImageBuffer | null) => void;
  readonly onFramesDropped: (frameIds: readonly string[]) => void;
  readonly onError: (message: string) => void;
}

interface PendingRequest {
  readonly resolve: (value: never) => void;
  readonly reject: (err: Error) => void;
  readonly onProgress?: (progress: number) => void;
}

/** RPC + streaming client of the AVOXA worker, which starts on first use. */
export class AvoxaWorkerClient {
  private worker: Worker | null = null;
  private nextRequestId = 1;
  private readonly pending = new Map<number, PendingRequest>();
  private readonly restorations = new AvoxaRestoreQueue(() => new AvoxaRestoreWorkerCtor());
  /** Restore pictures right after their reception. */
  autoRestore = true;

  constructor(private readonly handlers: AvoxaWorkerHandlers) {}

  encode(job: AvoxaEncodeJob): Promise<AvoxaEncodeJobResult> {
    return this.request((requestId) => ({ type: 'encode', requestId, job }));
  }

  decodeOffline(
    samples: Float32Array,
    sampleRate: number,
    onProgress?: (progress: number) => void,
  ): Promise<{ readonly frames: AvoxaReceivedFrame[]; readonly unsupported: boolean }> {
    return this.request<AvoxaOfflineResult>(
      (requestId) => ({ type: 'decodeOffline', requestId, samples, sampleRate }),
      onProgress,
    ).then(({ frames, unsupported }) => ({
      frames: frames.map((frame) => this.startAutoRestore(frame)),
      unsupported,
    }));
  }

  redraw(frameId: string, adjustments: AvoxaRedrawAdjustments): Promise<ImageBuffer> {
    return this.request((requestId) => ({ type: 'redraw', requestId, frameId, adjustments }));
  }

  /** Slow redraw without ripples and grain; `null` if it was cancelled. */
  restore(frameId: string, adjustments: AvoxaRedrawAdjustments): Promise<ImageBuffer | null> {
    this.cancelRestore(frameId);
    return this.queueRestore(frameId, { adjustments, interactive: true });
  }

  /** Stops the restoration of a frame, and the interactive one of any other frame. */
  cancelRestore(frameId: string): void {
    this.restorations.cancel((job) => job.interactive || job.frameId === frameId);
  }

  /** The picture with its received data as the bytes of a RAW file. */
  exportRaw(frameId: string, info: RawAvoxaInfo, settings: RawPictureSettings): Promise<Uint8Array> {
    return this.request((requestId) => ({ type: 'exportRaw', requestId, frameId, info, settings }));
  }

  /** Restores the picture again if it was saved that way. */
  async importRaw(
    bytes: Uint8Array,
  ): Promise<AvoxaRawImportResult & { readonly frame: AvoxaReceivedFrame }> {
    const result = await this.request<AvoxaRawImportResult>((requestId) => ({
      type: 'importRaw',
      requestId,
      bytes,
    }));
    const { frame, settings } = result;
    return { ...result, frame: this.startAutoRestore(frame, settings.restore, settings) };
  }

  evict(frameId: string): void {
    this.restorations.cancel((job) => job.frameId === frameId);
    if (this.worker) this.post({ type: 'evict', frameId });
  }

  initRx(sampleRate: number): void {
    this.post({ type: 'rxInit', sampleRate });
  }

  pushRx(samples: Float32Array): void {
    this.post({ type: 'rxPush', samples }, [samples.buffer]);
  }

  flushRx(): void {
    this.post({ type: 'rxFlush' });
  }

  stopAndCapture(): void {
    this.post({ type: 'rxStopAndCapture' });
  }

  cancelDecode(): void {
    this.post({ type: 'rxCancelDecode' });
  }

  terminate(): void {
    this.restorations.terminate();
    this.worker?.terminate();
    this.worker = null;
    this.failPending('AVOXA worker terminated');
  }

  private getBase(frameId: string): Promise<BaseLayerState> {
    return this.request((requestId) => ({ type: 'getBase', requestId, frameId }));
  }

  private queueRestore(
    frameId: string,
    options?: { readonly adjustments: AvoxaRedrawAdjustments; readonly interactive: boolean },
  ): Promise<ImageBuffer | null> {
    const onProgress = (progress: number): void => this.handlers.onRestoreProgress(frameId, progress);
    return this.restorations.restore(frameId, () => this.getBase(frameId), { ...options, onProgress });
  }

  private startAutoRestore(
    frame: SerializedAvoxaFrameSummary,
    restoring = this.autoRestore,
    { denoiseStrength }: AvoxaRedrawAdjustments = {},
  ): AvoxaReceivedFrame {
    if (restoring) {
      const { frameId } = frame;
      this.queueRestore(frameId, { adjustments: { denoiseStrength }, interactive: false })
        .catch(() => null) // the picture as received stays valid
        .then((image) => this.handlers.onRestored(frameId, image));
    }
    return { ...frame, restoring };
  }

  private post(msg: AvoxaWorkerRequest, transfer: Transferable[] = []): void {
    if (!this.worker) {
      this.worker = new AvoxaWorkerCtor();
      this.worker.onmessage = (ev: MessageEvent<AvoxaWorkerResponse>) => this.handleMessage(ev.data);
      this.worker.onerror = (ev: ErrorEvent) => {
        const message = ev.message || 'AVOXA worker error';
        this.failPending(message);
        this.handlers.onError(message);
      };
    }
    this.worker.postMessage(msg, transfer);
  }

  private request<T>(
    build: (requestId: number) => AvoxaWorkerRequest,
    onProgress?: (progress: number) => void,
  ): Promise<T> {
    const requestId = this.nextRequestId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(requestId, { resolve, reject, onProgress });
      this.post(build(requestId));
    });
  }

  private failPending(message: string): void {
    for (const req of this.pending.values()) req.reject(new Error(message));
    this.pending.clear();
  }

  private handleMessage(msg: AvoxaWorkerResponse): void {
    switch (msg.type) {
      case 'result':
        this.pending.get(msg.requestId)?.resolve(msg.value as never);
        this.pending.delete(msg.requestId);
        break;
      case 'progress':
        this.pending.get(msg.requestId)?.onProgress?.(msg.progress);
        break;
      case 'error': {
        const req = msg.requestId === undefined ? undefined : this.pending.get(msg.requestId);
        if (req) {
          this.pending.delete(msg.requestId!);
          req.reject(new Error(msg.message));
        } else {
          this.handlers.onError(msg.message);
        }
        break;
      }
      case 'status':
        this.handlers.onStatus(msg.status);
        break;
      case 'lock':
        this.handlers.onLock(msg.status);
        break;
      case 'picture':
        this.handlers.onPicture(msg.picture);
        break;
      case 'framesDropped':
        this.handlers.onFramesDropped(msg.frameIds);
        break;
      case 'unsupported':
        this.handlers.onUnsupported();
        break;
      case 'frameComplete':
        this.handlers.onFrameComplete(this.startAutoRestore(msg.frame));
        break;
    }
  }
}
