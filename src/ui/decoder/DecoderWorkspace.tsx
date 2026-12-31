import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Crosshair,
  Download,
  FileAudio,
  Mic,
  MicOff,
  Play,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
  Square,
  Trash2,
  XCircle,
} from 'lucide-react';
import type {
  AudioInputDeviceInfo,
  AudioLifecycleState,
  AvoxaLivePicture,
  RadioProtocol,
  ScanLinePatch,
  SpectrumFrame,
  SstvAudioEngine,
  WefaxScanLinePatch,
} from '../../audio';
import {
  WEFAX_MODE_PRESETS,
  WEFAX_SUPPORTED_LPMS,
  getWefaxModeId,
  getWefaxWidth,
  parseWefaxModeId,
  wefaxPixelXToPhaseMs,
} from '../../dsp';
import type {
  AvoxaDecoderStatus,
  DecoderStatus,
  ImageBuffer,
  WefaxColorLineShift,
  WefaxDecoderStatus,
  WefaxIoc,
  WefaxLpm,
  WefaxModeId,
  WefaxSplitPhase,
} from '../../dsp';
import { groupModesByFamily } from '../composer/types';
import {
  buildAvoxaGalleryItem,
  buildWefaxDisplayMode,
  getAvoxaRestoreProgress,
  imageBufferToThumbnailUrl,
  triggerImageDownload,
} from '../../hooks/useSstvSession';
import type { AvoxaRestoreProgress, CapturedGalleryItem } from '../../hooks/useSstvSession';
import { formatMessage, useI18n } from '../../i18n';
import {
  ensureWatermarkFontLoaded,
  useWatermarkSettings,
} from '../../settings';
import { useTheme } from '../../theme';
import { HorizontalResizeHandle } from '../HorizontalResizeHandle';
import { WorkspaceHeader } from '../WorkspaceHeader';
import { AvoxaLiveCanvas, isAvoxaReceiving } from './AvoxaLiveCanvas';
import { AvoxaReceiveControls, AvoxaTelemetryStrip } from './AvoxaReceivePanels';
import { CoalescedRedrawScheduler } from './redrawScheduler';
import { SpectrumWaterfall } from './SpectrumWaterfall';
import { WefaxLiveCanvas } from './WefaxLiveCanvas';
import type { WefaxLiveCanvasHandle } from './WefaxLiveCanvas';

interface DecoderWorkspaceProps {
  readonly engine: SstvAudioEngine;
  readonly protocol: RadioProtocol;
  readonly onChangeProtocol: (protocol: RadioProtocol) => void;
  readonly isMobile: boolean;
  readonly audioState: AudioLifecycleState;
  readonly receiving: boolean;
  readonly rxStatus: DecoderStatus;
  readonly wefaxStatus: WefaxDecoderStatus;
  readonly avoxaStatus: AvoxaDecoderStatus;
  readonly subscribeAvoxaPicture: (
    listener: (picture: AvoxaLivePicture | null) => void,
  ) => () => void;
  readonly onShowAvoxaPicture: (picture: AvoxaLivePicture | null) => void;
  readonly avoxaRestoreProgress: AvoxaRestoreProgress | null;
  readonly wefaxIoc: WefaxIoc;
  readonly wefaxColor: boolean;
  readonly onChangeWefaxMode: (ioc: WefaxIoc, color: boolean) => void;
  readonly wefaxLpm: WefaxLpm;
  readonly onChangeWefaxLpm: (lpm: WefaxLpm) => void;
  readonly wefaxAutoApt: boolean;
  readonly onChangeWefaxAutoApt: (enabled: boolean) => void;
  readonly activeRxDimensions: { width: number; height: number };
  readonly autoVis: boolean;
  readonly onChangeAutoVis: (enabled: boolean) => void;
  readonly inputGain: number;
  readonly onChangeInputGain: (gain: number) => void;
  readonly autoSave: boolean;
  readonly avoxaAutoRestore: boolean;
  readonly onChangeAvoxaAutoRestore: (enabled: boolean) => void;
  readonly onChangeAutoSave: (enabled: boolean) => void;
  readonly inputDevices: readonly AudioInputDeviceInfo[];
  readonly selectedDeviceId: string;
  readonly onSelectDevice: (id: string) => void;
  readonly onRefreshDevices: () => Promise<void>;
  readonly gallery: readonly CapturedGalleryItem[];
  readonly onOpenGalleryItem: (
    item: CapturedGalleryItem,
    options?: { respectAutoSwitch?: boolean },
  ) => void;
  readonly onUpdateGalleryItem: (
    frameId: string,
    image: CapturedGalleryItem['image'],
    slantPpm: number,
    phaseMs: number,
    verticalShiftRows: number,
    splitPhase?: WefaxSplitPhase | null,
    colorLineShift?: WefaxColorLineShift,
  ) => void;
  readonly onDiscardGalleryItem: (frameId: string) => void;
  readonly onManualCapture: (canvas: HTMLCanvasElement | null) => void;
  readonly subscribeSpectrum: (listener: (frame: SpectrumFrame) => void) => () => void;
  readonly subscribeScanPatch: (listener: (patch: ScanLinePatch) => void) => () => void;
  readonly subscribeLiveCanvasReset: (listener: (w: number, h: number) => void) => () => void;
  readonly subscribeWefaxScanPatch: (listener: (patch: WefaxScanLinePatch) => void) => () => void;
  readonly subscribeWefaxCanvasReset: (listener: (width: number) => void) => () => void;
  readonly pendingAudioFile?: File | null;
  readonly onConsumePendingAudioFile?: () => void;
  readonly onToast: (msg: string) => void;
}

interface InlineRedrawParams {
  readonly frameId: string;
  readonly isWefax: boolean;
  readonly slantPpm: number;
  readonly phaseMs: number;
  readonly verticalShiftRows: number;
  readonly splitPhase: WefaxSplitPhase | null;
  readonly colorLineShift: WefaxColorLineShift;
}

const WIN95_DECODE_CANVAS_H_KEY = 'sstv-studio-win95-decode-canvas-h';

function getDefaultWin95DecodeCanvasH(): number {
  const vh = typeof window !== 'undefined' ? window.innerHeight : 900;
  return Math.max(260, Math.round(vh * 0.54));
}

function loadSavedWin95DecodeCanvasH(): number {
  const fallback = getDefaultWin95DecodeCanvasH();
  if (typeof window === 'undefined') return fallback;
  try {
    const raw = window.localStorage.getItem(WIN95_DECODE_CANVAS_H_KEY);
    if (!raw) return fallback;
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed >= 220 && parsed <= 1600) {
      return Math.round(parsed);
    }
  } catch {
    // Ignore storage access errors
  }
  return fallback;
}

