import { useEffect, useRef, useState } from 'react';
import type { CSSProperties, DragEvent, MouseEvent, PointerEvent as ReactPointerEvent } from 'react';
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Copy,
  Crosshair,
  Download,
  ImagePlus,
  Images,
  Radio,
  RotateCcw,
  RotateCw,
  Scissors,
  Send,
  Settings,
  Share2,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type { SstvAudioEngine } from '../../audio';
import {
  estimatePixelAutoSlant,
  transformImagePixelDomain,
  wefaxPixelXToPhaseMs,
} from '../../dsp';
import type { ImageBuffer, WefaxColorLineShift, WefaxSplitPhase } from '../../dsp';
import {
  getAvoxaRestoreProgress,
  resolveProtocolUpscaleFactor,
  triggerImageDownload,
} from '../../hooks/useSstvSession';
import type { AvoxaRestoreProgress, CapturedGalleryItem } from '../../hooks/useSstvSession';
import { formatMessage, useI18n } from '../../i18n';
import { useTheme } from '../../theme';
import { AvoxaAdjustPanel, DEFAULT_AVOXA_ADJUSTMENTS } from './AvoxaAdjustPanel';
import { WatermarkFontSizePicker } from '../WatermarkOptions';
import { Win95CloseIcon } from '../win95/Win95Icons';
import { Win95ScrollArea } from '../win95/Win95ScrollArea';
import type { AvoxaAdjustments } from './AvoxaAdjustPanel';
import {
  PROTOCOL_UPSCALE_KEYS,
  EXPORT_UPSCALE_FACTORS,
  buildExportFilename,
  ensureWatermarkFontLoaded,
  normalizeRotationDeg,
  renderExportDataUrl,
  renderImageWithWatermarkToCanvas,
  resolveSafeUpscaleFactor,
  useWatermarkSettings,
} from '../../settings';
import type {
  ExportUpscaleFactor,
  ImageRotationDeg,
  WatermarkRenderResult,
  WatermarkSettings,
} from '../../settings';
import { mapClientPointToImageCoords } from '../decoder/canvasCoords';
import {
  NumericAdjustInput,
  formatSignedDecimal,
  roundToDecimals,
} from '../decoder/NumericAdjustInput';
import { CoalescedRedrawScheduler } from '../decoder/redrawScheduler';

interface AdjustWorkspaceProps {
  readonly item: CapturedGalleryItem | null;
  readonly gallery: readonly CapturedGalleryItem[];
  readonly engine: SstvAudioEngine;
  readonly avoxaRestoreProgress: AvoxaRestoreProgress | null;
  readonly onSelectItem: (frameId: string) => void;
  readonly onImportImage: (file: File) => Promise<CapturedGalleryItem | null>;
  readonly onUpdateItem: (
    frameId: string,
    image: CapturedGalleryItem['image'],
    slantPpm: number,
    phaseMs: number,
    verticalShiftRows: number,
    splitPhase?: WefaxSplitPhase | null,
    colorLineShift?: WefaxColorLineShift,
    horizontalShiftPx?: number,
  ) => void;
  readonly onUpdateAvoxaItem: (
    frameId: string,
    image: CapturedGalleryItem['image'],
    adjustments: AvoxaAdjustments,
  ) => void;
  readonly onUpdateRotation: (frameId: string, rotationDeg: ImageRotationDeg) => void;
  readonly onSendToComposer: (item: CapturedGalleryItem) => void;
  readonly onDiscard: (frameId: string) => void;
  readonly onGoToDecode: () => void;
  readonly onToast: (msg: string) => void;
}

interface AdjustRedrawParams {
  readonly frameId: string;
  readonly isWefax: boolean;
  readonly isPixelDomain: boolean;
  readonly sourceImage?: ImageBuffer;
  readonly slantPpm: number;
  readonly phaseMs: number;
  readonly horizontalShiftPx: number;
  readonly verticalShiftRows: number;
  readonly splitPhase: WefaxSplitPhase | null;
  readonly colorLineShift: WefaxColorLineShift;
  /** Set for AVOXA pictures, which have no geometry to correct. */
  readonly avoxa?: AvoxaAdjustments;
}

/** Settings the current picture was drawn with. */
const savedAvoxaAdjustments = (item: CapturedGalleryItem): AvoxaAdjustments => ({
  ...DEFAULT_AVOXA_ADJUSTMENTS,
  restore: item.avoxaRestoring ?? false,
  ...item.avoxaAdjustments,
});

const ADJUST_RIGHT_WIDTH_KEY = 'sstv-studio-adjust-right-px';
const DEFAULT_RIGHT_PANE_PX = 360;
const MIN_RIGHT_PANE_PX = 230;
const MIN_LEFT_PANE_PX = 240;

