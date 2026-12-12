import { useCallback, useEffect, useRef, useState } from 'react';
import { SstvAudioEngine } from '../audio';
import type {
  AudioInputDeviceInfo,
  AudioLifecycleState,
  CompletedCaptureEvent,
  ScanLinePatch,
  SpectrumFrame,
  TxPlaybackState,
  WorkspaceMode,
} from '../audio';
import type { DecoderStatus, ImageBuffer, SstvModeSpec } from '../dsp';
import { useI18n } from '../i18n';

export interface CapturedGalleryItem {
  readonly frameId: string;
  readonly mode: SstvModeSpec;
  readonly image: ImageBuffer;
  readonly previewUrl: string;
  readonly timestamp: number;
  readonly syncQuality: number;
  readonly slantPpm: number;
  readonly phaseMs: number;
  readonly verticalShiftRows: number;
  readonly frequencyOffsetHz: number;
  readonly visDetected: boolean;
  readonly visParityOk: boolean | null;
  readonly isTxMonitor: boolean;
}

export function imageBufferToDataUrl(
  image: ImageBuffer,
  options?: { format?: 'image/png' | 'image/jpeg'; quality?: number; forceAspect43?: boolean },
): string {
  const canvas = document.createElement('canvas');
  canvas.width = image.width;
  canvas.height = image.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';
  const imgData = new ImageData(
    new Uint8ClampedArray(image.data),
    image.width,
    image.height,
  );
  ctx.putImageData(imgData, 0, 0);

  if (options?.forceAspect43) {
    const targetH = Math.round((image.width * 3) / 4);
    if (targetH !== image.height) {
      const scaled = document.createElement('canvas');
      scaled.width = image.width;
      scaled.height = targetH;
      const sctx = scaled.getContext('2d');
      if (sctx) {
        sctx.imageSmoothingEnabled = true;
        sctx.imageSmoothingQuality = 'high';
        sctx.drawImage(canvas, 0, 0, scaled.width, scaled.height);
        return scaled.toDataURL(options.format ?? 'image/png', options.quality);
      }
    }
  }

  return canvas.toDataURL(options?.format ?? 'image/png', options?.quality);
}

export function triggerImageDownload(
  item: { mode: SstvModeSpec; image: ImageBuffer; timestamp: number },
  format: 'png' | 'jpg' = 'png',
  forceAspect43 = false,
): void {
  const mime = format === 'jpg' ? 'image/jpeg' : 'image/png';
  const url = imageBufferToDataUrl(item.image, {
    format: mime,
    quality: format === 'jpg' ? 0.92 : undefined,
    forceAspect43,
  });
  const ts = new Date(item.timestamp).toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const a = document.createElement('a');
  a.href = url;
  a.download = `sstv-${item.mode.shortName.toLowerCase()}-${ts}.${format}`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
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

export function useSstvSession(isMobile: boolean) {
  const { t } = useI18n();
  const [workspaceMode, setWorkspaceModeState] = useState<WorkspaceMode>('decode');
  const [audioState, setAudioState] = useState<AudioLifecycleState>(INITIAL_LIFECYCLE);
  const [txProgress, setTxProgress] = useState<TxPlaybackState>(INITIAL_TX_PROGRESS);
  const [rxStatus, setRxStatus] = useState<DecoderStatus>(INITIAL_RX_STATUS);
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

  // Subscriber refs for zero-React-overhead 60fps canvas updates
  const spectrumListenersRef = useRef(new Set<(frame: SpectrumFrame) => void>());
  const scanPatchListenersRef = useRef(new Set<(patch: ScanLinePatch) => void>());
  const liveCanvasResetListenersRef = useRef(new Set<(w: number, h: number) => void>());

  const engineRef = useRef<SstvAudioEngine | null>(null);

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
    const previewUrl = imageBufferToDataUrl(frame.image);
    const item: CapturedGalleryItem = {
      frameId: frame.frameId,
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

    // TX Monitor frames NEVER auto-capture, NEVER open confirm modal,
    // NEVER join gallery automatically, and NEVER trigger Auto-Save.
    if (disposition === 'monitor-only') {
      return;
    }

    setGallery((prev) => [item, ...prev].slice(0, 24));
    setPendingConfirm(item);

    if (autoSaveRef.current) {
      triggerImageDownload(item, 'png', false);
    }
  }, []);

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
      onError: (msg) => showToast(msg),
    });
  }

  useEffect(() => {
    const engine = engineRef.current;
    return () => {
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
        mode,
        image,
        previewUrl: imageBufferToDataUrl(image),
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
    ) => {
      const previewUrl = imageBufferToDataUrl(image);
      setPendingConfirm((prev) =>
        prev && prev.frameId === frameId
          ? { ...prev, image, previewUrl, slantPpm, phaseMs, verticalShiftRows }
          : prev,
      );
      setGallery((prev) =>
        prev.map((item) =>
          item.frameId === frameId
            ? { ...item, image, previewUrl, slantPpm, phaseMs, verticalShiftRows }
            : item,
        ),
      );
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
    engineRef.current?.evictFrame(frameId);
    setGallery((prev) => prev.filter((i) => i.frameId !== frameId));
    setPendingConfirm((prev) => (prev && prev.frameId === frameId ? null : prev));
  }, []);

  const sendToComposerReply = useCallback(
    (item: CapturedGalleryItem) => {
      setReplyImageUrl(item.previewUrl);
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
    workspaceMode,
    setWorkspaceMode,
    audioState,
    txProgress,
    rxStatus,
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
    toastMessage,
    showToast,
  };
}
