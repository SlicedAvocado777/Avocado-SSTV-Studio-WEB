import { useEffect, useRef, useState } from 'react';
import type { MouseEvent } from 'react';
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Copy,
  Crosshair,
  Download,
  RotateCcw,
  Scissors,
  Send,
  Settings,
  Share2,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type { SstvAudioEngine } from '../../audio';
import { wefaxPixelXToPhaseMs } from '../../dsp';
import type { ImageBuffer, WefaxColorLineShift, WefaxSplitPhase } from '../../dsp';
import {
  resolveProtocolUpscaleFactor,
  triggerImageDownload,
} from '../../hooks/useSstvSession';
import type { CapturedGalleryItem } from '../../hooks/useSstvSession';
import { formatMessage, useI18n } from '../../i18n';
import {
  EXPORT_UPSCALE_FACTORS,
  buildExportFilename,
  ensurePixelWatermarkFontLoaded,
  estimateExportDimensions,
  renderExportDataUrl,
  renderImageWithWatermarkToCanvas,
  useWatermarkSettings,
} from '../../settings';
import type {
  ExportUpscaleFactor,
  WatermarkRenderResult,
  WatermarkSettings,
} from '../../settings';
import { mapClientPointToImageCoords } from './canvasCoords';
import {
  NumericAdjustInput,
  formatSignedDecimal,
  roundToDecimals,
} from './NumericAdjustInput';
import { CoalescedRedrawScheduler } from './redrawScheduler';
import { useBodyScrollLock } from '../useBodyScrollLock';

interface CaptureConfirmModalProps {
  readonly item: CapturedGalleryItem;
  readonly engine: SstvAudioEngine;
  readonly onUpdateItem: (
    frameId: string,
    image: CapturedGalleryItem['image'],
    slantPpm: number,
    phaseMs: number,
    verticalShiftRows: number,
    splitPhase?: WefaxSplitPhase | null,
    colorLineShift?: WefaxColorLineShift,
  ) => void;
  readonly onSendToComposer: (item: CapturedGalleryItem) => void;
  readonly onDiscard: (frameId: string) => void;
  readonly onClose: () => void;
  readonly onToast: (msg: string) => void;
}

interface ModalRedrawParams {
  readonly frameId: string;
  readonly isWefax: boolean;
  readonly slantPpm: number;
  readonly phaseMs: number;
  readonly verticalShiftRows: number;
  readonly splitPhase: WefaxSplitPhase | null;
  readonly colorLineShift: WefaxColorLineShift;
}

function wrapVerticalRoll(value: number, height: number): number {
  if (height <= 1) return 0;
  const mod = ((Math.trunc(value) % height) + height) % height;
  const half = Math.floor(height / 2);
  return mod > half ? mod - height : mod;
}

function canShareFiles(): boolean {
  if (typeof navigator === 'undefined' || !navigator.share || !navigator.canShare) {
    return false;
  }
  try {
    const dummy = new File([new Uint8Array([0])], 'test.png', { type: 'image/png' });
    return navigator.canShare({ files: [dummy] });
  } catch {
    return false;
  }
}

function paintPreviewCanvas(
  canvas: HTMLCanvasElement | null,
  img: ImageBuffer,
  options: {
    readonly forceAspect43: boolean;
    readonly upscaleFactor: number;
    readonly referenceImageWidth: number;
    readonly referenceImageHeight: number;
    readonly watermarkSettings: WatermarkSettings;
    readonly modeName: string;
    readonly timestamp: number;
  },
): WatermarkRenderResult | null {
  if (!canvas || img.width <= 0 || img.height <= 0) return null;
  return renderImageWithWatermarkToCanvas(canvas, img, {
    forceAspect43: options.forceAspect43,
    upscaleFactor: options.upscaleFactor,
    maxPreviewPixels: 2_500_000,
    referenceImageWidth: options.referenceImageWidth,
    referenceImageHeight: options.referenceImageHeight,
    watermark: {
      settings: options.watermarkSettings,
      meta: {
        modeName: options.modeName,
        timestamp: options.timestamp,
      },
    },
  });
}

