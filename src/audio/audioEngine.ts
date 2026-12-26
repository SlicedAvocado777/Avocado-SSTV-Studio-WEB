/**
 * Cross-Platform Audio Engine for Web SSTV Studio.
 *
 * Capabilities:
 * - Synchronous AudioContext creation & resume() inside user gesture stack (iOS Safari)
 * - Dynamic runtime sampleRate adaptation (44100 / 48000 / any OS rate)
 * - AudioWorklet microphone capture (zero ScriptProcessorNode) with EC/NS/AGC disabled
 * - iOS 'interrupted' & background 'suspended' auto-recovery + one-tap banner state
 * - Automatic Screen Wake Lock during TX playback and RX listening
 * - Mobile exclusive resource release on Encode <-> Decode switch
 * - Desktop Simultaneous Mode TX acoustic monitor tracking (1.5s tail grace, no auto-capture)
 * - Dual-speed local file decoding (fast offline Worker / 1x real-time simulation)
 *   and one-click pure-software internal Loopback test.
 */

import {
  AVOXA_FRAME_MS,
  decodeWav,
  estimateTransmissionMs,
  getModeById,
  getWefaxLineMs,
  resolveWefaxTiming,
} from '../dsp';
import type {
  AvoxaDecoderStatus,
  AvoxaModeSpec,
  AvoxaRedrawAdjustments,
  DecoderStatus,
  ImageBuffer,
  RedrawAdjustments,
  ResampleMethod,
  SstvModeSpec,
  WefaxColorLineShift,
  WefaxDecoderStatus,
  WefaxIoc,
  WefaxLpm,
  WefaxRedrawAdjustments,
  WefaxSplitPhase,
  WefaxTimingPreset,
} from '../dsp';
import rxWorkletUrl from './rxWorklet.ts?worker&url';
import type { SpectrumFrame } from './spectrum';
import {
  TxAcousticMonitorTracker,
  evaluateAudioRecoveryAction,
  planWorkspaceTransition,
} from './sessionPolicy';
import type {
  AudioInterruptionState,
  CaptureDisposition,
  WorkspaceMode,
} from './sessionPolicy';
import { AvoxaWorkerClient } from './avoxaClient';
import type { AvoxaReceivedFrame } from './avoxaClient';
import type {
  AvoxaEncodeJob,
  AvoxaEncodeJobResult,
  AvoxaLivePicture,
} from './avoxaWorker';
import type { RadioProtocol } from './protocol';
import type {
  ScanLinePatch,
  SerializedFrameSummary,
  SerializedWefaxFrameSummary,
  WefaxScanLinePatch,
} from './sstvWorker';
import { SstvWorkerClient } from './workerClient';
import type {
  EncodeJobOptions,
  EncodeJobResult,
  EncodeWefaxJobOptions,
  EncodeWefaxJobResult,
} from './workerClient';
import { ScreenWakeLockManager } from './wakeLock';
import { IosAudioSessionController } from './iosAudioSession';

export interface TxPlaybackState {
  readonly isPlaying: boolean;
  readonly protocol?: RadioProtocol;
  readonly label?: string;
  readonly mode: SstvModeSpec | null;
  readonly elapsedMs: number;
  readonly durationMs: number;
  readonly currentLine: number;
  readonly totalLines: number;
}

export interface AudioLifecycleState {
  readonly contextState: AudioInterruptionState;
  readonly sampleRate: number;
  readonly micActive: boolean;
  readonly txPlaying: boolean;
  readonly realtimeFileActive: boolean;
  readonly isTxMonitorActive: boolean;
  readonly needsUserResume: boolean;
  readonly wakeLockActive: boolean;
  readonly secureContext: boolean;
  readonly lastError: string | null;
}

export interface CompletedCaptureEvent {
  readonly frame: SerializedFrameSummary;
  readonly isTxMonitor: boolean;
  readonly disposition: CaptureDisposition;
  readonly timestamp: number;
}

export interface CompletedWefaxCaptureEvent {
  readonly frame: SerializedWefaxFrameSummary;
  readonly isTxMonitor: boolean;
  readonly disposition: CaptureDisposition;
  readonly timestamp: number;
}

export interface CompletedAvoxaCaptureEvent {
  readonly frame: AvoxaReceivedFrame;
  readonly isTxMonitor: boolean;
  readonly disposition: CaptureDisposition;
  readonly timestamp: number;
}

export interface AudioEngineCallbacks {
  onLifecycleChange?: (state: AudioLifecycleState) => void;
  onTxProgress?: (progress: TxPlaybackState) => void;
  onSpectrum?: (frame: SpectrumFrame) => void;
  onRxStatus?: (status: DecoderStatus) => void;
  onRxModeDetected?: (
    mode: SstvModeSpec,
    visDetected: boolean,
    visParityOk: boolean | null,
    isTxMonitor: boolean,
  ) => void;
  onRxScanPatch?: (patch: ScanLinePatch) => void;
  onRxFrameComplete?: (event: CompletedCaptureEvent) => void;
  onWefaxStatus?: (status: WefaxDecoderStatus) => void;
  onWefaxScanPatch?: (patch: WefaxScanLinePatch) => void;
  onWefaxFrameComplete?: (event: CompletedWefaxCaptureEvent) => void;
  onAvoxaStatus?: (status: AvoxaDecoderStatus) => void;
  onAvoxaLock?: (status: AvoxaDecoderStatus) => void;
  onAvoxaPicture?: (picture: AvoxaLivePicture) => void;
  onAvoxaFrameComplete?: (event: CompletedAvoxaCaptureEvent) => void;
  /** Finished share (`0..1`) of the restoration that is running. */
  onAvoxaRestoreProgress?: (frameId: string, progress: number) => void;
  /** Follows every frame with `restoring`; `null` = keep the picture as received. */
  onAvoxaRestored?: (frameId: string, image: ImageBuffer | null) => void;
  /** Signal of an AVOXA format that this version cannot decode. */
  onAvoxaUnsupported?: () => void;
  onAudioDropout?: (gapMs: number) => void;
  onError?: (message: string) => void;
}

export interface AudioInputDeviceInfo {
  readonly deviceId: string;
  readonly label: string;
}

type AudioContextCtor = typeof AudioContext;

function getAudioContextConstructor(): AudioContextCtor {
  const g = globalThis as unknown as {
    AudioContext?: AudioContextCtor;
    webkitAudioContext?: AudioContextCtor;
  };
  const Ctor = g.AudioContext ?? g.webkitAudioContext;
  if (!Ctor) {
    throw new Error('Web Audio API is not supported in this browser.');
  }
  return Ctor;
}

export class SstvAudioEngine {
  private readonly callbacks: AudioEngineCallbacks;
  private readonly worker: SstvWorkerClient;
  private readonly avoxa: AvoxaWorkerClient;
  private readonly wakeLock = new ScreenWakeLockManager();
  private readonly iosAudioSession = new IosAudioSessionController();
  private readonly txMonitor = new TxAcousticMonitorTracker({ tailGraceMs: 1500 });

  private ctx: AudioContext | null = null;
  private primedCtx: AudioContext | null = null;
  private workletLoadedCtx: AudioContext | null = null;

  // Microphone capture graph
  private micStream: MediaStream | null = null;
  private micSource: MediaStreamAudioSourceNode | null = null;
  private rxWorkletNode: AudioWorkletNode | null = null;
  private rxSilentSink: GainNode | null = null;
  private micActive = false;
  private inputGain = 1.0;
  private selectedDeviceId = '';
  private autoVis = true;
  private freeRunFallbackModeId = 'robot36';
  private rxProtocol: RadioProtocol = 'sstv';
  private wefaxIoc: WefaxIoc = 576;
  private wefaxLpm: WefaxLpm = 120;
  private wefaxColor = false;
  private wefaxAutoApt = true;

