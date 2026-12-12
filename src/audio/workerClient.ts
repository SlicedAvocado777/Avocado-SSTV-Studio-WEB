import type {
  DecoderStatus,
  ImageBuffer,
  RedrawAdjustments,
  ResampleMethod,
  SstvModeSpec,
} from '../dsp';
import type { SpectrumFrame } from './spectrum';
import type {
  ScanLinePatch,
  SerializedFrameSummary,
  WorkerRequest,
  WorkerResponse,
} from './sstvWorker';
import SstvWorkerCtor from './sstvWorker?worker';

export interface EncodeJobOptions {
  readonly image: ImageBuffer;
  readonly modeId: string;
  readonly sampleRate: number;
  readonly includeVis?: boolean;
  readonly includeVox?: boolean;
  readonly sharpenStrength?: number;
  readonly resampleMethod?: ResampleMethod;
  readonly createWav?: boolean;
}

export interface EncodeJobResult {
  readonly samples: Float32Array;
  readonly wavBytes?: Uint8Array;
  readonly sampleRate: number;
  readonly durationMs: number;
  readonly mode: SstvModeSpec;
}

export interface WorkerEventHandlers {
  onSpectrum?: (frame: SpectrumFrame) => void;
  onRxStatus?: (status: DecoderStatus) => void;
  onRxModeDetected?: (
    mode: SstvModeSpec,
    visDetected: boolean,
    visParityOk: boolean | null,
  ) => void;
  onRxScanPatch?: (patch: ScanLinePatch) => void;
  onRxFrameComplete?: (frame: SerializedFrameSummary) => void;
  onError?: (message: string) => void;
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  onProgress?: (progress: number, status: DecoderStatus) => void;
}

/**
 * Strongly-typed RPC + streaming client wrapping the DSP Web Worker.
 */
export class SstvWorkerClient {
  private readonly worker: Worker;
  private handlers: WorkerEventHandlers;
  private nextRequestId = 1;
  private readonly pending = new Map<number, PendingRequest>();

  constructor(handlers: WorkerEventHandlers = {}) {
    this.handlers = handlers;
    this.worker = new SstvWorkerCtor();
    this.worker.onmessage = (ev: MessageEvent<WorkerResponse>) => this.handleMessage(ev.data);
    this.worker.onerror = (ev: ErrorEvent) => {
      this.handlers.onError?.(ev.message || 'DSP Worker runtime error');
    };
  }

  setHandlers(handlers: WorkerEventHandlers): void {
    this.handlers = handlers;
  }

  terminate(): void {
    for (const req of this.pending.values()) {
      req.reject(new Error('DSP Worker terminated'));
    }
    this.pending.clear();
    this.worker.terminate();
  }

  private post(msg: WorkerRequest, transfer: Transferable[] = []): void {
    this.worker.postMessage(msg, transfer);
  }

  private handleMessage(msg: WorkerResponse): void {
    switch (msg.type) {
      case 'spectrum':
        this.handlers.onSpectrum?.(msg.frame);
        break;
      case 'rxStatus':
        this.handlers.onRxStatus?.(msg.status);
        break;
      case 'rxModeDetected':
        this.handlers.onRxModeDetected?.(msg.mode, msg.visDetected, msg.visParityOk);
        break;
      case 'rxScanPatch':
        this.handlers.onRxScanPatch?.(msg.patch);
        break;
      case 'rxFrameComplete':
        this.handlers.onRxFrameComplete?.(msg.frame);
        break;
      case 'offlineProgress': {
        const req = this.pending.get(msg.requestId);
        req?.onProgress?.(msg.progress, msg.status);
        break;
      }
      case 'encodeResult': {
        const req = this.pending.get(msg.requestId);
        if (req) {
          this.pending.delete(msg.requestId);
          req.resolve({
            samples: msg.samples,
            wavBytes: msg.wavBytes,
            sampleRate: msg.sampleRate,
            durationMs: msg.durationMs,
            mode: msg.mode,
          } satisfies EncodeJobResult);
        }
        break;
      }
      case 'decodeOfflineResult': {
        const req = this.pending.get(msg.requestId);
        if (req) {
          this.pending.delete(msg.requestId);
          req.resolve(msg.frame);
        }
        break;
      }
      case 'redrawResult': {
        const req = this.pending.get(msg.requestId);
        if (req) {
          this.pending.delete(msg.requestId);
          req.resolve(msg.image);
        }
        break;
      }
      case 'autoSlantResult': {
        const req = this.pending.get(msg.requestId);
        if (req) {
          this.pending.delete(msg.requestId);
          req.resolve({
            slantPpm: msg.slantPpm,
            phaseMs: msg.phaseMs,
            image: msg.image,
          });
        }
        break;
      }
      case 'error': {
        if (msg.requestId !== undefined) {
          const req = this.pending.get(msg.requestId);
          if (req) {
            this.pending.delete(msg.requestId);
            req.reject(new Error(msg.message));
            return;
          }
        }
        this.handlers.onError?.(msg.message);
        break;
      }
    }
  }