export function CaptureConfirmModal({
  item,
  engine,
  onUpdateItem,
  onSendToComposer,
  onDiscard,
  onClose,
  onToast,
}: CaptureConfirmModalProps) {
  const { t } = useI18n();
  useBodyScrollLock(true);
  const {
    settings: watermarkSettings,
    pixelFontReady,
    updateSettings: updateWatermarkSettings,
    openSettingsModal,
  } = useWatermarkSettings();
  const [slantPpm, setSlantPpm] = useState(roundToDecimals(item.slantPpm, 2));
  const [phaseMs, setPhaseMs] = useState(roundToDecimals(item.phaseMs, 2));
  const [verticalShiftRows, setVerticalShiftRows] = useState(Math.round(item.verticalShiftRows));
  const [splitPhase, setSplitPhase] = useState<WefaxSplitPhase | null>(item.splitPhase ?? null);
  const [colorLineShift, setColorLineShift] = useState<WefaxColorLineShift>(
    item.colorLineShift ?? 0,
  );
  const [forceAspect43, setForceAspect43] = useState(false);
  const [previewScaling, setPreviewScaling] = useState<'smooth' | 'pixel'>('smooth');
  const [isAutoSlanting, setIsAutoSlanting] = useState(false);
  const [previewPickMode, setPreviewPickMode] = useState<'none' | 'align' | 'tear'>('none');
  const [previewLayout, setPreviewLayout] = useState<{
    readonly imageWidth: number;
    readonly imageHeight: number;
    readonly imageOffsetY: number;
    readonly totalWidth: number;
    readonly totalHeight: number;
  }>({
    imageWidth: item.image.width,
    imageHeight: item.image.height,
    imageOffsetY: 0,
    totalWidth: item.image.width,
    totalHeight: item.image.height,
  });
  const shareSupported = canShareFiles();

  const isWefax = item.protocol === 'wefax';
  const isLargeWefax = isWefax && item.image.width * item.image.height >= 750_000;

  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const activeFrameIdRef = useRef(item.frameId);
  const latestCommittedImageRef = useRef<ImageBuffer>(item.image);
  const latestPaintedImageRef = useRef<ImageBuffer>(item.image);
  const activeUpscaleFactor = resolveProtocolUpscaleFactor(item.protocol, watermarkSettings);
  const renderConfigRef = useRef({
    forceAspect43: !isWefax && forceAspect43,
    upscaleFactor: activeUpscaleFactor,
    referenceImageWidth: item.image.width,
    referenceImageHeight: item.image.height,
    watermarkSettings,
    modeName: item.mode.name,
    timestamp: item.timestamp,
  });
  renderConfigRef.current = {
    forceAspect43: !isWefax && forceAspect43,
    upscaleFactor: activeUpscaleFactor,
    referenceImageWidth: item.image.width,
    referenceImageHeight: item.image.height,
    watermarkSettings,
    modeName: item.mode.name,
    timestamp: item.timestamp,
  };

  const renderPreview = (img: ImageBuffer) => {
    latestPaintedImageRef.current = img;
    const res = paintPreviewCanvas(previewCanvasRef.current, img, renderConfigRef.current);
    if (res) {
      setPreviewLayout((prev) =>
        prev.imageWidth === res.imageWidth &&
        prev.imageHeight === res.imageHeight &&
        prev.imageOffsetY === res.imageOffsetY &&
        prev.totalWidth === res.totalWidth &&
        prev.totalHeight === res.totalHeight
          ? prev
          : {
              imageWidth: res.imageWidth,
              imageHeight: res.imageHeight,
              imageOffsetY: res.imageOffsetY,
              totalWidth: res.totalWidth,
              totalHeight: res.totalHeight,
            },
      );
    }
  };
  const renderPreviewRef = useRef(renderPreview);
  renderPreviewRef.current = renderPreview;
  const callbacksRef = useRef({
    engine,
    onUpdateItem,
    onToast,
    notInCacheMsg: t.decoder.toastNotInRedrawCache,
  });
  callbacksRef.current = {
    engine,
    onUpdateItem,
    onToast,
    notInCacheMsg: t.decoder.toastNotInRedrawCache,
  };

  const schedulerRef = useRef<CoalescedRedrawScheduler<ModalRedrawParams, ImageBuffer> | null>(
    null,
  );
  if (!schedulerRef.current) {
    schedulerRef.current = new CoalescedRedrawScheduler<ModalRedrawParams, ImageBuffer>({
      settleDelayMs: 80,
      runJob: (params, isPreview) => {
        if (params.isWefax) {
          return callbacksRef.current.engine.redrawWefaxFrame(params.frameId, {
            slantPpm: params.slantPpm,
            phaseMs: params.phaseMs,
            splitPhase: params.splitPhase,
            colorLineShift: params.colorLineShift,
            previewScale: isPreview ? 2 : 1,
          });
        }
        return callbacksRef.current.engine.redrawFrame(params.frameId, {
          slantPpm: params.slantPpm,
          phaseMs: params.phaseMs,
          verticalShiftRows: params.verticalShiftRows,
        });
      },
      onPreviewResult: (result, params) => {
        if (params.frameId !== activeFrameIdRef.current) return;
        renderPreviewRef.current(result);
      },
      onFullResult: (result, params) => {
        if (params.frameId !== activeFrameIdRef.current) return;
        latestCommittedImageRef.current = result;
        renderPreviewRef.current(result);
        callbacksRef.current.onUpdateItem(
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
        callbacksRef.current.onToast(callbacksRef.current.notInCacheMsg);
      },
    });
  }

  useEffect(() => {
    return () => {
      schedulerRef.current?.dispose();
      schedulerRef.current = null;
    };
  }, []);

  // Sync local sliders and paint canvas when opening or switching selected gallery item
  useEffect(() => {
    activeFrameIdRef.current = item.frameId;
    schedulerRef.current?.reset();
    latestCommittedImageRef.current = item.image;
    renderPreviewRef.current(item.image);
    setSlantPpm(roundToDecimals(item.slantPpm, 2));
    setPhaseMs(roundToDecimals(item.phaseMs, 2));
    setVerticalShiftRows(Math.round(item.verticalShiftRows));
    setSplitPhase(item.splitPhase ?? null);
    setColorLineShift(item.colorLineShift ?? 0);
    setPreviewPickMode('none');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item.frameId]);

  // Immediately repaint preview canvas whenever watermark settings, pixel font readiness, or 4:3 aspect toggle changes
  useEffect(() => {
    renderPreviewRef.current(latestPaintedImageRef.current);
  }, [watermarkSettings, pixelFontReady, forceAspect43, item.mode.name, item.timestamp]);

  const canLosslessRedraw = !item.frameId.startsWith('manual-');
  const phaseLimitMs = isWefax
    ? Math.ceil(item.mode.frameMs * 0.5)
    : Math.max(250, Math.ceil(item.mode.frameMs * 0.55));
  const verticalRollHalf = Math.floor(item.image.height / 2);

  const scheduleRedraw = (
    nextSlant: number,
    nextPhase: number,
    nextVerticalShift: number,
    nextSplit: WefaxSplitPhase | null = splitPhase,
    interactive = false,
    nextColorShift: WefaxColorLineShift = colorLineShift,
  ) => {
    if (!canLosslessRedraw) return;
    schedulerRef.current?.schedule(
      {
        frameId: item.frameId,
        isWefax,
        slantPpm: nextSlant,
        phaseMs: nextPhase,
        verticalShiftRows: nextVerticalShift,
        splitPhase: nextSplit,
        colorLineShift: nextColorShift,
      },
      { interactivePreview: interactive && isLargeWefax },
    );
  };

  const handleSliderRelease = () => {
    void schedulerRef.current?.flushFullRes();
  };

  const ensureLatestFullImage = async (): Promise<ImageBuffer> => {
    const flushed = await schedulerRef.current?.flushFullRes();
    return flushed ?? latestCommittedImageRef.current;
  };

  const handleModalPreviewClick = (e: MouseEvent<HTMLCanvasElement>) => {
    if (!isWefax || previewPickMode === 'none' || !item.wefaxMeta) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const mappedFull = mapClientPointToImageCoords(
      e.clientX,
      e.clientY,
      rect,
      previewLayout.totalWidth,
      previewLayout.totalHeight,
    );
    // Ignore taps inside the top or bottom watermark bar
    if (
      !mappedFull.inside ||
      mappedFull.y < previewLayout.imageOffsetY ||
      mappedFull.y > previewLayout.imageOffsetY + previewLayout.imageHeight
    ) {
      return;
    }

    const mapped = {
      x: (mappedFull.x / Math.max(1, previewLayout.imageWidth)) * item.image.width,
      y:
        ((mappedFull.y - previewLayout.imageOffsetY) / Math.max(1, previewLayout.imageHeight)) *
        item.image.height,
    };

    if (previewPickMode === 'tear') {
      const row = Math.max(1, Math.min(item.image.height - 1, Math.round(mapped.y)));
      const nextSplit: WefaxSplitPhase = {
        startRow: row,
        deltaPhaseMs: splitPhase?.deltaPhaseMs ?? 0,
      };
      setSplitPhase(nextSplit);
      setPreviewPickMode('none');
      scheduleRedraw(slantPpm, phaseMs, 0, nextSplit, false);
      onToast(formatMessage(t.wefax.toastTearRowPicked, { row }));
      return;
    }

    // Tap to Align Left Edge: if a tear split is active and user tapped below it, align lower half!
    if (splitPhase && mapped.y >= splitPhase.startRow) {
      const nextDelta = Number(
        wefaxPixelXToPhaseMs(
          mapped.x,
          item.image.width,
          item.wefaxMeta.lpm,
          splitPhase.deltaPhaseMs,
        ).toFixed(1),
      );
      const nextSplit: WefaxSplitPhase = {
        startRow: splitPhase.startRow,
        deltaPhaseMs: nextDelta,
      };
      setSplitPhase(nextSplit);
      setPreviewPickMode('none');
      scheduleRedraw(slantPpm, phaseMs, 0, nextSplit, false);
      onToast(
        formatMessage(t.wefax.toastLowerPhaseAligned, {
          phase: `${nextDelta > 0 ? '+' : ''}${nextDelta.toFixed(1)}`,
        }),
      );
      return;
    }

    const nextPhase = Number(
      wefaxPixelXToPhaseMs(mapped.x, item.image.width, item.wefaxMeta.lpm, phaseMs).toFixed(1),
    );
    setPhaseMs(nextPhase);
    setPreviewPickMode('none');
    scheduleRedraw(slantPpm, nextPhase, 0, splitPhase, false);
    onToast(
      formatMessage(t.wefax.toastLeftEdgeAligned, {
        phase: `${nextPhase > 0 ? '+' : ''}${nextPhase.toFixed(1)}`,
      }),
    );
  };

  const handleAutoSlant = async () => {
    if (!canLosslessRedraw) return;
    schedulerRef.current?.reset();
    setIsAutoSlanting(true);
    try {
      if (isWefax) {
        const res = await engine.autoSlantWefaxFrame(
          item.frameId,
          phaseMs,
          splitPhase,
          colorLineShift,
        );
        const roundedSlant = roundToDecimals(res.slantPpm, 1);
        setSlantPpm(roundedSlant);
        latestCommittedImageRef.current = res.image;
        renderPreviewRef.current(res.image);
        onUpdateItem(item.frameId, res.image, roundedSlant, phaseMs, 0, splitPhase, colorLineShift);
        onToast(
          res.applied
            ? formatMessage(t.wefax.toastAutoSlantDone, {
                slant: formatSignedDecimal(roundedSlant, 0, 1),
              })
            : t.wefax.toastAutoSlantNoChange,
        );
        return;
      }

      const res = await engine.autoSlantFrame(item.frameId, verticalShiftRows);
      const roundedSlant = roundToDecimals(res.slantPpm, 1);
      const roundedPhase = roundToDecimals(res.phaseMs, 1);
      setSlantPpm(roundedSlant);
      setPhaseMs(roundedPhase);
      latestCommittedImageRef.current = res.image;
      renderPreviewRef.current(res.image);
      onUpdateItem(item.frameId, res.image, roundedSlant, roundedPhase, verticalShiftRows);
      onToast(
        formatMessage(t.decoder.toastAutoSlantDone, {
          slant: roundedSlant,
          phase: roundedPhase,
        }),
      );
    } catch {
      onToast(t.decoder.toastAutoSlantFailed);
    } finally {
      setIsAutoSlanting(false);
    }
  };

  const handleResetAdjust = () => {
    setSlantPpm(0);
    setPhaseMs(0);
    setVerticalShiftRows(0);
    setSplitPhase(null);
    setColorLineShift(0);
    setPreviewPickMode('none');
    scheduleRedraw(0, 0, 0, null, false, 0);
  };

  const activeUpscaleKey = isWefax ? 'wefaxUpscale' : 'sstvUpscale';
  const activeUpscale = isWefax ? watermarkSettings.wefaxUpscale : watermarkSettings.sstvUpscale;
  const baseExportImageH =
    !isWefax && forceAspect43
      ? Math.max(1, Math.round((item.image.width * 3) / 4))
      : item.image.height;
  const effectiveUpscalePreview = activeUpscale.enabled
    ? estimateExportDimensions(
        item.image.width,
        baseExportImageH,
        activeUpscale.factor,
        {
          settings: watermarkSettings,
          meta: {
            modeName: item.mode.name,
            timestamp: item.timestamp,
          },
        },
      )
    : null;

  const notifyExportUpscaleClamp = (clamped: boolean, requested: number, effective: number) => {
    if (!clamped) return;
    onToast(
      formatMessage(t.modal.toastUpscaleClamped, {
        requested,
        effective,
      }),
    );
  };

  const handleDownload = async (format: 'png' | 'jpg') => {
    if (watermarkSettings.enabled && watermarkSettings.fontStyle === 'pixel') {
      await ensurePixelWatermarkFontLoaded();
    }
    const fullImage = await ensureLatestFullImage();
    const res = triggerImageDownload(
      { ...item, image: fullImage },
      format,
      forceAspect43,
      watermarkSettings,
    );
    if (res.clamped) {
      notifyExportUpscaleClamp(true, res.requestedFactor, res.effectiveFactor);
    } else {
      onToast(format === 'png' ? t.modal.toastPngDownloaded : t.modal.toastJpgDownloaded);
    }
  };

  const handleWebShare = async () => {
    try {
      if (watermarkSettings.enabled && watermarkSettings.fontStyle === 'pixel') {
        await ensurePixelWatermarkFontLoaded();
      }
      const fullImage = await ensureLatestFullImage();
      const exported = renderExportDataUrl(fullImage, {
        format: 'image/png',
        forceAspect43: isWefax ? false : forceAspect43,
        upscaleFactor: resolveProtocolUpscaleFactor(item.protocol, watermarkSettings),
        watermark: {
          settings: watermarkSettings,
          meta: {
            modeName: item.mode.name,
            timestamp: item.timestamp,
          },
        },
      });
      const resp = await fetch(exported.dataUrl);
      const blob = await resp.blob();
      const filename = buildExportFilename({
        prefix: isWefax ? 'wefax' : 'sstv',
        modeTag: item.mode.shortName,
        timestamp: item.timestamp,
        ext: 'png',
        order: watermarkSettings.filenameOrder,
      });
      const file = new File([blob], filename, {
        type: 'image/png',
      });
      await navigator.share({
        title: item.mode.name,
        files: [file],
      });
      if (exported.clamped) {
        notifyExportUpscaleClamp(true, exported.requestedFactor, exported.effectiveFactor);
      } else {
        onToast(t.modal.toastShareOpened);
      }
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return;
      onToast(t.modal.toastShareFailed);
    }
  };

  const handleCopyImage = async () => {
    try {
      if (watermarkSettings.enabled && watermarkSettings.fontStyle === 'pixel') {
        await ensurePixelWatermarkFontLoaded();
      }
      const fullImage = await ensureLatestFullImage();
      const exported = renderExportDataUrl(fullImage, {
        format: 'image/png',
        forceAspect43: isWefax ? false : forceAspect43,
        upscaleFactor: resolveProtocolUpscaleFactor(item.protocol, watermarkSettings),
        watermark: {
          settings: watermarkSettings,
          meta: {
            modeName: item.mode.name,
            timestamp: item.timestamp,
          },
        },
      });
      const resp = await fetch(exported.dataUrl);
      const blob = await resp.blob();
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      if (exported.clamped) {
        notifyExportUpscaleClamp(true, exported.requestedFactor, exported.effectiveFactor);
      } else {
        onToast(t.modal.toastCopied);
      }
    } catch {
      onToast(t.modal.toastCopyFailed);
    }
  };

  const handleSendToComposer = async () => {
    const fullImage = await ensureLatestFullImage();
    onSendToComposer({ ...item, image: fullImage });
  };

  const previewAspect = previewLayout.totalWidth / Math.max(1, previewLayout.totalHeight);
  const isTallWefax = isWefax && previewLayout.totalHeight > previewLayout.totalWidth * 0.85;

  const renderScalingSwitch = () => (
    <div
      role="group"
      aria-label={t.modal.previewScaleAria}
      className="inline-flex shrink-0 rounded-[2px] border border-[var(--border-hairline)] text-[11px]"
    >
      <button
        type="button"
        aria-pressed={previewScaling === 'smooth'}
        onClick={() => setPreviewScaling('smooth')}
        className={`min-h-[30px] px-2.5 transition-colors ${
          previewScaling === 'smooth'
            ? 'bg-[var(--ink-primary)] text-[var(--bg-paper)]'
            : 'bg-[var(--bg-paper)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
        }`}
      >
        {t.modal.previewScaleSmooth}
      </button>
      <button
        type="button"
        aria-pressed={previewScaling === 'pixel'}
        onClick={() => setPreviewScaling('pixel')}
        className={`min-h-[30px] px-2.5 transition-colors ${
          previewScaling === 'pixel'
            ? 'bg-[var(--ink-primary)] text-[var(--bg-paper)]'
            : 'bg-[var(--bg-paper)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
        }`}
      >
        {t.modal.previewScalePixel}
      </button>
    </div>
  );

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t.modal.dialogAria}
      className="fixed inset-0 z-50 flex items-center justify-center overflow-hidden overscroll-contain bg-[var(--backdrop-scrim)] p-3 sm:p-4 fade-in-subtle"
    >
      <div className="max-h-[92dvh] w-full max-w-[680px] overflow-y-auto overscroll-contain border border-[var(--border-hairline)] bg-[var(--bg-paper)] p-4 sm:p-6 md:flex md:h-[min(90dvh,840px)] md:max-h-[90dvh] md:max-w-[1240px] md:flex-row md:overflow-hidden md:p-0">
        {/* Left Column (Desktop 60%): Title + Large Decoded Preview (scrollable for tall WEFAX charts or compact viewports) */}
        <div className="md:flex md:h-full md:w-3/5 md:min-h-0 md:min-w-0 md:flex-col md:overflow-hidden md:border-r md:border-[var(--border-hairline)] md:p-6">
          {/* Header */}
          <div className="flex shrink-0 items-start justify-between gap-3 border-b border-[var(--border-hairline)] pb-3.5 md:pb-4">
            <div className="min-w-0">
              <p className="text-[11px] uppercase tracking-[0.16em] text-[var(--ink-secondary)]">
                {t.modal.eyebrow}
              </p>
              <h3 className="font-editorial truncate text-lg text-[var(--ink-primary)]">
                {item.mode.name} ({item.image.width}×{item.image.height})
              </h3>
              <p className="mt-0.5 text-xs text-[var(--ink-secondary)] tabular-nums">
                {new Date(item.timestamp).toLocaleTimeString()} ·{' '}
                {isWefax && item.wefaxMeta ? (
                  <>
                    {item.wefaxMeta.phasingLocked ? t.wefax.modalPhasingLocked : t.modal.modeManual}
                    {' · '}
                    {item.wefaxMeta.aptStartDetected ? 'Auto APT' : t.modal.modeManual}
                  </>
                ) : (
                  <>
                    {formatMessage(t.modal.syncLockRate, {
                      pct: (item.syncQuality * 100).toFixed(0),
                    })}{' '}
                    · {item.visDetected ? t.modal.modeAutoVis : t.modal.modeManual}
                  </>
                )}
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <div className="hidden md:block">{renderScalingSwitch()}</div>
              <button
                type="button"
                aria-label={t.modal.closeAria}
                onClick={onClose}
                className="touch-target flex items-center justify-center text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] md:hidden"
              >
                <X size={18} strokeWidth={1.5} />
              </button>
            </div>
          </div>

          {/* Mobile compact preview scaling toggle */}
          <div className="mt-3 flex justify-end md:hidden">{renderScalingSwitch()}</div>

          {/* Direct Canvas Preview (zero PNG encode/decode overhead during slider dragging) */}
          {isWefax && previewPickMode !== 'none' && (
            <div className="mt-3 shrink-0 border border-[var(--accent-moss)] bg-[var(--bg-linen)] px-3 py-1.5 text-xs text-[var(--accent-moss-text)]">
              {previewPickMode === 'tear' ? t.wefax.tearPickHint : t.wefax.tapAlignHint}
            </div>
          )}
          <div
            className={`my-3 flex justify-center border border-[var(--border-hairline)] bg-[var(--ink-deep-canvas)] p-2 md:mb-0 md:mt-4 md:min-h-0 md:flex-1 md:overflow-y-auto md:overscroll-contain md:p-3 ${
              isTallWefax
                ? 'max-h-[46dvh] items-start overflow-y-auto overscroll-contain md:max-h-none'
                : 'items-start'
            }`}
          >
            <div
              className={`relative [--preview-max-h:340px] md:[--preview-max-h:max(180px,calc(min(90dvh,840px)-185px))] ${
                isTallWefax ? '' : 'my-auto'
              }`}
              style={{
                width: '100%',
                maxWidth: isTallWefax
                  ? '100%'
                  : `min(100%, calc(var(--preview-max-h) * ${previewAspect.toFixed(5)}))`,
              }}
            >
              <canvas
                ref={previewCanvasRef}
                role="img"
                aria-label={formatMessage(t.modal.decodedAlt, { mode: item.mode.name })}
                onClick={handleModalPreviewClick}
                className={`block h-auto w-full ${
                  isWefax && previewPickMode !== 'none' ? 'cursor-crosshair' : ''
                }`}
                style={{
                  aspectRatio: `${previewLayout.totalWidth} / ${previewLayout.totalHeight}`,
                  imageRendering: previewScaling === 'pixel' ? 'pixelated' : 'auto',
                }}
              />
              {isWefax && splitPhase && item.image.height > 0 && previewLayout.totalHeight > 0 && (
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-x-0 h-[1px] bg-[var(--accent-terracotta)]"
                  style={{
                    top: `${Math.min(
                      100,
                      Math.max(
                        0,
                        ((previewLayout.imageOffsetY +
                          (splitPhase.startRow / item.image.height) * previewLayout.imageHeight) /
                          previewLayout.totalHeight) *
                          100,
                      ),
                    )}%`,
                  }}
                />
              )}
            </div>
          </div>
        </div>

        {/* Right Column (Desktop 40%): Independent Scrollable Controls, Watermark & Export Actions */}
        <div className="md:h-full md:w-2/5 md:min-h-0 md:min-w-0 md:overflow-y-auto md:overscroll-contain">
          <div className="flex flex-col md:min-h-full md:p-6">
          {/* Desktop Close Header */}
          <div className="mb-4 hidden items-center justify-between border-b border-[var(--border-hairline)] pb-3.5 md:flex">
            <span className="text-xs font-medium uppercase tracking-[0.14em] text-[var(--ink-secondary)]">
              {t.modal.rescueTitle}
            </span>
            <button
              type="button"
              aria-label={t.modal.closeAria}
              onClick={onClose}
              className="touch-target -mr-2 flex items-center justify-center text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
            >
              <X size={18} strokeWidth={1.5} />
            </button>
          </div>

          {/* Lossless Post-Decode Slant & Phase Rescue Controls */}
          {canLosslessRedraw && (
            <div className="mb-4 space-y-3 border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-medium tracking-wider text-[var(--ink-primary)] md:hidden">
                  {t.modal.rescueTitle}
                </span>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={isAutoSlanting}
                  onClick={() => void handleAutoSlant()}
                  className="touch-target flex items-center gap-1.5 rounded-[2px] border border-[var(--accent-moss)] bg-[var(--accent-moss)] px-3 text-xs text-[var(--accent-on-solid)] hover:opacity-90 disabled:opacity-50"
                >
                  <Sparkles size={13} strokeWidth={1.5} />
                  {t.modal.autoSlantBtn}
                </button>
                {isWefax && (
                  <>
                    <button
                      type="button"
                      aria-pressed={previewPickMode === 'align'}
                      disabled={isAutoSlanting}
                      onClick={() =>
                        setPreviewPickMode((m) => (m === 'align' ? 'none' : 'align'))
                      }
                      className={`touch-target flex items-center gap-1.5 rounded-[2px] border px-2.5 text-xs disabled:opacity-50 ${
                        previewPickMode === 'align'
                          ? 'border-[var(--accent-moss)] bg-[var(--accent-moss)] text-[var(--accent-on-solid)]'
                          : 'border-[var(--border-hairline)] bg-[var(--bg-paper)] text-[var(--ink-primary)] hover:bg-[var(--bg-linen)]'
                      }`}
                    >
                      <Crosshair size={13} strokeWidth={1.5} />
                      {t.wefax.tapAlignBtn}
                    </button>
                    <button
                      type="button"
                      aria-pressed={previewPickMode === 'tear' || Boolean(splitPhase)}
                      disabled={isAutoSlanting}
                      onClick={() =>
                        setPreviewPickMode((m) => (m === 'tear' ? 'none' : 'tear'))
                      }
                      className={`touch-target flex items-center gap-1.5 rounded-[2px] border px-2.5 text-xs disabled:opacity-50 ${
                        previewPickMode === 'tear'
                          ? 'border-[var(--accent-terracotta)] bg-[var(--accent-terracotta)] text-[var(--accent-on-solid)]'
                          : splitPhase
                            ? 'border-[var(--accent-terracotta)] bg-[var(--bg-paper)] text-[var(--accent-terracotta-text)]'
                            : 'border-[var(--border-hairline)] bg-[var(--bg-paper)] text-[var(--ink-primary)] hover:bg-[var(--bg-linen)]'
                      }`}
                    >
                      <Scissors size={13} strokeWidth={1.5} />
                      {t.wefax.tearRescueBtn}
                    </button>
                  </>
                )}
                <button
                  type="button"
                  disabled={isAutoSlanting}
                  onClick={handleResetAdjust}
                  className="touch-target flex items-center gap-1 rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] px-2.5 text-xs text-[var(--ink-primary)] hover:bg-[var(--bg-linen)]"
                >
                  <RotateCcw size={13} strokeWidth={1.5} />
                  {t.modal.resetZero}
                </button>
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-2 md:grid-cols-1">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2 text-xs tabular-nums">
                  <label htmlFor="rescue-slant-input" className="text-[var(--ink-secondary)]">
                    {t.modal.slantLabel}
                  </label>
                  <NumericAdjustInput
                    id="rescue-slant-input"
                    ariaLabel={t.modal.slantLabel}
                    value={slantPpm}
                    min={-5000}
                    max={5000}
                    unit="ppm"
                    minDecimals={0}
                    maxDecimals={2}
                    disabled={isAutoSlanting}
                    onCommit={(next) => {
                      setSlantPpm(next);
                      scheduleRedraw(next, phaseMs, verticalShiftRows, splitPhase, false);
                    }}
                  />
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    aria-label={t.decoder.slantLeftAria}
                    onClick={() => {
                      const step = isWefax ? 0.2 : 1;
                      const next = roundToDecimals(Math.max(-5000, slantPpm - step), 2);
                      setSlantPpm(next);
                      scheduleRedraw(next, phaseMs, verticalShiftRows, splitPhase, false);
                    }}
                    className="touch-target flex shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] text-[var(--ink-primary)] hover:bg-[var(--bg-linen)]"
                  >
                    <ChevronLeft size={16} strokeWidth={1.5} />
                  </button>
                  <input
                    id="rescue-slant"
                    aria-label={t.modal.slantLabel}
                    type="range"
                    min={-5000}
                    max={5000}
                    step={0.01}
                    value={slantPpm}
                    onChange={(e) => {
                      const next = roundToDecimals(Number(e.target.value), 2);
                      setSlantPpm(next);
                      scheduleRedraw(next, phaseMs, verticalShiftRows, splitPhase, true);
                    }}
                    onPointerUp={handleSliderRelease}
                    onTouchEnd={handleSliderRelease}
                    onKeyUp={handleSliderRelease}
                    className="min-w-0 flex-1"
                  />
                  <button
                    type="button"
                    aria-label={t.decoder.slantRightAria}
                    onClick={() => {
                      const step = isWefax ? 0.2 : 1;
                      const next = roundToDecimals(Math.min(5000, slantPpm + step), 2);
                      setSlantPpm(next);
                      scheduleRedraw(next, phaseMs, verticalShiftRows, splitPhase, false);
                    }}
                    className="touch-target flex shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] text-[var(--ink-primary)] hover:bg-[var(--bg-linen)]"
                  >
                    <ChevronRight size={16} strokeWidth={1.5} />
                  </button>
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2 text-xs tabular-nums">
                  <label htmlFor="rescue-phase-input" className="text-[var(--ink-secondary)]">
                    {t.modal.phaseLabel}
                  </label>
                  <NumericAdjustInput
                    id="rescue-phase-input"
                    ariaLabel={t.modal.phaseLabel}
                    value={phaseMs}
                    min={-phaseLimitMs}
                    max={phaseLimitMs}
                    unit="ms"
                    minDecimals={1}
                    maxDecimals={2}
                    disabled={isAutoSlanting}
                    onCommit={(next) => {
                      setPhaseMs(next);
                      scheduleRedraw(slantPpm, next, verticalShiftRows, splitPhase, false);
                    }}
                  />
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    aria-label={t.decoder.phaseLeftAria}
                    onClick={() => {
                      const next = roundToDecimals(Math.max(-phaseLimitMs, phaseMs - 0.1), 2);
                      setPhaseMs(next);
                      scheduleRedraw(slantPpm, next, verticalShiftRows, splitPhase, false);
                    }}
                    className="touch-target flex shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] text-[var(--ink-primary)] hover:bg-[var(--bg-linen)]"
                  >
                    <ChevronLeft size={16} strokeWidth={1.5} />
                  </button>
                  <input
                    id="rescue-phase"
                    aria-label={t.modal.phaseLabel}
                    type="range"
                    min={-phaseLimitMs}
                    max={phaseLimitMs}
                    step={0.01}
                    value={phaseMs}
                    onChange={(e) => {
                      const next = roundToDecimals(Number(e.target.value), 2);
                      setPhaseMs(next);
                      scheduleRedraw(slantPpm, next, verticalShiftRows, splitPhase, true);
                    }}
                    onPointerUp={handleSliderRelease}
                    onTouchEnd={handleSliderRelease}
                    onKeyUp={handleSliderRelease}
                    className="min-w-0 flex-1"
                  />
                  <button
                    type="button"
                    aria-label={t.decoder.phaseRightAria}
                    onClick={() => {
                      const next = roundToDecimals(Math.min(phaseLimitMs, phaseMs + 0.1), 2);
                      setPhaseMs(next);
                      scheduleRedraw(slantPpm, next, verticalShiftRows, splitPhase, false);
                    }}
                    className="touch-target flex shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] text-[var(--ink-primary)] hover:bg-[var(--bg-linen)]"
                  >
                    <ChevronRight size={16} strokeWidth={1.5} />
                  </button>
                </div>
              </div>
            </div>

            {isWefax && item.wefaxMeta?.color && (
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-hairline)] pt-3 text-xs">
                <span className="text-[var(--ink-secondary)]">{t.wefax.colorLineShiftLabel}</span>
                <div className="flex rounded-[2px] border border-[var(--border-hairline)] text-[11px] tabular-nums">
                  {(
                    [
                      { shift: 0 as const, label: 'RGB (0)' },
                      { shift: 1 as const, label: 'GBR (+1)' },
                      { shift: 2 as const, label: 'BRG (+2)' },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.shift}
                      type="button"
                      onClick={() => {
                        setColorLineShift(opt.shift);
                        scheduleRedraw(slantPpm, phaseMs, 0, splitPhase, false, opt.shift);
                      }}
                      className={`touch-target px-2.5 ${
                        colorLineShift === opt.shift
                          ? 'bg-[var(--ink-primary)] text-[var(--bg-paper)]'
                          : 'bg-[var(--bg-paper)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {isWefax && splitPhase && (
              <div className="space-y-1.5 border-t border-[var(--border-hairline)] pt-3">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs tabular-nums">
                  <label
                    htmlFor="rescue-tear-phase-input"
                    className="text-[var(--accent-terracotta-text)]"
                  >
                    {formatMessage(t.wefax.lowerPhaseLabel, { row: splitPhase.startRow })}
                  </label>
                  <div className="flex items-center gap-2">
                    <NumericAdjustInput
                      id="rescue-tear-phase-input"
                      ariaLabel={formatMessage(t.wefax.lowerPhaseLabel, {
                        row: splitPhase.startRow,
                      })}
                      value={splitPhase.deltaPhaseMs}
                      min={-phaseLimitMs}
                      max={phaseLimitMs}
                      unit="ms"
                      minDecimals={1}
                      maxDecimals={2}
                      disabled={isAutoSlanting}
                      onCommit={(nextDelta) => {
                        const nextSplit: WefaxSplitPhase = {
                          startRow: splitPhase.startRow,
                          deltaPhaseMs: nextDelta,
                        };
                        setSplitPhase(nextSplit);
                        scheduleRedraw(slantPpm, phaseMs, 0, nextSplit, false);
                      }}
                    />
                    <button
                      type="button"
                      onClick={() => {
                        setSplitPhase(null);
                        scheduleRedraw(slantPpm, phaseMs, 0, null, false);
                      }}
                      className="text-[11px] text-[var(--ink-secondary)] underline hover:text-[var(--ink-primary)]"
                    >
                      {t.wefax.clearTearBtn}
                    </button>
                  </div>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    aria-label={t.decoder.phaseLeftAria}
                    onClick={() => {
                      const nextDelta = roundToDecimals(
                        Math.max(-phaseLimitMs, splitPhase.deltaPhaseMs - 0.2),
                        2,
                      );
                      const nextSplit: WefaxSplitPhase = {
                        startRow: splitPhase.startRow,
                        deltaPhaseMs: nextDelta,
                      };
                      setSplitPhase(nextSplit);
                      scheduleRedraw(slantPpm, phaseMs, 0, nextSplit, false);
                    }}
                    className="touch-target flex shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] text-[var(--ink-primary)] hover:bg-[var(--bg-linen)]"
                  >
                    <ChevronLeft size={16} strokeWidth={1.5} />
                  </button>
                  <input
                    id="rescue-tear-phase"
                    aria-label={formatMessage(t.wefax.lowerPhaseLabel, {
                      row: splitPhase.startRow,
                    })}
                    type="range"
                    min={-phaseLimitMs}
                    max={phaseLimitMs}
                    step={0.01}
                    value={splitPhase.deltaPhaseMs}
                    onChange={(e) => {
                      const nextDelta = roundToDecimals(Number(e.target.value), 2);
                      const nextSplit: WefaxSplitPhase = {
                        startRow: splitPhase.startRow,
                        deltaPhaseMs: nextDelta,
                      };
                      setSplitPhase(nextSplit);
                      scheduleRedraw(slantPpm, phaseMs, 0, nextSplit, true);
                    }}
                    onPointerUp={handleSliderRelease}
                    onTouchEnd={handleSliderRelease}
                    onKeyUp={handleSliderRelease}
                    className="min-w-0 flex-1"
                  />
                  <button
                    type="button"
                    aria-label={t.decoder.phaseRightAria}
                    onClick={() => {
                      const nextDelta = roundToDecimals(
                        Math.min(phaseLimitMs, splitPhase.deltaPhaseMs + 0.2),
                        2,
                      );
                      const nextSplit: WefaxSplitPhase = {
                        startRow: splitPhase.startRow,
                        deltaPhaseMs: nextDelta,
                      };
                      setSplitPhase(nextSplit);
                      scheduleRedraw(slantPpm, phaseMs, 0, nextSplit, false);
                    }}
                    className="touch-target flex shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] text-[var(--ink-primary)] hover:bg-[var(--bg-linen)]"
                  >
                    <ChevronRight size={16} strokeWidth={1.5} />
                  </button>
                </div>
              </div>
            )}

            {!isWefax && (
              <>
                <div className="space-y-1.5">
                  <div className="flex justify-between text-xs tabular-nums">
                    <label htmlFor="rescue-vertical-roll" className="text-[var(--ink-secondary)]">
                      {t.modal.verticalRollLabel}
                    </label>
                    <span className="text-[var(--ink-primary)]">
                      {verticalShiftRows > 0 ? `+${verticalShiftRows}` : verticalShiftRows}{' '}
                      {t.decoder.verticalRollUnit}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      aria-label={t.decoder.verticalRollDownAria}
                      onClick={() => {
                        const next = wrapVerticalRoll(verticalShiftRows - 1, item.image.height);
                        setVerticalShiftRows(next);
                        scheduleRedraw(slantPpm, phaseMs, next, null, false);
                      }}
                      className="touch-target flex shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] text-[var(--ink-primary)] hover:bg-[var(--bg-linen)]"
                    >
                      <ChevronDown size={16} strokeWidth={1.5} />
                    </button>
                    <input
                      id="rescue-vertical-roll"
                      aria-label={t.decoder.verticalRollSliderAria}
                      type="range"
                      min={-verticalRollHalf}
                      max={verticalRollHalf}
                      step={1}
                      value={verticalShiftRows}
                      onChange={(e) => {
                        const next = Number(e.target.value);
                        setVerticalShiftRows(next);
                        scheduleRedraw(slantPpm, phaseMs, next, null, false);
                      }}
                      className="min-w-0 flex-1"
                    />
                    <button
                      type="button"
                      aria-label={t.decoder.verticalRollUpAria}
                      onClick={() => {
                        const next = wrapVerticalRoll(verticalShiftRows + 1, item.image.height);
                        setVerticalShiftRows(next);
                        scheduleRedraw(slantPpm, phaseMs, next, null, false);
                      }}
                      className="touch-target flex shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] text-[var(--ink-primary)] hover:bg-[var(--bg-linen)]"
                    >
                      <ChevronUp size={16} strokeWidth={1.5} />
                    </button>
                  </div>
                </div>

                <label className="flex items-center gap-2 text-xs text-[var(--ink-primary)]">
                  <input
                    type="checkbox"
                    checked={forceAspect43}
                    onChange={(e) => setForceAspect43(e.target.checked)}
                    className="accent-[var(--accent-moss)]"
                  />
                  {t.modal.forceAspect43}
                </label>
              </>
            )}
          </div>
        )}

        {/* Export Integer Upscale (Nearest-Neighbor, Export-Only, Synced Per Protocol: SSTV vs WEFAX) */}
        <div className="mb-3 space-y-1.5 border border-[var(--border-hairline)] bg-[var(--bg-linen)] px-3.5 py-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="touch-target flex cursor-pointer items-center gap-2 text-xs text-[var(--ink-primary)]">
              <input
                type="checkbox"
                checked={activeUpscale.enabled}
                onChange={(e) =>
                  updateWatermarkSettings({
                    [activeUpscaleKey]: { ...activeUpscale, enabled: e.target.checked },
                  })
                }
                className="accent-[var(--accent-moss)]"
              />
              <span>{t.modal.exportUpscaleLabel}</span>
            </label>
            <div
              className={`grid grid-cols-3 rounded-[2px] border border-[var(--border-hairline)] font-mono text-xs transition-opacity ${
                activeUpscale.enabled ? 'opacity-100' : 'opacity-40'
              }`}
            >
              {EXPORT_UPSCALE_FACTORS.map((factor: ExportUpscaleFactor) => (
                <button
                  key={factor}
                  type="button"
                  disabled={!activeUpscale.enabled}
                  onClick={() =>
                    updateWatermarkSettings({
                      [activeUpscaleKey]: { ...activeUpscale, factor },
                    })
                  }
                  className={`min-h-[34px] min-w-[42px] px-2 disabled:cursor-not-allowed ${
                    activeUpscale.enabled && activeUpscale.factor === factor
                      ? 'bg-[var(--ink-primary)] text-[var(--bg-paper)]'
                      : 'bg-[var(--bg-paper)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                  }`}
                >
                  {factor}×
                </button>
              ))}
            </div>
          </div>
          {effectiveUpscalePreview && (
            <div className="flex items-center justify-between text-[11px] text-[var(--ink-secondary)] tabular-nums">
              <span>{t.modal.exportUpscaleDimsLabel}</span>
              <span className="font-mono">
                {effectiveUpscalePreview.width}×{effectiveUpscalePreview.height} px
                {effectiveUpscalePreview.clamped
                  ? ` (${effectiveUpscalePreview.effectiveFactor}× max)`
                  : ''}
              </span>
            </div>
          )}
        </div>

        {/* Watermark Toggle & Advanced Settings Entry (two-way synced with global gear settings) */}
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2 border border-[var(--border-hairline)] bg-[var(--bg-linen)] px-3.5 py-2">
          <label className="touch-target flex cursor-pointer items-center gap-2 text-xs text-[var(--ink-primary)]">
            <input
              type="checkbox"
              checked={watermarkSettings.enabled}
              onChange={(e) => updateWatermarkSettings({ enabled: e.target.checked })}
              className="accent-[var(--accent-moss)]"
            />
            <span>{t.modal.addWatermark}</span>
          </label>
          <button
            type="button"
            disabled={!watermarkSettings.enabled}
            onClick={() =>
              openSettingsModal({
                modeName: item.mode.name,
                timestamp: item.timestamp,
                previewWidth: item.image.width,
                previewHeight: baseExportImageH,
                protocol: item.protocol,
              })
            }
            className={`touch-target flex items-center gap-1.5 rounded-[2px] border px-3 text-xs transition-opacity ${
              watermarkSettings.enabled
                ? 'border-[var(--ink-primary)] bg-[var(--bg-paper)] text-[var(--ink-primary)] hover:bg-[var(--bg-linen)]'
                : 'cursor-not-allowed border-[var(--border-hairline)] bg-[var(--bg-paper)] text-[var(--ink-secondary)] opacity-40'
            }`}
          >
            <Settings size={13} strokeWidth={1.5} />
            <span>{t.modal.watermarkSettingsBtn}</span>
          </button>
        </div>

        {/* Action Buttons (>= 44px touch targets)
            Desktop: Row 1 = Download PNG (70%) + Download JPG (30%), Row 2 = remaining actions. */}
        <div className="flex flex-col gap-2 md:mt-auto md:pt-2">
          {shareSupported && (
            <button
              type="button"
              onClick={() => void handleWebShare()}
              className="touch-target flex w-full items-center justify-center gap-2 whitespace-nowrap rounded-[2px] border border-[var(--accent-moss)] bg-[var(--accent-moss)] px-4 text-xs tracking-wider text-[var(--accent-on-solid)] hover:opacity-90 md:hidden"
            >
              <Share2 size={14} strokeWidth={1.5} className="shrink-0" />
              {t.modal.shareOrSave}
            </button>
          )}

          {/* Row 1: Download PNG & Download JPG in 7:3 ratio */}
          <div className="grid grid-cols-[7fr_3fr] gap-2">
            <button
              type="button"
              onClick={() => void handleDownload('png')}
              className={`touch-target flex min-w-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-[2px] border px-3 text-xs tracking-wider ${
                shareSupported
                  ? 'border-[var(--border-hairline)] bg-[var(--bg-paper)] text-[var(--ink-primary)] hover:bg-[var(--bg-linen)] md:border-[var(--accent-moss)] md:bg-[var(--accent-moss)] md:text-[var(--accent-on-solid)] md:hover:opacity-90'
                  : 'border-[var(--accent-moss)] bg-[var(--accent-moss)] text-[var(--accent-on-solid)] hover:opacity-90'
              }`}
            >
              <Download size={14} strokeWidth={1.5} className="shrink-0" />
              <span>{t.modal.downloadPng}</span>
            </button>

            <button
              type="button"
              onClick={() => void handleDownload('jpg')}
              className="touch-target flex min-w-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] px-2.5 text-xs tracking-wider text-[var(--ink-primary)] hover:bg-[var(--bg-linen)]"
            >
              <Download size={14} strokeWidth={1.5} className="shrink-0" />
              <span>{t.modal.downloadJpg}</span>
            </button>
          </div>

          {/* Row 2: Secondary & utility actions */}
          <div className="flex flex-wrap gap-2">
            {shareSupported && (
              <button
                type="button"
                onClick={() => void handleWebShare()}
                className="touch-target hidden flex-1 min-w-fit items-center justify-center gap-1.5 whitespace-nowrap rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] px-3 text-xs tracking-wider text-[var(--ink-primary)] hover:bg-[var(--bg-linen)] md:flex"
              >
                <Share2 size={14} strokeWidth={1.5} className="shrink-0" />
                {t.modal.shareOrSave}
              </button>
            )}

            <button
              type="button"
              onClick={() => void handleCopyImage()}
              className="touch-target flex flex-1 min-w-fit items-center justify-center gap-1.5 whitespace-nowrap rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] px-3 text-xs tracking-wider text-[var(--ink-primary)] hover:bg-[var(--bg-linen)]"
            >
              <Copy size={14} strokeWidth={1.5} className="shrink-0" />
              {t.modal.copy}
            </button>

            <button
              type="button"
              onClick={() => void handleSendToComposer()}
              className="touch-target flex flex-1 min-w-fit items-center justify-center gap-1.5 whitespace-nowrap rounded-[2px] border border-[var(--ink-primary)] bg-[var(--bg-paper)] px-3 text-xs tracking-wider text-[var(--ink-primary)] hover:bg-[var(--bg-linen)]"
            >
              <Send size={14} strokeWidth={1.5} className="shrink-0" />
              {t.modal.sendToComposer}
            </button>

            <button
              type="button"
              onClick={() => {
                schedulerRef.current?.reset();
                onDiscard(item.frameId);
                onToast(t.modal.toastDiscarded);
              }}
              className="touch-target flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-[2px] border border-[var(--accent-terracotta)] bg-[var(--bg-paper)] px-3.5 text-xs tracking-wider text-[var(--accent-terracotta-text)] hover:bg-[var(--bg-linen)]"
            >
              <Trash2 size={14} strokeWidth={1.5} className="shrink-0" />
              {t.modal.discard}
            </button>
          </div>
        </div>
        </div>
        </div>
      </div>
    </div>
  );
}