  // TX playback graph
  private txSource: AudioBufferSourceNode | null = null;
  private txSources: AudioBufferSourceNode[] = [];
  private txGainNode: GainNode | null = null;
  private txVolume = 0.5;

  // Delta-interval RX dropout monitor (immune to long-term crystal ppm drift)
  private rxTimingHistory: Array<{ wallMs: number; sampleCount: number }> = [];
  private rxLastDropoutAlertMs = 0;
  private txPlaying = false;
  private txAudioStarted = false;
  private txStartedAtCtxTime = 0;
  private txDurationMs = 0;
  private txMode: SstvModeSpec | null = null;
  private txProtocol: RadioProtocol = 'sstv';
  private txLabel = '';
  private txLineMs = 0;
  private txTotalLines = 0;
  private txLinesPerFrame = 1;
  private txHeaderMs = 0;
  private txProgressTimer: number | null = null;
  private txTailTimer: number | null = null;
  private txPlaybackToken = 0;

  // 1x real-time file / loopback playback
  private realtimeTimer: number | null = null;
  private realtimeActive = false;
  private realtimeMonitorSource: AudioBufferSourceNode | null = null;

  // Workspace & recovery policy
  private workspaceMode: WorkspaceMode = 'decode';
  private txMuteRx = false;
  private needsUserResume = false;
  private lastError: string | null = null;
  private rxWorkerSampleRate = 0;

  private readonly boundVisibilityChange: () => void;
  private readonly boundPageHide: () => void;

  constructor(callbacks: AudioEngineCallbacks = {}) {
    this.callbacks = callbacks;
    this.worker = new SstvWorkerClient({
      onSpectrum: (frame) => this.callbacks.onSpectrum?.(frame),
      onRxStatus: (status) => {
        if (status.state === 'receiving') {
          this.txMonitor.onRxActivity(performance.now());
        }
        this.callbacks.onRxStatus?.(status);
      },
      onRxModeDetected: (mode, visDetected, visParityOk) => {
        const isTxMon = this.txMonitor.onRxFrameStart(performance.now());
        this.emitLifecycle();
        this.callbacks.onRxModeDetected?.(mode, visDetected, visParityOk, isTxMon);
      },
      onRxScanPatch: (patch) => this.callbacks.onRxScanPatch?.(patch),
      onRxFrameComplete: (frame) => {
        const result = this.txMonitor.onRxFrameComplete(performance.now(), {
          workspaceMode: this.workspaceMode,
          isSoftwareLoopback: frame.isSoftwareLoopback,
        });
        this.emitLifecycle();
        this.callbacks.onRxFrameComplete?.({
          frame,
          isTxMonitor: result.isTxMonitor,
          disposition: frame.isManualCapture ? 'auto-capture' : result.disposition,
          timestamp: Date.now(),
        });
      },
      onWefaxStatus: (status) => {
        if (status.state === 'receiving' || status.state === 'phasing') {
          this.txMonitor.onRxActivity(performance.now());
        }
        this.callbacks.onWefaxStatus?.(status);
      },
      onWefaxScanPatch: (patch) => this.callbacks.onWefaxScanPatch?.(patch),
      onWefaxFrameComplete: (frame) => {
        const result = this.txMonitor.onRxFrameComplete(performance.now(), {
          workspaceMode: this.workspaceMode,
          isSoftwareLoopback: frame.isSoftwareLoopback,
        });
        this.emitLifecycle();
        this.callbacks.onWefaxFrameComplete?.({
          frame,
          isTxMonitor: result.isTxMonitor,
          disposition: frame.isManualCapture ? 'auto-capture' : result.disposition,
          timestamp: Date.now(),
        });
      },
      onError: (msg) => {
        this.lastError = msg;
        this.emitLifecycle();
        this.callbacks.onError?.(msg);
      },
    });

    this.avoxa = new AvoxaWorkerClient({
      onStatus: (status) => {
        if (status.stage !== 'idle' && status.stage !== 'complete') {
          this.txMonitor.onRxActivity(performance.now());
        }
        this.callbacks.onAvoxaStatus?.(status);
      },
      onLock: (status) => {
        this.txMonitor.onRxFrameStart(performance.now());
        this.emitLifecycle();
        this.callbacks.onAvoxaLock?.(status);
      },
      onPicture: (picture) => this.callbacks.onAvoxaPicture?.(picture),
      onUnsupported: () => this.callbacks.onAvoxaUnsupported?.(),
      onRestoreProgress: (frameId, progress) => this.callbacks.onAvoxaRestoreProgress?.(frameId, progress),
      onRestored: (frameId, image) => this.callbacks.onAvoxaRestored?.(frameId, image),
      onFrameComplete: (frame) => {
        const result = this.txMonitor.onRxFrameComplete(performance.now(), {
          workspaceMode: this.workspaceMode,
          isSoftwareLoopback: frame.isSoftwareLoopback,
        });
        this.emitLifecycle();
        this.callbacks.onAvoxaFrameComplete?.({
          frame,
          isTxMonitor: result.isTxMonitor,
          disposition: frame.isManualCapture ? 'auto-capture' : result.disposition,
          timestamp: Date.now(),
        });
      },
      onError: (msg) => {
        this.lastError = msg;
        this.emitLifecycle();
        this.callbacks.onError?.(msg);
      },
    });

    this.boundVisibilityChange = () => {
      if (typeof document === 'undefined') return;
      if (document.visibilityState === 'hidden') {
        // Screen locked / tab hidden: cleanly stop active TX so iOS Safari doesn't leave
        // an orphaned AudioBufferSourceNode in an interrupted AudioContext.
        if (this.txPlaying) {
          this.stopTxPlayback();
        } else if (!this.realtimeMonitorSource) {
          this.iosAudioSession.endPlayback();
        }
      } else if (document.visibilityState === 'visible') {
        void this.handleVisibilityOrStateChange();
      }
    };
    this.boundPageHide = () => {
      if (this.txPlaying) {
        this.stopTxPlayback();
      } else if (!this.realtimeMonitorSource) {
        this.iosAudioSession.endPlayback();
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.boundVisibilityChange);
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('pagehide', this.boundPageHide);
    }
  }

  private createFreshAudioContextSync(): AudioContext {
    if (this.ctx && this.ctx.state !== 'closed') {
      this.ctx.onstatechange = null;
      try {
        void this.ctx.close();
      } catch {
        // Ignore close errors on interrupted context
      }
    }
    this.workletLoadedCtx = null;
    this.primedCtx = null;
    const Ctor = getAudioContextConstructor();
    const fresh = new Ctor({ latencyHint: 'interactive' });
    fresh.onstatechange = () => {
      void this.handleVisibilityOrStateChange();
    };
    this.ctx = fresh;
    return fresh;
  }

