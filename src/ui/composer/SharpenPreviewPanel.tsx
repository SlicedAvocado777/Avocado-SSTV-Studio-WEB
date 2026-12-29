import { useEffect, useRef, useState } from 'react';
import type { ImageBuffer, ResampleMethod, SstvModeSpec } from '../../dsp';
import {
  RESAMPLE_METHOD_OPTIONS,
  applyOklabGrayscaleRgba,
  preprocessWefaxLuminance,
  resampleImage,
  rgbToLuminance,
  sharpenImage,
} from '../../dsp';
import { formatMessage, useI18n } from '../../i18n';

interface SharpenPreviewPanelProps {
  readonly mode: SstvModeSpec;
  readonly targetWidth?: number;
  readonly targetHeight?: number;
  readonly targetAspectRatio?: number;
  readonly isWefax?: boolean;
  readonly wefaxColor?: boolean;
  readonly wefaxHighContrast?: boolean;
  readonly wefaxInvertImage?: boolean;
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
  targetWidth,
  targetHeight,
  targetAspectRatio,
  isWefax = false,
  wefaxColor = false,
  wefaxHighContrast = false,
  wefaxInvertImage = false,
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

  const outW = targetWidth ?? mode.width;
  const outH = targetHeight ?? mode.height;
  const outAspect = targetAspectRatio ?? mode.aspectRatio;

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

    const sharpened = showOrig || strength === 0 ? downscaled : sharpenImage(downscaled, strength);
    const rgba = new Uint8ClampedArray(sharpened.data);
    if (isWefax) {
      const opts = { highContrast: wefaxHighContrast, invertImage: wefaxInvertImage };
      if (wefaxColor) {
        if (wefaxHighContrast || wefaxInvertImage) {
          for (let i = 0; i < rgba.length; i += 4) {
            rgba[i] = preprocessWefaxLuminance(rgba[i], opts);
            rgba[i + 1] = preprocessWefaxLuminance(rgba[i + 1], opts);
            rgba[i + 2] = preprocessWefaxLuminance(rgba[i + 2], opts);
          }
        }
      } else {
        for (let i = 0; i < rgba.length; i += 4) {
          const lum = rgbToLuminance(rgba[i], rgba[i + 1], rgba[i + 2]);
          const finalLum = preprocessWefaxLuminance(lum, opts);
          rgba[i] = finalLum;
          rgba[i + 1] = finalLum;
          rgba[i + 2] = finalLum;
        }
      }
    } else if (grayscalePreview) {
      applyOklabGrayscaleRgba(rgba);
    }
    const imgData = new ImageData(rgba, sharpened.width, sharpened.height);
    ctx.putImageData(imgData, 0, 0);
  };

  // Debounced high-res capture + high-quality downscale when artboard, mode, or algorithm changes
  useEffect(() => {
    const timer = window.setTimeout(() => {
      const hiRes = getHighResImage();
      if (!hiRes) return;
      const downscaled =
        hiRes.width === outW && hiRes.height === outH
          ? hiRes
          : resampleImage(hiRes, outW, outH, resampleMethod);
      downscaledRef.current = downscaled;
      renderPreview(downscaled, sharpenStrength, holdingOriginal);
    }, 120);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revision, mode.id, outW, outH, resampleMethod, isWefax, wefaxColor, wefaxHighContrast, wefaxInvertImage]);

  // Immediate re-sharpen when slider or Hold-to-Compare toggles
  useEffect(() => {
    if (!downscaledRef.current) {
      const hiRes = getHighResImage();
      if (hiRes) {
        downscaledRef.current =
          hiRes.width === outW && hiRes.height === outH
            ? hiRes
            : resampleImage(hiRes, outW, outH, resampleMethod);
      }
    }
    renderPreview(downscaledRef.current, sharpenStrength, holdingOriginal);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sharpenStrength, holdingOriginal, isWefax, wefaxColor, wefaxHighContrast, wefaxInvertImage, grayscalePreview]);

  const activeMethodText = t.resample[resampleMethod];

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="font-editorial text-sm text-[var(--ink-primary)]">
            {t.sharpen.title}
          </h3>
          <p className="text-xs text-[var(--ink-secondary)]">
            {formatMessage(t.sharpen.subtitle, { w: outW, h: outH })}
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

      {/* Actual-resolution TX preview (fit-to-frame, zero inner scrollbars) */}
      <div className="relative flex justify-center border border-[var(--border-hairline)] bg-[var(--ink-deep-canvas)] p-1.5">
        <canvas
          ref={canvasRef}
          className="block max-h-[300px] max-w-full h-auto w-auto object-contain"
          style={{
            aspectRatio: `${outAspect}`,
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
        aria-pressed={holdingOriginal}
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
