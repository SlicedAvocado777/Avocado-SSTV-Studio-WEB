import { useEffect, useState } from 'react';
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Copy,
  Download,
  RotateCcw,
  Send,
  Share2,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type { SstvAudioEngine } from '../../audio';
import {
  imageBufferToDataUrl,
  triggerImageDownload,
} from '../../hooks/useSstvSession';
import type { CapturedGalleryItem } from '../../hooks/useSstvSession';
import { formatMessage, useI18n } from '../../i18n';

interface CaptureConfirmModalProps {
  readonly item: CapturedGalleryItem;
  readonly engine: SstvAudioEngine;
  readonly onUpdateItem: (
    frameId: string,
    image: CapturedGalleryItem['image'],
    slantPpm: number,
    phaseMs: number,
    verticalShiftRows: number,
  ) => void;
  readonly onSendToComposer: (item: CapturedGalleryItem) => void;
  readonly onDiscard: (frameId: string) => void;
  readonly onClose: () => void;
  readonly onToast: (msg: string) => void;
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
  const [forceAspect43, setForceAspect43] = useState(false);
  const [isRedrawing, setIsRedrawing] = useState(false);
  const shareSupported = canShareFiles();

  // Sync local sliders when switching selected gallery item
  useEffect(() => {
    setSlantPpm(Math.round(item.slantPpm));
    setPhaseMs(Number(item.phaseMs.toFixed(1)));
    setVerticalShiftRows(Math.round(item.verticalShiftRows));
  }, [item.frameId, item.slantPpm, item.phaseMs, item.verticalShiftRows]);

  const canLosslessRedraw = !item.frameId.startsWith('manual-');
  const phaseLimitMs = Math.max(250, Math.ceil(item.mode.frameMs * 0.55));
  const verticalRollHalf = Math.floor(item.image.height / 2);

  const applyRedraw = async (
    nextSlant: number,
    nextPhase: number,
    nextVerticalShift: number,
  ) => {
    if (!canLosslessRedraw) return;
    setIsRedrawing(true);
    try {
      const redrawn = await engine.redrawFrame(item.frameId, {
        slantPpm: nextSlant,
        phaseMs: nextPhase,
        verticalShiftRows: nextVerticalShift,
      });
      onUpdateItem(item.frameId, redrawn, nextSlant, nextPhase, nextVerticalShift);
    } catch {
      onToast(t.decoder.toastNotInRedrawCache);
    } finally {
      setIsRedrawing(false);
    }
  };

  const handleAutoSlant = async () => {
    if (!canLosslessRedraw) return;
    setIsRedrawing(true);
    try {
      const res = await engine.autoSlantFrame(item.frameId, verticalShiftRows);
      const roundedSlant = Math.round(res.slantPpm);
      const roundedPhase = Number(res.phaseMs.toFixed(1));
      setSlantPpm(roundedSlant);
      setPhaseMs(roundedPhase);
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
      setIsRedrawing(false);
    }
  };

  const handleResetAdjust = () => {
    setSlantPpm(0);
    setPhaseMs(0);
    setVerticalShiftRows(0);
    void applyRedraw(0, 0, 0);
  };