  /**
   * MUST be invoked synchronously inside a user click/tap handler before any `await`.
   * Guarantees iOS Safari & Android Chrome AudioContext unlock compliance.
   * If an existing AudioContext is stuck in iOS `'interrupted'` state, recreates it synchronously.
   */
  ensureAudioContextSync(): AudioContext {
    if (
      !this.ctx ||
      this.ctx.state === 'closed' ||
      (this.ctx.state as AudioInterruptionState) === 'interrupted'
    ) {
      this.createFreshAudioContextSync();
    }

    const ctx = this.ctx!;
    const state = ctx.state as AudioInterruptionState;
    if (state === 'suspended' || state === 'interrupted') {
      ctx
        .resume()
        .then(() => {
          if ((ctx.state as AudioInterruptionState) === 'running') {
            this.primedCtx = ctx;
          }
          this.needsUserResume = false;
          this.emitLifecycle();
        })
        .catch(() => {
          this.needsUserResume = true;
          this.emitLifecycle();
        });
    }

    // Prime the Web Audio hardware output graph synchronously inside the user gesture
    // via an inaudible 1-sample buffer (prevents iOS WKWebView silent output when real
    // AudioBufferSourceNode playback starts asynchronously after Worker encoding).
    if (this.primedCtx !== ctx) {
      try {
        const silentBuf = ctx.createBuffer(1, 1, ctx.sampleRate || 48000);
        const silentSrc = ctx.createBufferSource();
        silentSrc.buffer = silentBuf;
        silentSrc.connect(ctx.destination);
        silentSrc.start(0);
        if ((ctx.state as AudioInterruptionState) === 'running') {
          this.primedCtx = ctx;
        }
      } catch {
        // Non-fatal if AudioContext is temporarily restricted
      }
    }

    if (this.rxWorkerSampleRate !== ctx.sampleRate) {
      this.rxWorkerSampleRate = ctx.sampleRate;
      this.worker.initRx(
        ctx.sampleRate,
        this.autoVis,
        this.micActive && this.rxProtocol === 'sstv' ? this.freeRunFallbackModeId : null,
      );
      this.worker.setRxProtocol(this.rxProtocol, {
        sampleRate: ctx.sampleRate,
        wefaxIoc: this.wefaxIoc,
        wefaxLpm: this.wefaxLpm,
        wefaxColor: this.wefaxColor,
        wefaxAutoApt: this.wefaxAutoApt,
      });
      if (this.rxProtocol === 'avoxa') this.avoxa.initRx(ctx.sampleRate);
    }

    this.emitLifecycle();
    return ctx;
  }

  /**
   * Synchronously prepares iOS/iPadOS Playback audio routing + AudioContext inside the
   * user click/tap handler BEFORE any async Worker encoding.
   * Bypasses the iPhone hardware Silent Switch across Safari, Chrome iOS, and Firefox iOS.
   */
  prepareTxPlaybackSync(): AudioContext {
    this.iosAudioSession.beginPlaybackSync();
    return this.ensureAudioContextSync();
  }

  /**
   * Releases the iOS playback keepalive if encoding aborted or failed before audio started.
   */
  releasePendingTxAudioSession(): void {
    if (!this.txPlaying && !this.realtimeMonitorSource) {
      this.iosAudioSession.endPlayback();
    }
  }

  /**
   * Pre-unlocks AudioContext on first user interaction in Encode tab to eliminate
   * cold-start hardware route latency when Transmit is later pressed.
   */
  preUnlockAudioSync(): void {
    if (this.ctx && this.ctx.state === 'running' && this.primedCtx === this.ctx) return;
    this.ensureAudioContextSync();
  }

  /**
   * One-tap user recovery action for the iOS interrupted / suspended banner.
   */
  resumeFromUserGesture(): void {
    const ctx = this.ensureAudioContextSync();
    if ((ctx.state as AudioInterruptionState) === 'running') {
      this.needsUserResume = false;
      this.emitLifecycle();
    }
  }

  getSampleRate(): number {
    return this.ctx?.sampleRate ?? 48000;
  }

  getLifecycleState(): AudioLifecycleState {
    const ctxState: AudioInterruptionState = this.ctx
      ? (this.ctx.state as AudioInterruptionState)
      : 'suspended';
    return {
      contextState: ctxState,
      sampleRate: this.getSampleRate(),
      micActive: this.micActive,
      txPlaying: this.txPlaying,
      realtimeFileActive: this.realtimeActive,
      isTxMonitorActive:
        this.workspaceMode === 'simultaneous' &&
        this.txMonitor.isCurrentRxFrameMonitor(performance.now()),
      needsUserResume: this.needsUserResume,
      wakeLockActive: this.wakeLock.isActive,
      secureContext: typeof window !== 'undefined' ? window.isSecureContext : true,
      lastError: this.lastError,
    };
  }

  /**
   * Updates workspace mode and enforces mobile exclusive audio resource release.
   */
  applyWorkspaceMode(requestedMode: WorkspaceMode, isMobile: boolean): WorkspaceMode {
    const plan = planWorkspaceTransition(this.workspaceMode, requestedMode, isMobile);
    this.workspaceMode = plan.nextMode;

    if (plan.stopTxPlayback && this.txPlaying) {
      this.stopTxPlayback();
    }
    if (plan.releaseMicrophone && this.micActive) {
      this.stopMicCapture();
    }
    if (plan.nextMode === 'encode' && this.realtimeActive) {
      this.stopRealtimeStream();
    }

    this.emitLifecycle();
    return plan.nextMode;
  }

  setTxMuteRx(enabled: boolean): void {
    this.txMuteRx = enabled;
    this.syncWorkletConfig();
  }

  setInputGain(gain: number): void {
    this.inputGain = Math.max(0, Math.min(8, gain));
    this.syncWorkletConfig();
  }

  setAutoVis(enabled: boolean): void {
    this.autoVis = enabled;
    this.worker.setAutoVis(enabled);
    if (this.micActive) {
      this.worker.setFreeRunMode(enabled ? this.freeRunFallbackModeId : null);
    }
  }

  setFreeRunFallbackMode(modeId: string): void {
    this.freeRunFallbackModeId = modeId;
    if (this.micActive && this.autoVis) {
      this.worker.setFreeRunMode(modeId);
    }
  }

  forceStartRx(modeId: string): void {
    if (this.rxWorkerSampleRate === 0) {
      this.rxWorkerSampleRate = this.getSampleRate();
      this.worker.initRx(this.rxWorkerSampleRate, this.autoVis);
    }
    this.worker.forceStartRx(modeId);
  }

  stopAndCaptureRx(): void {
    this.worker.stopAndCaptureRx();
  }

  cancelDecodeRx(): void {
    this.worker.cancelDecodeRx();
  }

  resetRx(): void {
    this.worker.resetRx();
  }

  setRxProtocol(protocol: RadioProtocol): void {
    if (this.rxProtocol === protocol) return;
    this.rxProtocol = protocol;
    if (this.txPlaying) {
      this.stopTxPlayback();
    }
    if (this.realtimeActive) {
      this.stopRealtimeStream();
    }
    const sr = this.rxWorkerSampleRate || this.getSampleRate();
    this.rxWorkerSampleRate = sr;
    this.worker.setRxProtocol(protocol, {
      sampleRate: sr,
      wefaxIoc: this.wefaxIoc,
      wefaxLpm: this.wefaxLpm,
      wefaxColor: this.wefaxColor,
      wefaxAutoApt: this.wefaxAutoApt,
    });
    if (protocol === 'sstv' && this.micActive && this.autoVis) {
      this.worker.setFreeRunMode(this.freeRunFallbackModeId);
    } else if (protocol !== 'sstv') {
      this.worker.setFreeRunMode(null);
    }
    if (protocol === 'avoxa') this.avoxa.initRx(sr);
  }

