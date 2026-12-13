import { useCallback, useEffect, useRef, useState } from 'react';
import { SstvAudioEngine } from '../audio';
import type {
  AudioInputDeviceInfo,
  AudioLifecycleState,
  CompletedCaptureEvent,
  CompletedWefaxCaptureEvent,
  RadioProtocol,
  ScanLinePatch,
  SpectrumFrame,
  TxPlaybackState,
  WefaxScanLinePatch,
  WorkspaceMode,
} from '../audio';
import { WEFAX_MAX_LINES, getWefaxLineMs, getWefaxWidth } from '../dsp';
import type {
  DecoderStatus,
  ImageBuffer,
  SstvModeSpec,
  WefaxColorLineShift,
  WefaxDecoderStatus,
  WefaxIoc,
  WefaxLpm,
  WefaxSplitPhase,
} from '../dsp';
import { formatMessage, useI18n } from '../i18n';
import {
  buildExportFilename,
  ensurePixelWatermarkFontLoaded,
  renderExportDataUrl,
  useWatermarkSettings,
} from '../settings';
import type { ExportCanvasResult, WatermarkMetadata, WatermarkSettings } from '../settings';

export interface WefaxCaptureMeta {
  readonly ioc: WefaxIoc;
  readonly lpm: WefaxLpm;
  readonly color: boolean;
  readonly aptStartDetected: boolean;
  readonly aptStopDetected: boolean;
  readonly phasingLocked: boolean;
  readonly phasingInverted: boolean;
}

export interface CapturedGalleryItem {
  readonly frameId: string;
  readonly protocol: RadioProtocol;
  readonly mode: SstvModeSpec;
  readonly wefaxMeta?: WefaxCaptureMeta;
  readonly image: ImageBuffer;
  readonly previewUrl: string;
  readonly timestamp: number;
  readonly syncQuality: number;
  readonly slantPpm: number;
  readonly phaseMs: number;
  readonly verticalShiftRows: number;
  readonly splitPhase?: WefaxSplitPhase | null;
  readonly colorLineShift?: WefaxColorLineShift;
  readonly frequencyOffsetHz: number;
  readonly visDetected: boolean;
  readonly visParityOk: boolean | null;
  readonly isTxMonitor: boolean;
}

export function buildWefaxDisplayMode(
  ioc: WefaxIoc,
  lpm: WefaxLpm,
  height: number,
  color = false,
): SstvModeSpec {
  const width = getWefaxWidth(ioc);
  const lineMs = getWefaxLineMs(lpm);
  return {
    id: color ? `wefax-${ioc}c-${lpm}` : `wefax-${ioc}-${lpm}`,
    name: color ? `WEFAX IOC ${ioc} Color · ${lpm} LPM` : `WEFAX IOC ${ioc} · ${lpm} LPM`,
    shortName: color ? `WF${ioc}C` : `WF${ioc}`,
    family: 'robot-bw',
    visCode: 0,
    width,
    height: Math.max(1, height),
    linesPerFrame: 1,
    aspectRatio: width / Math.max(1, height),
    colorEncoding: color ? 'rgb' : 'bw',
    syncMs: 0,
    porchMs: 0,
    separatorMs: 0,
    separatorPorchMs: 0,
    channelMs: lineMs,
    chromaMs: 0,
    frameMs: lineMs,
  };
}

let sharedThumbSrcCanvas: HTMLCanvasElement | null = null;
let sharedThumbDstCanvas: HTMLCanvasElement | null = null;

/**
 * Generates a lightweight downscaled JPEG thumbnail data URL (`<= 360 px`) in `< 2 ms`
 * for gallery cards, avoiding synchronous multi-megapixel PNG zlib compression on the main thread.
 */