  encode(options: EncodeJobOptions): Promise<EncodeJobResult> {
    const requestId = this.nextRequestId++;
    const copy = new Uint8ClampedArray(options.image.data);
    return new Promise<EncodeJobResult>((resolve, reject) => {
      this.pending.set(requestId, {
        resolve: resolve as (v: unknown) => void,
        reject,
      });
      this.post(
        {
          type: 'encode',
          requestId,
          image: { width: options.image.width, height: options.image.height, data: copy },
          modeId: options.modeId,
          sampleRate: options.sampleRate,
          includeVis: options.includeVis ?? true,
          includeVox: options.includeVox ?? false,
          sharpenStrength: options.sharpenStrength ?? 0,
          resampleMethod: options.resampleMethod,
          createWav: options.createWav ?? false,
        },
        [copy.buffer],
      );
    });
  }

  initRx(sampleRate: number, autoVis: boolean, freeRunModeId?: string | null): void {
    this.post({ type: 'rxInit', sampleRate, autoVis, freeRunModeId: freeRunModeId ?? null });
  }

  setFreeRunMode(modeId: string | null): void {
    this.post({ type: 'rxSetFreeRunMode', modeId });
  }

  pushRxSamples(samples: Float32Array, options?: { isSoftwareLoopback?: boolean; transfer?: boolean }): void {
    const transfer = options?.transfer ?? true;
    const payload = transfer ? samples : new Float32Array(samples);
    this.post(
      {
        type: 'rxPush',
        samples: payload,
        isSoftwareLoopback: options?.isSoftwareLoopback,
      },
      [payload.buffer],
    );
  }

  setAutoVis(enabled: boolean): void {
    this.post({ type: 'rxSetAutoVis', enabled });
  }

  forceStartRx(modeId: string): void {
    this.post({ type: 'rxForceStart', modeId });
  }

  stopAndCaptureRx(): void {
    this.post({ type: 'rxStopAndCapture' });
  }

  cancelDecodeRx(): void {
    this.post({ type: 'rxCancelDecode' });
  }

  flushRx(): void {
    this.post({ type: 'rxFlush' });
  }

  resetRx(): void {
    this.post({ type: 'rxReset' });
  }

  decodeOffline(
    samples: Float32Array,
    sampleRate: number,
    options?: {
      manualModeId?: string;
      onProgress?: (progress: number, status: DecoderStatus) => void;
    },
  ): Promise<SerializedFrameSummary | null> {
    const requestId = this.nextRequestId++;
    const copy = new Float32Array(samples);
    return new Promise<SerializedFrameSummary | null>((resolve, reject) => {
      this.pending.set(requestId, {
        resolve: resolve as (v: unknown) => void,
        reject,
        onProgress: options?.onProgress,
      });
      this.post(
        {
          type: 'decodeOffline',
          requestId,
          samples: copy,
          sampleRate,
          manualModeId: options?.manualModeId,
        },
        [copy.buffer],
      );
    });
  }

  redrawFrame(frameId: string, adjustments: RedrawAdjustments): Promise<ImageBuffer> {
    const requestId = this.nextRequestId++;
    return new Promise<ImageBuffer>((resolve, reject) => {
      this.pending.set(requestId, {
        resolve: resolve as (v: unknown) => void,
        reject,
      });
      this.post({ type: 'redrawFrame', requestId, frameId, adjustments });
    });
  }

  autoSlant(
    frameId: string,
    verticalShiftRows = 0,
  ): Promise<{ slantPpm: number; phaseMs: number; image: ImageBuffer }> {
    const requestId = this.nextRequestId++;
    return new Promise((resolve, reject) => {
      this.pending.set(requestId, {
        resolve: resolve as (v: unknown) => void,
        reject,
      });
      this.post({ type: 'autoSlant', requestId, frameId, verticalShiftRows });
    });
  }

  evictFrame(frameId: string): void {
    this.post({ type: 'evictFrame', frameId });
  }
}
