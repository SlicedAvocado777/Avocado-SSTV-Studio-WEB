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
  Share2,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type { SstvAudioEngine } from '../../audio';
import { wefaxPixelXToPhaseMs } from '../../dsp';
import type { ImageBuffer, WefaxColorLineShift, WefaxSplitPhase } from '../../dsp';
import {
  imageBufferToDataUrl,
  triggerImageDownload,
} from '../../hooks/useSstvSession';
import type { CapturedGalleryItem } from '../../hooks/useSstvSession';
import { formatMessage, useI18n } from '../../i18n';
import { mapClientPointToImageCoords } from './canvasCoords';
import { CoalescedRedrawScheduler } from './redrawScheduler';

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

function paintPreviewCanvas(canvas: HTMLCanvasElement | null, img: ImageBuffer): void {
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
  const [slantPpm, setSlantPpm] = useState(Math.round(item.slantPpm));
  const [phaseMs, setPhaseMs] = useState(Number(item.phaseMs.toFixed(1)));
  const [verticalShiftRows, setVerticalShiftRows] = useState(Math.round(item.verticalShiftRows));
  const [splitPhase, setSplitPhase] = useState<WefaxSplitPhase | null>(item.splitPhase ?? null);
  const [colorLineShift, setColorLineShift] = useState<WefaxColorLineShift>(
    item.colorLineShift ?? 0,
  );
  const [forceAspect43, setForceAspect43] = useState(false);
  const [isAutoSlanting, setIsAutoSlanting] = useState(false);
  const [previewPickMode, setPreviewPickMode] = useState<'none' | 'align' | 'tear'>('none');
  const shareSupported = canShareFiles();

  const isWefax = item.protocol === 'wefax';
  const isLargeWefax = isWefax && item.image.width * item.image.height >= 750_000;

  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const activeFrameIdRef = useRef(item.frameId);
  const latestCommittedImageRef = useRef<ImageBuffer>(item.image);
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
        paintPreviewCanvas(previewCanvasRef.current, result);
      },
      onFullResult: (result, params) => {
        if (params.frameId !== activeFrameIdRef.current) return;
        latestCommittedImageRef.current = result;
        paintPreviewCanvas(previewCanvasRef.current, result);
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
    paintPreviewCanvas(previewCanvasRef.current, item.image);
    setSlantPpm(Math.round(item.slantPpm));
    setPhaseMs(Number(item.phaseMs.toFixed(1)));
    setVerticalShiftRows(Math.round(item.verticalShiftRows));
    setSplitPhase(item.splitPhase ?? null);
    setColorLineShift(item.colorLineShift ?? 0);
    setPreviewPickMode('none');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item.frameId]);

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
    const mapped = mapClientPointToImageCoords(
      e.clientX,
      e.clientY,
      rect,
      item.image.width,
      item.image.height,
    );
    if (!mapped.inside) return;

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
        const roundedSlant = Math.round(res.slantPpm);
        setSlantPpm(roundedSlant);
        latestCommittedImageRef.current = res.image;
        paintPreviewCanvas(previewCanvasRef.current, res.image);
        onUpdateItem(item.frameId, res.image, roundedSlant, phaseMs, 0, splitPhase, colorLineShift);
        onToast(
          res.applied
            ? formatMessage(t.wefax.toastAutoSlantDone, {
                slant: roundedSlant > 0 ? `+${roundedSlant}` : `${roundedSlant}`,
              })
            : t.wefax.toastAutoSlantNoChange,
        );
        return;
      }

      const res = await engine.autoSlantFrame(item.frameId, verticalShiftRows);
      const roundedSlant = Math.round(res.slantPpm);
      const roundedPhase = Number(res.phaseMs.toFixed(1));
      setSlantPpm(roundedSlant);
      setPhaseMs(roundedPhase);
      latestCommittedImageRef.current = res.image;
      paintPreviewCanvas(previewCanvasRef.current, res.image);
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

  const handleDownload = async (format: 'png' | 'jpg') => {
    const fullImage = await ensureLatestFullImage();
    triggerImageDownload({ ...item, image: fullImage }, format, forceAspect43);
    onToast(format === 'png' ? t.modal.toastPngDownloaded : t.modal.toastJpgDownloaded);
  };

  const handleWebShare = async () => {
    try {
      const fullImage = await ensureLatestFullImage();
      const dataUrl = imageBufferToDataUrl(fullImage, {
        format: 'image/png',
        forceAspect43: isWefax ? false : forceAspect43,
      });
      const resp = await fetch(dataUrl);
      const blob = await resp.blob();
      const ts = new Date(item.timestamp).toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const prefix = isWefax ? 'wefax' : 'sstv';
      const file = new File([blob], `${prefix}-${item.mode.shortName.toLowerCase()}-${ts}.png`, {
        type: 'image/png',
      });
      await navigator.share({
        title: item.mode.name,
        files: [file],
      });
      onToast(t.modal.toastShareOpened);
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return;
      onToast(t.modal.toastShareFailed);
    }
  };

  const handleCopyImage = async () => {
    try {
      const fullImage = await ensureLatestFullImage();
      const dataUrl = imageBufferToDataUrl(fullImage, {
        format: 'image/png',
        forceAspect43: isWefax ? false : forceAspect43,
      });
      const resp = await fetch(dataUrl);
      const blob = await resp.blob();
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      onToast(t.modal.toastCopied);
    } catch {
      onToast(t.modal.toastCopyFailed);
    }
  };

  const handleSendToComposer = async () => {
    const fullImage = await ensureLatestFullImage();
    onSendToComposer({ ...item, image: fullImage });
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t.modal.dialogAria}
      className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--backdrop-scrim)] p-4 fade-in-subtle"
    >
      <div className="max-h-[92dvh] w-full max-w-[680px] overflow-y-auto border border-[var(--border-hairline)] bg-[var(--bg-paper)] p-5 sm:p-6">
        {/* Header */}
        <div className="flex items-start justify-between gap-4 border-b border-[var(--border-hairline)] pb-4">
          <div>
            <p className="text-[11px] uppercase tracking-[0.16em] text-[var(--ink-secondary)]">
              {t.modal.eyebrow}
            </p>
            <h3 className="font-editorial text-lg text-[var(--ink-primary)]">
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
          <button
            type="button"
            aria-label={t.modal.closeAria}
            onClick={onClose}
            className="touch-target flex items-center justify-center text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
          >
            <X size={18} strokeWidth={1.5} />
          </button>
        </div>

        {/* Direct Canvas Preview (zero PNG encode/decode overhead during slider dragging) */}
        {isWefax && previewPickMode !== 'none' && (
          <div className="mt-4 border border-[var(--accent-moss)] bg-[var(--bg-linen)] px-3 py-1.5 text-xs text-[var(--accent-moss-text)]">
            {previewPickMode === 'tear' ? t.wefax.tearPickHint : t.wefax.tapAlignHint}
          </div>
        )}
        <div className="my-5 flex justify-center border border-[var(--border-hairline)] bg-[var(--ink-deep-canvas)] p-2">
          <div className="relative inline-flex max-w-full justify-center">
            <canvas
              ref={previewCanvasRef}
              role="img"
              aria-label={formatMessage(t.modal.decodedAlt, { mode: item.mode.name })}
              onClick={handleModalPreviewClick}
              className={`block max-h-[340px] max-w-full h-auto w-auto object-contain ${
                isWefax && previewPickMode !== 'none' ? 'cursor-crosshair' : ''
              }`}
              style={
                !isWefax && forceAspect43
                  ? { aspectRatio: '4 / 3' }
                  : isWefax
                    ? { aspectRatio: `${item.image.width} / ${item.image.height}` }
                    : undefined
              }
            />
            {isWefax && splitPhase && item.image.height > 0 && (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-0 h-[1px] bg-[var(--accent-terracotta)]"
                style={{
                  top: `${Math.min(100, Math.max(0, (splitPhase.startRow / item.image.height) * 100))}%`,
                }}
              />
            )}
          </div>
        </div>

        {/* Lossless Post-Decode Slant & Phase Rescue Controls */}
        {canLosslessRedraw && (
          <div className="mb-5 space-y-3 border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-medium tracking-wider text-[var(--ink-primary)]">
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

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <div className="flex justify-between text-xs tabular-nums">
                  <label htmlFor="rescue-slant" className="text-[var(--ink-secondary)]">
                    {t.modal.slantLabel}
                  </label>
                  <span className="text-[var(--ink-primary)]">
                    {slantPpm > 0 ? `+${slantPpm}` : slantPpm} ppm
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    aria-label={t.decoder.slantLeftAria}
                    onClick={() => {
                      const next = Math.max(-5000, slantPpm - 2);
                      setSlantPpm(next);
                      scheduleRedraw(next, phaseMs, verticalShiftRows, splitPhase, false);
                    }}
                    className="touch-target flex shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] text-[var(--ink-primary)] hover:bg-[var(--bg-linen)]"
                  >
                    <ChevronLeft size={16} strokeWidth={1.5} />
                  </button>
                  <input
                    id="rescue-slant"
                    type="range"
                    min={-5000}
                    max={5000}
                    step={2}
                    value={slantPpm}
                    onChange={(e) => {
                      const next = Number(e.target.value);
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
                      const next = Math.min(5000, slantPpm + 2);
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
                <div className="flex justify-between text-xs tabular-nums">
                  <label htmlFor="rescue-phase" className="text-[var(--ink-secondary)]">
                    {t.modal.phaseLabel}
                  </label>
                  <span className="text-[var(--ink-primary)]">
                    {phaseMs > 0 ? `+${phaseMs.toFixed(1)}` : phaseMs.toFixed(1)} ms
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    aria-label={t.decoder.phaseLeftAria}
                    onClick={() => {
                      const next = Number(Math.max(-phaseLimitMs, phaseMs - 0.1).toFixed(1));
                      setPhaseMs(next);
                      scheduleRedraw(slantPpm, next, verticalShiftRows, splitPhase, false);
                    }}
                    className="touch-target flex shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] text-[var(--ink-primary)] hover:bg-[var(--bg-linen)]"
                  >
                    <ChevronLeft size={16} strokeWidth={1.5} />
                  </button>
                  <input
                    id="rescue-phase"
                    type="range"
                    min={-phaseLimitMs}
                    max={phaseLimitMs}
                    step={0.1}
                    value={phaseMs}
                    onChange={(e) => {
                      const next = Number(e.target.value);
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
                      const next = Number(Math.min(phaseLimitMs, phaseMs + 0.1).toFixed(1));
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
                  <label htmlFor="rescue-tear-phase" className="text-[var(--accent-terracotta-text)]">
                    {formatMessage(t.wefax.lowerPhaseLabel, { row: splitPhase.startRow })}
                  </label>
                  <div className="flex items-center gap-2">
                    <span className="text-[var(--ink-primary)]">
                      {splitPhase.deltaPhaseMs > 0
                        ? `+${splitPhase.deltaPhaseMs.toFixed(1)}`
                        : splitPhase.deltaPhaseMs.toFixed(1)}{' '}
                      ms
                    </span>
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
                      const nextDelta = Number(
                        Math.max(-phaseLimitMs, splitPhase.deltaPhaseMs - 0.5).toFixed(1),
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
                    type="range"
                    min={-phaseLimitMs}
                    max={phaseLimitMs}
                    step={0.5}
                    value={splitPhase.deltaPhaseMs}
                    onChange={(e) => {
                      const nextDelta = Number(e.target.value);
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
                      const nextDelta = Number(
                        Math.min(phaseLimitMs, splitPhase.deltaPhaseMs + 0.5).toFixed(1),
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

        {/* Action Buttons (>= 44px touch targets) */}
        <div className="flex flex-wrap gap-2">
          {shareSupported && (
            <button
              type="button"
              onClick={() => void handleWebShare()}
              className="touch-target flex flex-1 items-center justify-center gap-2 rounded-[2px] border border-[var(--accent-moss)] bg-[var(--accent-moss)] px-4 text-xs tracking-wider text-[var(--accent-on-solid)] hover:opacity-90"
            >
              <Share2 size={14} strokeWidth={1.5} />
              {t.modal.shareOrSave}
            </button>
          )}

          <button
            type="button"
            onClick={() => void handleDownload('png')}
            className={`touch-target flex items-center justify-center gap-1.5 rounded-[2px] border px-4 text-xs tracking-wider ${
              shareSupported
                ? 'border-[var(--border-hairline)] bg-[var(--bg-paper)] text-[var(--ink-primary)] hover:bg-[var(--bg-linen)]'
                : 'flex-1 border-[var(--accent-moss)] bg-[var(--accent-moss)] text-[var(--accent-on-solid)] hover:opacity-90'
            }`}
          >
            <Download size={14} strokeWidth={1.5} />
            {t.modal.downloadPng}
          </button>

          <button
            type="button"
            onClick={() => void handleDownload('jpg')}
            className="touch-target flex items-center justify-center gap-1.5 rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] px-3.5 text-xs tracking-wider text-[var(--ink-primary)] hover:bg-[var(--bg-linen)]"
          >
            <Download size={14} strokeWidth={1.5} />
            {t.modal.downloadJpg}
          </button>

          <button
            type="button"
            onClick={() => void handleCopyImage()}
            className="touch-target flex items-center justify-center gap-1.5 rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] px-3.5 text-xs tracking-wider text-[var(--ink-primary)] hover:bg-[var(--bg-linen)]"
          >
            <Copy size={14} strokeWidth={1.5} />
            {t.modal.copy}
          </button>

          <button
            type="button"
            onClick={() => void handleSendToComposer()}
            className="touch-target flex items-center justify-center gap-1.5 rounded-[2px] border border-[var(--ink-primary)] bg-[var(--bg-paper)] px-3.5 text-xs tracking-wider text-[var(--ink-primary)] hover:bg-[var(--bg-linen)]"
          >
            <Send size={14} strokeWidth={1.5} />
            {t.modal.sendToComposer}
          </button>

          <button
            type="button"
            onClick={() => {
              schedulerRef.current?.reset();
              onDiscard(item.frameId);
              onToast(t.modal.toastDiscarded);
            }}
            className="touch-target flex items-center justify-center gap-1.5 rounded-[2px] border border-[var(--accent-terracotta)] bg-[var(--bg-paper)] px-3.5 text-xs tracking-wider text-[var(--accent-terracotta-text)] hover:bg-[var(--bg-linen)]"
          >
            <Trash2 size={14} strokeWidth={1.5} />
            {t.modal.discard}
          </button>
        </div>
      </div>
    </div>
  );
}