  const handleWebShare = async () => {
    try {
      const dataUrl = imageBufferToDataUrl(item.image, {
        format: 'image/png',
        forceAspect43,
      });
      const resp = await fetch(dataUrl);
      const blob = await resp.blob();
      const ts = new Date(item.timestamp).toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const file = new File([blob], `sstv-${item.mode.shortName.toLowerCase()}-${ts}.png`, {
        type: 'image/png',
      });
      await navigator.share({
        title: `SSTV ${item.mode.name}`,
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
      const dataUrl = imageBufferToDataUrl(item.image, {
        format: 'image/png',
        forceAspect43,
      });
      const resp = await fetch(dataUrl);
      const blob = await resp.blob();
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      onToast(t.modal.toastCopied);
    } catch {
      onToast(t.modal.toastCopyFailed);
    }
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
              {formatMessage(t.modal.syncLockRate, {
                pct: (item.syncQuality * 100).toFixed(0),
              })}{' '}
              · {item.visDetected ? t.modal.modeAutoVis : t.modal.modeManual}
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

        {/* Preview Image */}
        <div className="my-5 flex justify-center border border-[var(--border-hairline)] bg-[var(--ink-deep-canvas)] p-2">
          <img
            src={item.previewUrl}
            alt={formatMessage(t.modal.decodedAlt, { mode: item.mode.name })}
            className="max-h-[340px] w-auto object-contain"
            style={
              forceAspect43
                ? { aspectRatio: '4 / 3', objectFit: 'fill' }
                : undefined
            }
          />
        </div>

        {/* Lossless Post-Decode Slant & Phase Rescue Controls */}
        {canLosslessRedraw && (
          <div className="mb-5 space-y-3 border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-medium tracking-wider text-[var(--ink-primary)]">
                {t.modal.rescueTitle}
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={isRedrawing}
                  onClick={() => void handleAutoSlant()}
                  className="touch-target flex items-center gap-1.5 rounded-[2px] border border-[var(--accent-moss)] bg-[var(--accent-moss)] px-3 text-xs text-[var(--accent-on-solid)] hover:opacity-90 disabled:opacity-50"
                >
                  <Sparkles size={13} strokeWidth={1.5} />
                  {t.modal.autoSlantBtn}
                </button>
                <button
                  type="button"
                  disabled={isRedrawing}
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
                      void applyRedraw(next, phaseMs, verticalShiftRows);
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
                      void applyRedraw(next, phaseMs, verticalShiftRows);
                    }}
                    className="min-w-0 flex-1"
                  />
                  <button
                    type="button"
                    aria-label={t.decoder.slantRightAria}
                    onClick={() => {
                      const next = Math.min(5000, slantPpm + 2);
                      setSlantPpm(next);
                      void applyRedraw(next, phaseMs, verticalShiftRows);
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
                      void applyRedraw(slantPpm, next, verticalShiftRows);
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
                      void applyRedraw(slantPpm, next, verticalShiftRows);
                    }}
                    className="min-w-0 flex-1"
                  />
                  <button
                    type="button"
                    aria-label={t.decoder.phaseRightAria}
                    onClick={() => {
                      const next = Number(Math.min(phaseLimitMs, phaseMs + 0.1).toFixed(1));
                      setPhaseMs(next);
                      void applyRedraw(slantPpm, next, verticalShiftRows);
                    }}
                    className="touch-target flex shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] text-[var(--ink-primary)] hover:bg-[var(--bg-linen)]"
                  >
                    <ChevronRight size={16} strokeWidth={1.5} />
                  </button>
                </div>
              </div>
            </div>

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
                    void applyRedraw(slantPpm, phaseMs, next);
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
                    void applyRedraw(slantPpm, phaseMs, next);
                  }}
                  className="min-w-0 flex-1"
                />
                <button
                  type="button"
                  aria-label={t.decoder.verticalRollUpAria}
                  onClick={() => {
                    const next = wrapVerticalRoll(verticalShiftRows + 1, item.image.height);
                    setVerticalShiftRows(next);
                    void applyRedraw(slantPpm, phaseMs, next);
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
            onClick={() => {
              triggerImageDownload(item, 'png', forceAspect43);
              onToast(t.modal.toastPngDownloaded);
            }}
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
            onClick={() => {
              triggerImageDownload(item, 'jpg', forceAspect43);
              onToast(t.modal.toastJpgDownloaded);
            }}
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
            onClick={() => onSendToComposer(item)}
            className="touch-target flex items-center justify-center gap-1.5 rounded-[2px] border border-[var(--ink-primary)] bg-[var(--bg-paper)] px-3.5 text-xs tracking-wider text-[var(--ink-primary)] hover:bg-[var(--bg-linen)]"
          >
            <Send size={14} strokeWidth={1.5} />
            {t.modal.sendToComposer}
          </button>

          <button
            type="button"
            onClick={() => {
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