  /** Hands received audio to the workers that need it for the active protocol. */
  private pushRx(samples: Float32Array, isSoftwareLoopback: boolean): void {
    if (this.rxProtocol === 'avoxa') this.avoxa.pushRx(samples.slice(), isSoftwareLoopback);
    this.worker.pushRxSamples(samples, { isSoftwareLoopback, transfer: true });
  }

  stopAndCaptureAvoxaRx(): void {
    this.avoxa.stopAndCapture();
  }

  cancelDecodeAvoxaRx(): void {
    this.avoxa.cancelDecode();
  }

  resetAvoxaRx(): void {
    this.avoxa.initRx(this.rxWorkerSampleRate || this.getSampleRate());
  }

  configureWefaxRx(options: {
    ioc?: WefaxIoc;
    lpm?: WefaxLpm;
    color?: boolean;
    autoApt?: boolean;
  }): void {
    if (options.ioc !== undefined) this.wefaxIoc = options.ioc;
    if (options.lpm !== undefined) this.wefaxLpm = options.lpm;
    if (options.color !== undefined) this.wefaxColor = options.color;
    if (options.autoApt !== undefined) this.wefaxAutoApt = options.autoApt;
    this.worker.configureWefax(options);
  }

  forceStartWefaxRx(ioc: WefaxIoc, lpm: WefaxLpm, color = this.wefaxColor): void {
    this.wefaxIoc = ioc;
    this.wefaxLpm = lpm;
    this.wefaxColor = color;
    const sr = this.rxWorkerSampleRate || this.getSampleRate();
    this.rxWorkerSampleRate = sr;
    this.worker.setRxProtocol('wefax', {
      sampleRate: sr,
      wefaxIoc: ioc,
      wefaxLpm: lpm,
      wefaxColor: color,
      wefaxAutoApt: this.wefaxAutoApt,
    });
    this.worker.forceStartWefax(ioc, lpm, color);
  }

  stopAndCaptureWefaxRx(): void {
    this.worker.stopAndCaptureWefax();
  }

  cancelDecodeWefaxRx(): void {
    this.worker.cancelDecodeWefax();
  }

  adjustLiveWefaxPhase(deltaMs: number): void {
    this.worker.adjustLiveWefaxPhase(deltaMs);
  }

  resetWefaxRx(): void {
    this.worker.resetWefax();
  }

