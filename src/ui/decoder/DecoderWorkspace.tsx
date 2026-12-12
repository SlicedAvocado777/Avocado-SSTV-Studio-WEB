import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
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
  ScanLinePatch,
  SpectrumFrame,
  SstvAudioEngine,
  WorkspaceMode,
} from '../../audio';
import type { DecoderStatus } from '../../dsp';
import { groupModesByFamily } from '../composer/types';
import type { CapturedGalleryItem } from '../../hooks/useSstvSession';
import { formatMessage, useI18n } from '../../i18n';
import { SpectrumWaterfall } from './SpectrumWaterfall';

interface DecoderWorkspaceProps {
  readonly engine: SstvAudioEngine;
  readonly isMobile: boolean;
  readonly workspaceMode: WorkspaceMode;
  readonly audioState: AudioLifecycleState;
  readonly rxStatus: DecoderStatus;
  readonly activeRxDimensions: { width: number; height: number };
  readonly autoVis: boolean;
  readonly onChangeAutoVis: (enabled: boolean) => void;
  readonly txMuteRx: boolean;
  readonly onChangeTxMuteRx: (enabled: boolean) => void;
  readonly inputGain: number;
  readonly onChangeInputGain: (gain: number) => void;
  readonly autoSave: boolean;
  readonly onChangeAutoSave: (enabled: boolean) => void;
  readonly inputDevices: readonly AudioInputDeviceInfo[];
  readonly selectedDeviceId: string;
  readonly onSelectDevice: (id: string) => void;
  readonly onRefreshDevices: () => Promise<void>;
  readonly gallery: readonly CapturedGalleryItem[];
  readonly onOpenGalleryItem: (item: CapturedGalleryItem) => void;
  readonly onUpdateGalleryItem: (
    frameId: string,
    image: CapturedGalleryItem['image'],
    slantPpm: number,
    phaseMs: number,
    verticalShiftRows: number,
  ) => void;
  readonly onDiscardGalleryItem: (frameId: string) => void;
  readonly onManualCapture: (canvas: HTMLCanvasElement | null) => void;
  readonly subscribeSpectrum: (listener: (frame: SpectrumFrame) => void) => () => void;
  readonly subscribeScanPatch: (listener: (patch: ScanLinePatch) => void) => () => void;
  readonly subscribeLiveCanvasReset: (listener: (w: number, h: number) => void) => () => void;
  readonly onToast: (msg: string) => void;
}

