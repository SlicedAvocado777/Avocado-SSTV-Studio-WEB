import { useEffect, useRef, useState } from 'react';
import type { ImageBuffer, ResampleMethod, SstvModeSpec } from '../../dsp';
import {
  RESAMPLE_METHOD_OPTIONS,
  resampleImage,
  sharpenImage,
} from '../../dsp';
import { formatMessage, useI18n } from '../../i18n';

interface SharpenPreviewPanelProps {
  readonly mode: SstvModeSpec;
  readonly grayscalePreview: boolean;
  readonly resampleMethod: ResampleMethod;
  readonly onChangeResampleMethod: (method: ResampleMethod) => void;
  readonly sharpenStrength: number;
  readonly onChangeStrength: (value: number) => void;
  /** Exports the high-resolution logical artboard before downscaling. */
  readonly getHighResImage: () => ImageBuffer | null;
  /** Increments whenever Composer artboard content changes (triggers debounced refresh). */
  readonly revision: number;
}

/**
 * Decoupled TX Output Preview + High-Quality Downscale + Luminance Sharpening.
 * Shares the EXACT same `resampleImage(hiRes, mode.width, mode.height, method)` -> `sharpenImage()`
 * pipeline as the TX Encoder for 100% WYSIWYG accuracy.
 */