export function imageBufferToThumbnailUrl(image: ImageBuffer, maxDim = 360): string {
  if (typeof document === 'undefined' || image.width <= 0 || image.height <= 0) {
    return '';
  }
  if (!sharedThumbSrcCanvas) {
    sharedThumbSrcCanvas = document.createElement('canvas');
  }
  if (
    sharedThumbSrcCanvas.width !== image.width ||
    sharedThumbSrcCanvas.height !== image.height
  ) {
    sharedThumbSrcCanvas.width = image.width;
    sharedThumbSrcCanvas.height = image.height;
  }
  const srcCtx = sharedThumbSrcCanvas.getContext('2d');
  if (!srcCtx) return '';

  srcCtx.putImageData(
    new ImageData(new Uint8ClampedArray(image.data), image.width, image.height),
    0,
    0,
  );

  const longest = Math.max(image.width, image.height);
  if (longest <= maxDim) {
    return sharedThumbSrcCanvas.toDataURL('image/jpeg', 0.88);
  }

  const scale = maxDim / longest;
  const dstW = Math.max(1, Math.round(image.width * scale));
  const dstH = Math.max(1, Math.round(image.height * scale));
  if (!sharedThumbDstCanvas) {
    sharedThumbDstCanvas = document.createElement('canvas');
  }
  if (sharedThumbDstCanvas.width !== dstW || sharedThumbDstCanvas.height !== dstH) {
    sharedThumbDstCanvas.width = dstW;
    sharedThumbDstCanvas.height = dstH;
  }
  const dstCtx = sharedThumbDstCanvas.getContext('2d');
  if (!dstCtx) {
    return sharedThumbSrcCanvas.toDataURL('image/jpeg', 0.85);
  }
  dstCtx.imageSmoothingEnabled = true;
  dstCtx.imageSmoothingQuality = 'medium';
  dstCtx.drawImage(sharedThumbSrcCanvas, 0, 0, dstW, dstH);
  return sharedThumbDstCanvas.toDataURL('image/jpeg', 0.88);
}

export function resolveProtocolUpscaleFactor(
  protocol: RadioProtocol | undefined,
  settings?: WatermarkSettings,
): number {
  if (!settings) return 1;
  const cfg = protocol === 'wefax' ? settings.wefaxUpscale : settings.sstvUpscale;
  return cfg.enabled ? cfg.factor : 1;
}

export function imageBufferToDataUrl(
  image: ImageBuffer,
  options?: {
    format?: 'image/png' | 'image/jpeg';
    quality?: number;
    forceAspect43?: boolean;
    upscaleFactor?: number;
    watermark?: {
      readonly settings: WatermarkSettings;
      readonly meta: WatermarkMetadata;
    } | null;
  },
): string {
  return renderExportDataUrl(image, options).dataUrl;
}

export function triggerImageDownload(
  item: { protocol?: RadioProtocol; mode: SstvModeSpec; image: ImageBuffer; timestamp: number },
  format: 'png' | 'jpg' = 'png',
  forceAspect43 = false,
  watermarkSettings?: WatermarkSettings,
): ExportCanvasResult {
  const mime = format === 'jpg' ? 'image/jpeg' : 'image/png';
  const upscaleFactor = resolveProtocolUpscaleFactor(item.protocol, watermarkSettings);
  const res = renderExportDataUrl(item.image, {
    format: mime,
    quality: format === 'jpg' ? 0.92 : undefined,
    forceAspect43: item.protocol === 'wefax' ? false : forceAspect43,
    upscaleFactor,
    watermark: watermarkSettings
      ? {
          settings: watermarkSettings,
          meta: {
            modeName: item.mode.name,
            timestamp: item.timestamp,
          },
        }
      : null,
  });
  const a = document.createElement('a');
  a.href = res.dataUrl;
  a.download = buildExportFilename({
    prefix: item.protocol === 'wefax' ? 'wefax' : 'sstv',
    modeTag: item.mode.shortName,
    timestamp: item.timestamp,
    ext: format,
    order: watermarkSettings?.filenameOrder,
  });
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  return res;
}

const INITIAL_LIFECYCLE: AudioLifecycleState = {
  contextState: 'suspended',
  sampleRate: 48000,
  micActive: false,
  txPlaying: false,
  realtimeFileActive: false,
  isTxMonitorActive: false,
  needsUserResume: false,
  wakeLockActive: false,
  secureContext: typeof window !== 'undefined' ? window.isSecureContext : true,
  lastError: null,
};