export function DecoderWorkspace({
  engine,
  isMobile,
  workspaceMode,
  audioState,
  rxStatus,
  activeRxDimensions,
  autoVis,
  onChangeAutoVis,
  txMuteRx,
  onChangeTxMuteRx,
  inputGain,
  onChangeInputGain,
  autoSave,
  onChangeAutoSave,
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
  onToast,
}: DecoderWorkspaceProps) {
  const { t } = useI18n();
  const modeGroups = useMemo(() => groupModesByFamily(t.modeFamilies), [t.modeFamilies]);
  const [fallbackModeId, setFallbackModeId] = useState('robot36');
  const [fileDecodeSpeed, setFileDecodeSpeed] = useState<'fast' | '1x'>('fast');
  const [fileMonitorAudio, setFileMonitorAudio] = useState(false);
  const [offlineProgress, setOfflineProgress] = useState<number | null>(null);
  const [galleryOpen, setGalleryOpen] = useState(true);
  const [inlineRescueOpen, setInlineRescueOpen] = useState(false);
  const [inlineRedrawing, setInlineRedrawing] = useState(false);

  const liveCanvasRef = useRef<HTMLCanvasElement | null>(null);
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
  useEffect(() => {
    return subscribeLiveCanvasReset((w, h) => {
      const canvas = liveCanvasRef.current;
      if (!canvas) return;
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
  useEffect(() => {
    return subscribeScanPatch((patch) => {
      const canvas = liveCanvasRef.current;
      if (!canvas) return;
      if (canvas.width !== patch.width || canvas.height !== patch.height) {
        canvas.width = patch.width;
        canvas.height = patch.height;
      }
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      const imgData = new ImageData(
        new Uint8ClampedArray(patch.rgba),
        patch.width,
        patch.rowCount,
      );
      ctx.putImageData(imgData, 0, patch.startRow);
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
    engine.forceStartRx(fallbackModeId);
  };

  const handleCancelDecode = () => {
    engine.cancelDecodeRx();
    onToast(t.decoder.toastDecodeCancelled);
  };

  const handleResetDecoder = () => {
    engine.stopRealtimeStream();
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

  const handleAudioFile = async (file: File) => {
    if (fileDecodeSpeed === '1x' && fileMonitorAudio) {
      engine.ensureAudioContextSync();
    }
    try {
      const arrayBuf = await file.arrayBuffer();
      const { samples, sampleRate } = await engine.decodeAudioFileToPcm(arrayBuf, file.name);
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

        const previewCanvas = document.createElement('canvas');
        previewCanvas.width = frame.image.width;
        previewCanvas.height = frame.image.height;
        const pctx = previewCanvas.getContext('2d');
        if (pctx) {
          pctx.putImageData(
            new ImageData(
              new Uint8ClampedArray(frame.image.data),
              frame.image.width,
              frame.image.height,
            ),
            0,
            0,
          );
        }
        const item: CapturedGalleryItem = {
          frameId: frame.frameId,
          mode: frame.mode,
          image: frame.image,
          previewUrl: previewCanvas.toDataURL('image/png'),
          timestamp: Date.now(),
          syncQuality: frame.syncQuality,
          slantPpm: frame.slantPpm,
          phaseMs: frame.phaseMs,
          verticalShiftRows: 0,
          frequencyOffsetHz: frame.frequencyOffsetHz,
          visDetected: frame.visDetected,
          visParityOk: frame.visParityOk,
          isTxMonitor: false,
        };
        onOpenGalleryItem(item);
      } else {
        engine.startRealtimeStreamDecode(samples, sampleRate, {
          monitorAudio: fileMonitorAudio,
          isSoftwareLoopback: false,
          manualModeId: forcedMode,
        });
        onToast(formatMessage(t.decoder.toastSimStarted, { name: file.name }));
      }
    } catch (err) {
      setOfflineProgress(null);
      onToast(err instanceof Error ? err.message : t.decoder.toastFileParseFailed);
    }
  };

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

  // Desktop standalone Decode uses two-column single-screen layout (>= 1024px)
  const isDesktopTwoCol = !isMobile && workspaceMode === 'decode';
  const isSimultaneous = !isMobile && workspaceMode === 'simultaneous';
  const latestCaptured = gallery[0] ?? null;
  const canInlineRescue = Boolean(latestCaptured && !latestCaptured.frameId.startsWith('manual-'));
  const inlinePhaseLimitMs = latestCaptured
    ? Math.max(250, Math.ceil(latestCaptured.mode.frameMs * 0.55))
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

  const paintImageToLiveCanvas = (img: CapturedGalleryItem['image']) => {
    const canvas = liveCanvasRef.current;
    if (!canvas) return;
    canvas.width = img.width;
    canvas.height = img.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.putImageData(
      new ImageData(new Uint8ClampedArray(img.data), img.width, img.height),
      0,
      0,
    );
  };

  const applyInlineRedraw = async (
    nextSlant: number,
    nextPhase: number,
    nextVerticalShift: number,
  ) => {
    if (!latestCaptured || !canInlineRescue) return;
    setInlineRedrawing(true);
    try {
      const redrawn = await engine.redrawFrame(latestCaptured.frameId, {
        slantPpm: nextSlant,
        phaseMs: nextPhase,
        verticalShiftRows: nextVerticalShift,
      });
      onUpdateGalleryItem(
        latestCaptured.frameId,
        redrawn,
        nextSlant,
        nextPhase,
        nextVerticalShift,
      );
      paintImageToLiveCanvas(redrawn);
    } catch {
      onToast(t.decoder.toastNotInRedrawCache);
    } finally {
      setInlineRedrawing(false);
    }
  };

  const handleInlineAutoSlant = async () => {
    if (!latestCaptured || !canInlineRescue) return;
    setInlineRedrawing(true);
    try {
      const keepVerticalShift = Math.round(latestCaptured.verticalShiftRows);
      const res = await engine.autoSlantFrame(latestCaptured.frameId, keepVerticalShift);
      const roundedSlant = Math.round(res.slantPpm);
      const roundedPhase = Number(res.phaseMs.toFixed(1));
      onUpdateGalleryItem(
        latestCaptured.frameId,
        res.image,
        roundedSlant,
        roundedPhase,
        keepVerticalShift,
      );
      paintImageToLiveCanvas(res.image);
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
  const maxCanvasHeight = isDesktopTwoCol ? '54dvh' : isSimultaneous ? '36dvh' : '50dvh';

  const renderLiveCanvasBlock = () => (
    <div className="space-y-1.5">
      <div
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

        {/* Top-left Mode / Monitor Badge */}
        <div className="pointer-events-none absolute left-2 top-2 flex flex-wrap gap-1.5">
          {audioState.isTxMonitorActive ? (
            <span className="rounded-[2px] border border-[var(--accent-terracotta)] bg-[var(--bg-paper)] px-2 py-0.5 text-[10px] tracking-wider text-[var(--accent-terracotta-text)]">
              {t.decoder.badgeTxMonitor}
            </span>
          ) : isFreeRun ? (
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
            <div className="mb-2 text-xs tracking-wider tabular-nums">
              {formatMessage(t.decoder.offlineDecoding, {
                pct: Math.round(offlineProgress * 100),
              })}
            </div>
            <div className="h-[2px] w-48 bg-[var(--ink-secondary)]">
              <div
                className="h-full bg-[var(--accent-on-solid)]"
                style={{ width: `${Math.round(offlineProgress * 100)}%` }}
              />
            </div>
          </div>
        )}
      </div>

      {/* Hairline Scan Progress Bar */}
      <div className="h-[2px] w-full bg-[var(--border-hairline)]">
        <div
          className="h-full transition-all duration-150"
          style={{
            width: `${progressPct}%`,
            backgroundColor: isFreeRun ? 'var(--ink-secondary)' : 'var(--accent-moss)',
          }}
        />
      </div>
    </div>
  );

  const renderTelemetryStrip = () => (
    <div className="grid grid-cols-2 gap-2.5 border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-2.5 text-xs sm:grid-cols-4">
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

  const renderDecoderModeControls = () => (
    <div className="space-y-2.5 border-t border-[var(--border-hairline)] pt-3">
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

          {latestCaptured && (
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
                onClick={() => void applyInlineRedraw(0, 0, 0)}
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
                  {Math.round(latestCaptured.slantPpm) > 0
                    ? `+${Math.round(latestCaptured.slantPpm)}`
                    : Math.round(latestCaptured.slantPpm)}{' '}
                  ppm
                </span>
              </div>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  aria-label={t.decoder.slantLeftAria}
                  onClick={() =>
                    void applyInlineRedraw(
                      Math.max(-5000, Math.round(latestCaptured.slantPpm) - 2),
                      Number(latestCaptured.phaseMs.toFixed(1)),
                      Math.round(latestCaptured.verticalShiftRows),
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
                  value={Math.round(latestCaptured.slantPpm)}
                  onChange={(e) =>
                    void applyInlineRedraw(
                      Number(e.target.value),
                      Number(latestCaptured.phaseMs.toFixed(1)),
                      Math.round(latestCaptured.verticalShiftRows),
                    )
                  }
                  className="min-w-0 flex-1"
                />
                <button
                  type="button"
                  aria-label={t.decoder.slantRightAria}
                  onClick={() =>
                    void applyInlineRedraw(
                      Math.min(5000, Math.round(latestCaptured.slantPpm) + 2),
                      Number(latestCaptured.phaseMs.toFixed(1)),
                      Math.round(latestCaptured.verticalShiftRows),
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
                  {latestCaptured.phaseMs > 0
                    ? `+${latestCaptured.phaseMs.toFixed(1)}`
                    : latestCaptured.phaseMs.toFixed(1)}{' '}
                  ms
                </span>
              </div>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  aria-label={t.decoder.phaseLeftAria}
                  onClick={() =>
                    void applyInlineRedraw(
                      Math.round(latestCaptured.slantPpm),
                      Number(Math.max(-inlinePhaseLimitMs, latestCaptured.phaseMs - 0.1).toFixed(1)),
                      Math.round(latestCaptured.verticalShiftRows),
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
                  value={Number(latestCaptured.phaseMs.toFixed(1))}
                  onChange={(e) =>
                    void applyInlineRedraw(
                      Math.round(latestCaptured.slantPpm),
                      Number(e.target.value),
                      Math.round(latestCaptured.verticalShiftRows),
                    )
                  }
                  className="min-w-0 flex-1"
                />
                <button
                  type="button"
                  aria-label={t.decoder.phaseRightAria}
                  onClick={() =>
                    void applyInlineRedraw(
                      Math.round(latestCaptured.slantPpm),
                      Number(Math.min(inlinePhaseLimitMs, latestCaptured.phaseMs + 0.1).toFixed(1)),
                      Math.round(latestCaptured.verticalShiftRows),
                    )
                  }
                  className="touch-target flex shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] text-[var(--ink-primary)]"
                >
                  <ChevronRight size={15} strokeWidth={1.5} />
                </button>
              </div>
            </div>
          </div>

          <div className="space-y-1">
            <div className="flex justify-between text-[11px] tabular-nums">
              <span className="text-[var(--ink-secondary)]">{t.decoder.verticalRollLabel}</span>
              <span className="text-[var(--ink-primary)]">
                {Math.round(latestCaptured.verticalShiftRows) > 0
                  ? `+${Math.round(latestCaptured.verticalShiftRows)}`
                  : Math.round(latestCaptured.verticalShiftRows)}{' '}
                {t.decoder.verticalRollUnit}
              </span>
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                aria-label={t.decoder.verticalRollDownAria}
                onClick={() =>
                  void applyInlineRedraw(
                    Math.round(latestCaptured.slantPpm),
                    Number(latestCaptured.phaseMs.toFixed(1)),
                    wrapInlineVerticalRoll(
                      Math.round(latestCaptured.verticalShiftRows) - 1,
                      latestCaptured.image.height,
                    ),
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
                value={Math.round(latestCaptured.verticalShiftRows)}
                onChange={(e) =>
                  void applyInlineRedraw(
                    Math.round(latestCaptured.slantPpm),
                    Number(latestCaptured.phaseMs.toFixed(1)),
                    Number(e.target.value),
                  )
                }
                className="min-w-0 flex-1"
              />
              <button
                type="button"
                aria-label={t.decoder.verticalRollUpAria}
                onClick={() =>
                  void applyInlineRedraw(
                    Math.round(latestCaptured.slantPpm),
                    Number(latestCaptured.phaseMs.toFixed(1)),
                    wrapInlineVerticalRoll(
                      Math.round(latestCaptured.verticalShiftRows) + 1,
                      latestCaptured.image.height,
                    ),
                  )
                }
                className="touch-target flex shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] text-[var(--ink-primary)]"
              >
                <ChevronUp size={15} strokeWidth={1.5} />
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );

  const renderInputGainAndFileBlock = () => (
    <div className="space-y-3 border border-[var(--border-hairline)] bg-[var(--bg-paper)] p-3">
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

      {isSimultaneous && (
        <label className="flex items-center gap-2 text-xs text-[var(--ink-primary)]">
          <input
            type="checkbox"
            checked={txMuteRx}
            onChange={(e) => onChangeTxMuteRx(e.target.checked)}
            className="accent-[var(--accent-moss)]"
          />
          {t.decoder.txMuteRxLabel}
        </label>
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
        <div className="flex rounded-[2px] border border-[var(--border-hairline)] text-[11px]">
          <button
            type="button"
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
    <div className="border border-[var(--border-hairline)] bg-[var(--bg-paper)]">
      <button
        type="button"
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
            isDesktopTwoCol ? 'max-h-[24dvh] overflow-y-auto' : ''
          }`}
        >
          {gallery.length === 0 ? (
            <p className="bg-[var(--bg-linen)] px-3 py-4 text-center text-[11px] text-[var(--ink-secondary)]">
              {t.decoder.galleryEmpty}
            </p>
          ) : (
            <div
              className={`grid gap-2 ${
                isDesktopTwoCol ? 'grid-cols-2' : 'grid-cols-2 sm:grid-cols-3'
              }`}
            >
              {gallery.map((item) => (
                <div
                  key={item.frameId}
                  className="border border-[var(--border-hairline)] bg-[var(--bg-paper)]"
                >
                  <button
                    type="button"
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
                    <button
                      type="button"
                      aria-label={t.decoder.discardFrameAria}
                      onClick={() => onDiscardGalleryItem(item.frameId)}
                      className="flex h-7 w-7 shrink-0 items-center justify-center text-[var(--ink-secondary)] hover:text-[var(--accent-terracotta-text)]"
                    >
                      <Trash2 size={12} strokeWidth={1.4} />
                    </button>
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

      {/* Section Header */}
      <div className="flex flex-wrap items-end justify-between gap-3 border-b border-[var(--border-hairline)] pb-3">
        <div>
          <p className="text-[11px] uppercase tracking-[0.18em] text-[var(--ink-secondary)]">
            {t.decoder.eyebrow}
          </p>
          <h2 className="font-editorial text-lg text-[var(--ink-primary)]">{t.decoder.title}</h2>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void handleToggleMic()}
            className={`touch-target flex items-center gap-2 rounded-[2px] border px-4 text-xs tracking-[0.1em] transition-opacity duration-300 ${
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

          {rxStatus.state === 'receiving' && (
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

          <button
            type="button"
            onClick={() => onManualCapture(liveCanvasRef.current)}
            className="touch-target flex items-center gap-1.5 rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] px-3 text-xs text-[var(--ink-primary)] hover:bg-[var(--bg-linen)]"
          >
            <Camera size={14} strokeWidth={1.4} />
            {t.decoder.manualCapture}
          </button>
        </div>
      </div>

      {/* Responsive Layout:
          - Desktop Standalone Decode (>=1024px): Two-column single-screen cockpit (Left: Canvas+Controls, Right: VU+Spectrum/Waterfall+Gallery)
          - Mobile & Desktop Simultaneous: Compact single-column stack with height-capped canvas so Spectrum/VU remain visible */}
      {isDesktopTwoCol ? (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-[60fr_40fr]">
          {/* Left Column (60%): Live SSTV Scan Canvas + Telemetry + Mode Controls */}
          <div className="flex min-w-0 flex-col gap-3">
            {renderLiveCanvasBlock()}
            {renderTelemetryStrip()}
            {renderDecoderModeControls()}
          </div>

          {/* Right Column (40%): VU Meter + Spectrum/Waterfall + Gain/File + Scrollable Gallery */}
          <div className="flex min-w-0 flex-col gap-3 lg:border-l lg:border-[var(--border-hairline)] lg:pl-6">
            <SpectrumWaterfall
              subscribeSpectrum={subscribeSpectrum}
              active={audioState.micActive || audioState.realtimeFileActive}
              sampleRate={audioState.sampleRate}
              compact={true}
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
            active={audioState.micActive || audioState.realtimeFileActive}
            sampleRate={audioState.sampleRate}
            compact={isSimultaneous}
          />
          {renderDecoderModeControls()}
          {renderInputGainAndFileBlock()}
          {renderGalleryBlock()}
        </div>
      )}
    </section>
  );
}
