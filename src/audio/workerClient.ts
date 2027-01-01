import type {
  DecoderStatus,
  ImageBuffer,
  RedrawAdjustments,
  ResampleMethod,
  SstvKeptAdjustments,
  SstvModeSpec,
  WefaxDecoderStatus,
  WefaxIoc,
  WefaxKeptAdjustments,
  WefaxLpm,
  WefaxRedrawAdjustments,
  WefaxTimingPreset,
} from '../dsp';
import type { SpectrumFrame } from './spectrum';
import type { RadioProtocol } from './protocol';
import type { RawPictureSettings } from './rawFile';
import type {
  RawImportResult,
  ScanLinePatch,
  SerializedFrameSummary,
  SerializedWefaxFrameSummary,
  WefaxScanLinePatch,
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

export interface EncodeWefaxJobOptions {
  readonly image: ImageBuffer;
  readonly ioc: WefaxIoc;
  readonly lpm: WefaxLpm;
  readonly color?: boolean;
  readonly outputLines: number;
  readonly timingPreset: WefaxTimingPreset;
  readonly highContrast: boolean;
  readonly invertImage: boolean;
  readonly sharpenStrength?: number;
  readonly resampleMethod?: ResampleMethod;
  readonly sampleRate: number;
  readonly createWav?: boolean;
}

export interface EncodeWefaxJobResult {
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
  onWefaxStatus?: (status: WefaxDecoderStatus) => void;
  onWefaxScanPatch?: (patch: WefaxScanLinePatch) => void;
  onWefaxFrameComplete?: (frame: SerializedWefaxFrameSummary) => void;
  onFramesDropped?: (frameIds: readonly string[]) => void;
  onError?: (message: string) => void;
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  onProgress?: (progress: number, status: DecoderStatus) => void;
  onWefaxProgress?: (progress: number, status: WefaxDecoderStatus) => void;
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
      case 'framesDropped':
        this.handlers.onFramesDropped?.(msg.frameIds);
        break;
      case 'rawExported':
      case 'rawImported': {
        const req = this.pending.get(msg.requestId);
        this.pending.delete(msg.requestId);
        req?.resolve(msg.type === 'rawExported' ? msg.bytes : msg.result);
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
      case 'encodeWefaxResult': {
        const req = this.pending.get(msg.requestId);
        if (req) {
          this.pending.delete(msg.requestId);
          req.resolve({
            samples: msg.samples,
            wavBytes: msg.wavBytes,
            sampleRate: msg.sampleRate,
            durationMs: msg.durationMs,
            ioc: msg.ioc,
            lpm: msg.lpm,
            color: msg.color,
            width: msg.width,
            height: msg.height,
          } satisfies EncodeWefaxJobResult);
        }
        break;
      }
      case 'wefaxStatus':
        this.handlers.onWefaxStatus?.(msg.status);
        break;
      case 'wefaxScanPatch':
        this.handlers.onWefaxScanPatch?.(msg.patch);
        break;
      case 'wefaxFrameComplete':
        this.handlers.onWefaxFrameComplete?.(msg.frame);
        break;
      case 'wefaxOfflineProgress': {
        const req = this.pending.get(msg.requestId);
        req?.onWefaxProgress?.(msg.progress, msg.status);
        break;
      }
      case 'decodeWefaxOfflineResult': {
        const req = this.pending.get(msg.requestId);
        if (req) {
          this.pending.delete(msg.requestId);
          req.resolve(msg.frame);
        }
        break;
      }
      case 'redrawWefaxResult': {
        const req = this.pending.get(msg.requestId);
        if (req) {
          this.pending.delete(msg.requestId);
          req.resolve(msg.image);
        }
        break;
      }
      case 'autoSlantWefaxResult': {
        const req = this.pending.get(msg.requestId);
        if (req) {
          this.pending.delete(msg.requestId);
          req.resolve({
            slantPpm: msg.slantPpm,
            applied: msg.applied,
            inlierPairs: msg.inlierPairs,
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

  /** Transfers the samples: the caller's array is empty afterwards. */
  pushRxSamples(samples: Float32Array): void {
    this.post({ type: 'rxPush', samples }, [samples.buffer]);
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
    adjustments: SstvKeptAdjustments,
  ): Promise<{ slantPpm: number; phaseMs: number; image: ImageBuffer }> {
    const requestId = this.nextRequestId++;
    return new Promise((resolve, reject) => {
      this.pending.set(requestId, {
        resolve: resolve as (v: unknown) => void,
        reject,
      });
      this.post({ type: 'autoSlant', requestId, frameId, adjustments });
    });
  }

  /** The picture with its received signal as the bytes of a RAW file. */
  exportRaw(frameId: string, settings: RawPictureSettings): Promise<Uint8Array> {
    const requestId = this.nextRequestId++;
    return new Promise((resolve, reject) => {
      this.pending.set(requestId, { resolve: resolve as (v: unknown) => void, reject });
      this.post({ type: 'exportRaw', requestId, frameId, settings });
    });
  }

  importRaw(protocol: 'sstv' | 'wefax', bytes: Uint8Array): Promise<RawImportResult> {
    const requestId = this.nextRequestId++;
    return new Promise((resolve, reject) => {
      this.pending.set(requestId, { resolve: resolve as (v: unknown) => void, reject });
      this.post({ type: 'importRaw', requestId, protocol, bytes });
    });
  }

  evictFrame(frameId: string): void {
    this.post({ type: 'evictFrame', frameId });
  }

  // ---- WEFAX RPC Methods ----
  encodeWefax(options: EncodeWefaxJobOptions): Promise<EncodeWefaxJobResult> {
    const requestId = this.nextRequestId++;
    const copy = new Uint8ClampedArray(options.image.data);
    return new Promise<EncodeWefaxJobResult>((resolve, reject) => {
      this.pending.set(requestId, {
        resolve: resolve as (v: unknown) => void,
        reject,
      });
      this.post(
        {
          type: 'encodeWefax',
          requestId,
          image: { width: options.image.width, height: options.image.height, data: copy },
          ioc: options.ioc,
          lpm: options.lpm,
          color: options.color ?? false,
          outputLines: options.outputLines,
          timingPreset: options.timingPreset,
          highContrast: options.highContrast,
          invertImage: options.invertImage,
          sharpenStrength: options.sharpenStrength ?? 0,
          resampleMethod: options.resampleMethod,
          sampleRate: options.sampleRate,
          createWav: options.createWav ?? false,
        },
        [copy.buffer],
      );
    });
  }

  setRxProtocol(
    protocol: RadioProtocol,
    options?: {
      sampleRate?: number;
      wefaxIoc?: WefaxIoc;
      wefaxLpm?: WefaxLpm;
      wefaxColor?: boolean;
      wefaxAutoApt?: boolean;
    },
  ): void {
    this.post({
      type: 'rxSetProtocol',
      protocol,
      sampleRate: options?.sampleRate,
      wefaxIoc: options?.wefaxIoc,
      wefaxLpm: options?.wefaxLpm,
      wefaxColor: options?.wefaxColor,
      wefaxAutoApt: options?.wefaxAutoApt,
    });
  }

  configureWefax(options: {
    ioc?: WefaxIoc;
    lpm?: WefaxLpm;
    color?: boolean;
    autoApt?: boolean;
  }): void {
    this.post({ type: 'wefaxConfigure', ...options });
  }

  forceStartWefax(ioc: WefaxIoc, lpm: WefaxLpm, color = false): void {
    this.post({ type: 'wefaxForceStart', ioc, lpm, color });
  }

  stopAndCaptureWefax(): void {
    this.post({ type: 'wefaxStopAndCapture' });
  }

  cancelDecodeWefax(): void {
    this.post({ type: 'wefaxCancelDecode' });
  }

  adjustLiveWefaxPhase(deltaMs: number): void {
    this.post({ type: 'wefaxAdjustLivePhase', deltaMs });
  }

  resetWefax(): void {
    this.post({ type: 'wefaxReset' });
  }

  decodeWefaxOffline(
    samples: Float32Array,
    sampleRate: number,
    options: {
      ioc: WefaxIoc;
      lpm: WefaxLpm;
      color?: boolean;
      autoApt: boolean;
      forceManual?: boolean;
      onProgress?: (progress: number, status: WefaxDecoderStatus) => void;
    },
  ): Promise<SerializedWefaxFrameSummary | null> {
    const requestId = this.nextRequestId++;
    const copy = new Float32Array(samples);
    return new Promise<SerializedWefaxFrameSummary | null>((resolve, reject) => {
      this.pending.set(requestId, {
        resolve: resolve as (v: unknown) => void,
        reject,
        onWefaxProgress: options.onProgress,
      });
      this.post(
        {
          type: 'decodeWefaxOffline',
          requestId,
          samples: copy,
          sampleRate,
          ioc: options.ioc,
          lpm: options.lpm,
          color: options.color ?? false,
          autoApt: options.autoApt,
          forceManual: options.forceManual,
        },
        [copy.buffer],
      );
    });
  }

  redrawWefaxFrame(frameId: string, adjustments: WefaxRedrawAdjustments): Promise<ImageBuffer> {
    const requestId = this.nextRequestId++;
    return new Promise<ImageBuffer>((resolve, reject) => {
      this.pending.set(requestId, {
        resolve: resolve as (v: unknown) => void,
        reject,
      });
      this.post({ type: 'redrawWefaxFrame', requestId, frameId, adjustments });
    });
  }

  autoSlantWefax(
    frameId: string,
    adjustments: WefaxKeptAdjustments,
  ): Promise<{ slantPpm: number; applied: boolean; inlierPairs: number; image: ImageBuffer }> {
    const requestId = this.nextRequestId++;
    return new Promise((resolve, reject) => {
      this.pending.set(requestId, {
        resolve: resolve as (v: unknown) => void,
        reject,
      });
      this.post({ type: 'autoSlantWefax', requestId, frameId, adjustments });
    });
  }

  evictWefaxFrame(frameId: string): void {
    this.post({ type: 'evictWefaxFrame', frameId });
  }
}