export function DecoderWorkspace({
  engine,
  protocol,
  onChangeProtocol,
  isMobile,
  audioState,
  receiving,
  rxStatus,
  wefaxStatus,
  avoxaStatus,
  subscribeAvoxaPicture,
  onShowAvoxaPicture,
  avoxaRestoreProgress,
  wefaxIoc,
  wefaxColor,
  onChangeWefaxMode,
  wefaxLpm,
  onChangeWefaxLpm,
  wefaxAutoApt,
  onChangeWefaxAutoApt,
  activeRxDimensions,
  autoVis,
  onChangeAutoVis,
  inputGain,
  onChangeInputGain,
  autoSave,
  onChangeAutoSave,
  avoxaAutoRestore,
  onChangeAvoxaAutoRestore,
  inputDevices,
  selectedDeviceId,
  onSelectDevice,
  onRefreshDevices,
  gallery,
  onOpenGalleryItem,
  onUpdateGalleryItem,
  onDiscardGalleryItem,
  onManualCapture,
  subscribeSpectrum,
  subscribeScanPatch,
  subscribeLiveCanvasReset,
  subscribeWefaxScanPatch,
  subscribeWefaxCanvasReset,
  pendingAudioFile,
  onConsumePendingAudioFile,
  onToast,
}: DecoderWorkspaceProps) {
  const { t } = useI18n();
  const { isWin95 } = useTheme();
  const { settings: watermarkSettings } = useWatermarkSettings();
  const [win95RxCanvasH, setWin95RxCanvasH] = useState<number>(loadSavedWin95DecodeCanvasH);
  const [viewportH, setViewportH] = useState<number>(
    typeof window !== 'undefined' ? window.innerHeight : 900,
  );

  useEffect(() => {
    const onResize = () => setViewportH(window.innerHeight);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const win95RxMinH = 220;
  const win95RxMaxH = Math.max(420, Math.round(viewportH * 0.8));
  const clampedWin95RxH = Math.max(win95RxMinH, Math.min(win95RxMaxH, win95RxCanvasH));
  const isWefax = protocol === 'wefax';
  const isAvoxa = protocol === 'avoxa';
  const modeGroups = useMemo(() => groupModesByFamily(t.modeFamilies), [t.modeFamilies]);
  const [fallbackModeId, setFallbackModeId] = useState('robot36');
  const [fileDecodeSpeed, setFileDecodeSpeed] = useState<'fast' | '1x'>('fast');
  const [fileMonitorAudio, setFileMonitorAudio] = useState(false);
  const [offlineProgress, setOfflineProgress] = useState<number | null>(null);
  const [galleryOpen, setGalleryOpen] = useState(true);
  const [inlineRescueOpen, setInlineRescueOpen] = useState(false);
  const [inlineRedrawing, setInlineRedrawing] = useState(false);
  const [inlineSlant, setInlineSlant] = useState(0);
  const [inlinePhase, setInlinePhase] = useState(0);
  const [inlineVerticalShift, setInlineVerticalShift] = useState(0);
  const [wefaxAutoScroll, setWefaxAutoScroll] = useState(true);
  const [wefaxTapAlignActive, setWefaxTapAlignActive] = useState(false);

  const liveCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const sstvShiftScratchRef = useRef<HTMLCanvasElement | null>(null);
  const sstvWaterfallLastEndRowRef = useRef(-1);
  const livePreviewModeRef = useRef(watermarkSettings.livePreviewMode);
  livePreviewModeRef.current = watermarkSettings.livePreviewMode;
  const wefaxCanvasRef = useRef<WefaxLiveCanvasHandle | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Sync Free-run fallback mode into AudioEngine whenever dropdown changes
  useEffect(() => {
    engine.setFreeRunFallbackMode(fallbackModeId);
  }, [engine, fallbackModeId]);

  // Initialize blank dark-sumi canvas on mount
  useEffect(() => {
    const canvas = liveCanvasRef.current;
    if (!canvas) return;
    canvas.width = activeRxDimensions.width;
    canvas.height = activeRxDimensions.height;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.fillStyle = '#232220';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Reset & clear live canvas whenever Free-run starts or VIS formal decode preempts!
  // In Waterfall modes (Robot 36 style), preserve the rolling canvas when dimensions match so
  // incoming frames flow continuously upward/downward without an abrupt blank flash.
  useEffect(() => {
    return subscribeLiveCanvasReset((w, h) => {
      sstvWaterfallLastEndRowRef.current = -1;
      const canvas = liveCanvasRef.current;
      if (!canvas) return;
      const isWaterfall = livePreviewModeRef.current !== 'scanline';
      if (isWaterfall && canvas.width === w && canvas.height === h) {
        return;
      }
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.fillStyle = '#232220';
        ctx.fillRect(0, 0, w, h);
      }
    });
  }, [subscribeLiveCanvasReset]);

  // Paint incremental scanline patches directly onto live canvas at 0 React overhead
  // (supports Scanline, Waterfall Up, and Waterfall Down preview modes)
  useEffect(() => {
    return subscribeScanPatch((patch) => {
      const canvas = liveCanvasRef.current;
      if (!canvas || patch.width <= 0 || patch.height <= 0 || patch.rowCount <= 0) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      if (canvas.width !== patch.width || canvas.height !== patch.height) {
        canvas.width = patch.width;
        canvas.height = patch.height;
        sstvWaterfallLastEndRowRef.current = -1;
        ctx.fillStyle = '#232220';
        ctx.fillRect(0, 0, patch.width, patch.height);
      }

      const mode = livePreviewModeRef.current;
      if (mode === 'scanline') {
        sstvWaterfallLastEndRowRef.current = patch.startRow + patch.rowCount - 1;
        const imgData = new ImageData(
          new Uint8ClampedArray(patch.rgba),
          patch.width,
          patch.rowCount,
        );
        ctx.putImageData(imgData, 0, patch.startRow);
        return;
      }

      const w = patch.width;
      const h = patch.height;
      const endRow = patch.startRow + patch.rowCount - 1;
      const prevEndRow = sstvWaterfallLastEndRowRef.current;

      // Compute strictly how many BRAND-NEW rows arrived.
      // Robot 36 Color (YUV 4:2:0) retroactively re-emits the previous row along with the new row
      // (startRow <= prevEndRow < endRow): shifting only by `newRows` while painting all `paintRows`
      // keeps exact 1:1 vertical proportions AND updates the previous row's chroma in place!
      let newRows: number;
      if (prevEndRow < 0 || patch.startRow > prevEndRow || endRow < prevEndRow) {
        // Fresh frame, contiguous non-overlapping patch (e.g. PD 2-line), or Free-run wrap-around
        newRows = patch.rowCount;
      } else {
        newRows = endRow - prevEndRow;
      }
      sstvWaterfallLastEndRowRef.current = endRow;

      const shift = Math.min(h, Math.max(0, newRows));
      const paintRows = Math.min(h, patch.rowCount);

      if (!sstvShiftScratchRef.current) {
        sstvShiftScratchRef.current = document.createElement('canvas');
      }
      const scratch = sstvShiftScratchRef.current;
      if (scratch.width !== w || scratch.height !== h) {
        scratch.width = w;
        scratch.height = h;
      }
      const sctx = scratch.getContext('2d');

      const srcRowOffset = patch.rowCount - paintRows;
      const slice =
        srcRowOffset > 0 ? patch.rgba.subarray(srcRowOffset * w * 4) : patch.rgba;

      // mode === 'waterfall-up': newest scanlines enter from bottom and push previous rows upward
      if (sctx && shift > 0 && shift < h) {
        sctx.drawImage(canvas, 0, 0);
        ctx.drawImage(scratch, 0, shift, w, h - shift, 0, 0, w, h - shift);
      }
      ctx.putImageData(
        new ImageData(new Uint8ClampedArray(slice), w, paintRows),
        0,
        h - paintRows,
      );
    });
  }, [subscribeScanPatch]);

  // Synchronous AudioContext unlock inside click handler before any await!
  const handleToggleMic = async () => {
    if (audioState.micActive) {
      engine.stopMicCapture();
      return;
    }
    engine.ensureAudioContextSync();
    engine.setFreeRunFallbackMode(fallbackModeId);
    try {
      await engine.startMicCapture(selectedDeviceId || undefined);
      await onRefreshDevices();
    } catch (err) {
      onToast(err instanceof Error ? err.message : t.decoder.toastMicFailed);
    }
  };

  const handleForceStart = () => {
    engine.ensureAudioContextSync();
    if (isWefax) {
      wefaxCanvasRef.current?.resetCanvas(getWefaxWidth(wefaxIoc));
      engine.forceStartWefaxRx(wefaxIoc, wefaxLpm, wefaxColor);
      return;
    }
    engine.forceStartRx(fallbackModeId);
  };

  const handleCancelDecode = () => {
    if (isAvoxa) {
      engine.cancelDecodeAvoxaRx();
      onShowAvoxaPicture(null);
      onToast(t.decoder.toastDecodeCancelled);
      return;
    }
    if (isWefax) {
      engine.cancelDecodeWefaxRx();
      wefaxCanvasRef.current?.resetCanvas(getWefaxWidth(wefaxIoc));
      setWefaxTapAlignActive(false);
      onToast(t.decoder.toastDecodeCancelled);
      return;
    }
    engine.cancelDecodeRx();
    onToast(t.decoder.toastDecodeCancelled);
  };

  const handleResetDecoder = () => {
    engine.stopRealtimeStream();
    if (isAvoxa) {
      engine.resetAvoxaRx();
      onShowAvoxaPicture(null);
      return;
    }
    if (isWefax) {
      engine.resetWefaxRx();
      wefaxCanvasRef.current?.resetCanvas(getWefaxWidth(wefaxIoc));
      setWefaxTapAlignActive(false);
      return;
    }
    engine.resetRx();
    const canvas = liveCanvasRef.current;
    if (canvas) {
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.fillStyle = '#232220';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
      }
    }
  };

  const handleWefaxTapPixelX = async (pixelX: number, imageWidth: number) => {
    if (wefaxStatus.state === 'receiving' && wefaxStatus.currentLine > 0) {
      const deltaMs = wefaxPixelXToPhaseMs(pixelX, imageWidth, wefaxStatus.lpm, 0);
      engine.adjustLiveWefaxPhase(deltaMs);
      setWefaxTapAlignActive(false);
      onToast(
        formatMessage(t.wefax.toastLeftEdgeAligned, {
          phase: `${deltaMs > 0 ? '+' : ''}${deltaMs.toFixed(1)}`,
        }),
      );
      return;
    }
    const latestWefax = gallery[0]?.protocol === 'wefax' ? gallery[0] : null;
    if (latestWefax && latestWefax.wefaxMeta) {
      const nextPhase = Number(
        wefaxPixelXToPhaseMs(
          pixelX,
          imageWidth,
          latestWefax.wefaxMeta.lpm,
          latestWefax.phaseMs,
        ).toFixed(1),
      );
      setWefaxTapAlignActive(false);
      inlineSchedulerRef.current?.reset();
      try {
        const redrawn = await engine.redrawWefaxFrame(latestWefax.frameId, {
          slantPpm: latestWefax.slantPpm,
          phaseMs: nextPhase,
          splitPhase: latestWefax.splitPhase ?? null,
          colorLineShift: latestWefax.colorLineShift ?? 0,
        });
        setInlinePhase(nextPhase);
        onUpdateGalleryItem(
          latestWefax.frameId,
          redrawn,
          latestWefax.slantPpm,
          nextPhase,
          0,
          latestWefax.splitPhase ?? null,
          latestWefax.colorLineShift ?? 0,
        );
        wefaxCanvasRef.current?.paintImage(redrawn);
        onToast(
          formatMessage(t.wefax.toastLeftEdgeAligned, {
            phase: `${nextPhase > 0 ? '+' : ''}${nextPhase.toFixed(1)}`,
          }),
        );
      } catch {
        onToast(t.decoder.toastNotInRedrawCache);
      }
    }
  };

  const handleAudioFile = async (file: File) => {
    if (fileDecodeSpeed === '1x' && fileMonitorAudio) {
      engine.prepareTxPlaybackSync();
    }
    try {
      const arrayBuf = await file.arrayBuffer();
      const { samples, sampleRate } = await engine.decodeAudioFileToPcm(arrayBuf, file.name);

      if (isAvoxa) {
        if (fileDecodeSpeed === '1x') {
          engine.startAvoxaRealtimeStreamDecode(samples, sampleRate, {
            monitorAudio: fileMonitorAudio,
          });
          onToast(formatMessage(t.decoder.toastSimStarted, { name: file.name }));
          return;
        }
        setOfflineProgress(0.01);
        const { frames, unsupported } = await engine.decodeAvoxaFileFast(
          samples,
          sampleRate,
          setOfflineProgress,
        );
        setOfflineProgress(null);
        if (frames.length === 0) {
          onToast(unsupported ? t.avoxa.toastUnsupported : t.avoxa.toastNoSignal);
          return;
        }
        for (const frame of frames) {
          onOpenGalleryItem(buildAvoxaGalleryItem(frame, Date.now()), { respectAutoSwitch: true });
        }
        const last = frames[frames.length - 1];
        onShowAvoxaPicture({ frameId: last.frameId, image: last.image });
        if (frames.length > 1) {
          onToast(formatMessage(t.avoxa.toastSeveralPictures, { count: frames.length }));
        }
        return;
      }

      if (isWefax) {
        if (fileDecodeSpeed === 'fast') {
          setOfflineProgress(0.01);
          const frame = await engine.decodeWefaxFileFast(samples, sampleRate, {
            ioc: wefaxIoc,
            lpm: wefaxLpm,
            color: wefaxColor,
            autoApt: wefaxAutoApt,
            forceManual: !wefaxAutoApt,
            onProgress: (p) => setOfflineProgress(p),
          });
          setOfflineProgress(null);
          if (!frame) {
            onToast(t.wefax.toastNoWefaxSignal);
            return;
          }
          wefaxCanvasRef.current?.paintImage(frame.image);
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
            previewUrl: imageBufferToThumbnailUrl(frame.image),
            timestamp: Date.now(),
            syncQuality: frame.phasingLocked ? 1 : 0,
            slantPpm: frame.slantPpm,
            phaseMs: frame.phaseMs,
            verticalShiftRows: 0,
            colorLineShift: 0,
            frequencyOffsetHz: 0,
            visDetected: frame.aptStartDetected,
            visParityOk: frame.aptStartDetected ? true : null,
          };
          onOpenGalleryItem(item, { respectAutoSwitch: true });
        } else {
          wefaxCanvasRef.current?.resetCanvas(getWefaxWidth(wefaxIoc));
          engine.startWefaxRealtimeStreamDecode(samples, sampleRate, {
            ioc: wefaxIoc,
            lpm: wefaxLpm,
            color: wefaxColor,
            autoApt: wefaxAutoApt,
            forceManual: !wefaxAutoApt,
            monitorAudio: fileMonitorAudio,
          });
          onToast(formatMessage(t.decoder.toastSimStarted, { name: file.name }));
        }
        return;
      }

      const forcedMode = autoVis ? undefined : fallbackModeId;

      if (fileDecodeSpeed === 'fast') {
        setOfflineProgress(0.01);
        const frame = await engine.decodeFileFast(samples, sampleRate, {
          manualModeId: forcedMode,
          onProgress: (p) => setOfflineProgress(p),
        });
        setOfflineProgress(null);

        if (!frame) {
          onToast(t.decoder.toastNoSstvSignal);
          return;
        }

        const canvas = liveCanvasRef.current;
        if (canvas) {
          canvas.width = frame.image.width;
          canvas.height = frame.image.height;
          const ctx = canvas.getContext('2d');
          if (ctx) {
            ctx.putImageData(
              new ImageData(
                new Uint8ClampedArray(frame.image.data),
                frame.image.width,
                frame.image.height,
              ),
              0,
              0,
            );
          }
        }

        const item: CapturedGalleryItem = {
          frameId: frame.frameId,
          protocol: 'sstv',
          mode: frame.mode,
          image: frame.image,
          previewUrl: imageBufferToThumbnailUrl(frame.image),
          timestamp: Date.now(),
          syncQuality: frame.syncQuality,
          slantPpm: frame.slantPpm,
          phaseMs: frame.phaseMs,
          verticalShiftRows: 0,
          frequencyOffsetHz: frame.frequencyOffsetHz,
          visDetected: frame.visDetected,
          visParityOk: frame.visParityOk,
        };
        onOpenGalleryItem(item, { respectAutoSwitch: true });
      } else {
        engine.startRealtimeStreamDecode(samples, sampleRate, {
          monitorAudio: fileMonitorAudio,
          manualModeId: forcedMode,
        });
        onToast(formatMessage(t.decoder.toastSimStarted, { name: file.name }));
      }
    } catch (err) {
      engine.releasePendingTxAudioSession();
      setOfflineProgress(null);
      onToast(err instanceof Error ? err.message : t.decoder.toastFileParseFailed);
    }
  };

  const handleAudioFileRef = useRef(handleAudioFile);
  handleAudioFileRef.current = handleAudioFile;

  // Consume external audio file queued from Win95 File -> Import & Decode Audio File
  useEffect(() => {
    if (!pendingAudioFile) return;
    onConsumePendingAudioFile?.();
    void handleAudioFileRef.current(pendingAudioFile);
  }, [pendingAudioFile, onConsumePendingAudioFile]);

  const progressPct =
    rxStatus.totalLines > 0
      ? Math.min(100, (rxStatus.currentLine / rxStatus.totalLines) * 100)
      : 0;

  // Clear state badge distinguishing Free-run vs VIS Locked vs Flywheel vs Idle
  const isFreeRun = rxStatus.state === 'freerun';
  const isVisLocked = rxStatus.state === 'receiving' && rxStatus.visDetected;

  const statusBadgeText = isFreeRun
    ? t.decoder.stateFreeRun
    : isVisLocked
      ? rxStatus.syncState === 'flywheel'
        ? t.decoder.stateVisFlywheel
        : t.decoder.stateVisLocked
      : rxStatus.state === 'receiving'
        ? rxStatus.syncState === 'locked'
          ? t.decoder.stateManualLocked
          : rxStatus.syncState === 'flywheel'
            ? t.decoder.stateManualFlywheel
            : t.decoder.stateManualSearching
        : t.decoder.stateIdle;

  const statusDotColor = isFreeRun
    ? 'var(--ink-secondary)'
    : rxStatus.state === 'receiving'
      ? rxStatus.syncState === 'flywheel'
        ? 'var(--accent-terracotta)'
        : 'var(--accent-moss)'
      : 'var(--border-hairline)';

  const latestCaptured = gallery[0] ?? null;
  const canInlineRescue = Boolean(
    latestCaptured &&
      !latestCaptured.frameId.startsWith('manual-') &&
      latestCaptured.protocol === protocol &&
      !isAvoxa,
  );
  const inlinePhaseLimitMs = latestCaptured
    ? latestCaptured.protocol === 'wefax'
      ? Math.ceil(latestCaptured.mode.frameMs * 0.5)
      : Math.max(250, Math.ceil(latestCaptured.mode.frameMs * 0.55))
    : 250;
  const inlineVerticalRollHalf = latestCaptured
    ? Math.floor(latestCaptured.image.height / 2)
    : 120;

  const wrapInlineVerticalRoll = (value: number, height: number): number => {
    if (height <= 1) return 0;
    const mod = ((Math.trunc(value) % height) + height) % height;
    const half = Math.floor(height / 2);
    return mod > half ? mod - height : mod;
  };

  const paintImageToLiveCanvas = (img: CapturedGalleryItem['image'], asWefax = isWefax) => {
    if (asWefax) {
      wefaxCanvasRef.current?.paintImage(img);
      return;
    }
    const canvas = liveCanvasRef.current;
    if (!canvas || img.width <= 0 || img.height <= 0) return;
    if (canvas.width !== img.width || canvas.height !== img.height) {
      canvas.width = img.width;
      canvas.height = img.height;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.putImageData(
      new ImageData(new Uint8ClampedArray(img.data), img.width, img.height),
      0,
      0,
    );
  };

  const inlineCallbacksRef = useRef({
    engine,
    onUpdateGalleryItem,
    onToast,
    notInCacheMsg: t.decoder.toastNotInRedrawCache,
    paintImageToLiveCanvas,
  });
  inlineCallbacksRef.current = {
    engine,
    onUpdateGalleryItem,
    onToast,
    notInCacheMsg: t.decoder.toastNotInRedrawCache,
    paintImageToLiveCanvas,
  };

  const activeInlineFrameIdRef = useRef<string | null>(latestCaptured?.frameId ?? null);
  const inlineSchedulerRef = useRef<CoalescedRedrawScheduler<
    InlineRedrawParams,
    ImageBuffer
  > | null>(null);
  if (!inlineSchedulerRef.current) {
    inlineSchedulerRef.current = new CoalescedRedrawScheduler<InlineRedrawParams, ImageBuffer>({
      settleDelayMs: 80,
      runJob: (params, isPreview) => {
        if (params.isWefax) {
          return inlineCallbacksRef.current.engine.redrawWefaxFrame(params.frameId, {
            slantPpm: params.slantPpm,
            phaseMs: params.phaseMs,
            splitPhase: params.splitPhase,
            colorLineShift: params.colorLineShift,
            previewScale: isPreview ? 2 : 1,
          });
        }
        return inlineCallbacksRef.current.engine.redrawFrame(params.frameId, {
          slantPpm: params.slantPpm,
          phaseMs: params.phaseMs,
          verticalShiftRows: params.verticalShiftRows,
        });
      },
      onPreviewResult: (result, params) => {
        if (params.frameId !== activeInlineFrameIdRef.current) return;
        inlineCallbacksRef.current.paintImageToLiveCanvas(result, params.isWefax);
      },
      onFullResult: (result, params) => {
        if (params.frameId !== activeInlineFrameIdRef.current) return;
        inlineCallbacksRef.current.paintImageToLiveCanvas(result, params.isWefax);
        inlineCallbacksRef.current.onUpdateGalleryItem(
          params.frameId,
          result,
          params.slantPpm,
          params.phaseMs,
          params.isWefax ? 0 : params.verticalShiftRows,
          params.isWefax ? params.splitPhase : null,
          params.isWefax ? params.colorLineShift : undefined,
        );
      },
      onError: () => {
        inlineCallbacksRef.current.onToast(inlineCallbacksRef.current.notInCacheMsg);
      },
    });
  }

  useEffect(() => {
    return () => {
      inlineSchedulerRef.current?.dispose();
      inlineSchedulerRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!latestCaptured) {
      activeInlineFrameIdRef.current = null;
      inlineSchedulerRef.current?.reset();
      return;
    }
    const frameChanged = activeInlineFrameIdRef.current !== latestCaptured.frameId;
    if (frameChanged) {
      activeInlineFrameIdRef.current = latestCaptured.frameId;
      inlineSchedulerRef.current?.reset();
    }
    if (frameChanged || inlineSchedulerRef.current?.isIdle()) {
      setInlineSlant(Math.round(latestCaptured.slantPpm));
      setInlinePhase(Number(latestCaptured.phaseMs.toFixed(1)));
      setInlineVerticalShift(Math.round(latestCaptured.verticalShiftRows));
    }
  }, [
    latestCaptured,
    latestCaptured?.frameId,
    latestCaptured?.slantPpm,
    latestCaptured?.phaseMs,
    latestCaptured?.verticalShiftRows,
  ]);

  const scheduleInlineRedraw = (
    nextSlant: number,
    nextPhase: number,
    nextVerticalShift: number,
    interactive = false,
  ) => {
    if (!latestCaptured || !canInlineRescue) return;
    setInlineSlant(nextSlant);
    setInlinePhase(nextPhase);
    setInlineVerticalShift(nextVerticalShift);
    const isLargeWefax =
      latestCaptured.protocol === 'wefax' &&
      latestCaptured.image.width * latestCaptured.image.height >= 750_000;
    inlineSchedulerRef.current?.schedule(
      {
        frameId: latestCaptured.frameId,
        isWefax: latestCaptured.protocol === 'wefax',
        slantPpm: nextSlant,
        phaseMs: nextPhase,
        verticalShiftRows: nextVerticalShift,
        splitPhase: latestCaptured.splitPhase ?? null,
        colorLineShift: latestCaptured.colorLineShift ?? 0,
      },
      { interactivePreview: interactive && isLargeWefax },
    );
  };

  const handleInlineSliderRelease = () => {
    void inlineSchedulerRef.current?.flushFullRes();
  };

  const handleInlineAutoSlant = async () => {
    if (!latestCaptured || !canInlineRescue) return;
    inlineSchedulerRef.current?.reset();
    setInlineRedrawing(true);
    try {
      if (latestCaptured.protocol === 'wefax') {
        const keepShift = latestCaptured.colorLineShift ?? 0;
        const res = await engine.autoSlantWefaxFrame(
          latestCaptured.frameId,
          inlinePhase,
          latestCaptured.splitPhase ?? null,
          keepShift,
        );
        const roundedSlant = Math.round(res.slantPpm);
        setInlineSlant(roundedSlant);
        onUpdateGalleryItem(
          latestCaptured.frameId,
          res.image,
          roundedSlant,
          inlinePhase,
          0,
          latestCaptured.splitPhase ?? null,
          keepShift,
        );
        paintImageToLiveCanvas(res.image, true);
        onToast(
          res.applied
            ? formatMessage(t.wefax.toastAutoSlantDone, {
                slant: roundedSlant > 0 ? `+${roundedSlant}` : `${roundedSlant}`,
              })
            : t.wefax.toastAutoSlantNoChange,
        );
        return;
      }

      const keepVerticalShift = inlineVerticalShift;
      const res = await engine.autoSlantFrame(latestCaptured.frameId, keepVerticalShift);
      const roundedSlant = Math.round(res.slantPpm);
      const roundedPhase = Number(res.phaseMs.toFixed(1));
      setInlineSlant(roundedSlant);
      setInlinePhase(roundedPhase);
      onUpdateGalleryItem(
        latestCaptured.frameId,
        res.image,
        roundedSlant,
        roundedPhase,
        keepVerticalShift,
      );
      paintImageToLiveCanvas(res.image, false);
      onToast(
        formatMessage(t.decoder.toastAutoSlantDone, {
          slant: roundedSlant,
          phase: roundedPhase,
        }),
      );
    } catch {
      onToast(t.decoder.toastAutoSlantFailed);
    } finally {
      setInlineRedrawing(false);
    }
  };

  const rxAspect =
    activeRxDimensions.width > 0 && activeRxDimensions.height > 0
      ? activeRxDimensions.width / activeRxDimensions.height
      : 4 / 3;
  const maxCanvasHeight = isMobile
    ? '50dvh'
    : isWin95
      ? `${clampedWin95RxH}px`
      : '54dvh';

  const wefaxStateText =
    wefaxStatus.state === 'phasing'
      ? t.wefax.statePhasing
      : wefaxStatus.state === 'receiving'
        ? t.wefax.stateReceiving
        : wefaxStatus.state === 'complete' && wefaxStatus.stopDetected
          ? t.wefax.stateStopDetected
          : t.wefax.stateIdleApt;

  const wefaxDotColor =
    wefaxStatus.state === 'receiving'
      ? 'var(--accent-moss)'
      : wefaxStatus.state === 'phasing'
        ? 'var(--accent-terracotta)'
        : 'var(--border-hairline)';

  const renderLiveCanvasBlock = () =>
    isAvoxa ? (
      <AvoxaLiveCanvas
        status={avoxaStatus}
        maxHeightCss={maxCanvasHeight}
        offlineProgress={offlineProgress}
        restoreProgress={getAvoxaRestoreProgress(gallery[0], avoxaRestoreProgress)}
        smoothTransition={watermarkSettings.avoxaSmoothTransition}
        subscribePicture={subscribeAvoxaPicture}
      />
    ) : isWefax ? (
      <WefaxLiveCanvas
        ref={wefaxCanvasRef}
        width={wefaxStatus.width || getWefaxWidth(wefaxIoc)}
        currentLine={wefaxStatus.currentLine}
        autoScroll={wefaxAutoScroll}
        previewMode={watermarkSettings.livePreviewMode}
        tapAlignActive={wefaxTapAlignActive}
        maxHeightCss={maxCanvasHeight}
        badgeText={
          wefaxStatus.state === 'phasing'
            ? `${t.wefax.statePhasing} (${wefaxStatus.phasingLinesMatched})`
            : wefaxStatus.state === 'receiving'
              ? `IOC ${wefaxStatus.ioc}${wefaxStatus.color ? ` ${t.wefax.colorSuffix}` : ''} · ${wefaxStatus.lpm} LPM`
              : wefaxStatus.state === 'complete' && wefaxStatus.stopDetected
                ? t.wefax.stateStopDetected
                : t.wefax.stateIdleApt
        }
        badgeTone={
          wefaxStatus.state === 'phasing'
            ? 'terracotta'
            : wefaxStatus.state === 'receiving'
              ? 'moss'
              : 'neutral'
        }
        offlineProgress={offlineProgress}
        offlineProgressText={formatMessage(t.decoder.offlineDecoding, {
          pct: Math.round((offlineProgress ?? 0) * 100),
        })}
        tapHintText={t.wefax.tapAlignHint}
        subscribeScanPatch={subscribeWefaxScanPatch}
        subscribeCanvasReset={subscribeWefaxCanvasReset}
        onTapPixelX={(x, w) => void handleWefaxTapPixelX(x, w)}
      />
    ) : (
      <div className="space-y-1.5">
      <div
        data-w95-canvas-frame="true"
        className="relative mx-auto overflow-hidden border border-[var(--border-hairline)] bg-[var(--ink-deep-canvas)]"
        style={{
          aspectRatio: `${activeRxDimensions.width} / ${activeRxDimensions.height}`,
          width: `min(100%, calc(${maxCanvasHeight} * ${rxAspect.toFixed(4)}))`,
          maxHeight: maxCanvasHeight,
        }}
      >
        <canvas
          ref={liveCanvasRef}
          className="block h-full w-full object-contain"
        />

        {/* Top-left Mode Badge */}
        <div className="pointer-events-none absolute left-2 top-2 flex flex-wrap gap-1.5">
          {isFreeRun ? (
            <span className="rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] px-2 py-0.5 text-[10px] tracking-wider text-[var(--ink-secondary)]">
              {t.decoder.badgeFreeRun}
            </span>
          ) : isVisLocked ? (
            <span className="rounded-[2px] border border-[var(--accent-moss)] bg-[var(--bg-paper)] px-2 py-0.5 text-[10px] tracking-wider text-[var(--accent-moss-text)]">
              {formatMessage(t.decoder.badgeVisLocked, {
                mode: rxStatus.mode?.shortName ?? '',
              })}
            </span>
          ) : null}
        </div>

        {offlineProgress !== null && (
          <div className="absolute inset-0 flex flex-col items-center justify-center bg-[var(--ink-deep-canvas)]/85 px-6 text-[var(--accent-on-solid)]">
            <div className="text-xs tracking-wider tabular-nums">
              {formatMessage(t.decoder.offlineDecoding, {
                pct: Math.round(offlineProgress * 100),
              })}
            </div>
          </div>
        )}
      </div>

      {/* Hairline Scan Progress Bar (shared with offline fast decode progress) */}
      <div
        data-w95-progress-track="true"
        className="h-[2px] w-full bg-[var(--border-hairline)]"
      >
        <div
          data-w95-progress-fill="true"
          className="h-full transition-all duration-150"
          style={{
            width: `${offlineProgress !== null ? Math.round(offlineProgress * 100) : progressPct}%`,
            backgroundColor:
              offlineProgress !== null
                ? 'var(--accent-moss)'
                : isFreeRun
                  ? 'var(--ink-secondary)'
                  : 'var(--accent-moss)',
          }}
        />
      </div>
    </div>
    );

  const renderTelemetryStrip = () =>
    isAvoxa ? (
      <AvoxaTelemetryStrip status={avoxaStatus} />
    ) : isWefax ? (
      <div
        data-w95-telemetry="true"
        className="grid grid-cols-2 gap-2.5 border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-2.5 text-xs lg:grid-cols-4"
      >
        <div>
          <div className="text-[10px] tracking-wider text-[var(--ink-secondary)]">
            {t.wefax.telemetryIocApt}
          </div>
          <div className="mt-0.5 truncate font-medium text-[var(--ink-primary)] tabular-nums">
            IOC {wefaxStatus.ioc}
            {wefaxStatus.color ? ` ${t.wefax.colorSuffix}` : ''} ({wefaxStatus.width} px)
            {wefaxStatus.aptToneHz ? ` · ${wefaxStatus.aptToneHz} Hz` : ''}
          </div>
        </div>
        <div>
          <div className="text-[10px] tracking-wider text-[var(--ink-secondary)]">
            {t.decoder.telemetryRxState}
          </div>
          <div className="mt-0.5 flex items-center gap-1.5 font-medium text-[var(--ink-primary)]">
            <span
              className="inline-block h-2 w-2 shrink-0 rounded-[1px]"
              style={{ backgroundColor: wefaxDotColor }}
            />
            <span className="truncate">{wefaxStateText}</span>
          </div>
        </div>
        <div>
          <div className="text-[10px] tracking-wider text-[var(--ink-secondary)]">
            {t.wefax.telemetryLines}
          </div>
          <div className="mt-0.5 tabular-nums text-[var(--ink-primary)]">
            {wefaxStatus.currentLine} / {wefaxStatus.maxLines}
          </div>
        </div>
        <div>
          <div className="text-[10px] tracking-wider text-[var(--ink-secondary)]">
            {t.wefax.telemetryLpmSlant}
          </div>
          <div className="mt-0.5 tabular-nums text-[var(--ink-primary)]">
            {wefaxStatus.lpm} LPM ·{' '}
            {wefaxStatus.slantPpm >= 0
              ? `+${wefaxStatus.slantPpm.toFixed(0)}`
              : wefaxStatus.slantPpm.toFixed(0)}{' '}
            ppm
          </div>
        </div>
      </div>
    ) : (
      <div
        data-w95-telemetry="true"
        className="grid grid-cols-2 gap-2.5 border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-2.5 text-xs lg:grid-cols-4"
      >
      <div>
        <div className="text-[10px] tracking-wider text-[var(--ink-secondary)]">{t.decoder.telemetryModeVis}</div>
        <div className="mt-0.5 truncate font-medium text-[var(--ink-primary)]">
          {rxStatus.mode ? rxStatus.mode.shortName : t.decoder.telemetryIdle}
          {rxStatus.visDetected && rxStatus.visParityOk ? ' · VIS OK' : ''}
        </div>
      </div>
      <div>
        <div className="text-[10px] tracking-wider text-[var(--ink-secondary)]">{t.decoder.telemetryRxState}</div>
        <div className="mt-0.5 flex items-center gap-1.5 font-medium text-[var(--ink-primary)]">
          <span
            className="inline-block h-2 w-2 shrink-0 rounded-[1px]"
            style={{ backgroundColor: statusDotColor }}
          />
          <span className="truncate">{statusBadgeText}</span>
        </div>
      </div>
      <div>
        <div className="text-[10px] tracking-wider text-[var(--ink-secondary)]">{t.decoder.telemetryScanLines}</div>
        <div className="mt-0.5 tabular-nums text-[var(--ink-primary)]">
          {rxStatus.currentLine} / {rxStatus.totalLines || '--'}
        </div>
      </div>
      <div>
        <div className="text-[10px] tracking-wider text-[var(--ink-secondary)]">{t.decoder.telemetrySlantOffset}</div>
        <div className="mt-0.5 tabular-nums text-[var(--ink-primary)]">
          {rxStatus.slantPpm >= 0 ? `+${rxStatus.slantPpm.toFixed(0)}` : rxStatus.slantPpm.toFixed(0)}{' '}
          ppm · {rxStatus.frequencyOffsetHz >= 0 ? '+' : ''}
          {rxStatus.frequencyOffsetHz.toFixed(1)} Hz
        </div>
      </div>
    </div>
  );

  const renderDecoderModeControls = () =>
    isAvoxa ? (
      <AvoxaReceiveControls
        status={avoxaStatus}
        autoSave={autoSave}
        onChangeAutoSave={onChangeAutoSave}
        autoRestore={avoxaAutoRestore}
        onChangeAutoRestore={onChangeAvoxaAutoRestore}
        onReset={handleResetDecoder}
        onOpenLatest={
          latestCaptured?.protocol === 'avoxa' ? () => onOpenGalleryItem(latestCaptured) : null
        }
      />
    ) : (
    <div
      data-w95-panel="true"
      className="space-y-2.5 border-t border-[var(--border-hairline)] pt-3"
    >
      {isWefax ? (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-medium tracking-wider text-[var(--ink-primary)]">
              {t.wefax.rxControlsTitle}
            </span>
            <label className="flex items-center gap-2 text-xs text-[var(--ink-primary)]">
              <input
                type="checkbox"
                checked={wefaxAutoApt}
                onChange={(e) => onChangeWefaxAutoApt(e.target.checked)}
                className="accent-[var(--accent-moss)]"
              />
              {t.wefax.autoAptLabel}
            </label>
          </div>

          <div className="flex flex-wrap gap-2">
            <select
              aria-label={t.wefax.iocAria}
              value={getWefaxModeId(wefaxIoc, wefaxColor)}
              onChange={(e) => {
                const parsed = parseWefaxModeId(e.target.value as WefaxModeId);
                onChangeWefaxMode(parsed.ioc, parsed.color);
              }}
              className="touch-target min-w-0 flex-1 rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] px-2.5 text-xs text-[var(--ink-primary)]"
            >
              {WEFAX_MODE_PRESETS.map((preset) => (
                <option key={preset.id} value={preset.id}>
                  IOC {preset.ioc}
                  {preset.color ? ` ${t.wefax.colorSuffix}` : ''} ({getWefaxWidth(preset.ioc)} px)
                </option>
              ))}
            </select>
            <select
              aria-label={t.wefax.lpmAria}
              value={wefaxLpm}
              onChange={(e) => onChangeWefaxLpm(Number(e.target.value) as WefaxLpm)}
              className="touch-target rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] px-2.5 text-xs text-[var(--ink-primary)]"
            >
              {WEFAX_SUPPORTED_LPMS.map((lpmVal) => (
                <option key={lpmVal} value={lpmVal}>
                  {lpmVal} LPM
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={handleForceStart}
              className="touch-target flex shrink-0 items-center gap-1.5 rounded-[2px] border border-[var(--ink-primary)] bg-[var(--bg-paper)] px-3 text-xs tracking-wider text-[var(--ink-primary)] hover:bg-[var(--bg-linen)]"
            >
              <Play size={13} strokeWidth={1.5} />
              {t.wefax.forceStartScan}
            </button>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                aria-pressed={wefaxTapAlignActive}
                onClick={() => setWefaxTapAlignActive((a) => !a)}
                className={`touch-target flex items-center gap-1.5 rounded-[2px] border px-3 text-xs tracking-wider ${
                  wefaxTapAlignActive
                    ? 'border-[var(--accent-moss)] bg-[var(--accent-moss)] text-[var(--accent-on-solid)]'
                    : 'border-[var(--border-hairline)] bg-[var(--bg-paper)] text-[var(--ink-primary)] hover:bg-[var(--bg-linen)]'
                }`}
              >
                <Crosshair size={13} strokeWidth={1.5} />
                {t.wefax.tapAlignBtn}
              </button>

              <label className="flex items-center gap-1.5 text-[var(--ink-primary)]">
                <input
                  type="checkbox"
                  checked={wefaxAutoScroll}
                  onChange={(e) => setWefaxAutoScroll(e.target.checked)}
                  className="accent-[var(--accent-moss)]"
                />
                {t.wefax.autoScrollLabel}
              </label>

              <label className="flex items-center gap-1.5 text-[var(--ink-primary)]">
                <input
                  type="checkbox"
                  checked={autoSave}
                  onChange={(e) => onChangeAutoSave(e.target.checked)}
                  className="accent-[var(--accent-moss)]"
                />
                {t.decoder.autoSave}
              </label>
            </div>

            <button
              type="button"
              onClick={handleResetDecoder}
              className="touch-target flex items-center gap-1 px-2 text-xs text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
            >
              <RotateCcw size={13} strokeWidth={1.4} />
              {t.decoder.reset}
            </button>
          </div>

          {latestCaptured && latestCaptured.protocol === 'wefax' && (
            <div className="flex flex-wrap items-center gap-3 text-xs">
              <button
                type="button"
                onClick={() => setInlineRescueOpen((o) => !o)}
                className="flex items-center gap-1 text-xs text-[var(--accent-moss-text)] underline hover:opacity-80"
              >
                <SlidersHorizontal size={12} strokeWidth={1.5} />
                {t.decoder.adjustLatestSlantPhase}
              </button>
              <button
                type="button"
                onClick={() => onOpenGalleryItem(latestCaptured)}
                className="text-xs text-[var(--ink-secondary)] underline hover:text-[var(--ink-primary)]"
              >
                {t.decoder.openFullView}
              </button>
            </div>
          )}
        </>
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-medium tracking-wider text-[var(--ink-primary)]">
              {t.decoder.controlsTitle}
            </span>
            <label className="flex items-center gap-2 text-xs text-[var(--ink-primary)]">
              <input
                type="checkbox"
                checked={autoVis}
                onChange={(e) => onChangeAutoVis(e.target.checked)}
                className="accent-[var(--accent-moss)]"
              />
              {t.decoder.autoVisLabel}
            </label>
          </div>

          <div className="flex gap-2">
            <select
              aria-label={t.decoder.fallbackModeAria}
              value={fallbackModeId}
              onChange={(e) => setFallbackModeId(e.target.value)}
              className="touch-target min-w-0 flex-1 rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] px-2.5 text-xs text-[var(--ink-primary)]"
            >
              {modeGroups.map((g) => (
                <optgroup key={g.family} label={g.label}>
                  {g.modes.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name} ({m.width}×{m.height})
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
            <button
              type="button"
              onClick={handleForceStart}
              className="touch-target flex shrink-0 items-center gap-1.5 rounded-[2px] border border-[var(--ink-primary)] bg-[var(--bg-paper)] px-3 text-xs tracking-wider text-[var(--ink-primary)] hover:bg-[var(--bg-linen)]"
            >
              <Play size={13} strokeWidth={1.5} />
              {t.decoder.forceStart}
            </button>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-3">
              <label className="flex items-center gap-1.5 text-[var(--ink-primary)]">
                <input
                  type="checkbox"
                  checked={autoSave}
                  onChange={(e) => onChangeAutoSave(e.target.checked)}
                  className="accent-[var(--accent-moss)]"
                />
                {t.decoder.autoSave}
              </label>

              {latestCaptured && latestCaptured.protocol === 'sstv' && (
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => setInlineRescueOpen((o) => !o)}
                    className="flex items-center gap-1 text-xs text-[var(--accent-moss-text)] underline hover:opacity-80"
                  >
                    <SlidersHorizontal size={12} strokeWidth={1.5} />
                    {t.decoder.adjustLatestSlantPhase}
                  </button>
                  <button
                    type="button"
                    onClick={() => onOpenGalleryItem(latestCaptured)}
                    className="text-xs text-[var(--ink-secondary)] underline hover:text-[var(--ink-primary)]"
                  >
                    {t.decoder.openFullView}
                  </button>
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={handleResetDecoder}
              className="touch-target flex items-center gap-1 px-2 text-xs text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
            >
              <RotateCcw size={13} strokeWidth={1.4} />
              {t.decoder.reset}
            </button>
          </div>
        </>
      )}

      {/* Inline Latest-Frame Slant / Phase Rescue Controls with ◀ / ▶ Steppers */}
      {inlineRescueOpen && latestCaptured && canInlineRescue && (
        <div className="space-y-2.5 border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] font-medium tracking-wider text-[var(--ink-primary)]">
              {formatMessage(t.decoder.inlineRescueTitle, {
                mode: latestCaptured.mode.shortName,
              })}
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={inlineRedrawing}
                onClick={() => void handleInlineAutoSlant()}
                className="flex h-8 items-center gap-1 rounded-[2px] border border-[var(--accent-moss)] bg-[var(--accent-moss)] px-2.5 text-[11px] text-[var(--accent-on-solid)] hover:opacity-90 disabled:opacity-50"
              >
                <Sparkles size={12} strokeWidth={1.5} />
                {t.decoder.autoSlant}
              </button>
              <button
                type="button"
                disabled={inlineRedrawing}
                onClick={() => scheduleInlineRedraw(0, 0, 0, false)}
                className="flex h-8 items-center gap-1 rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] px-2 text-[11px] text-[var(--ink-primary)] hover:bg-[var(--bg-linen)]"
              >
                {t.decoder.resetZero}
              </button>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <div className="flex justify-between text-[11px] tabular-nums">
                <span className="text-[var(--ink-secondary)]">{t.decoder.slantLabel}</span>
                <span className="text-[var(--ink-primary)]">
                  {inlineSlant > 0 ? `+${inlineSlant}` : inlineSlant} ppm
                </span>
              </div>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  aria-label={t.decoder.slantLeftAria}
                  onClick={() =>
                    scheduleInlineRedraw(
                      Math.max(-5000, inlineSlant - 2),
                      inlinePhase,
                      inlineVerticalShift,
                      false,
                    )
                  }
                  className="touch-target flex shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] text-[var(--ink-primary)]"
                >
                  <ChevronLeft size={15} strokeWidth={1.5} />
                </button>
                <input
                  aria-label={t.decoder.slantSliderAria}
                  type="range"
                  min={-5000}
                  max={5000}
                  step={2}
                  value={inlineSlant}
                  onChange={(e) =>
                    scheduleInlineRedraw(
                      Number(e.target.value),
                      inlinePhase,
                      inlineVerticalShift,
                      true,
                    )
                  }
                  onPointerUp={handleInlineSliderRelease}
                  onTouchEnd={handleInlineSliderRelease}
                  onKeyUp={handleInlineSliderRelease}
                  className="min-w-0 flex-1"
                />
                <button
                  type="button"
                  aria-label={t.decoder.slantRightAria}
                  onClick={() =>
                    scheduleInlineRedraw(
                      Math.min(5000, inlineSlant + 2),
                      inlinePhase,
                      inlineVerticalShift,
                      false,
                    )
                  }
                  className="touch-target flex shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] text-[var(--ink-primary)]"
                >
                  <ChevronRight size={15} strokeWidth={1.5} />
                </button>
              </div>
            </div>

            <div className="space-y-1">
              <div className="flex justify-between text-[11px] tabular-nums">
                <span className="text-[var(--ink-secondary)]">{t.decoder.phaseLabel}</span>
                <span className="text-[var(--ink-primary)]">
                  {inlinePhase > 0 ? `+${inlinePhase.toFixed(1)}` : inlinePhase.toFixed(1)} ms
                </span>
              </div>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  aria-label={t.decoder.phaseLeftAria}
                  onClick={() =>
                    scheduleInlineRedraw(
                      inlineSlant,
                      Number(Math.max(-inlinePhaseLimitMs, inlinePhase - 0.1).toFixed(1)),
                      inlineVerticalShift,
                      false,
                    )
                  }
                  className="touch-target flex shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] text-[var(--ink-primary)]"
                >
                  <ChevronLeft size={15} strokeWidth={1.5} />
                </button>
                <input
                  aria-label={t.decoder.phaseSliderAria}
                  type="range"
                  min={-inlinePhaseLimitMs}
                  max={inlinePhaseLimitMs}
                  step={0.1}
                  value={inlinePhase}
                  onChange={(e) =>
                    scheduleInlineRedraw(
                      inlineSlant,
                      Number(e.target.value),
                      inlineVerticalShift,
                      true,
                    )
                  }
                  onPointerUp={handleInlineSliderRelease}
                  onTouchEnd={handleInlineSliderRelease}
                  onKeyUp={handleInlineSliderRelease}
                  className="min-w-0 flex-1"
                />
                <button
                  type="button"
                  aria-label={t.decoder.phaseRightAria}
                  onClick={() =>
                    scheduleInlineRedraw(
                      inlineSlant,
                      Number(Math.min(inlinePhaseLimitMs, inlinePhase + 0.1).toFixed(1)),
                      inlineVerticalShift,
                      false,
                    )
                  }
                  className="touch-target flex shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] text-[var(--ink-primary)]"
                >
                  <ChevronRight size={15} strokeWidth={1.5} />
                </button>
              </div>
            </div>
          </div>

          {latestCaptured.protocol === 'sstv' && (
            <div className="space-y-1">
              <div className="flex justify-between text-[11px] tabular-nums">
                <span className="text-[var(--ink-secondary)]">{t.decoder.verticalRollLabel}</span>
                <span className="text-[var(--ink-primary)]">
                  {inlineVerticalShift > 0 ? `+${inlineVerticalShift}` : inlineVerticalShift}{' '}
                  {t.decoder.verticalRollUnit}
                </span>
              </div>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  aria-label={t.decoder.verticalRollDownAria}
                  onClick={() =>
                    scheduleInlineRedraw(
                      inlineSlant,
                      inlinePhase,
                      wrapInlineVerticalRoll(inlineVerticalShift - 1, latestCaptured.image.height),
                      false,
                    )
                  }
                  className="touch-target flex shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] text-[var(--ink-primary)]"
                >
                  <ChevronDown size={15} strokeWidth={1.5} />
                </button>
                <input
                  aria-label={t.decoder.verticalRollSliderAria}
                  type="range"
                  min={-inlineVerticalRollHalf}
                  max={inlineVerticalRollHalf}
                  step={1}
                  value={inlineVerticalShift}
                  onChange={(e) =>
                    scheduleInlineRedraw(
                      inlineSlant,
                      inlinePhase,
                      Number(e.target.value),
                      false,
                    )
                  }
                  className="min-w-0 flex-1"
                />
                <button
                  type="button"
                  aria-label={t.decoder.verticalRollUpAria}
                  onClick={() =>
                    scheduleInlineRedraw(
                      inlineSlant,
                      inlinePhase,
                      wrapInlineVerticalRoll(inlineVerticalShift + 1, latestCaptured.image.height),
                      false,
                    )
                  }
                  className="touch-target flex shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] text-[var(--ink-primary)]"
                >
                  <ChevronUp size={15} strokeWidth={1.5} />
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );

  const renderInputGainAndFileBlock = () => (
    <div
      data-w95-panel="true"
      className="space-y-3 border border-[var(--border-hairline)] bg-[var(--bg-paper)] p-3"
    >
      <div className="space-y-1">
        <div className="flex items-center justify-between text-xs">
          <label htmlFor="rx-gain" className="text-[var(--ink-secondary)]">
            {t.decoder.inputGainLabel}
          </label>
          <span className="tabular-nums text-[var(--ink-primary)]">
            {Math.round(inputGain * 100)}%
          </span>
        </div>
        <input
          id="rx-gain"
          type="range"
          min={0}
          max={300}
          step={5}
          value={Math.round(inputGain * 100)}
          onChange={(e) => onChangeInputGain(Number(e.target.value) / 100)}
          className="w-full"
        />
      </div>

      {inputDevices.length > 0 && (
        <select
          aria-label={t.decoder.audioInputAria}
          value={selectedDeviceId}
          onChange={(e) => {
            onSelectDevice(e.target.value);
            if (audioState.micActive) {
              void engine.startMicCapture(e.target.value);
            }
          }}
          className="touch-target w-full rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] px-2.5 text-xs text-[var(--ink-primary)]"
        >
          <option value="">{t.decoder.defaultMicOption}</option>
          {inputDevices.map((d) => (
            <option key={d.deviceId} value={d.deviceId}>
              {d.label}
            </option>
          ))}
        </select>
      )}

      {/* Local Audio File Dual-Speed Decode */}
      <div className="flex flex-wrap items-center gap-2 border-t border-[var(--border-hairline)] pt-2.5">
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          className="touch-target flex flex-1 items-center justify-center gap-1.5 rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-linen)] px-2.5 text-xs tracking-wider text-[var(--ink-primary)] hover:opacity-85"
        >
          <FileAudio size={14} strokeWidth={1.4} />
          {t.decoder.loadAudioFile}
        </button>
        <div
          data-w95-seg="true"
          className="flex rounded-[2px] border border-[var(--border-hairline)] text-[11px]"
        >
          <button
            type="button"
            aria-pressed={fileDecodeSpeed === 'fast'}
            onClick={() => setFileDecodeSpeed('fast')}
            className={`touch-target px-2.5 ${
              fileDecodeSpeed === 'fast'
                ? 'bg-[var(--ink-primary)] text-[var(--bg-paper)]'
                : 'bg-[var(--bg-paper)] text-[var(--ink-secondary)]'
            }`}
          >
            {t.decoder.speedFast}
          </button>
          <button
            type="button"
            aria-pressed={fileDecodeSpeed === '1x'}
            onClick={() => setFileDecodeSpeed('1x')}
            className={`touch-target px-2.5 ${
              fileDecodeSpeed === '1x'
                ? 'bg-[var(--ink-primary)] text-[var(--bg-paper)]'
                : 'bg-[var(--bg-paper)] text-[var(--ink-secondary)]'
            }`}
          >
            {t.decoder.speed1x}
          </button>
        </div>
      </div>

      {fileDecodeSpeed === '1x' && (
        <label className="flex items-center gap-2 text-xs text-[var(--ink-secondary)]">
          <input
            type="checkbox"
            checked={fileMonitorAudio}
            onChange={(e) => setFileMonitorAudio(e.target.checked)}
            className="accent-[var(--accent-moss)]"
          />
          {t.decoder.monitor1xAudio}
        </label>
      )}
    </div>
  );

  const renderGalleryBlock = () => (
    <div
      data-w95-panel="true"
      data-w95-gallery="true"
      className="border border-[var(--border-hairline)] bg-[var(--bg-paper)]"
    >
      <button
        type="button"
        data-w95-plain="true"
        onClick={() => setGalleryOpen((o) => !o)}
        className="touch-target flex w-full items-center justify-between px-3 text-left text-xs font-medium text-[var(--ink-primary)] hover:bg-[var(--bg-linen)]"
      >
        <span>{formatMessage(t.decoder.galleryTitle, { count: gallery.length })}</span>
        {galleryOpen ? (
          <ChevronUp size={14} strokeWidth={1.5} className="text-[var(--ink-secondary)]" />
        ) : (
          <ChevronDown size={14} strokeWidth={1.5} className="text-[var(--ink-secondary)]" />
        )}
      </button>

      {galleryOpen && (
        <div
          className={`border-t border-[var(--border-hairline)] p-2.5 ${
            isMobile ? '' : 'max-h-[24dvh] overflow-y-auto'
          }`}
        >
          {gallery.length === 0 ? (
            <p
              data-w95-empty="true"
              className="bg-[var(--bg-linen)] px-3 py-4 text-center text-[11px] text-[var(--ink-secondary)]"
            >
              {t.decoder.galleryEmpty}
            </p>
          ) : (
            <div
              className={`grid gap-2 ${
                isMobile ? 'grid-cols-2 sm:grid-cols-3' : 'grid-cols-2'
              }`}
            >
              {gallery.map((item) => (
                <div
                  key={item.frameId}
                  data-w95-gal-item="true"
                  className="border border-[var(--border-hairline)] bg-[var(--bg-paper)]"
                >
                  <button
                    type="button"
                    data-w95-plain="true"
                    onClick={() => onOpenGalleryItem(item)}
                    className="block w-full bg-[var(--ink-deep-canvas)] p-1 text-left"
                  >
                    <img
                      src={item.previewUrl}
                      alt={item.mode.name}
                      className="aspect-[4/3] w-full object-contain"
                    />
                  </button>
                  <div className="flex items-center justify-between gap-1 px-2 py-1.5 text-[10px]">
                    <div className="min-w-0">
                      <div className="truncate font-medium text-[var(--ink-primary)]">
                        {item.mode.shortName} · {item.image.width}×{item.image.height}
                      </div>
                      <div className="tabular-nums text-[var(--ink-secondary)]">
                        {new Date(item.timestamp).toLocaleTimeString()} ·{' '}
                        {(item.syncQuality * 100).toFixed(0)}%
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-0.5">
                      <button
                        type="button"
                        data-w95-icon-xs="true"
                        aria-label={t.decoder.downloadFrameAria}
                        onClick={() => {
                          const runDownload = () => {
                            const res = triggerImageDownload(item, 'png', false, watermarkSettings);
                            if (res.clamped) {
                              onToast(
                                formatMessage(t.modal.toastUpscaleClamped, {
                                  requested: res.requestedFactor,
                                  effective: res.effectiveFactor,
                                }),
                              );
                            } else {
                              onToast(t.modal.toastPngDownloaded);
                            }
                          };
                          if (watermarkSettings.enabled) {
                            void ensureWatermarkFontLoaded(watermarkSettings).then(runDownload);
                          } else {
                            runDownload();
                          }
                        }}
                        className="flex h-7 w-7 shrink-0 items-center justify-center text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                      >
                        <Download size={12} strokeWidth={1.4} />
                      </button>
                      <button
                        type="button"
                        data-w95-icon-xs="true"
                        aria-label={t.decoder.discardFrameAria}
                        onClick={() => onDiscardGalleryItem(item.frameId)}
                        className="flex h-7 w-7 shrink-0 items-center justify-center text-[var(--ink-secondary)] hover:text-[var(--accent-terracotta-text)]"
                      >
                        <Trash2 size={12} strokeWidth={1.4} />
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );

  return (
    <section
      aria-label={t.decoder.sectionAria}
      className="flex flex-col gap-4"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        const file = e.dataTransfer.files?.[0];
        if (file) void handleAudioFile(file);
      }}
    >
      <input
        ref={fileInputRef}
        type="file"
        accept="audio/*,.wav,.mp3,.ogg,.flac"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) {
            void handleAudioFile(f);
            e.target.value = '';
          }
        }}
      />

      <WorkspaceHeader
        protocol={protocol}
        onChangeProtocol={onChangeProtocol}
        eyebrow={isAvoxa ? t.avoxa.rxEyebrow : isWefax ? t.wefax.rxEyebrow : t.decoder.eyebrow}
        title={isAvoxa ? t.avoxa.rxTitle : isWefax ? t.wefax.rxTitle : t.decoder.title}
      >
        <button
          type="button"
          data-w95-primary-action="true"
          onClick={() => void handleToggleMic()}
          className={`touch-target flex items-center justify-center gap-2 rounded-[2px] border px-4 text-xs tracking-[0.1em] transition-opacity duration-300 ${
            audioState.micActive
              ? 'border-[var(--accent-terracotta)] bg-[var(--accent-terracotta)] text-[var(--accent-on-solid)]'
              : 'border-[var(--accent-moss)] bg-[var(--accent-moss)] text-[var(--accent-on-solid)] hover:opacity-90'
          }`}
        >
          {audioState.micActive ? (
            <>
              <MicOff size={14} strokeWidth={1.5} />
              {t.decoder.stopMic}
            </>
          ) : (
            <>
              <Mic size={14} strokeWidth={1.5} />
              {t.decoder.startMic}
            </>
          )}
        </button>

        {receiving && (
          <button
            type="button"
            onClick={handleCancelDecode}
            className="touch-target flex items-center gap-1.5 rounded-[2px] border border-[var(--accent-terracotta)] bg-[var(--bg-paper)] px-3 text-xs tracking-wider text-[var(--accent-terracotta-text)] hover:bg-[var(--bg-linen)]"
          >
            <XCircle size={14} strokeWidth={1.5} />
            {t.decoder.cancelDecode}
          </button>
        )}

        {audioState.realtimeFileActive && (
          <button
            type="button"
            onClick={() => engine.stopRealtimeStream()}
            className="touch-target flex items-center gap-1.5 rounded-[2px] border border-[var(--accent-terracotta)] bg-[var(--bg-paper)] px-3 text-xs text-[var(--accent-terracotta-text)]"
          >
            <Square size={13} strokeWidth={1.5} />
            {t.decoder.stopSim}
          </button>
        )}

        {isWefax || isAvoxa ? (
          <button
            type="button"
            disabled={
              isAvoxa
                ? !isAvoxaReceiving(avoxaStatus) || avoxaStatus.stage === 'preamble'
                : wefaxStatus.state !== 'receiving' || wefaxStatus.currentLine === 0
            }
            onClick={() =>
              isAvoxa ? engine.stopAndCaptureAvoxaRx() : engine.stopAndCaptureWefaxRx()
            }
            className="touch-target flex items-center gap-1.5 rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] px-3 text-xs text-[var(--ink-primary)] hover:bg-[var(--bg-linen)] disabled:opacity-45"
          >
            <Camera size={14} strokeWidth={1.4} />
            {t.wefax.stopAndCaptureProgress}
          </button>
        ) : (
          <button
            type="button"
            onClick={() => onManualCapture(liveCanvasRef.current)}
            className="touch-target flex items-center gap-1.5 rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] px-3 text-xs text-[var(--ink-primary)] hover:bg-[var(--bg-linen)]"
          >
            <Camera size={14} strokeWidth={1.4} />
            {t.decoder.manualCapture}
          </button>
        )}
      </WorkspaceHeader>

      {/* Desktop: two-column single-screen cockpit (Left: Canvas+Controls, Right: VU+Spectrum/Waterfall+Gallery).
          Mobile: single column. The branch must not depend on the open page: the live canvas and waterfall
          stay mounted while Encode or Adjust is shown. */}
      {!isMobile ? (
        <div
          data-w95-decode-grid="true"
          className="grid grid-cols-1 gap-3 desk:grid-cols-[minmax(0,55fr)_minmax(240px,45fr)] md:gap-5 lg:gap-6"
        >
          {/* Left Column (60%): Live SSTV Scan Canvas + Telemetry + Mode Controls */}
          <div className="flex min-w-0 flex-col gap-3">
            {renderLiveCanvasBlock()}
            {isWin95 && (
              <HorizontalResizeHandle
                value={clampedWin95RxH}
                min={win95RxMinH}
                max={win95RxMaxH}
                defaultValue={getDefaultWin95DecodeCanvasH()}
                ariaLabel="Resize live preview height"
                onChange={setWin95RxCanvasH}
                onCommit={(px) => {
                  try {
                    window.localStorage.setItem(WIN95_DECODE_CANVAS_H_KEY, String(Math.round(px)));
                  } catch {
                    // Ignore storage access errors
                  }
                }}
              />
            )}
            {renderTelemetryStrip()}
            {renderDecoderModeControls()}
          </div>

          {/* Right Column (40%): VU Meter + Spectrum/Waterfall + Gain/File + Scrollable Gallery */}
          <div
            data-w95-decode-right="true"
            className="flex min-w-0 flex-col gap-3 desk:border-l desk:border-[var(--border-hairline)] desk:pl-4 md:pl-5 lg:pl-6"
          >
            <SpectrumWaterfall
              subscribeSpectrum={subscribeSpectrum}
              protocol={protocol}
              active={audioState.micActive || audioState.realtimeFileActive}
              sampleRate={audioState.sampleRate}
              compact={true}
              resizable={true}
            />
            {renderInputGainAndFileBlock()}
            {renderGalleryBlock()}
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-4">
          {renderLiveCanvasBlock()}
          {renderTelemetryStrip()}
          <SpectrumWaterfall
            subscribeSpectrum={subscribeSpectrum}
            protocol={protocol}
            active={audioState.micActive || audioState.realtimeFileActive}
            sampleRate={audioState.sampleRate}
          />
          {renderDecoderModeControls()}
          {renderInputGainAndFileBlock()}
          {renderGalleryBlock()}
        </div>
      )}
    </section>
  );
}