export function SharpenPreviewPanel({
  mode,
  grayscalePreview,
  resampleMethod,
  onChangeResampleMethod,
  sharpenStrength,
  onChangeStrength,
  getHighResImage,
  revision,
}: SharpenPreviewPanelProps) {
  const { t } = useI18n();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [holdingOriginal, setHoldingOriginal] = useState(false);

  // Cache downscaled base image so dragging sharpen slider or Hold-to-Compare is instant
  const downscaledRef = useRef<ImageBuffer | null>(null);

  const presets: ReadonlyArray<{ label: string; value: number }> = [
    { label: t.sharpen.presetOff, value: 0 },
    { label: t.sharpen.presetLow, value: 30 },
    { label: t.sharpen.presetMedium, value: 60 },
    { label: t.sharpen.presetHigh, value: 90 },
  ];

  const renderPreview = (downscaled: ImageBuffer | null, strength: number, showOrig: boolean) => {
    const canvas = canvasRef.current;
    if (!canvas || !downscaled) return;
    canvas.width = downscaled.width;
    canvas.height = downscaled.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const result = showOrig || strength === 0 ? downscaled : sharpenImage(downscaled, strength);
    const imgData = new ImageData(
      new Uint8ClampedArray(result.data),
      result.width,
      result.height,
    );
    ctx.putImageData(imgData, 0, 0);
  };

  // Debounced high-res capture + high-quality downscale when artboard, mode, or algorithm changes
  useEffect(() => {
    const timer = window.setTimeout(() => {
      const hiRes = getHighResImage();
      if (!hiRes) return;
      const downscaled = resampleImage(hiRes, mode.width, mode.height, resampleMethod);
      downscaledRef.current = downscaled;
      renderPreview(downscaled, sharpenStrength, holdingOriginal);
    }, 120);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revision, mode.id, resampleMethod]);

  // Immediate re-sharpen when slider or Hold-to-Compare toggles
  useEffect(() => {
    if (!downscaledRef.current) {
      const hiRes = getHighResImage();
      if (hiRes) {
        downscaledRef.current = resampleImage(hiRes, mode.width, mode.height, resampleMethod);
      }
    }
    renderPreview(downscaledRef.current, sharpenStrength, holdingOriginal);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sharpenStrength, holdingOriginal]);

  const activeMethodText = t.resample[resampleMethod];

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="font-editorial text-sm text-[var(--ink-primary)]">
            {t.sharpen.title}
          </h3>
          <p className="text-xs text-[var(--ink-secondary)]">
            {formatMessage(t.sharpen.subtitle, { w: mode.width, h: mode.height })}
          </p>
        </div>
        <span className="text-xs text-[var(--ink-primary)] tabular-nums">
          {holdingOriginal ? t.sharpen.originalZero : `${sharpenStrength}%`}
        </span>
      </div>

      {/* Downscale Resampling Algorithm Selector */}
      <div className="space-y-1.5">
        <label htmlFor="resample-select" className="block text-xs text-[var(--ink-secondary)]">
          {t.sharpen.resampleLabel}
        </label>
        <select
          id="resample-select"
          value={resampleMethod}
          onChange={(e) => onChangeResampleMethod(e.target.value as ResampleMethod)}
          className="touch-target w-full rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] px-2.5 text-xs text-[var(--ink-primary)] focus:border-[var(--accent-moss)] focus:outline-none"
        >
          {RESAMPLE_METHOD_OPTIONS.map((opt) => (
            <option key={opt.id} value={opt.id}>
              {t.resample[opt.id].label}
            </option>
          ))}
        </select>
        {activeMethodText && (
          <p className="text-[11px] text-[var(--ink-secondary)]">{activeMethodText.description}</p>
        )}
      </div>

      {/* Actual-resolution TX preview (smooth display — never pixelated!) */}
      <div className="relative overflow-hidden border border-[var(--border-hairline)] bg-[var(--ink-deep-canvas)]">
        <canvas
          ref={canvasRef}
          className="block w-full"
          style={{
            aspectRatio: `${mode.aspectRatio}`,
            filter: grayscalePreview ? 'grayscale(100%)' : undefined,
          }}
        />
        <div className="pointer-events-none absolute right-2 top-2 rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] px-2 py-0.5 text-[10px] tracking-wider text-[var(--ink-primary)]">
          {holdingOriginal
            ? t.sharpen.comparingOriginal
            : formatMessage(t.sharpen.previewBadge, {
                method: resampleMethod.toUpperCase(),
                strength: sharpenStrength,
              })}
        </div>
      </div>

      {/* Sharpen Strength Slider */}
      <div className="space-y-2">
        <div className="flex items-center justify-between text-xs text-[var(--ink-secondary)]">
          <label htmlFor="sharpen-slider">{t.sharpen.strengthLabel}</label>
          <span className="tabular-nums text-[var(--ink-primary)]">{sharpenStrength}%</span>
        </div>
        <input
          id="sharpen-slider"
          type="range"
          min={0}
          max={100}
          step={1}
          value={sharpenStrength}
          onChange={(e) => onChangeStrength(Number(e.target.value))}
          className="w-full"
        />
      </div>

      {/* Quick Presets */}
      <div className="grid grid-cols-4 gap-2">
        {presets.map((preset) => {
          const active = sharpenStrength === preset.value;
          return (
            <button
              key={preset.value}
              type="button"
              onClick={() => onChangeStrength(preset.value)}
              className={`touch-target rounded-[2px] border text-xs transition-opacity duration-300 ${
                active
                  ? 'border-[var(--accent-moss)] bg-[var(--accent-moss)] text-[var(--accent-on-solid)]'
                  : 'border-[var(--border-hairline)] bg-[var(--bg-paper)] text-[var(--ink-primary)] hover:bg-[var(--bg-linen)]'
              }`}
            >
              {preset.label}
            </button>
          );
        })}
      </div>

      {/* Hold to Compare Original */}
      <button
        type="button"
        onPointerDown={() => setHoldingOriginal(true)}
        onPointerUp={() => setHoldingOriginal(false)}
        onPointerLeave={() => setHoldingOriginal(false)}
        onPointerCancel={() => setHoldingOriginal(false)}
        disabled={sharpenStrength === 0}
        className={`touch-target w-full rounded-[2px] border text-xs tracking-wider transition-opacity duration-300 ${
          sharpenStrength === 0
            ? 'cursor-not-allowed border-[var(--border-hairline)] bg-[var(--bg-linen)] text-[var(--ink-secondary)] opacity-60'
            : holdingOriginal
              ? 'border-[var(--ink-primary)] bg-[var(--ink-primary)] text-[var(--bg-paper)]'
              : 'border-[var(--border-hairline)] bg-[var(--bg-paper)] text-[var(--ink-primary)] hover:bg-[var(--bg-linen)]'
        }`}
      >
        {holdingOriginal ? t.sharpen.holdingOriginalBtn : t.sharpen.holdToCompareBtn}
      </button>
    </div>
  );
}