function loadSavedRightPanePx(): number {
  if (typeof window === 'undefined') return DEFAULT_RIGHT_PANE_PX;
  try {
    const raw = window.localStorage.getItem(ADJUST_RIGHT_WIDTH_KEY);
    if (!raw) return DEFAULT_RIGHT_PANE_PX;
    const n = Number(raw);
    if (Number.isFinite(n) && n >= MIN_RIGHT_PANE_PX && n <= 1200) {
      return Math.round(n);
    }
  } catch {
    // Ignore storage access errors
  }
  return DEFAULT_RIGHT_PANE_PX;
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
    readonly rotationDeg: ImageRotationDeg;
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
    rotationDeg: options.rotationDeg,
    upscaleFactor: options.upscaleFactor,
    // 1280x960 at 2x and 640x480 at 4x still fit: small watermark text is only legible at full resolution
    maxPreviewPixels: 5_000_000,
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

export function AdjustWorkspace({
  item,
  gallery,
  engine,
  avoxaRestoreProgress,
  onSelectItem,
  onImportImage,
  onUpdateItem,
  onUpdateAvoxaItem,
  onUpdateRotation,
  onSendToComposer,
  onDiscard,
  onGoToDecode,
  onToast,
}: AdjustWorkspaceProps) {
  const { t } = useI18n();
  const { isWin95 } = useTheme();
  const {
    settings: watermarkSettings,
    watermarkFontReady,
    updateSettings: updateWatermarkSettings,
    openSettingsModal,
  } = useWatermarkSettings();

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [isDragOver, setIsDragOver] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);

  const [slantPpm, setSlantPpm] = useState(item ? roundToDecimals(item.slantPpm, 2) : 0);
  const [phaseMs, setPhaseMs] = useState(item ? roundToDecimals(item.phaseMs, 2) : 0);
  const [horizontalShiftPx, setHorizontalShiftPx] = useState(
    item ? roundToDecimals(item.horizontalShiftPx ?? 0, 2) : 0,
  );
  const [verticalShiftRows, setVerticalShiftRows] = useState(
    item ? Math.round(item.verticalShiftRows) : 0,
  );
  const [splitPhase, setSplitPhase] = useState<WefaxSplitPhase | null>(item?.splitPhase ?? null);
  const [colorLineShift, setColorLineShift] = useState<WefaxColorLineShift>(
    item?.colorLineShift ?? 0,
  );
  const [forceAspect43, setForceAspect43] = useState(false);
  const [previewZoomMode, setPreviewZoomMode] = useState<'fit' | 'fill' | 'actual'>('fit');
  const [previewScaling, setPreviewScaling] = useState<'smooth' | 'pixel'>('smooth');
  const [isAutoSlanting, setIsAutoSlanting] = useState(false);
  const [previewPickMode, setPreviewPickMode] = useState<'none' | 'align' | 'tear'>('none');
  const [previewBoxSize, setPreviewBoxSize] = useState<{
    readonly width: number;
    readonly height: number;
    readonly isDesktop: boolean;
  }>({ width: 0, height: 0, isDesktop: true });
  const previewBoxRef = useRef<HTMLDivElement | null>(null);
  const splitContainerRef = useRef<HTMLDivElement | null>(null);
  const [rightPanePx, setRightPanePx] = useState<number>(loadSavedRightPanePx);
  const [splitContainerWidth, setSplitContainerWidth] = useState<number>(1440);
  const rightPanePxRef = useRef<number>(rightPanePx);
  rightPanePxRef.current = rightPanePx;
  const rightPaneRatioRef = useRef<number | null>(null);
  const [isDraggingSplit, setIsDraggingSplit] = useState(false);
  const [previewLayout, setPreviewLayout] = useState<{
    readonly imageWidth: number;
    readonly imageHeight: number;
    readonly imageOffsetY: number;
    readonly totalWidth: number;
    readonly totalHeight: number;
  }>({
    imageWidth: item?.image.width ?? 320,
    imageHeight: item?.image.height ?? 240,
    imageOffsetY: 0,
    totalWidth: item?.image.width ?? 320,
    totalHeight: item?.image.height ?? 240,
  });

  const shareSupported = canShareFiles();
  const isWefax = item?.protocol === 'wefax';
  const isAvoxa = item?.protocol === 'avoxa';
  const isImported = item?.sourceKind === 'imported';
  const [avoxaAdjustments, setAvoxaAdjustments] = useState<AvoxaAdjustments>(
    DEFAULT_AVOXA_ADJUSTMENTS,
  );
  /** Restorations requested here that are still running. */
  const [pendingRestores, setPendingRestores] = useState(0);
  const isPixelDomain = Boolean(
    item && (item.sourceKind === 'imported' || item.frameId.startsWith('manual-')),
  );
  const isLargeImage = Boolean(item && item.image.width * item.image.height >= 750_000);

  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const activeFrameIdRef = useRef<string | null>(item?.frameId ?? null);
  const latestCommittedImageRef = useRef<ImageBuffer | null>(item?.image ?? null);
  const latestPaintedImageRef = useRef<ImageBuffer | null>(item?.image ?? null);
  const activeUpscaleFactor = resolveProtocolUpscaleFactor(item?.protocol, watermarkSettings);
  const rotationDeg: ImageRotationDeg = normalizeRotationDeg(item?.rotationDeg);

  const renderConfigRef = useRef({
    forceAspect43: !isWefax && !isAvoxa && forceAspect43,
    rotationDeg,
    upscaleFactor: activeUpscaleFactor,
    referenceImageWidth: item?.image.width ?? 320,
    referenceImageHeight: item?.image.height ?? 240,
    watermarkSettings,
    modeName: item?.mode.name ?? '',
    timestamp: item?.timestamp ?? 0,
  });
  renderConfigRef.current = {
    forceAspect43: !isWefax && !isAvoxa && forceAspect43,
    rotationDeg,
    upscaleFactor: activeUpscaleFactor,
    referenceImageWidth: item?.image.width ?? 320,
    referenceImageHeight: item?.image.height ?? 240,
    watermarkSettings,
    modeName: item?.mode.name ?? '',
    timestamp: item?.timestamp ?? 0,
  };

  const renderPreview = (img: ImageBuffer | null) => {
    if (!img) return;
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
    onUpdateAvoxaItem,
    onToast,
    notInCacheMsg: t.decoder.toastNotInRedrawCache,
  });
  callbacksRef.current = {
    engine,
    onUpdateItem,
    onUpdateAvoxaItem,
    onToast,
    notInCacheMsg: t.decoder.toastNotInRedrawCache,
  };

  const schedulerRef = useRef<CoalescedRedrawScheduler<AdjustRedrawParams, ImageBuffer> | null>(
    null,
  );
  if (!schedulerRef.current) {
    schedulerRef.current = new CoalescedRedrawScheduler<AdjustRedrawParams, ImageBuffer>({
      settleDelayMs: 80,
      runJob: (params, isPreview) => {
        if (params.isPixelDomain && params.sourceImage) {
          const transformed = transformImagePixelDomain(params.sourceImage, {
            slantPpm: params.slantPpm,
            horizontalShiftPx: params.horizontalShiftPx,
            verticalShiftRows: params.verticalShiftRows,
            previewScale: isPreview ? 2 : 1,
          });
          return Promise.resolve(transformed);
        }
        if (params.avoxa) {
          const { engine: activeEngine } = callbacksRef.current;
          const { frameId, avoxa } = params;
          if (!avoxa.restore) {
            return activeEngine.redrawAvoxaFrame(frameId, avoxa);
          }
          const before = latestCommittedImageRef.current;
          setPendingRestores((n) => n + 1);
          return activeEngine
            .restoreAvoxaFrame(frameId, avoxa)
            // Cancelled: a newer change follows right away, or the picture was discarded
            .then((image) => image ?? before ?? activeEngine.redrawAvoxaFrame(frameId, avoxa))
            .finally(() => setPendingRestores((n) => n - 1));
        }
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
        if (params.avoxa) {
          callbacksRef.current.onUpdateAvoxaItem(params.frameId, result, params.avoxa);
          return;
        }
        callbacksRef.current.onUpdateItem(
          params.frameId,
          result,
          params.slantPpm,
          params.phaseMs,
          params.isWefax ? 0 : params.verticalShiftRows,
          params.isWefax ? params.splitPhase : null,
          params.isWefax ? params.colorLineShift : undefined,
          params.isPixelDomain ? params.horizontalShiftPx : undefined,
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

  // Close right-side decoded image picker on Escape
  useEffect(() => {
    if (!pickerOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setPickerOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [pickerOpen]);

  // Sync local controls and canvas whenever active item changes
  const activeFrameId = item?.frameId ?? null;

  // Track desktop split container width and keep left/right pane ratio proportional across resizes & maximize
  useEffect(() => {
    const el = splitContainerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const update = () => {
      const nextW = el.clientWidth;
      if (nextW <= 0) return;
      const nextMax = Math.max(
        MIN_RIGHT_PANE_PX,
        Math.min(Math.floor(nextW * 0.5), nextW - MIN_LEFT_PANE_PX - 16),
      );
      if (rightPaneRatioRef.current === null) {
        const clampedInit = Math.max(MIN_RIGHT_PANE_PX, Math.min(nextMax, rightPanePxRef.current));
        rightPaneRatioRef.current = clampedInit / nextW;
      } else {
        const scaled = Math.round(
          Math.max(MIN_RIGHT_PANE_PX, Math.min(nextMax, rightPaneRatioRef.current * nextW)),
        );
        setRightPanePx((prev) => (prev === scaled ? prev : scaled));
      }
      setSplitContainerWidth((prev) => (prev === nextW ? prev : nextW));
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [activeFrameId]);

  const maxRightPanePx = Math.max(
    MIN_RIGHT_PANE_PX,
    Math.min(Math.floor(splitContainerWidth * 0.5), splitContainerWidth - MIN_LEFT_PANE_PX - 16),
  );
  const clampedRightPanePx = Math.max(
    MIN_RIGHT_PANE_PX,
    Math.min(maxRightPanePx, rightPanePx),
  );

  const persistRightPanePx = (px: number) => {
    try {
      window.localStorage.setItem(ADJUST_RIGHT_WIDTH_KEY, String(Math.round(px)));
    } catch {
      // Ignore storage access errors
    }
  };

  const handleSplitPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const container = splitContainerRef.current;
    if (!container) return;
    e.preventDefault();
    const rect = container.getBoundingClientRect();
    const maxPx = Math.max(
      MIN_RIGHT_PANE_PX,
      Math.min(Math.floor(rect.width * 0.5), rect.width - MIN_LEFT_PANE_PX - 16),
    );
    setIsDraggingSplit(true);
    const prevCursor = document.body.style.cursor;
    const prevSelect = document.body.style.userSelect;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';

    let latestPx = clampedRightPanePx;
    const handleMove = (ev: PointerEvent) => {
      const nextRaw = rect.right - ev.clientX - 8;
      latestPx = Math.round(Math.max(MIN_RIGHT_PANE_PX, Math.min(maxPx, nextRaw)));
      if (rect.width > 0) rightPaneRatioRef.current = latestPx / rect.width;
      setRightPanePx(latestPx);
    };
    const handleUp = () => {
      setIsDraggingSplit(false);
      document.body.style.cursor = prevCursor;
      document.body.style.userSelect = prevSelect;
      persistRightPanePx(latestPx);
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
      window.removeEventListener('pointercancel', handleUp);
    };
    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
    window.addEventListener('pointercancel', handleUp);
  };
  useEffect(() => {
    const el = previewBoxRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const measure = () => {
      const style = window.getComputedStyle(el);
      const padX =
        (Number.parseFloat(style.paddingLeft) || 0) +
        (Number.parseFloat(style.paddingRight) || 0);
      const padY =
        (Number.parseFloat(style.paddingTop) || 0) +
        (Number.parseFloat(style.paddingBottom) || 0);
      const w = Math.max(0, Math.floor(el.clientWidth - padX));
      const h = Math.max(0, Math.floor(el.clientHeight - padY));
      const isDesktop = window.innerWidth >= 600;
      setPreviewBoxSize((prev) =>
        prev.width === w && prev.height === h && prev.isDesktop === isDesktop
          ? prev
          : { width: w, height: h, isDesktop },
      );
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [activeFrameId]);

  useEffect(() => {
    activeFrameIdRef.current = activeFrameId;
    schedulerRef.current?.reset();
    if (!item) {
      latestCommittedImageRef.current = null;
      latestPaintedImageRef.current = null;
      return;
    }
    latestCommittedImageRef.current = item.image;
    renderPreviewRef.current(item.image);
    setSlantPpm(roundToDecimals(item.slantPpm, 2));
    setPhaseMs(roundToDecimals(item.phaseMs, 2));
    setHorizontalShiftPx(roundToDecimals(item.horizontalShiftPx ?? 0, 2));
    setVerticalShiftRows(Math.round(item.verticalShiftRows));
    setSplitPhase(item.splitPhase ?? null);
    setColorLineShift(item.colorLineShift ?? 0);
    setAvoxaAdjustments(savedAvoxaAdjustments(item));
    setPreviewPickMode('none');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeFrameId]);

  // The restoration that follows a reception ends while its picture may already be open here
  useEffect(() => {
    if (!item || item.protocol !== 'avoxa' || item.image === latestCommittedImageRef.current) return;
    latestCommittedImageRef.current = item.image;
    renderPreviewRef.current(item.image);
    setAvoxaAdjustments(savedAvoxaAdjustments(item));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item?.image]);

  // Repaint preview canvas immediately when watermark settings, pixel font, 4:3 aspect, or rotation changes
  useEffect(() => {
    if (!item) return;
    renderPreviewRef.current(latestPaintedImageRef.current ?? item.image);
  }, [
    watermarkSettings,
    watermarkFontReady,
    forceAspect43,
    rotationDeg,
    item?.mode.name,
    item?.timestamp,
    item?.frameId,
  ]);

  const handleFileImport = async (file: File | null | undefined) => {
    if (!file) return;
    setPickerOpen(false);
    await onImportImage(file);
  };

  const handleDrop = (e: DragEvent<HTMLElement>) => {
    e.preventDefault();
    setIsDragOver(false);
    const file = e.dataTransfer.files?.[0];
    if (file && file.type.startsWith('image/')) {
      void handleFileImport(file);
    }
  };

  const handleRotate = (deltaDeg: -90 | 90) => {
    if (!item) return;
    onUpdateRotation(item.frameId, normalizeRotationDeg(rotationDeg + deltaDeg));
  };

  const renderRotateButtons = () => (
    <div
      role="group"
      aria-label={`${t.adjust.rotateCcwAria} / ${t.adjust.rotateCwAria}`}
      data-w95-seg="true"
      className="inline-flex shrink-0 rounded-[2px] border border-[var(--border-hairline)] text-[11px]"
    >
      <button
        type="button"
        aria-label={t.adjust.rotateCcwAria}
        title={t.adjust.rotateCcwAria}
        onClick={() => handleRotate(-90)}
        className="flex min-h-[30px] items-center justify-center bg-[var(--bg-paper)] px-2 text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-linen)] hover:text-[var(--ink-primary)]"
      >
        <RotateCcw size={13} strokeWidth={1.6} />
      </button>
      <button
        type="button"
        aria-label={t.adjust.rotateCwAria}
        title={t.adjust.rotateCwAria}
        onClick={() => handleRotate(90)}
        className="flex min-h-[30px] items-center justify-center bg-[var(--bg-paper)] px-2 text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-linen)] hover:text-[var(--ink-primary)]"
      >
        <RotateCw size={13} strokeWidth={1.6} />
      </button>
    </div>
  );

  const renderZoomSwitch = () => (
    <div
      role="group"
      aria-label={t.adjust.zoomModeAria}
      data-w95-seg="true"
      className="inline-flex shrink-0 rounded-[2px] border border-[var(--border-hairline)] text-[11px]"
    >
      {(
        [
          { id: 'fit' as const, label: t.adjust.zoomFit },
          { id: 'fill' as const, label: t.adjust.zoomFill },
          { id: 'actual' as const, label: t.adjust.zoomActual },
        ] as const
      ).map((opt) => (
        <button
          key={opt.id}
          type="button"
          aria-pressed={previewZoomMode === opt.id}
          onClick={() => setPreviewZoomMode(opt.id)}
          className={`min-h-[30px] px-2 transition-colors ${
            previewZoomMode === opt.id
              ? 'bg-[var(--ink-primary)] text-[var(--bg-paper)]'
              : 'bg-[var(--bg-paper)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
          }`}
        >
          {opt.label}
        </button>
      ))}
    </div>
  );

  const renderScalingSwitch = () => (
    <div
      role="group"
      aria-label={t.modal.previewScaleAria}
      data-w95-seg="true"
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

  // Reusable source action row: [Select Decoded Image] + [Import Image]
  const renderSourceButtons = (extraClass = '') => (
    <div className={`flex flex-wrap gap-2 ${extraClass}`}>
      <button
        type="button"
        aria-expanded={pickerOpen}
        aria-haspopup="dialog"
        onClick={() => setPickerOpen((open) => !open)}
        className={`touch-target flex flex-auto items-center justify-center gap-1.5 whitespace-nowrap rounded-[2px] border px-2.5 text-xs tracking-wider transition-colors ${
          pickerOpen
            ? 'border-[var(--accent-moss)] bg-[var(--accent-moss)] text-[var(--accent-on-solid)]'
            : 'border-[var(--border-hairline)] bg-[var(--bg-paper)] text-[var(--ink-primary)] hover:bg-[var(--bg-linen)]'
        }`}
      >
        <Images size={14} strokeWidth={1.5} className="shrink-0" />
        <span>
          {t.adjust.selectDecodedBtn}
          {gallery.length > 0 ? ` (${gallery.length})` : ''}
        </span>
      </button>

      <button
        type="button"
        onClick={() => fileInputRef.current?.click()}
        className="touch-target flex flex-auto items-center justify-center gap-1.5 whitespace-nowrap rounded-[2px] border border-[var(--ink-primary)] bg-[var(--bg-paper)] px-2.5 text-xs tracking-wider text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-linen)]"
      >
        <ImagePlus size={14} strokeWidth={1.5} className="shrink-0" />
        <span>{t.adjust.importImageBtn}</span>
      </button>
    </div>
  );

  // Right-side thumbnail picker panel (never clipped by column overflow-y-auto)
  const renderDecodedPickerDrawer = () => {
    if (!pickerOpen) return null;
    return (
      <>
        <div
          aria-hidden="true"
          onClick={() => setPickerOpen(false)}
          className="fixed inset-0 z-40 bg-[var(--backdrop-scrim-soft)] fade-in-subtle"
        />
        <aside
          role="dialog"
          aria-label={t.adjust.selectDecodedBtn}
          data-w95-drawer="true"
          className="fixed bottom-4 right-3 top-[68px] z-50 flex w-[min(380px,calc(100vw-1.5rem))] flex-col border border-[var(--border-hairline)] bg-[var(--bg-paper)] sm:right-4 fade-in-subtle"
        >
          <div
            data-w95-modal-head="true"
            className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-hairline)] px-4 py-3"
          >
            <div className="min-w-0">
              <p className="text-[10px] uppercase tracking-[0.16em] text-[var(--ink-secondary)]">
                {t.adjust.eyebrow}
              </p>
              <h3 className="font-editorial truncate text-sm text-[var(--ink-primary)]">
                {t.adjust.selectDecodedBtn} ({gallery.length})
              </h3>
            </div>
            {isWin95 ? (
              <button
                type="button"
                aria-label={t.modal.closeAria}
                onPointerDown={(e) => {
                  e.currentTarget.dataset.pressed = 'true';
                }}
                onPointerUp={(e) => {
                  delete e.currentTarget.dataset.pressed;
                }}
                onPointerCancel={(e) => {
                  delete e.currentTarget.dataset.pressed;
                }}
                onPointerLeave={(e) => {
                  delete e.currentTarget.dataset.pressed;
                }}
                onClick={() => setPickerOpen(false)}
                className="w95-caption-btn w95-caption-close"
              >
                <Win95CloseIcon />
              </button>
            ) : (
              <button
                type="button"
                aria-label={t.modal.closeAria}
                onClick={() => setPickerOpen(false)}
                className="touch-target -mr-2 flex items-center justify-center text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
              >
                <X size={16} strokeWidth={1.5} />
              </button>
            )}
          </div>

          <Win95ScrollArea className="p-3">
            {gallery.length === 0 ? (
              <div className="border border-[var(--border-hairline)] bg-[var(--bg-linen)] px-4 py-8 text-center text-xs text-[var(--ink-secondary)]">
                {t.adjust.selectDecodedEmpty}
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-2.5">
                {gallery.map((gItem) => {
                  const selected = item?.frameId === gItem.frameId;
                  return (
                    <div
                      key={gItem.frameId}
                      className={`relative flex flex-col border transition-colors ${
                        selected
                          ? 'border-[var(--accent-moss)] bg-[var(--bg-linen)]'
                          : 'border-[var(--border-hairline)] bg-[var(--bg-paper)] hover:bg-[var(--bg-linen)]'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          onSelectItem(gItem.frameId);
                          setPickerOpen(false);
                        }}
                        className="flex flex-1 flex-col text-left"
                      >
                        <div className="flex aspect-[4/3] w-full items-center justify-center overflow-hidden bg-[var(--ink-deep-canvas)] p-1">
                          <img
                            src={gItem.previewUrl}
                            alt={gItem.mode.name}
                            className="h-full w-full object-contain"
                          />
                        </div>
                        <div className="px-2 py-1.5 pr-6">
                          <p className="truncate text-[11px] font-medium text-[var(--ink-primary)]">
                            {gItem.mode.name}
                          </p>
                          <p className="text-[10px] tabular-nums text-[var(--ink-secondary)]">
                            {gItem.image.width}×{gItem.image.height} ·{' '}
                            {new Date(gItem.timestamp).toLocaleTimeString()}
                          </p>
                        </div>
                      </button>
                      <button
                        type="button"
                        aria-label={t.modal.discard}
                        onClick={(e) => {
                          e.stopPropagation();
                          onDiscard(gItem.frameId);
                          onToast(t.modal.toastDiscarded);
                        }}
                        className="absolute bottom-1 right-1 flex h-6 w-6 items-center justify-center text-[var(--ink-secondary)] hover:text-[var(--accent-terracotta-text)]"
                      >
                        <Trash2 size={12} strokeWidth={1.5} />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </Win95ScrollArea>
        </aside>
      </>
    );
  };

  // Hidden image input shared across empty state & active workspace
  const hiddenFileInput = (
    <input
      ref={fileInputRef}
      type="file"
      accept="image/*"
      className="hidden"
      onChange={(e) => {
        const f = e.target.files?.[0];
        if (f) {
          void handleFileImport(f);
          e.target.value = '';
        }
      }}
    />
  );

  if (!item) {
    return (
      <section
        aria-label={t.adjust.sectionAria}
        onDragOver={(e) => {
          e.preventDefault();
          setIsDragOver(true);
        }}
        onDragLeave={() => setIsDragOver(false)}
        onDrop={handleDrop}
        className="flex flex-col gap-5 fade-in-subtle desk:h-full desk:min-h-0"
      >
        {hiddenFileInput}
        {renderDecodedPickerDrawer()}

        <div className="flex shrink-0 flex-wrap items-end justify-between gap-3 border-b border-[var(--border-hairline)] pb-3.5">
          <div>
            <p className="text-[11px] uppercase tracking-[0.18em] text-[var(--ink-secondary)]">
              {t.adjust.eyebrow}
            </p>
            <h2 className="font-editorial text-lg text-[var(--ink-primary)]">
              {t.adjust.title}
            </h2>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="touch-target inline-flex items-center gap-1.5 rounded-[2px] border border-[var(--ink-primary)] bg-[var(--bg-paper)] px-3.5 text-xs tracking-wider text-[var(--ink-primary)] hover:bg-[var(--bg-linen)]"
            >
              <ImagePlus size={14} strokeWidth={1.5} className="shrink-0" />
              <span>{t.adjust.importImageBtn}</span>
            </button>
          </div>
        </div>

        <div
          data-w95-panel="true"
          className={`flex flex-1 flex-col items-center justify-center border px-6 py-16 text-center transition-colors ${
            isDragOver
              ? 'border-[var(--accent-moss)] bg-[var(--bg-linen)]'
              : 'border-[var(--border-hairline)] bg-[var(--bg-linen)]'
          }`}
        >
          <SlidersHorizontal
            size={28}
            strokeWidth={1.3}
            className="mb-4 text-[var(--ink-secondary)]"
          />
          <h3 className="font-editorial text-base text-[var(--ink-primary)]">
            {t.adjust.emptyTitle}
          </h3>
          <p className="mt-2 max-w-[460px] text-xs leading-relaxed text-[var(--ink-secondary)]">
            {t.adjust.emptyHint}
          </p>
          <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="touch-target inline-flex items-center gap-2 rounded-[2px] border border-[var(--accent-moss)] bg-[var(--accent-moss)] px-5 text-xs tracking-wider text-[var(--accent-on-solid)] hover:opacity-90"
            >
              <ImagePlus size={14} strokeWidth={1.5} />
              <span>{t.adjust.importImageBtn}</span>
            </button>
            <button
              type="button"
              onClick={onGoToDecode}
              className="touch-target inline-flex items-center gap-2 rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] px-5 text-xs tracking-wider text-[var(--ink-primary)] hover:bg-[var(--bg-linen)]"
            >
              <Radio size={14} strokeWidth={1.5} />
              <span>{t.adjust.goToDecodeBtn}</span>
            </button>
          </div>
        </div>
      </section>
    );
  }

  const sourceImageForPixelDomain = item.originalImage ?? item.image;
  const phaseLimitMs = isWefax
    ? Math.ceil(item.mode.frameMs * 0.5)
    : Math.max(250, Math.ceil(item.mode.frameMs * 0.55));
  const horizontalRollHalfPx = Math.max(1, Math.floor(item.image.width / 2));
  const verticalRollHalf = Math.floor(item.image.height / 2);

  const scheduleRedraw = (
    nextSlant: number,
    nextPhase: number,
    nextVerticalShift: number,
    nextSplit: WefaxSplitPhase | null = splitPhase,
    interactive = false,
    nextColorShift: WefaxColorLineShift = colorLineShift,
    nextHorizontalShiftPx: number = horizontalShiftPx,
  ) => {
    schedulerRef.current?.schedule(
      {
        frameId: item.frameId,
        isWefax: Boolean(isWefax),
        isPixelDomain,
        sourceImage: isPixelDomain ? sourceImageForPixelDomain : undefined,
        slantPpm: nextSlant,
        phaseMs: nextPhase,
        horizontalShiftPx: nextHorizontalShiftPx,
        verticalShiftRows: nextVerticalShift,
        splitPhase: nextSplit,
        colorLineShift: nextColorShift,
      },
      { interactivePreview: interactive && isLargeImage },
    );
  };

  const handleAvoxaAdjust = (next: AvoxaAdjustments) => {
    setAvoxaAdjustments(next);
    engine.cancelAvoxaRestore(item.frameId);
    schedulerRef.current?.schedule({
      frameId: item.frameId,
      isWefax: false,
      isPixelDomain: false,
      slantPpm: 0,
      phaseMs: 0,
      horizontalShiftPx: 0,
      verticalShiftRows: 0,
      splitPhase: null,
      colorLineShift: 0,
      avoxa: next,
    });
  };

  const handleSliderRelease = () => {
    void schedulerRef.current?.flushFullRes();
  };

  const ensureLatestFullImage = async (): Promise<ImageBuffer> => {
    const flushed = await schedulerRef.current?.flushFullRes();
    return flushed ?? latestCommittedImageRef.current ?? item.image;
  };

  const handlePreviewClick = (e: MouseEvent<HTMLCanvasElement>) => {
    if (!isWefax || previewPickMode === 'none' || !item.wefaxMeta) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const mappedFull = mapClientPointToImageCoords(
      e.clientX,
      e.clientY,
      rect,
      previewLayout.totalWidth,
      previewLayout.totalHeight,
    );
    if (
      !mappedFull.inside ||
      mappedFull.y < previewLayout.imageOffsetY ||
      mappedFull.y > previewLayout.imageOffsetY + previewLayout.imageHeight
    ) {
      return;
    }

    const u = mappedFull.x / Math.max(1, previewLayout.imageWidth);
    const v =
      (mappedFull.y - previewLayout.imageOffsetY) / Math.max(1, previewLayout.imageHeight);
    let origU = u;
    let origV = v;
    if (rotationDeg === 90) {
      origU = v;
      origV = 1 - u;
    } else if (rotationDeg === 180) {
      origU = 1 - u;
      origV = 1 - v;
    } else if (rotationDeg === 270) {
      origU = 1 - v;
      origV = u;
    }
    const mapped = {
      x: origU * item.image.width,
      y: origV * item.image.height,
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
    schedulerRef.current?.reset();
    setIsAutoSlanting(true);
    try {
      if (isPixelDomain) {
        const est = estimatePixelAutoSlant(sourceImageForPixelDomain);
        if (!est.applied) {
          onToast(t.wefax.toastAutoSlantNoChange);
          return;
        }
        const nextSlant = roundToDecimals(est.slantPpm, 1);
        const transformed = transformImagePixelDomain(sourceImageForPixelDomain, {
          slantPpm: nextSlant,
          horizontalShiftPx,
          verticalShiftRows,
          previewScale: 1,
        });
        setSlantPpm(nextSlant);
        latestCommittedImageRef.current = transformed;
        renderPreviewRef.current(transformed);
        onUpdateItem(
          item.frameId,
          transformed,
          nextSlant,
          0,
          verticalShiftRows,
          null,
          undefined,
          horizontalShiftPx,
        );
        onToast(
          formatMessage(t.wefax.toastAutoSlantDone, {
            slant: formatSignedDecimal(nextSlant, 0, 1),
          }),
        );
        return;
      }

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
    setHorizontalShiftPx(0);
    setVerticalShiftRows(0);
    setSplitPhase(null);
    setColorLineShift(0);
    setPreviewPickMode('none');
    scheduleRedraw(0, 0, 0, null, false, 0, 0);
  };

  const activeUpscaleKey = PROTOCOL_UPSCALE_KEYS[item.protocol];
  const activeUpscale = watermarkSettings[activeUpscaleKey];
  const unrotExportW = item.image.width;
  const unrotExportH =
    !isWefax && !isAvoxa && forceAspect43
      ? Math.max(1, Math.round((item.image.width * 3) / 4))
      : item.image.height;
  const isRotatedQuarter = rotationDeg === 90 || rotationDeg === 270;
  const baseExportImageW = isRotatedQuarter ? unrotExportH : unrotExportW;
  const baseExportImageH = isRotatedQuarter ? unrotExportW : unrotExportH;
  const effectiveUpscalePreview = activeUpscale.enabled
    ? resolveSafeUpscaleFactor(baseExportImageW, baseExportImageH, activeUpscale.factor)
    : null;

  const notifyExportUpscaleClamp = (
    clamped: boolean,
    requestedFactor: number,
    effectiveFactor: number,
  ) => {
    if (clamped) {
      onToast(
        formatMessage(t.modal.toastUpscaleClamped, {
          requested: requestedFactor,
          effective: effectiveFactor,
        }),
      );
    }
  };

  const handleDownload = async (format: 'png' | 'jpg') => {
    if (watermarkSettings.enabled) await ensureWatermarkFontLoaded(watermarkSettings);
    const fullImage = await ensureLatestFullImage();
    const res = triggerImageDownload(
      { ...item, image: fullImage, rotationDeg },
      format,
      !isWefax && !isAvoxa && forceAspect43,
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
      if (watermarkSettings.enabled) await ensureWatermarkFontLoaded(watermarkSettings);
      const fullImage = await ensureLatestFullImage();
      const exported = renderExportDataUrl(fullImage, {
        format: 'image/png',
        forceAspect43: !isWefax && !isAvoxa && forceAspect43,
        rotationDeg,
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
      const fileName = buildExportFilename({
        prefix: isImported ? 'img' : item.protocol,
        modeTag: isImported ? item.mode.name : item.mode.shortName,
        timestamp: item.timestamp,
        ext: 'png',
        order: watermarkSettings.filenameOrder,
      });
      const file = new File([blob], fileName, { type: 'image/png' });
      await navigator.share({
        files: [file],
        title: `${item.mode.name} — Avocado SSTV Studio`,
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
      if (watermarkSettings.enabled) await ensureWatermarkFontLoaded(watermarkSettings);
      const fullImage = await ensureLatestFullImage();
      const exported = renderExportDataUrl(fullImage, {
        format: 'image/png',
        forceAspect43: !isWefax && !isAvoxa && forceAspect43,
        rotationDeg,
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
    onSendToComposer({ ...item, image: fullImage, rotationDeg });
  };

  const previewAspect = previewLayout.totalWidth / Math.max(1, previewLayout.totalHeight);
  const exportImageWidth = effectiveUpscalePreview
    ? effectiveUpscalePreview.width
    : baseExportImageW;
  const actualCssWidth = Math.max(1, Math.round(exportImageWidth));
  const actualCssHeight = Math.max(
    1,
    Math.round(exportImageWidth * (previewLayout.totalHeight / Math.max(1, previewLayout.imageWidth))),
  );

  // Compute exact pixel dimensions for 'fit' mode from live ResizeObserver box metrics
  // so Fit mode ALWAYS shows 100% of the image with ZERO accidental scrollbars.
  const hasMeasuredDesktopBox =
    previewBoxSize.isDesktop && previewBoxSize.width > 0 && previewBoxSize.height > 80;
  const fitBoxW = previewBoxSize.width > 0 ? previewBoxSize.width : 640;
  const fitBoxH = hasMeasuredDesktopBox
    ? previewBoxSize.height
    : Math.max(240, Math.round((typeof window !== 'undefined' ? window.innerHeight : 800) * 0.62));
  const fitCssWidth = Math.max(1, Math.floor(Math.min(fitBoxW, fitBoxH * previewAspect)));
  const fitCssHeight = Math.max(1, Math.min(fitBoxH, Math.floor(fitCssWidth / previewAspect)));

  const previewBoxOverflowClass =
    previewZoomMode === 'fit'
      ? 'overflow-hidden'
      : previewZoomMode === 'fill'
        ? 'max-h-[64dvh] overflow-y-auto overflow-x-hidden overscroll-contain desk:max-h-none'
        : 'max-h-[64dvh] overflow-auto overscroll-contain desk:max-h-none';

  const previewCanvasWrapperStyle =
    previewZoomMode === 'actual'
      ? {
          width: `${actualCssWidth}px`,
          height: `${actualCssHeight}px`,
          flexShrink: 0,
        }
      : previewZoomMode === 'fill'
        ? {
            width: '100%',
            flexShrink: 0,
          }
        : hasMeasuredDesktopBox
          ? {
              width: `${fitCssWidth}px`,
              height: `${fitCssHeight}px`,
              flexShrink: 0,
            }
          : {
              width: '100%',
              maxWidth: `min(100%, calc(${fitBoxH}px * ${previewAspect.toFixed(5)}))`,
            };

  return (
    <section
      aria-label={t.adjust.sectionAria}
      onDragOver={(e) => {
        e.preventDefault();
        setIsDragOver(true);
      }}
      onDragLeave={() => setIsDragOver(false)}
      onDrop={handleDrop}
      className="flex flex-col gap-3 fade-in-subtle desk:h-full desk:min-h-0 desk:overflow-hidden"
    >
      {hiddenFileInput}
      {renderDecodedPickerDrawer()}

      {/* Mobile Source Switcher Row (shown above preview on <680px so mobile users don't scroll down to switch) */}
      {renderSourceButtons('desk:hidden')}

      {/* Main Desktop Full-Width Viewport-Locked Resizable Split Pane (default ~76:24 / 360px right) */}
      <div
        ref={splitContainerRef}
        style={{ '--adjust-right-w': `${clampedRightPanePx}px` } as CSSProperties}
        className={`flex flex-col gap-4 desk:min-h-0 desk:flex-1 desk:flex-row desk:gap-0 desk:overflow-hidden ${
          isDragOver ? 'ring-1 ring-[var(--accent-moss)]' : ''
        }`}
      >
        {/* Left Column: Borderless Ultra-Compact Single-Line Header + Full-Bleed Direct Canvas Preview */}
        <div className="flex min-w-0 flex-col desk:h-full desk:min-h-0 desk:flex-1 desk:overflow-hidden">
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
            <div className="flex min-w-0 flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
              <h3 className="font-editorial truncate text-base text-[var(--ink-primary)] sm:text-lg">
                {item.mode.name} ({item.image.width}×{item.image.height})
              </h3>
              <span className="text-xs tabular-nums text-[var(--ink-secondary)]">
                {new Date(item.timestamp).toLocaleTimeString()} ·{' '}
                {isImported ? (
                  t.adjust.pixelModeTag
                ) : isAvoxa && item.avoxaMeta ? (
                  <>
                    {formatMessage(t.avoxa.pictureReceived, {
                      pct: Math.round(item.syncQuality * 100),
                    })}
                    {' · '}SNR {item.avoxaMeta.estimatedSnrDb.toFixed(0)} dB
                  </>
                ) : isWefax && item.wefaxMeta ? (
                  <>
                    {item.wefaxMeta.phasingLocked
                      ? t.wefax.modalPhasingLocked
                      : t.modal.modeManual}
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
              </span>
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-1.5">
              {renderRotateButtons()}
              {renderZoomSwitch()}
              {renderScalingSwitch()}
            </div>
          </div>

          {isWefax && previewPickMode !== 'none' && (
            <div className="mt-2 shrink-0 border border-[var(--accent-moss)] bg-[var(--bg-linen)] px-3 py-1.5 text-xs text-[var(--accent-moss-text)]">
              {previewPickMode === 'tear' ? t.wefax.tearPickHint : t.wefax.tapAlignHint}
            </div>
          )}

          <div
            ref={previewBoxRef}
            data-w95-canvas-frame="true"
            className={`mt-2 flex border border-[var(--border-hairline)] bg-[var(--ink-deep-canvas)] p-2 sm:p-2.5 desk:min-h-0 desk:flex-1 ${previewBoxOverflowClass}`}
          >
            <div
              className="relative m-auto"
              style={previewCanvasWrapperStyle}
            >
              <canvas
                ref={previewCanvasRef}
                role="img"
                aria-label={formatMessage(t.modal.decodedAlt, { mode: item.mode.name })}
                onClick={handlePreviewClick}
                className={`block ${
                  previewZoomMode === 'fill' ? 'h-auto w-full' : 'h-full w-full'
                } ${isWefax && previewPickMode !== 'none' ? 'cursor-crosshair' : ''}`}
                style={{
                  aspectRatio: `${previewLayout.totalWidth} / ${previewLayout.totalHeight}`,
                  imageRendering: previewScaling === 'pixel' ? 'pixelated' : 'auto',
                }}
              />
              {isWefax && splitPhase && item.image.height > 0 && previewLayout.totalHeight > 0 && (
                rotationDeg === 0 || rotationDeg === 180 ? (
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-x-0 h-[1px] bg-[var(--accent-terracotta)]"
                    style={{
                      top: `${Math.min(
                        100,
                        Math.max(
                          0,
                          ((previewLayout.imageOffsetY +
                            ((rotationDeg === 0
                              ? splitPhase.startRow
                              : item.image.height - splitPhase.startRow) /
                              item.image.height) *
                              previewLayout.imageHeight) /
                            previewLayout.totalHeight) *
                            100,
                        ),
                      )}%`,
                    }}
                  />
                ) : (
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute w-[1px] bg-[var(--accent-terracotta)]"
                    style={{
                      top: `${(previewLayout.imageOffsetY / previewLayout.totalHeight) * 100}%`,
                      height: `${(previewLayout.imageHeight / previewLayout.totalHeight) * 100}%`,
                      left: `${Math.min(
                        100,
                        Math.max(
                          0,
                          ((rotationDeg === 90
                            ? item.image.height - splitPhase.startRow
                            : splitPhase.startRow) /
                            item.image.height) *
                            100,
                        ),
                      )}%`,
                    }}
                  />
                )
              )}
            </div>
          </div>
        </div>

        {/* Desktop Draggable Split Divider (drag to resize, double-click to reset) */}
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize adjustment panel"
          aria-valuemin={MIN_RIGHT_PANE_PX}
          aria-valuemax={maxRightPanePx}
          aria-valuenow={clampedRightPanePx}
          tabIndex={0}
          onPointerDown={handleSplitPointerDown}
          onDoubleClick={() => {
            setRightPanePx(DEFAULT_RIGHT_PANE_PX);
            if (splitContainerWidth > 0) {
              rightPaneRatioRef.current = DEFAULT_RIGHT_PANE_PX / splitContainerWidth;
            }
            persistRightPanePx(DEFAULT_RIGHT_PANE_PX);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowLeft') {
              e.preventDefault();
              const next = Math.min(maxRightPanePx, clampedRightPanePx + 20);
              setRightPanePx(next);
              if (splitContainerWidth > 0) rightPaneRatioRef.current = next / splitContainerWidth;
              persistRightPanePx(next);
            } else if (e.key === 'ArrowRight') {
              e.preventDefault();
              const next = Math.max(MIN_RIGHT_PANE_PX, clampedRightPanePx - 20);
              setRightPanePx(next);
              if (splitContainerWidth > 0) rightPaneRatioRef.current = next / splitContainerWidth;
              persistRightPanePx(next);
            } else if (e.key === 'Home' || e.key === 'Enter') {
              e.preventDefault();
              setRightPanePx(DEFAULT_RIGHT_PANE_PX);
              if (splitContainerWidth > 0) {
                rightPaneRatioRef.current = DEFAULT_RIGHT_PANE_PX / splitContainerWidth;
              }
              persistRightPanePx(DEFAULT_RIGHT_PANE_PX);
            }
          }}
          className="group hidden w-4 shrink-0 cursor-col-resize select-none items-center justify-center focus:outline-none desk:flex"
        >
          <span
            aria-hidden="true"
            className={`relative flex h-full w-[1px] items-center justify-center transition-colors ${
              isDraggingSplit
                ? 'bg-[var(--accent-moss)]'
                : 'bg-[var(--border-hairline)] group-hover:bg-[var(--accent-moss)] group-focus-visible:bg-[var(--accent-moss)]'
            }`}
          >
            <span
              className={`h-8 w-[3px] rounded-[1px] transition-opacity ${
                isDraggingSplit
                  ? 'bg-[var(--accent-moss)] opacity-100'
                  : 'bg-[var(--ink-secondary)] opacity-0 group-hover:opacity-70 group-focus-visible:opacity-100'
              }`}
            />
          </span>
        </div>

        {/* Right Column (Desktop Resizable, default 360px): Independent Scroll Container */}
        <div
          data-w95-modal-body="true"
          className="min-w-0 desk:h-full desk:w-[var(--adjust-right-w)] desk:min-h-0 desk:shrink-0 desk:overflow-y-auto desk:overscroll-contain"
        >
          <div className="flex flex-col gap-3.5 desk:min-h-full desk:pr-1">
            {/* Desktop Top Bar inside Right Controls: [Select Decoded] [Import Image] */}
            <div className="hidden desk:block">{renderSourceButtons()}</div>

            {/* AVOXA detail controls, or Geometry & Slant Rescue Controls */}
            {isAvoxa ? (
              <AvoxaAdjustPanel
                value={avoxaAdjustments}
                restoreProgress={getAvoxaRestoreProgress(
                  item,
                  avoxaRestoreProgress,
                  pendingRestores > 0 || item.avoxaRestoring,
                )}
                onChange={handleAvoxaAdjust}
              />
            ) : (
            <div
              data-w95-panel="true"
              className="space-y-3 border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-medium tracking-wider text-[var(--ink-primary)]">
                  {isPixelDomain ? t.adjust.pixelRescueTitle : t.modal.rescueTitle}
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

              <div className="grid grid-cols-1 gap-4">
                {/* Slant Correction (ppm, works for BOTH raw-frequency & pixel-domain!) */}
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
                        scheduleRedraw(
                          next,
                          phaseMs,
                          verticalShiftRows,
                          splitPhase,
                          false,
                          colorLineShift,
                          horizontalShiftPx,
                        );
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
                        scheduleRedraw(
                          next,
                          phaseMs,
                          verticalShiftRows,
                          splitPhase,
                          false,
                          colorLineShift,
                          horizontalShiftPx,
                        );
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
                        scheduleRedraw(
                          next,
                          phaseMs,
                          verticalShiftRows,
                          splitPhase,
                          true,
                          colorLineShift,
                          horizontalShiftPx,
                        );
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
                        scheduleRedraw(
                          next,
                          phaseMs,
                          verticalShiftRows,
                          splitPhase,
                          false,
                          colorLineShift,
                          horizontalShiftPx,
                        );
                      }}
                      className="touch-target flex shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] text-[var(--ink-primary)] hover:bg-[var(--bg-linen)]"
                    >
                      <ChevronRight size={16} strokeWidth={1.5} />
                    </button>
                  </div>
                </div>

                {/* Horizontal Alignment: ms (decoded raw-frequency) vs px (imported pixel-domain) */}
                {isPixelDomain ? (
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2 text-xs tabular-nums">
                      <label htmlFor="rescue-phase-input" className="text-[var(--ink-secondary)]">
                        {t.adjust.horizontalRollLabel}
                      </label>
                      <NumericAdjustInput
                        id="rescue-phase-input"
                        ariaLabel={t.adjust.horizontalRollLabel}
                        value={horizontalShiftPx}
                        min={-horizontalRollHalfPx}
                        max={horizontalRollHalfPx}
                        unit="px"
                        minDecimals={0}
                        maxDecimals={2}
                        disabled={isAutoSlanting}
                        onCommit={(next) => {
                          setHorizontalShiftPx(next);
                          scheduleRedraw(slantPpm, 0, verticalShiftRows, null, false, 0, next);
                        }}
                      />
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        aria-label={t.decoder.phaseLeftAria}
                        onClick={() => {
                          const next = roundToDecimals(
                            Math.max(-horizontalRollHalfPx, horizontalShiftPx - 1),
                            2,
                          );
                          setHorizontalShiftPx(next);
                          scheduleRedraw(slantPpm, 0, verticalShiftRows, null, false, 0, next);
                        }}
                        className="touch-target flex shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] text-[var(--ink-primary)] hover:bg-[var(--bg-linen)]"
                      >
                        <ChevronLeft size={16} strokeWidth={1.5} />
                      </button>
                      <input
                        id="rescue-phase"
                        aria-label={t.adjust.horizontalRollLabel}
                        type="range"
                        min={-horizontalRollHalfPx}
                        max={horizontalRollHalfPx}
                        step={0.1}
                        value={horizontalShiftPx}
                        onChange={(e) => {
                          const next = roundToDecimals(Number(e.target.value), 2);
                          setHorizontalShiftPx(next);
                          scheduleRedraw(slantPpm, 0, verticalShiftRows, null, true, 0, next);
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
                          const next = roundToDecimals(
                            Math.min(horizontalRollHalfPx, horizontalShiftPx + 1),
                            2,
                          );
                          setHorizontalShiftPx(next);
                          scheduleRedraw(slantPpm, 0, verticalShiftRows, null, false, 0, next);
                        }}
                        className="touch-target flex shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] text-[var(--ink-primary)] hover:bg-[var(--bg-linen)]"
                      >
                        <ChevronRight size={16} strokeWidth={1.5} />
                      </button>
                    </div>
                  </div>
                ) : (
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
                )}
              </div>

              {isWefax && item.wefaxMeta?.color && (
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-hairline)] pt-3 text-xs">
                  <span className="text-[var(--ink-secondary)]">{t.wefax.colorLineShiftLabel}</span>
                  <div
                    data-w95-seg="true"
                    className="flex rounded-[2px] border border-[var(--border-hairline)] text-[11px] tabular-nums"
                  >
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
                        aria-pressed={colorLineShift === opt.shift}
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
                          scheduleRedraw(
                            slantPpm,
                            phaseMs,
                            next,
                            null,
                            false,
                            0,
                            horizontalShiftPx,
                          );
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
                          scheduleRedraw(
                            slantPpm,
                            phaseMs,
                            next,
                            null,
                            true,
                            0,
                            horizontalShiftPx,
                          );
                        }}
                        onPointerUp={handleSliderRelease}
                        onTouchEnd={handleSliderRelease}
                        onKeyUp={handleSliderRelease}
                        className="min-w-0 flex-1"
                      />
                      <button
                        type="button"
                        aria-label={t.decoder.verticalRollUpAria}
                        onClick={() => {
                          const next = wrapVerticalRoll(verticalShiftRows + 1, item.image.height);
                          setVerticalShiftRows(next);
                          scheduleRedraw(
                            slantPpm,
                            phaseMs,
                            next,
                            null,
                            false,
                            0,
                            horizontalShiftPx,
                          );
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

            {/* Export Integer Upscale */}
            <div
              data-w95-panel="true"
              className="space-y-1.5 border border-[var(--border-hairline)] bg-[var(--bg-linen)] px-3.5 py-2"
            >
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
                  data-w95-seg="true"
                  className={`grid grid-cols-3 rounded-[2px] border border-[var(--border-hairline)] font-mono text-xs transition-opacity ${
                    activeUpscale.enabled ? 'opacity-100' : 'opacity-40'
                  }`}
                >
                  {EXPORT_UPSCALE_FACTORS.map((factor: ExportUpscaleFactor) => (
                    <button
                      key={factor}
                      type="button"
                      aria-pressed={activeUpscale.enabled && activeUpscale.factor === factor}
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
                <div className="flex items-center justify-between text-[11px] tabular-nums text-[var(--ink-secondary)]">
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

            {/* Watermark Toggle, Options & Text Size */}
            <div
              data-w95-panel="true"
              className="space-y-2 border border-[var(--border-hairline)] bg-[var(--bg-linen)] px-3.5 py-2"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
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
                    openSettingsModal('watermark', {
                      modeName: item.mode.name,
                      timestamp: item.timestamp,
                      previewWidth: baseExportImageW,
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
              {watermarkSettings.enabled && (
                <div className="space-y-1.5 border-t border-[var(--border-hairline)] pb-1.5 pt-2">
                  <span className="block text-xs text-[var(--ink-primary)]">{t.settings.fontSizeLabel}</span>
                  <WatermarkFontSizePicker />
                </div>
              )}
            </div>

            {/* Export & Utility Actions */}
            <div className="flex flex-col gap-2 desk:mt-auto desk:pt-1">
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

              <div className="flex flex-wrap gap-2">
                {shareSupported && (
                  <button
                    type="button"
                    onClick={() => void handleWebShare()}
                    className="touch-target hidden flex-auto items-center justify-center gap-1.5 whitespace-nowrap rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] px-3 text-xs tracking-wider text-[var(--ink-primary)] hover:bg-[var(--bg-linen)] md:flex"
                  >
                    <Share2 size={14} strokeWidth={1.5} className="shrink-0" />
                    {t.modal.shareOrSave}
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => void handleCopyImage()}
                  className="touch-target flex flex-auto items-center justify-center gap-1.5 whitespace-nowrap rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] px-3 text-xs tracking-wider text-[var(--ink-primary)] hover:bg-[var(--bg-linen)]"
                >
                  <Copy size={14} strokeWidth={1.5} className="shrink-0" />
                  {t.modal.copy}
                </button>

                <button
                  type="button"
                  onClick={() => void handleSendToComposer()}
                  className="touch-target flex flex-auto items-center justify-center gap-1.5 whitespace-nowrap rounded-[2px] border border-[var(--ink-primary)] bg-[var(--bg-paper)] px-3 text-xs tracking-wider text-[var(--ink-primary)] hover:bg-[var(--bg-linen)]"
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
                  className="touch-target flex flex-auto items-center justify-center gap-1.5 whitespace-nowrap rounded-[2px] border border-[var(--accent-terracotta)] bg-[var(--bg-paper)] px-3 text-xs tracking-wider text-[var(--accent-terracotta-text)] hover:bg-[var(--bg-linen)]"
                >
                  <Trash2 size={14} strokeWidth={1.5} className="shrink-0" />
                  {t.modal.discard}
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