const INITIAL_RX_STATUS: DecoderStatus = {
  state: 'idle',
  syncState: 'searching',
  mode: null,
  visDetected: false,
  visParityOk: null,
  currentLine: 0,
  totalLines: 0,
  slantPpm: 0,
  frequencyOffsetHz: 0,
  syncQuality: 0,
};

const INITIAL_TX_PROGRESS: TxPlaybackState = {
  isPlaying: false,
  mode: null,
  elapsedMs: 0,
  durationMs: 0,
  currentLine: 0,
  totalLines: 0,
};

const INITIAL_WEFAX_STATUS: WefaxDecoderStatus = {
  state: 'idle',
  ioc: 576,
  lpm: 120,
  color: false,
  width: 1809,
  currentLine: 0,
  maxLines: WEFAX_MAX_LINES,
  aptToneHz: null,
  phasingLocked: false,
  phasingLinesMatched: 0,
  phasingInverted: false,
  slantPpm: 0,
  stopDetected: false,
};

export function useSstvSession(isMobile: boolean) {
  const { t } = useI18n();
  const { settings: watermarkSettings } = useWatermarkSettings();
  const [protocol, setProtocolState] = useState<RadioProtocol>('sstv');
  const [workspaceMode, setWorkspaceModeState] = useState<WorkspaceMode>('decode');
  const [audioState, setAudioState] = useState<AudioLifecycleState>(INITIAL_LIFECYCLE);
  const [txProgress, setTxProgress] = useState<TxPlaybackState>(INITIAL_TX_PROGRESS);
  const [rxStatus, setRxStatus] = useState<DecoderStatus>(INITIAL_RX_STATUS);
  const [wefaxStatus, setWefaxStatus] = useState<WefaxDecoderStatus>(INITIAL_WEFAX_STATUS);
  const [wefaxIoc, setWefaxIocState] = useState<WefaxIoc>(576);
  const [wefaxColor, setWefaxColorState] = useState(false);
  const [wefaxLpm, setWefaxLpmState] = useState<WefaxLpm>(120);
  const [wefaxAutoApt, setWefaxAutoAptState] = useState(true);
  const [autoVis, setAutoVisState] = useState(true);
  const [txMuteRx, setTxMuteRxState] = useState(false);
  const [inputGain, setInputGainState] = useState(1.0);
  const [autoSave, setAutoSave] = useState(false);
  const [inputDevices, setInputDevices] = useState<AudioInputDeviceInfo[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState('');
  const [gallery, setGallery] = useState<CapturedGalleryItem[]>([]);
  const [pendingConfirm, setPendingConfirm] = useState<CapturedGalleryItem | null>(null);
  const [activeRxDimensions, setActiveRxDimensions] = useState<{ width: number; height: number }>({
    width: 320,
    height: 240,
  });
  const [replyImageUrl, setReplyImageUrl] = useState<string | null>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const autoSaveRef = useRef(autoSave);
  autoSaveRef.current = autoSave;
  const watermarkSettingsRef = useRef(watermarkSettings);
  watermarkSettingsRef.current = watermarkSettings;

  // Subscriber refs for zero-React-overhead 60fps canvas updates
  const spectrumListenersRef = useRef(new Set<(frame: SpectrumFrame) => void>());
  const scanPatchListenersRef = useRef(new Set<(patch: ScanLinePatch) => void>());
  const liveCanvasResetListenersRef = useRef(new Set<(w: number, h: number) => void>());
  const wefaxScanPatchListenersRef = useRef(new Set<(patch: WefaxScanLinePatch) => void>());
  const wefaxCanvasResetListenersRef = useRef(new Set<(width: number) => void>());

  const engineRef = useRef<SstvAudioEngine | null>(null);
  const thumbTimersRef = useRef(new Map<string, number>());

  const showToast = useCallback((msg: string) => {
    setToastMessage(msg);
  }, []);

  useEffect(() => {
    if (!toastMessage) return;
    const t = window.setTimeout(() => setToastMessage(null), 3200);
    return () => window.clearTimeout(t);
  }, [toastMessage]);

  const handleCompletedCapture = useCallback((event: CompletedCaptureEvent) => {
    const { frame, isTxMonitor, disposition, timestamp } = event;
    // TX Monitor frames NEVER auto-capture, NEVER open confirm modal,
    // NEVER join gallery automatically, and NEVER trigger Auto-Save.
    if (disposition === 'monitor-only') {
      return;
    }

    const previewUrl = imageBufferToThumbnailUrl(frame.image);
    const item: CapturedGalleryItem = {
      frameId: frame.frameId,
      protocol: 'sstv',
      mode: frame.mode,
      image: frame.image,
      previewUrl,
      timestamp,
      syncQuality: frame.syncQuality,
      slantPpm: frame.slantPpm,
      phaseMs: frame.phaseMs,
      verticalShiftRows: 0,
      frequencyOffsetHz: frame.frequencyOffsetHz,
      visDetected: frame.visDetected,
      visParityOk: frame.visParityOk,
      isTxMonitor,
    };

    setGallery((prev) => [item, ...prev].slice(0, 24));
    setPendingConfirm(item);

    if (autoSaveRef.current) {
      const wm = watermarkSettingsRef.current;
      const runAutoDownload = () => {
        const res = triggerImageDownload(item, 'png', false, wm);
        if (res.clamped) {
          showToast(
            formatMessage(t.modal.toastUpscaleClamped, {
              requested: res.requestedFactor,
              effective: res.effectiveFactor,
            }),
          );
        }
      };
      if (wm.enabled && wm.fontStyle === 'pixel') {
        void ensurePixelWatermarkFontLoaded().then(runAutoDownload);
      } else {
        runAutoDownload();
      }
    }
  }, [showToast, t.modal.toastUpscaleClamped]);

  const handleCompletedWefaxCapture = useCallback((event: CompletedWefaxCaptureEvent) => {
    const { frame, isTxMonitor, disposition, timestamp } = event;
    if (disposition === 'monitor-only') return;

    const previewUrl = imageBufferToThumbnailUrl(frame.image);
    const item: CapturedGalleryItem = {
      frameId: frame.frameId,
      protocol: 'wefax',
      mode: buildWefaxDisplayMode(frame.ioc, frame.lpm, frame.image.height, frame.color),
      wefaxMeta: {
        ioc: frame.ioc,
        lpm: frame.lpm,
        color: frame.color,
        aptStartDetected: frame.aptStartDetected,
        aptStopDetected: frame.aptStopDetected,
        phasingLocked: frame.phasingLocked,
        phasingInverted: frame.phasingInverted,
      },
      image: frame.image,
      previewUrl,
      timestamp,
      syncQuality: frame.phasingLocked ? 1 : 0,
      slantPpm: frame.slantPpm,
      phaseMs: frame.phaseMs,
      verticalShiftRows: 0,
      colorLineShift: 0,
      frequencyOffsetHz: 0,
      visDetected: frame.aptStartDetected,
      visParityOk: frame.aptStartDetected ? true : null,
      isTxMonitor,
    };

    setGallery((prev) => [item, ...prev].slice(0, 24));
    setPendingConfirm(item);

    if (autoSaveRef.current) {
      const wm = watermarkSettingsRef.current;
      const runAutoDownload = () => {
        const res = triggerImageDownload(item, 'png', false, wm);
        if (res.clamped) {
          showToast(
            formatMessage(t.modal.toastUpscaleClamped, {
              requested: res.requestedFactor,
              effective: res.effectiveFactor,
            }),
          );
        }
      };
      if (wm.enabled && wm.fontStyle === 'pixel') {
        void ensurePixelWatermarkFontLoaded().then(runAutoDownload);
      } else {
        runAutoDownload();
      }
    }
  }, [showToast, t.modal.toastUpscaleClamped]);

  if (!engineRef.current) {
    engineRef.current = new SstvAudioEngine({
      onLifecycleChange: (state) => setAudioState(state),
      onTxProgress: (p) => setTxProgress(p),
      onSpectrum: (frame) => {
        for (const fn of spectrumListenersRef.current) fn(frame);
      },
      onRxStatus: (status) => setRxStatus(status),
      onRxModeDetected: (mode) => {
        setActiveRxDimensions({ width: mode.width, height: mode.height });
        for (const fn of liveCanvasResetListenersRef.current) fn(mode.width, mode.height);
      },
      onRxScanPatch: (patch) => {
        for (const fn of scanPatchListenersRef.current) fn(patch);
      },
      onRxFrameComplete: (ev) => handleCompletedCapture(ev),
      onWefaxStatus: (status) => {
        setWefaxStatus((prev) => {
          if (
            (prev.state !== 'receiving' && status.state === 'receiving') ||
            (status.state === 'receiving' && prev.width !== status.width)
          ) {
            for (const fn of wefaxCanvasResetListenersRef.current) fn(status.width);
          }
          return status;
        });
      },
      onWefaxScanPatch: (patch) => {
        for (const fn of wefaxScanPatchListenersRef.current) fn(patch);
      },
      onWefaxFrameComplete: (ev) => handleCompletedWefaxCapture(ev),
      onAudioDropout: (gapMs) =>
        showToast(formatMessage(t.wefax.toastAudioDropout, { ms: Math.round(gapMs) })),
      onError: (msg) => showToast(msg),
    });
  }

  useEffect(() => {
    const engine = engineRef.current;
    const timers = thumbTimersRef.current;
    return () => {
      for (const timerId of timers.values()) {
        window.clearTimeout(timerId);
      }
      timers.clear();
      engine?.dispose();
      engineRef.current = null;
    };
  }, []);

  // Enforce mobile breakpoint fallback & exclusive audio release when viewport changes
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) return;
    const safeMode = engine.applyWorkspaceMode(workspaceMode, isMobile);
    if (safeMode !== workspaceMode) {
      setWorkspaceModeState(safeMode);
    }
  }, [isMobile, workspaceMode]);

  const setWorkspaceMode = useCallback(
    (requested: WorkspaceMode) => {
      const engine = engineRef.current;
      if (!engine) return;
      const next = engine.applyWorkspaceMode(requested, isMobile);
      setWorkspaceModeState(next);
    },
    [isMobile],
  );

  const refreshDevices = useCallback(async () => {
    const engine = engineRef.current;
    if (!engine) return;
    const list = await engine.enumerateAudioInputs();
    setInputDevices(list);
  }, []);

  const setProtocol = useCallback((nextProtocol: RadioProtocol) => {
    setProtocolState(nextProtocol);
    engineRef.current?.setRxProtocol(nextProtocol);
  }, []);

  const setWefaxIoc = useCallback((nextIoc: WefaxIoc) => {
    setWefaxIocState(nextIoc);
    engineRef.current?.configureWefaxRx({ ioc: nextIoc });
  }, []);

  const setWefaxMode = useCallback((nextIoc: WefaxIoc, nextColor: boolean) => {
    setWefaxIocState(nextIoc);
    setWefaxColorState(nextColor);
    engineRef.current?.configureWefaxRx({ ioc: nextIoc, color: nextColor });
  }, []);

  const setWefaxLpm = useCallback((nextLpm: WefaxLpm) => {
    setWefaxLpmState(nextLpm);
    engineRef.current?.configureWefaxRx({ lpm: nextLpm });
  }, []);

  const setWefaxAutoApt = useCallback((enabled: boolean) => {
    setWefaxAutoAptState(enabled);
    engineRef.current?.configureWefaxRx({ autoApt: enabled });
  }, []);

  const setAutoVis = useCallback((enabled: boolean) => {
    setAutoVisState(enabled);
    engineRef.current?.setAutoVis(enabled);
  }, []);

  const setTxMuteRx = useCallback((enabled: boolean) => {
    setTxMuteRxState(enabled);
    engineRef.current?.setTxMuteRx(enabled);
  }, []);

  const setInputGain = useCallback((gain: number) => {
    setInputGainState(gain);
    engineRef.current?.setInputGain(gain);
  }, []);

  const subscribeSpectrum = useCallback((listener: (frame: SpectrumFrame) => void) => {
    spectrumListenersRef.current.add(listener);
    return () => {
      spectrumListenersRef.current.delete(listener);
    };
  }, []);

  const subscribeScanPatch = useCallback((listener: (patch: ScanLinePatch) => void) => {
    scanPatchListenersRef.current.add(listener);
    return () => {
      scanPatchListenersRef.current.delete(listener);
    };
  }, []);

  const subscribeLiveCanvasReset = useCallback((listener: (w: number, h: number) => void) => {
    liveCanvasResetListenersRef.current.add(listener);
    return () => {
      liveCanvasResetListenersRef.current.delete(listener);
    };
  }, []);

  const subscribeWefaxScanPatch = useCallback(
    (listener: (patch: WefaxScanLinePatch) => void) => {
      wefaxScanPatchListenersRef.current.add(listener);
      return () => {
        wefaxScanPatchListenersRef.current.delete(listener);
      };
    },
    [],
  );

  const subscribeWefaxCanvasReset = useCallback((listener: (width: number) => void) => {
    wefaxCanvasResetListenersRef.current.add(listener);
    return () => {
      wefaxCanvasResetListenersRef.current.delete(listener);
    };
  }, []);

  const manualCaptureCurrent = useCallback(
    (fallbackCanvas: HTMLCanvasElement | null) => {
      const engine = engineRef.current;
      if (!engine) return;
      // If actively receiving OR scanning in Free-run with decoded lines, capture from Worker
      // so rawFrequencies are preserved for lossless post-capture Slant & Horizontal Phase rescue!
      if (
        rxStatus.state === 'receiving' ||
        (rxStatus.state === 'freerun' && rxStatus.currentLine > 0)
      ) {
        engine.stopAndCaptureRx();
        return;
      }
      if (!fallbackCanvas || fallbackCanvas.width === 0 || fallbackCanvas.height === 0) return;
      const ctx = fallbackCanvas.getContext('2d');
      if (!ctx) return;
      const imgData = ctx.getImageData(0, 0, fallbackCanvas.width, fallbackCanvas.height);
      const mode = rxStatus.mode;
      if (!mode) {
        showToast(t.session.toastNoFrameToCapture);
        return;
      }
      const image: ImageBuffer = {
        width: imgData.width,
        height: imgData.height,
        data: imgData.data,
      };
      const item: CapturedGalleryItem = {
        frameId: `manual-${Date.now()}`,
        protocol: 'sstv',
        mode,
        image,
        previewUrl: imageBufferToThumbnailUrl(image),
        timestamp: Date.now(),
        syncQuality: rxStatus.syncQuality,
        slantPpm: rxStatus.slantPpm,
        phaseMs: 0,
        verticalShiftRows: 0,
        frequencyOffsetHz: rxStatus.frequencyOffsetHz,
        visDetected: rxStatus.visDetected,
        visParityOk: rxStatus.visParityOk,
        isTxMonitor: audioState.isTxMonitorActive,
      };
      setGallery((prev) => [item, ...prev].slice(0, 24));
      setPendingConfirm(item);
    },
    [audioState.isTxMonitorActive, rxStatus, showToast, t.session.toastNoFrameToCapture],
  );

  const updateCapturedItemImage = useCallback(
    (
      frameId: string,
      image: ImageBuffer,
      slantPpm: number,
      phaseMs: number,
      verticalShiftRows = 0,
      splitPhase?: WefaxSplitPhase | null,
      colorLineShift?: WefaxColorLineShift,
    ) => {
      setPendingConfirm((prev) =>
        prev && prev.frameId === frameId
          ? {
              ...prev,
              image,
              slantPpm,
              phaseMs,
              verticalShiftRows,
              splitPhase: splitPhase !== undefined ? splitPhase : prev.splitPhase,
              colorLineShift:
                colorLineShift !== undefined ? colorLineShift : prev.colorLineShift,
            }
          : prev,
      );
      setGallery((prev) =>
        prev.map((item) =>
          item.frameId === frameId
            ? {
                ...item,
                image,
                slantPpm,
                phaseMs,
                verticalShiftRows,
                splitPhase: splitPhase !== undefined ? splitPhase : item.splitPhase,
                colorLineShift:
                  colorLineShift !== undefined ? colorLineShift : item.colorLineShift,
              }
            : item,
        ),
      );

      const prevTimer = thumbTimersRef.current.get(frameId);
      if (prevTimer !== undefined) {
        window.clearTimeout(prevTimer);
      }
      const nextTimer = window.setTimeout(() => {
        thumbTimersRef.current.delete(frameId);
        const previewUrl = imageBufferToThumbnailUrl(image);
        if (!previewUrl) return;
        setPendingConfirm((prev) =>
          prev && prev.frameId === frameId ? { ...prev, previewUrl } : prev,
        );
        setGallery((prev) =>
          prev.map((item) => (item.frameId === frameId ? { ...item, previewUrl } : item)),
        );
      }, 180);
      thumbTimersRef.current.set(frameId, nextTimer);
    },
    [],
  );

  const openOrRegisterCapture = useCallback((item: CapturedGalleryItem) => {
    setGallery((prev) =>
      prev.some((existing) => existing.frameId === item.frameId)
        ? prev
        : [item, ...prev].slice(0, 24),
    );
    setPendingConfirm(item);
  }, []);

  const discardCapturedItem = useCallback((frameId: string) => {
    const pendingThumb = thumbTimersRef.current.get(frameId);
    if (pendingThumb !== undefined) {
      window.clearTimeout(pendingThumb);
      thumbTimersRef.current.delete(frameId);
    }
    if (frameId.startsWith('wefax-')) {
      engineRef.current?.evictWefaxFrame(frameId);
    } else {
      engineRef.current?.evictFrame(frameId);
    }
    setGallery((prev) => prev.filter((i) => i.frameId !== frameId));
    setPendingConfirm((prev) => (prev && prev.frameId === frameId ? null : prev));
  }, []);

  const sendToComposerReply = useCallback(
    (item: CapturedGalleryItem) => {
      setReplyImageUrl(imageBufferToDataUrl(item.image));
      setPendingConfirm(null);
      if (workspaceMode === 'decode') {
        setWorkspaceMode(isMobile ? 'encode' : 'simultaneous');
      }
      showToast(t.session.toastSentToComposer);
    },
    [isMobile, setWorkspaceMode, showToast, t.session.toastSentToComposer, workspaceMode],
  );

  const consumeReplyImageUrl = useCallback(() => {
    setReplyImageUrl(null);
  }, []);

  return {
    engine: engineRef.current,
    protocol,
    setProtocol,
    workspaceMode,
    setWorkspaceMode,
    audioState,
    txProgress,
    rxStatus,
    wefaxStatus,
    wefaxIoc,
    setWefaxIoc,
    wefaxColor,
    setWefaxMode,
    wefaxLpm,
    setWefaxLpm,
    wefaxAutoApt,
    setWefaxAutoApt,
    activeRxDimensions,
    autoVis,
    setAutoVis,
    txMuteRx,
    setTxMuteRx,
    inputGain,
    setInputGain,
    autoSave,
    setAutoSave,
    inputDevices,
    selectedDeviceId,
    setSelectedDeviceId,
    refreshDevices,
    gallery,
    pendingConfirm,
    setPendingConfirm,
    openOrRegisterCapture,
    manualCaptureCurrent,
    updateCapturedItemImage,
    discardCapturedItem,
    sendToComposerReply,
    replyImageUrl,
    consumeReplyImageUrl,
    subscribeSpectrum,
    subscribeScanPatch,
    subscribeLiveCanvasReset,
    subscribeWefaxScanPatch,
    subscribeWefaxCanvasReset,
    toastMessage,
    showToast,
  };
}