  async enumerateAudioInputs(): Promise<AudioInputDeviceInfo[]> {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) {
      return [];
    }
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices
      .filter((d) => d.kind === 'audioinput')
      .map((d, idx) => ({
        deviceId: d.deviceId,
        label: d.label || `Microphone ${idx + 1}`,
      }));
  }

  /**
   * Starts real-time AudioWorklet microphone capture.
   * Calls `ensureAudioContextSync()` synchronously before any `await`.
   */
  async startMicCapture(deviceId?: string): Promise<void> {
    // Switch iOS audio session to 'play-and-record' and pause any silent playback keepalive
    // BEFORE creating/resuming AudioContext or invoking getUserMedia().
    this.iosAudioSession.beginMicCapture();
    // Synchronous AudioContext unlock BEFORE any await!
    const ctx = this.ensureAudioContextSync();
    if (deviceId !== undefined) {
      this.selectedDeviceId = deviceId;
    }

    // Stop any previous mic or 1x file playback cleanly
    this.stopRealtimeStream();
    if (this.micActive) {
      this.stopMicCapture();
    }

    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      throw new Error('Microphone capture is unavailable (HTTPS secure context required).');
    }

    try {
      const audioConstraints: MediaTrackConstraints = {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        channelCount: 1,
        ...(this.selectedDeviceId ? { deviceId: { exact: this.selectedDeviceId } } : {}),
      };

      const stream = await navigator.mediaDevices.getUserMedia({
        audio: audioConstraints,
        video: false,
      });
      this.iosAudioSession.confirmMicCaptureActive();

      if (this.workletLoadedCtx !== ctx) {
        await ctx.audioWorklet.addModule(rxWorkletUrl);
        this.workletLoadedCtx = ctx;
      }

      // Ensure RX Worker matches exact runtime AudioContext sampleRate and active protocol
      if (this.rxWorkerSampleRate !== ctx.sampleRate) {
        this.rxWorkerSampleRate = ctx.sampleRate;
        this.worker.initRx(
          ctx.sampleRate,
          this.autoVis,
          this.rxProtocol === 'sstv' && this.autoVis ? this.freeRunFallbackModeId : null,
        );
      } else if (this.rxProtocol === 'sstv') {
        this.worker.setFreeRunMode(this.autoVis ? this.freeRunFallbackModeId : null);
      }
      this.worker.setRxProtocol(this.rxProtocol, {
        sampleRate: ctx.sampleRate,
        wefaxIoc: this.wefaxIoc,
        wefaxLpm: this.wefaxLpm,
        wefaxColor: this.wefaxColor,
        wefaxAutoApt: this.wefaxAutoApt,
      });
      // Audio from before the microphone was off must not be joined to the new audio
      if (this.rxProtocol === 'avoxa') this.avoxa.initRx(ctx.sampleRate);

      const source = ctx.createMediaStreamSource(stream);
      const workletNode = new AudioWorkletNode(ctx, 'sstv-rx-capture', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        channelCount: 1,
      });
      // Silent sink keeps the AudioWorklet rendering graph alive across Chrome & Safari
      const silentSink = ctx.createGain();
      silentSink.gain.value = 0;

      this.rxTimingHistory = [];
      this.rxLastDropoutAlertMs = 0;

      workletNode.port.onmessage = (
        ev: MessageEvent<{ type: string; samples: Float32Array; sampleCount?: number }>,
      ) => {
        if (ev.data?.type === 'audio' && this.micActive) {
          // Sliding 4-chunk (~170 ms) delta check: detects sudden >= 22 ms OS audio dropouts
          // while remaining 100% immune to normal crystal drift over 15-minute WEFAX receptions.
          if (typeof ev.data.sampleCount === 'number' && ctx.sampleRate > 0) {
            const nowWall = performance.now();
            this.rxTimingHistory.push({ wallMs: nowWall, sampleCount: ev.data.sampleCount });
            if (this.rxTimingHistory.length > 5) {
              this.rxTimingHistory.shift();
            }
            if (this.rxTimingHistory.length === 5 && ev.data.sampleCount > ctx.sampleRate * 0.5) {
              const oldest = this.rxTimingHistory[0];
              const deltaWallMs = nowWall - oldest.wallMs;
              const deltaSamples = ev.data.sampleCount - oldest.sampleCount;
              const expectedMs = (deltaSamples / ctx.sampleRate) * 1000;
              const gapMs = Math.abs(deltaWallMs - expectedMs);
              if (gapMs >= 22 && nowWall - this.rxLastDropoutAlertMs > 5000) {
                this.rxLastDropoutAlertMs = nowWall;
                this.callbacks.onAudioDropout?.(gapMs);
              }
            }
          }
          this.pushRx(ev.data.samples, false);
        }
      };

      source.connect(workletNode);
      workletNode.connect(silentSink);
      silentSink.connect(ctx.destination);

      this.micStream = stream;
      this.micSource = source;
      this.rxWorkletNode = workletNode;
      this.rxSilentSink = silentSink;
      this.micActive = true;
      this.lastError = null;
      this.syncWorkletConfig();
      await this.updateWakeLock();
      this.emitLifecycle();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.lastError = msg;
      this.stopMicCapture();
      this.callbacks.onError?.(msg);
      throw err;
    }
  }

  stopMicCapture(): void {
    this.micActive = false;
    this.worker.setFreeRunMode(null);
    if (this.rxWorkletNode) {
      this.rxWorkletNode.port.onmessage = null;
      this.rxWorkletNode.disconnect();
      this.rxWorkletNode = null;
    }
    if (this.micSource) {
      this.micSource.disconnect();
      this.micSource = null;
    }
    if (this.rxSilentSink) {
      this.rxSilentSink.disconnect();
      this.rxSilentSink = null;
    }
    if (this.micStream) {
      for (const track of this.micStream.getTracks()) {
        track.stop();
      }
      this.micStream = null;
    }
    this.iosAudioSession.endMicCapture(this.txPlaying || this.realtimeMonitorSource !== null);
    void this.updateWakeLock();
    this.emitLifecycle();
  }

  /**
   * Encodes an image to SSTV PCM (and optional WAV bytes) inside the DSP Web Worker.
   */
  encodeImage(options: Omit<EncodeJobOptions, 'sampleRate'> & { sampleRate?: number }): Promise<EncodeJobResult> {
    const sampleRate = options.sampleRate ?? this.getSampleRate();
    return this.worker.encode({
      ...options,
      sampleRate,
    });
  }

  getTxVolume(): number {
    return this.txVolume;
  }

  /**
   * Adjusts live TX speaker playback gain (`0..1`, default `0.5` = 50% on every page load).
   * Updates active playback smoothly in real time without affecting exported WAV amplitude.
   */
  setTxVolume(volume: number): void {
    const clamped = Math.max(0, Math.min(1, Number.isFinite(volume) ? volume : 0.5));
    this.txVolume = clamped;
    if (this.txGainNode && this.ctx) {
      const now = this.ctx.currentTime;
      try {
        this.txGainNode.gain.cancelScheduledValues(now);
        this.txGainNode.gain.setTargetAtTime(clamped, now, 0.015);
      } catch {
        this.txGainNode.gain.value = clamped;
      }
    }
  }

  /**
   * Plays encoded SSTV PCM out through speakers with live scanline progress callbacks
   * aligned to the real hardware audio clock (compensating baseLatency + outputLatency).
   * Calls `ensureAudioContextSync()` synchronously before playback.
   */
  playTxSamples(
    samples: Float32Array,
    sampleRate: number,
    mode: SstvModeSpec,
    options?: { includeVis?: boolean; includeVox?: boolean; volume?: number },
  ): void {
    const includeVis = options?.includeVis ?? true;
    const includeVox = options?.includeVox ?? false;
    this.startTxPlayback(samples, sampleRate, {
      protocol: 'sstv',
      label: mode.name,
      mode,
      headerMs:
        (includeVox ? 800 : 0) + (includeVis ? 910 : 0) + (mode.isScottie ? mode.syncMs : 0),
      durationMs:
        (samples.length / sampleRate) * 1000 ||
        estimateTransmissionMs(mode, { includeVis, includeVox }),
      lineMs: mode.frameMs,
      linesPerFrame: mode.linesPerFrame,
      totalLines: mode.height,
      volume: options?.volume,
    });
  }

  /**
   * Encodes an image into WEFAX PCM (and optional WAV bytes) inside the DSP Web Worker.
   */
  encodeWefaxImage(
    options: Omit<EncodeWefaxJobOptions, 'sampleRate'> & { sampleRate?: number },
  ): Promise<EncodeWefaxJobResult> {
    const sampleRate = options.sampleRate ?? this.getSampleRate();
    return this.worker.encodeWefax({
      ...options,
      sampleRate,
    });
  }

  /**
   * Plays encoded WEFAX PCM out through speakers with live scanline progress aligned
   * to the real hardware audio clock (skipping APT Start + Phasing preamble).
   */
  playWefaxTxSamples(
    samples: Float32Array,
    sampleRate: number,
    meta: {
      ioc: WefaxIoc;
      lpm: WefaxLpm;
      color?: boolean;
      height: number;
      timingPreset: WefaxTimingPreset;
      volume?: number;
    },
  ): void {
    const timing = resolveWefaxTiming(meta.timingPreset);
    const lineMs = getWefaxLineMs(meta.lpm);
    const phasingLines = Math.max(0, Math.round((timing.phasingSec * 1000) / lineMs));
    const isColor = meta.color ?? false;
    this.startTxPlayback(samples, sampleRate, {
      protocol: 'wefax',
      label: isColor
        ? `WEFAX IOC ${meta.ioc} Color · ${meta.lpm} LPM`
        : `WEFAX IOC ${meta.ioc} · ${meta.lpm} LPM`,
      mode: null,
      headerMs: timing.startSec * 1000 + phasingLines * lineMs,
      durationMs: (samples.length / sampleRate) * 1000,
      lineMs: lineMs * (isColor ? 3 : 1),
      linesPerFrame: 1,
      totalLines: meta.height,
      volume: meta.volume,
      segmented: true,
    });
  }

  /**
   * Starts playback of an encoded transmission of any protocol, with progress callbacks aligned to the
   * hardware audio clock. Prepares the audio session synchronously (must run inside the user gesture).
   */
  private startTxPlayback(
    samples: Float32Array,
    sampleRate: number,
    tx: {
      readonly protocol: RadioProtocol;
      readonly label: string;
      readonly mode: SstvModeSpec | null;
      readonly headerMs: number;
      readonly durationMs: number;
      readonly lineMs: number;
      readonly linesPerFrame: number;
      readonly totalLines: number;
      readonly volume?: number;
      /**
       * Schedules long audio in gapless 60-second segments so mobile browsers never allocate a single
       * >100 MB contiguous AudioBuffer (reducing OS underrun & GC risk).
       */
      readonly segmented?: boolean;
    },
  ): void {
    const initialCtx = this.prepareTxPlaybackSync();
    this.stopTxPlayback({ preserveAudioSession: true });

    const volume = tx.volume ?? this.txVolume;
    this.txHeaderMs = tx.headerMs;
    this.txDurationMs = tx.durationMs;
    this.txMode = tx.mode;
    this.txProtocol = tx.protocol;
    this.txLabel = tx.label;
    this.txLineMs = tx.lineMs;
    this.txLinesPerFrame = tx.linesPerFrame;
    this.txTotalLines = tx.totalLines;
    this.txPlaying = true;
    this.txAudioStarted = false;
    const token = ++this.txPlaybackToken;

    if (this.txTailTimer !== null) {
      window.clearTimeout(this.txTailTimer);
      this.txTailTimer = null;
    }
    this.txMonitor.onTxStart();
    this.syncWorkletConfig();
    void this.updateWakeLock();
    this.emitLifecycle();

    const attachAndStart = (activeCtx: AudioContext) => {
      if (!this.txPlaying || this.txPlaybackToken !== token) return;

      const segmentSamples = tx.segmented
        ? Math.max(sampleRate * 10, sampleRate * 60)
        : Math.max(1, samples.length);
      const gain = activeCtx.createGain();
      gain.gain.setValueAtTime(volume, activeCtx.currentTime);
      gain.connect(activeCtx.destination);

      // Every scheduled AudioBufferSourceNode is tracked in `this.txSources` for instant cleanup!
      const startAt = activeCtx.currentTime + (tx.segmented ? 0.02 : 0);
      const scheduledSources: AudioBufferSourceNode[] = [];
      for (let offset = 0; offset < samples.length; offset += segmentSamples) {
        const segment = samples.subarray(offset, offset + segmentSamples);
        const buffer = activeCtx.createBuffer(1, segment.length, sampleRate);
        buffer.getChannelData(0).set(segment);

        const src = activeCtx.createBufferSource();
        src.buffer = buffer;
        src.connect(gain);
        src.start(startAt + offset / sampleRate);
        scheduledSources.push(src);
      }

      const lastSource = scheduledSources[scheduledSources.length - 1] ?? null;
      this.txSources = scheduledSources;
      this.txSource = lastSource;
      this.txGainNode = gain;
      this.txStartedAtCtxTime = startAt;
      this.txAudioStarted = true;

      if (lastSource) {
        lastSource.onended = () => {
          if (this.txSource === lastSource) {
            this.finishTxPlayback();
          }
        };
      }

      this.startTxProgressLoop();
    };

    if (initialCtx.state === 'running') {
      attachAndStart(initialCtx);
      return;
    }

    // AudioContext was suspended/interrupted: wait for synchronous resume() to settle,
    // or recreate a fresh AudioContext if iOS Safari refuses to transition to 'running'.
    initialCtx
      .resume()
      .then(() => {
        if (!this.txPlaying || this.txPlaybackToken !== token) return;
        if ((initialCtx.state as AudioInterruptionState) === 'running') {
          attachAndStart(initialCtx);
          return;
        }
        const fresh = this.createFreshAudioContextSync();
        return fresh.resume().then(() => {
          attachAndStart(fresh);
        });
      })
      .catch(() => {
        if (!this.txPlaying || this.txPlaybackToken !== token) return;
        const fresh = this.createFreshAudioContextSync();
        fresh
          .resume()
          .then(() => attachAndStart(fresh))
          .catch(() => {
            this.needsUserResume = true;
            this.finishTxPlayback();
          });
      });
  }

  stopTxPlayback(options?: { preserveAudioSession?: boolean }): void {
    const preserveAudioSession = options?.preserveAudioSession ?? false;
    this.txPlaybackToken++;
    if (!this.txPlaying && !this.txSource && this.txSources.length === 0) {
      if (!preserveAudioSession && !this.realtimeMonitorSource) {
        this.iosAudioSession.endPlayback();
      }
      return;
    }

    const now = this.ctx?.currentTime ?? 0;
    if (this.txGainNode) {
      try {
        this.txGainNode.gain.cancelScheduledValues(now);
        this.txGainNode.gain.setValueAtTime(0, now);
      } catch {
        // Ignore gain automation errors
      }
    }
    const sourcesToStop =
      this.txSources.length > 0 ? this.txSources : this.txSource ? [this.txSource] : [];
    for (const src of sourcesToStop) {
      src.onended = null;
      try {
        src.stop(0);
      } catch {
        // Already stopped or not yet started
      }
      try {
        src.disconnect();
      } catch {
        // Ignore disconnect errors
      }
    }
    this.txSources = [];
    this.txSource = null;

    if (this.txGainNode) {
      this.txGainNode.disconnect();
      this.txGainNode = null;
    }
    this.finishTxPlayback(preserveAudioSession);
  }

  private finishTxPlayback(preserveAudioSession = false): void {
    const wasPlaying = this.txPlaying;
    this.txPlaying = false;
    this.txAudioStarted = false;
    this.txSources = [];
    this.txSource = null;
    if (!preserveAudioSession && !this.realtimeMonitorSource) {
      this.iosAudioSession.endPlayback();
    }
    if (this.txProgressTimer !== null) {
      window.clearInterval(this.txProgressTimer);
      this.txProgressTimer = null;
    }
    if (wasPlaying) {
      this.txMonitor.onTxEnd(performance.now());
      this.txTailTimer = window.setTimeout(() => {
        this.txTailTimer = null;
        this.emitLifecycle();
      }, this.txMonitor.tailGraceMs + 50);
    }
    this.syncWorkletConfig();
    void this.updateWakeLock();
    this.callbacks.onTxProgress?.({
      isPlaying: false,
      protocol: this.txProtocol,
      label: this.txLabel,
      mode: this.txMode,
      elapsedMs: 0,
      durationMs: this.txDurationMs,
      currentLine: 0,
      totalLines: this.txTotalLines,
    });
    this.emitLifecycle();
  }

  private startTxProgressLoop(): void {
    if (this.txProgressTimer !== null) {
      window.clearInterval(this.txProgressTimer);
    }
    this.txProgressTimer = window.setInterval(() => {
      if (!this.txPlaying || !this.txAudioStarted || !this.ctx || this.txLineMs <= 0) return;
      if (this.ctx.state !== 'running') return;

      const ctxWithOutLatency = this.ctx as AudioContext & { outputLatency?: number };
      const latencyOffsetSec =
        (this.ctx.baseLatency ?? 0) + (ctxWithOutLatency.outputLatency ?? 0);
      const elapsedMs = Math.max(
        0,
        (this.ctx.currentTime - this.txStartedAtCtxTime - latencyOffsetSec) * 1000,
      );
      const videoMs = Math.max(0, elapsedMs - this.txHeaderMs);
      const frameIdx = Math.floor(videoMs / this.txLineMs);
      const currentLine = Math.min(this.txTotalLines, frameIdx * this.txLinesPerFrame);
      this.callbacks.onTxProgress?.({
        isPlaying: true,
        protocol: this.txProtocol,
        label: this.txLabel,
        mode: this.txMode,
        elapsedMs: Math.min(this.txDurationMs, elapsedMs),
        durationMs: this.txDurationMs,
        currentLine,
        totalLines: this.txTotalLines,
      });
    }, 50);
  }

  /**
   * Decodes local audio bytes (.wav / .mp3 / .ogg / .flac) into mono Float32 PCM + sampleRate.
   */
  async decodeAudioFileToPcm(
    arrayBuffer: ArrayBuffer,
    fileName = '',
  ): Promise<{ samples: Float32Array; sampleRate: number }> {
    const lower = fileName.toLowerCase();
    // Try pure TS WAV parser first for exact sample preservation without browser resampling
    if (lower.endsWith('.wav') || isWavMagic(arrayBuffer)) {
      try {
        const wav = decodeWav(new Uint8Array(arrayBuffer));
        return { samples: wav.samples, sampleRate: wav.sampleRate };
      } catch {
        // Fallback to Web Audio decodeAudioData
      }
    }

    const ctx = this.ensureAudioContextSync();
    const audioBuf = await ctx.decodeAudioData(arrayBuffer.slice(0));
    const len = audioBuf.length;
    const mono = new Float32Array(len);
    const channels = audioBuf.numberOfChannels;
    if (channels === 1) {
      mono.set(audioBuf.getChannelData(0));
    } else {
      for (let ch = 0; ch < channels; ch++) {
        const data = audioBuf.getChannelData(ch);
        for (let i = 0; i < len; i++) {
          mono[i] += data[i] / channels;
        }
      }
    }
    return { samples: mono, sampleRate: audioBuf.sampleRate };
  }

  /**
   * High-speed offline audio file decode inside the DSP Web Worker (seconds).
   */
  decodeFileFast(
    samples: Float32Array,
    sampleRate: number,
    options?: {
      manualModeId?: string;
      onProgress?: (progress: number, status: DecoderStatus) => void;
    },
  ): Promise<SerializedFrameSummary | null> {
    return this.worker.decodeOffline(samples, sampleRate, options);
  }

  /**
   * 1x Real-time simulated reception for local audio files OR one-click internal software loopback.
   * Streams PCM into the RX Worker at true 1x timing so live scanlines & spectrum/waterfall animate.
   */
  startRealtimeStreamDecode(
    samples: Float32Array,
    sampleRate: number,
    options?: {
      monitorAudio?: boolean;
      isSoftwareLoopback?: boolean;
      manualModeId?: string;
    },
  ): void {
    const monitorAudio = options?.monitorAudio ?? false;
    const isSoftwareLoopback = options?.isSoftwareLoopback ?? false;

    if (monitorAudio) {
      this.prepareTxPlaybackSync();
    }

    this.stopRealtimeStream({ preserveAudioSession: monitorAudio });
    if (this.micActive) {
      this.stopMicCapture();
    }

    this.rxWorkerSampleRate = sampleRate;
    this.worker.initRx(sampleRate, !options?.manualModeId);
    if (options?.manualModeId) {
      const mode = getModeById(options.manualModeId);
      if (mode) this.worker.forceStartRx(mode.id);
    }

    this.streamInRealtime(samples, sampleRate, monitorAudio, isSoftwareLoopback);
  }

  /** Feeds PCM into the receiver at true 1x timing until it ends or `stopRealtimeStream` is called. */
  private streamInRealtime(
    samples: Float32Array,
    sampleRate: number,
    monitorAudio: boolean,
    isSoftwareLoopback: boolean,
  ): void {
    if (monitorAudio && this.ctx) {
      const buf = this.ctx.createBuffer(1, samples.length, sampleRate);
      buf.getChannelData(0).set(samples);
      const src = this.ctx.createBufferSource();
      src.buffer = buf;
      src.connect(this.ctx.destination);
      src.start();
      this.realtimeMonitorSource = src;
    }

    this.realtimeActive = true;
    void this.updateWakeLock();
    this.emitLifecycle();

    const startWallMs = performance.now();
    let sampleCursor = 0;
    const chunkSamples = Math.max(1024, Math.round(sampleRate * 0.045));

    this.realtimeTimer = window.setInterval(() => {
      if (!this.realtimeActive) return;
      const elapsedSec = (performance.now() - startWallMs) / 1000;
      const targetSample = Math.min(samples.length, Math.floor(elapsedSec * sampleRate));

      while (sampleCursor < targetSample) {
        const end = Math.min(targetSample, sampleCursor + chunkSamples);
        const slice = samples.slice(sampleCursor, end);
        sampleCursor = end;
        this.pushRx(slice, isSoftwareLoopback);
      }

      if (sampleCursor >= samples.length) {
        this.worker.flushRx();
        if (this.rxProtocol === 'avoxa') this.avoxa.flushRx();
        this.stopRealtimeStream();
      }
    }, 30);
  }

  stopRealtimeStream(options?: { preserveAudioSession?: boolean }): void {
    const preserveAudioSession = options?.preserveAudioSession ?? false;
    this.realtimeActive = false;
    if (this.realtimeTimer !== null) {
      window.clearInterval(this.realtimeTimer);
      this.realtimeTimer = null;
    }
    if (this.realtimeMonitorSource) {
      try {
        this.realtimeMonitorSource.stop();
      } catch {
        // Ignore already stopped
      }
      this.realtimeMonitorSource.disconnect();
      this.realtimeMonitorSource = null;
    }
    if (!preserveAudioSession && !this.txPlaying) {
      this.iosAudioSession.endPlayback();
    }
    void this.updateWakeLock();
    this.emitLifecycle();
  }

  /**
   * One-click pure-software internal Loopback test (desktop Simultaneous Mode convenience).
   */
  async runSoftwareLoopback(
    image: ImageBuffer,
    modeId: string,
    options?: {
      sharpenStrength?: number;
      resampleMethod?: ResampleMethod;
      includeVis?: boolean;
      realtime?: boolean;
      onProgress?: (progress: number, status: DecoderStatus) => void;
    },
  ): Promise<SerializedFrameSummary | null> {
    const sampleRate = this.getSampleRate();
    const encoded = await this.worker.encode({
      image,
      modeId,
      sampleRate,
      includeVis: options?.includeVis ?? true,
      includeVox: false,
      sharpenStrength: options?.sharpenStrength ?? 0,
      resampleMethod: options?.resampleMethod,
      createWav: false,
    });

    if (options?.realtime) {
      this.startRealtimeStreamDecode(encoded.samples, encoded.sampleRate, {
        monitorAudio: false,
        isSoftwareLoopback: true,
      });
      return null;
    }

    const decoded = await this.worker.decodeOffline(encoded.samples, encoded.sampleRate, {
      onProgress: options?.onProgress,
    });
    if (decoded) {
      const loopbackSummary: SerializedFrameSummary = {
        ...decoded,
        isSoftwareLoopback: true,
      };
      this.callbacks.onRxFrameComplete?.({
        frame: loopbackSummary,
        isTxMonitor: false,
        disposition: 'auto-capture',
        timestamp: Date.now(),
      });
      return loopbackSummary;
    }
    return null;
  }

  /**
   * Lossless post-decode Slant / Horizontal Phase redraw from Worker-cached raw frequencies.
   */
  redrawFrame(frameId: string, adjustments: RedrawAdjustments): Promise<ImageBuffer> {
    return this.worker.redrawFrame(frameId, adjustments);
  }

  /**
   * One-click automatic Slant & Phase rescue on a completed frame.
   */
  autoSlantFrame(
    frameId: string,
    verticalShiftRows = 0,
  ): Promise<{ slantPpm: number; phaseMs: number; image: ImageBuffer }> {
    return this.worker.autoSlant(frameId, verticalShiftRows);
  }

  evictFrame(frameId: string): void {
    this.worker.evictFrame(frameId);
  }

  // ---- WEFAX Decode / Loopback / Redraw ----
  decodeWefaxFileFast(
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
    return this.worker.decodeWefaxOffline(samples, sampleRate, options);
  }

  startWefaxRealtimeStreamDecode(
    samples: Float32Array,
    sampleRate: number,
    options: {
      ioc: WefaxIoc;
      lpm: WefaxLpm;
      color?: boolean;
      autoApt: boolean;
      forceManual?: boolean;
      monitorAudio?: boolean;
      isSoftwareLoopback?: boolean;
    },
  ): void {
    const monitorAudio = options.monitorAudio ?? false;
    const isSoftwareLoopback = options.isSoftwareLoopback ?? false;
    if (monitorAudio) {
      this.prepareTxPlaybackSync();
    }

    this.stopRealtimeStream({ preserveAudioSession: monitorAudio });
    if (this.micActive) {
      this.stopMicCapture();
    }

    this.rxProtocol = 'wefax';
    this.wefaxIoc = options.ioc;
    this.wefaxLpm = options.lpm;
    this.wefaxColor = options.color ?? false;
    this.wefaxAutoApt = options.autoApt;
    this.rxWorkerSampleRate = sampleRate;
    this.worker.setRxProtocol('wefax', {
      sampleRate,
      wefaxIoc: options.ioc,
      wefaxLpm: options.lpm,
      wefaxColor: this.wefaxColor,
      wefaxAutoApt: options.forceManual ? false : options.autoApt,
    });
    this.worker.resetWefax();
    if (options.forceManual) {
      this.worker.forceStartWefax(options.ioc, options.lpm, this.wefaxColor);
    }

    this.streamInRealtime(samples, sampleRate, monitorAudio, isSoftwareLoopback);
  }

  async runWefaxSoftwareLoopback(
    options: Omit<EncodeWefaxJobOptions, 'sampleRate' | 'createWav'>,
  ): Promise<SerializedWefaxFrameSummary | null> {
    const sampleRate = this.getSampleRate();
    const encoded = await this.worker.encodeWefax({
      ...options,
      sampleRate,
      createWav: false,
    });
    const decoded = await this.worker.decodeWefaxOffline(encoded.samples, encoded.sampleRate, {
      ioc: options.ioc,
      lpm: options.lpm,
      color: options.color ?? false,
      autoApt: true,
    });
    if (decoded) {
      const summary: SerializedWefaxFrameSummary = {
        ...decoded,
        isSoftwareLoopback: true,
      };
      this.callbacks.onWefaxFrameComplete?.({
        frame: summary,
        isTxMonitor: false,
        disposition: 'auto-capture',
        timestamp: Date.now(),
      });
      return summary;
    }
    return null;
  }

  redrawWefaxFrame(frameId: string, adjustments: WefaxRedrawAdjustments): Promise<ImageBuffer> {
    return this.worker.redrawWefaxFrame(frameId, adjustments);
  }

  autoSlantWefaxFrame(
    frameId: string,
    phaseMs: number,
    splitPhase?: WefaxSplitPhase | null,
    colorLineShift?: WefaxColorLineShift,
  ): Promise<{ slantPpm: number; applied: boolean; inlierPairs: number; image: ImageBuffer }> {
    return this.worker.autoSlantWefax(frameId, phaseMs, splitPhase, colorLineShift);
  }

  evictWefaxFrame(frameId: string): void {
    this.worker.evictWefaxFrame(frameId);
  }

  // ---- AVOXA Encode / Decode / Loopback / Redraw ----
  encodeAvoxaImage(
    options: Omit<AvoxaEncodeJob, 'sampleRate'> & { sampleRate?: number },
  ): Promise<AvoxaEncodeJobResult> {
    return this.avoxa.encode({ ...options, sampleRate: options.sampleRate ?? this.getSampleRate() });
  }

  playAvoxaTxSamples(samples: Float32Array, sampleRate: number, mode: AvoxaModeSpec): void {
    const durationMs = (samples.length / sampleRate) * 1000;
    this.startTxPlayback(samples, sampleRate, {
      protocol: 'avoxa',
      label: mode.name,
      mode: null,
      // Every frame refines the whole picture, so progress counts frames instead of scan lines
      headerMs: durationMs - mode.totalFrames * AVOXA_FRAME_MS,
      durationMs,
      lineMs: AVOXA_FRAME_MS,
      linesPerFrame: 1,
      totalLines: mode.totalFrames,
      segmented: true,
    });
  }

  /** Decodes every transmission in a recording, in order. */
  decodeAvoxaFileFast(
    samples: Float32Array,
    sampleRate: number,
    onProgress?: (progress: number) => void,
  ): Promise<{ readonly frames: AvoxaReceivedFrame[]; readonly unsupported: boolean }> {
    return this.avoxa.decodeOffline(samples, sampleRate, { onProgress });
  }

  startAvoxaRealtimeStreamDecode(
    samples: Float32Array,
    sampleRate: number,
    options?: { monitorAudio?: boolean },
  ): void {
    const monitorAudio = options?.monitorAudio ?? false;
    if (monitorAudio) {
      this.prepareTxPlaybackSync();
    }
    this.stopRealtimeStream({ preserveAudioSession: monitorAudio });
    if (this.micActive) {
      this.stopMicCapture();
    }
    this.rxProtocol = 'avoxa';
    this.rxWorkerSampleRate = sampleRate;
    this.worker.setRxProtocol('avoxa', { sampleRate });
    this.avoxa.initRx(sampleRate);
    this.streamInRealtime(samples, sampleRate, monitorAudio, false);
  }

  async runAvoxaSoftwareLoopback(
    options: Omit<AvoxaEncodeJob, 'sampleRate' | 'createWav'>,
  ): Promise<AvoxaReceivedFrame | null> {
    const encoded = await this.encodeAvoxaImage({ ...options, createWav: false });
    const { frames } = await this.avoxa.decodeOffline(encoded.samples, encoded.sampleRate, {
      isSoftwareLoopback: true,
    });
    const frame = frames[0];
    if (!frame) return null;
    this.callbacks.onAvoxaFrameComplete?.({
      frame,
      isTxMonitor: false,
      disposition: 'auto-capture',
      timestamp: Date.now(),
    });
    return frame;
  }

  redrawAvoxaFrame(frameId: string, adjustments: AvoxaRedrawAdjustments): Promise<ImageBuffer> {
    return this.avoxa.redraw(frameId, adjustments);
  }

  /** Slow final redraw; `null` if it was cancelled. */
  restoreAvoxaFrame(frameId: string, adjustments: AvoxaRedrawAdjustments): Promise<ImageBuffer | null> {
    return this.avoxa.restore(frameId, adjustments);
  }

  cancelAvoxaRestore(frameId: string): void {
    this.avoxa.cancelRestore(frameId);
  }

  setAvoxaAutoRestore(enabled: boolean): void {
    this.avoxa.autoRestore = enabled;
  }

  evictAvoxaFrame(frameId: string): void {
    this.avoxa.evict(frameId);
  }

  dispose(): void {
    this.stopTxPlayback();
    this.stopMicCapture();
    this.stopRealtimeStream();
    if (this.txTailTimer !== null) {
      window.clearTimeout(this.txTailTimer);
      this.txTailTimer = null;
    }
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.boundVisibilityChange);
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('pagehide', this.boundPageHide);
    }
    this.wakeLock.dispose();
    this.iosAudioSession.dispose();
    this.worker.terminate();
    this.avoxa.terminate();
    if (this.ctx && this.ctx.state !== 'closed') {
      void this.ctx.close();
    }
    this.ctx = null;
  }

  private syncWorkletConfig(): void {
    if (!this.rxWorkletNode) return;
    const muted =
      this.workspaceMode === 'simultaneous' && this.txMuteRx && this.txPlaying;
    this.rxWorkletNode.port.postMessage({
      type: 'config',
      gain: this.inputGain,
      muted,
    });
  }

  private async updateWakeLock(): Promise<void> {
    const active = this.txPlaying || this.micActive || this.realtimeActive;
    await this.wakeLock.setActive(active);
  }

  private async handleVisibilityOrStateChange(): Promise<void> {
    if (!this.ctx) return;
    const state = this.ctx.state as AudioInterruptionState;
    const isSessionActive = this.micActive || this.txPlaying || this.realtimeActive;
    const isVisible =
      typeof document === 'undefined' ? true : document.visibilityState === 'visible';

    const action = evaluateAudioRecoveryAction(state, isSessionActive, isVisible);
    if (action === 'auto-resume') {
      try {
        await this.ctx.resume();
        const postState = this.ctx.state as AudioInterruptionState;
        this.needsUserResume = postState !== 'running';
      } catch {
        this.needsUserResume = true;
      }
    } else if (state === 'running') {
      this.needsUserResume = false;
    }
    this.emitLifecycle();
  }

  private emitLifecycle(): void {
    this.callbacks.onLifecycleChange?.(this.getLifecycleState());
  }
}

function isWavMagic(buf: ArrayBuffer): boolean {
  if (buf.byteLength < 12) return false;
  const u8 = new Uint8Array(buf, 0, 12);
  return (
    u8[0] === 0x52 && // R
    u8[1] === 0x49 && // I
    u8[2] === 0x46 && // F
    u8[3] === 0x46 && // F
    u8[8] === 0x57 && // W
    u8[9] === 0x41 && // A
    u8[10] === 0x56 && // V
    u8[11] === 0x45 // E
  );
}
