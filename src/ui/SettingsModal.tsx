import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  RotateCcw,
  X,
} from 'lucide-react';
import { useI18n } from '../i18n';
import { useBodyScrollLock } from './useBodyScrollLock';
import {
  PROTOCOL_UPSCALE_KEYS,
  EXPORT_UPSCALE_FACTORS,
  WATERMARK_SEPARATOR_PRESETS,
  buildExportFilename,
  buildWatermarkText,
  formatWatermarkTimestamp,
  renderWatermarkFooterPreviewToCanvas,
  resolveSafeUpscaleFactor,
  useWatermarkSettings,
} from '../settings';
import type {
  ExportFilenameOrder,
  ExportUpscaleFactor,
  LivePreviewMode,
  PostDecodeAutoSwitch,
  WatermarkAlignment,
  WatermarkDateFormat,
  WatermarkFontSize,
  WatermarkFontStyle,
  WatermarkLayoutMetrics,
  WatermarkPosition,
  WatermarkTheme,
  WatermarkTimezone,
} from '../settings';

const DATE_FORMAT_OPTIONS: readonly WatermarkDateFormat[] = [
  'ymd-hms',
  'ymd-hm',
  'slash-hms',
  'slash-hm',
  'date-only',
  'time-only',
];

export function SettingsModal() {
  const { t } = useI18n();
  const {
    settings,
    pixelFontReady,
    updateSettings,
    resetSettings,
    settingsModalOpen,
    previewMeta,
    closeSettingsModal,
  } = useWatermarkSettings();
  useBodyScrollLock(settingsModalOpen);

  // Stable reference timestamp when opened without an active decoded frame
  const [fallbackTimestamp] = useState(() => Date.now());
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const [previewMetrics, setPreviewMetrics] = useState<WatermarkLayoutMetrics | null>(null);

  useEffect(() => {
    if (!settingsModalOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        closeSettingsModal();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [settingsModalOpen, closeSettingsModal]);

  const effectiveMeta = useMemo(() => {
    const baseW = previewMeta?.previewWidth ?? 320;
    const baseH = previewMeta?.previewHeight ?? Math.round((baseW * 3) / 4);
    const protocol = previewMeta?.protocol ?? 'sstv';
    const upscaleCfg = settings[PROTOCOL_UPSCALE_KEYS[protocol]];
    const safe = upscaleCfg.enabled
      ? resolveSafeUpscaleFactor(baseW, baseH, upscaleCfg.factor)
      : { width: baseW, height: baseH, effectiveFactor: 1 };
    return {
      modeName: previewMeta?.modeName ?? 'Robot 36 Color',
      timestamp: previewMeta?.timestamp ?? fallbackTimestamp,
      previewWidth: safe.width,
    };
  }, [previewMeta, fallbackTimestamp, settings]);

  // Render preview text even when master toggle is currently off so user sees what turning it on produces
  const previewCaption = useMemo(
    () => buildWatermarkText({ ...settings, enabled: true }, effectiveMeta),
    [settings, effectiveMeta],
  );

  useEffect(() => {
    if (!settingsModalOpen) return;
    const canvas = previewCanvasRef.current;
    if (!canvas || !previewCaption) {
      setPreviewMetrics(null);
      return;
    }
    const metrics = renderWatermarkFooterPreviewToCanvas(
      canvas,
      effectiveMeta.previewWidth,
      settings,
      effectiveMeta,
    );
    setPreviewMetrics(metrics);
  }, [settingsModalOpen, previewCaption, settings, effectiveMeta, pixelFontReady]);

  if (!settingsModalOpen) return null;

  const fontStyleOptions: ReadonlyArray<{ readonly id: WatermarkFontStyle; readonly label: string }> =
    [
      { id: 'pixel', label: t.settings.fontStylePixel },
      { id: 'smooth', label: t.settings.fontStyleSmooth },
    ];

  const fontSizeOptions: ReadonlyArray<{ readonly id: WatermarkFontSize; readonly label: string }> =
    [
      { id: 'xs', label: t.settings.fontSizeXs },
      { id: 'sm', label: t.settings.fontSizeSm },
      { id: 'md', label: t.settings.fontSizeMd },
      { id: 'lg', label: t.settings.fontSizeLg },
      { id: 'xl', label: t.settings.fontSizeXl },
    ];

  const alignOptions: ReadonlyArray<{
    readonly id: WatermarkAlignment;
    readonly label: string;
    readonly icon: typeof AlignLeft;
  }> = [
    { id: 'left', label: t.settings.alignLeft, icon: AlignLeft },
    { id: 'center', label: t.settings.alignCenter, icon: AlignCenter },
    { id: 'right', label: t.settings.alignRight, icon: AlignRight },
  ];

  const themeOptions: ReadonlyArray<{ readonly id: WatermarkTheme; readonly label: string }> = [
    { id: 'dark', label: t.settings.themeDark },
    { id: 'light', label: t.settings.themeLight },
  ];

  const positionOptions: ReadonlyArray<{ readonly id: WatermarkPosition; readonly label: string }> = [
    { id: 'top', label: t.settings.positionTop },
    { id: 'bottom', label: t.settings.positionBottom },
  ];

  const tzOptions: ReadonlyArray<{ readonly id: WatermarkTimezone; readonly label: string }> = [
    { id: 'utc', label: t.settings.timezoneUtc },
    { id: 'local', label: t.settings.timezoneLocal },
  ];

  const filenameOrderOptions: ReadonlyArray<{
    readonly id: ExportFilenameOrder;
    readonly label: string;
  }> = [
    { id: 'date-first', label: t.settings.filenameOrderDateFirst },
    { id: 'mode-first', label: t.settings.filenameOrderModeFirst },
  ];

  const livePreviewModeOptions: ReadonlyArray<{
    readonly id: LivePreviewMode;
    readonly label: string;
  }> = [
    { id: 'scanline', label: t.settings.livePreviewScanline },
    { id: 'waterfall-up', label: t.settings.livePreviewWaterfallUp },
  ];

  const postDecodeSwitchOptions: ReadonlyArray<{
    readonly id: PostDecodeAutoSwitch;
    readonly label: string;
  }> = [
    { id: 'always', label: t.settings.postDecodeSwitchAlways },
    { id: 'manual-only', label: t.settings.postDecodeSwitchManualOnly },
    { id: 'never', label: t.settings.postDecodeSwitchNever },
  ];

  const sampleFilename = buildExportFilename({
    prefix: 'sstv',
    modeTag: 'r36',
    timestamp: effectiveMeta.timestamp,
    ext: 'png',
    order: settings.filenameOrder,
  });

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t.settings.dialogAria}
      onClick={(e) => {
        if (e.target === e.currentTarget) closeSettingsModal();
      }}
      className="fixed inset-0 z-[60] flex items-center justify-center overflow-hidden overscroll-contain bg-[var(--backdrop-scrim)] p-4 fade-in-subtle"
    >
      <div className="max-h-[92dvh] w-full max-w-[600px] overflow-y-auto overscroll-contain border border-[var(--border-hairline)] bg-[var(--bg-paper)] p-5 sm:p-6">
        {/* Header */}
        <div className="flex items-start justify-between gap-4 border-b border-[var(--border-hairline)] pb-4">
          <div>
            <p className="text-[11px] uppercase tracking-[0.16em] text-[var(--ink-secondary)]">
              {t.settings.eyebrow}
            </p>
            <h3 className="font-editorial text-lg text-[var(--ink-primary)]">
              {t.settings.title}
            </h3>
          </div>
          <button
            type="button"
            aria-label={t.settings.closeAria}
            onClick={closeSettingsModal}
            className="touch-target flex items-center justify-center text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
          >
            <X size={18} strokeWidth={1.5} />
          </button>
        </div>

        {/* 1. Export Filename Ordering (applies to both decoded images and encoded WAV exports) */}
        <div className="mt-4 space-y-2 border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-medium tracking-wider text-[var(--ink-primary)]">
              {t.settings.filenameOrderLabel}
            </span>
            <span className="font-mono text-[11px] text-[var(--ink-secondary)]">
              {sampleFilename}
            </span>
          </div>
          <div className="grid grid-cols-2 rounded-[2px] border border-[var(--border-hairline)] text-xs">
            {filenameOrderOptions.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => updateSettings({ filenameOrder: opt.id })}
                className={`min-h-[38px] px-2.5 ${
                  settings.filenameOrder === opt.id
                    ? 'bg-[var(--ink-primary)] text-[var(--bg-paper)]'
                    : 'bg-[var(--bg-paper)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {/* 2. Live Decode Preview Mode (Scanline / Waterfall Up / Waterfall Down) */}
        <div className="mt-3.5 space-y-2 border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-3.5">
          <div>
            <span className="block text-xs font-medium tracking-wider text-[var(--ink-primary)]">
              {t.settings.livePreviewModeLabel}
            </span>
            <span className="mt-0.5 block text-[11px] text-[var(--ink-secondary)]">
              {t.settings.livePreviewModeHint}
            </span>
          </div>
          <div className="grid grid-cols-2 rounded-[2px] border border-[var(--border-hairline)] text-xs">
            {livePreviewModeOptions.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => updateSettings({ livePreviewMode: opt.id })}
                className={`min-h-[38px] px-2 ${
                  settings.livePreviewMode === opt.id
                    ? 'bg-[var(--ink-primary)] text-[var(--bg-paper)]'
                    : 'bg-[var(--bg-paper)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {/* 2.5. Post-Decode Navigation (Auto-switch to Adjust Tab) */}
        <div className="mt-3.5 space-y-2 border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-3.5">
          <div>
            <span className="block text-xs font-medium tracking-wider text-[var(--ink-primary)]">
              {t.settings.postDecodeSwitchLabel}
            </span>
            <span className="mt-0.5 block text-[11px] text-[var(--ink-secondary)]">
              {t.settings.postDecodeSwitchHint}
            </span>
          </div>
          <div className="grid grid-cols-3 rounded-[2px] border border-[var(--border-hairline)] text-xs">
            {postDecodeSwitchOptions.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => updateSettings({ postDecodeAutoSwitch: opt.id })}
                className={`min-h-[38px] px-1.5 leading-tight ${
                  settings.postDecodeAutoSwitch === opt.id
                    ? 'bg-[var(--ink-primary)] text-[var(--bg-paper)]'
                    : 'bg-[var(--bg-paper)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {/* 3. Export Integer Upscale (Nearest-Neighbor, Export Only, Separate Settings per Protocol) */}
        <div className="mt-3.5 space-y-2.5 border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-3.5">
          <div>
            <span className="block text-xs font-medium tracking-wider text-[var(--ink-primary)]">
              {t.settings.exportUpscaleTitle}
            </span>
            <span className="mt-0.5 block text-[11px] text-[var(--ink-secondary)]">
              {t.settings.exportUpscaleHint}
            </span>
          </div>

          {(
            [
              {
                key: 'sstvUpscale' as const,
                label: t.settings.exportUpscaleSstv,
                cfg: settings.sstvUpscale,
              },
              {
                key: 'wefaxUpscale' as const,
                label: t.settings.exportUpscaleWefax,
                cfg: settings.wefaxUpscale,
              },
              {
                key: 'avoxaUpscale' as const,
                label: t.settings.exportUpscaleAvoxa,
                cfg: settings.avoxaUpscale,
              },
            ] as const
          ).map(({ key, label, cfg }) => (
            <div
              key={key}
              className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-hairline)] pt-2.5"
            >
              <label className="flex cursor-pointer items-center gap-2 text-xs text-[var(--ink-primary)]">
                <input
                  type="checkbox"
                  checked={cfg.enabled}
                  onChange={(e) =>
                    updateSettings({
                      [key]: { ...cfg, enabled: e.target.checked },
                    })
                  }
                  className="accent-[var(--accent-moss)]"
                />
                <span>{label}</span>
              </label>
              <div
                className={`grid grid-cols-3 rounded-[2px] border border-[var(--border-hairline)] font-mono text-xs transition-opacity ${
                  cfg.enabled ? 'opacity-100' : 'opacity-40'
                }`}
              >
                {EXPORT_UPSCALE_FACTORS.map((factor: ExportUpscaleFactor) => (
                  <button
                    key={factor}
                    type="button"
                    disabled={!cfg.enabled}
                    onClick={() =>
                      updateSettings({
                        [key]: { ...cfg, factor },
                      })
                    }
                    className={`min-h-[34px] min-w-[44px] px-2.5 disabled:cursor-not-allowed ${
                      cfg.enabled && cfg.factor === factor
                        ? 'bg-[var(--ink-primary)] text-[var(--bg-paper)]'
                        : 'bg-[var(--bg-paper)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                    }`}
                  >
                    {factor}×
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>

        {/* 4. Watermark Master Toggle (Always Last Section) */}
        <div className="mt-4 border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-3.5">
          <label className="flex cursor-pointer items-start gap-3">
            <input
              type="checkbox"
              checked={settings.enabled}
              onChange={(e) => updateSettings({ enabled: e.target.checked })}
              className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--accent-moss)]"
            />
            <span className="min-w-0">
              <span className="block text-xs font-medium tracking-wider text-[var(--ink-primary)]">
                {t.settings.watermarkEnabledLabel}
              </span>
              <span className="mt-0.5 block text-[11px] leading-relaxed text-[var(--ink-secondary)]">
                {t.settings.watermarkEnabledHint}
              </span>
            </span>
          </label>
        </div>

        {/* Live WYSIWYG Canvas Footer Strip Preview */}
        <div className="mt-4 space-y-1.5">
          <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--ink-secondary)]">
            <span className="uppercase tracking-[0.12em]">{t.settings.previewLabel}</span>
            {previewMetrics && (
              <span className="font-mono tabular-nums">
                {effectiveMeta.previewWidth}px ·{' '}
                {settings.fontStyle === 'pixel'
                  ? `${previewMetrics.fontPx}px (${previewMetrics.pixelScale}×)`
                  : `${previewMetrics.fontPx}px`}
              </span>
            )}
          </div>
          <div className="overflow-hidden border border-[var(--border-hairline)] bg-[var(--ink-deep-canvas)]">
            {settings.position === 'bottom' && (
              <div className="h-3 bg-[var(--ink-deep-canvas)]" aria-hidden="true" />
            )}
            {previewCaption ? (
              <canvas
                ref={previewCanvasRef}
                aria-label={t.settings.previewLabel}
                className={`block w-full h-auto transition-opacity ${
                  settings.enabled ? 'opacity-100' : 'opacity-45'
                }`}
                style={
                  settings.fontStyle === 'pixel'
                    ? { imageRendering: 'pixelated' }
                    : undefined
                }
              />
            ) : (
              <div className="border-t border-[var(--border-hairline)] bg-[var(--bg-linen)] px-3 py-2 text-xs text-[var(--ink-secondary)]">
                {t.settings.previewEmptyHint}
              </div>
            )}
            {settings.position === 'top' && (
              <div className="h-3 bg-[var(--ink-deep-canvas)]" aria-hidden="true" />
            )}
          </div>
        </div>

        {/* Fields Section */}
        <div
          className={`mt-5 space-y-3 border-t border-[var(--border-hairline)] pt-4 transition-opacity ${
            settings.enabled ? 'opacity-100' : 'opacity-55'
          }`}
        >
          <p className="text-[11px] font-medium uppercase tracking-[0.14em] text-[var(--ink-secondary)]">
            {t.settings.fieldsHeading}
          </p>

          {/* Software Name */}
          <div className="grid gap-2 sm:grid-cols-[160px_1fr] sm:items-center">
            <label className="flex cursor-pointer items-center gap-2 text-xs text-[var(--ink-primary)]">
              <input
                type="checkbox"
                checked={settings.showSoftwareName}
                onChange={(e) => updateSettings({ showSoftwareName: e.target.checked })}
                className="accent-[var(--accent-moss)]"
              />
              {t.settings.softwareNameLabel}
            </label>
            <input
              type="text"
              value={settings.softwareName}
              disabled={!settings.showSoftwareName}
              placeholder={t.settings.softwareNamePlaceholder}
              onChange={(e) => updateSettings({ softwareName: e.target.value })}
              className="min-h-[38px] w-full rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] px-2.5 text-xs text-[var(--ink-primary)] placeholder:text-[var(--ink-secondary)] disabled:opacity-45"
            />
          </div>

          {/* Decoded Mode */}
          <div className="flex items-center justify-between gap-2 py-0.5">
            <label className="flex cursor-pointer items-center gap-2 text-xs text-[var(--ink-primary)]">
              <input
                type="checkbox"
                checked={settings.showMode}
                onChange={(e) => updateSettings({ showMode: e.target.checked })}
                className="accent-[var(--accent-moss)]"
              />
              {t.settings.decodedModeLabel}
            </label>
            <span className="truncate font-mono text-[11px] text-[var(--ink-secondary)]">
              {effectiveMeta.modeName}
            </span>
          </div>

          {/* Capture Date & Time */}
          <div className="space-y-2 border-t border-[var(--border-hairline)] pt-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="flex cursor-pointer items-center gap-2 text-xs text-[var(--ink-primary)]">
                <input
                  type="checkbox"
                  checked={settings.showTimestamp}
                  onChange={(e) => updateSettings({ showTimestamp: e.target.checked })}
                  className="accent-[var(--accent-moss)]"
                />
                {t.settings.timestampLabel}
              </label>

              <div className="flex rounded-[2px] border border-[var(--border-hairline)] text-[11px]">
                {tzOptions.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    disabled={!settings.showTimestamp}
                    onClick={() => updateSettings({ timezone: opt.id })}
                    className={`min-h-[32px] px-2.5 disabled:opacity-45 ${
                      settings.timezone === opt.id
                        ? 'bg-[var(--ink-primary)] text-[var(--bg-paper)]'
                        : 'bg-[var(--bg-paper)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <select
              aria-label={t.settings.dateFormatAria}
              disabled={!settings.showTimestamp}
              value={settings.dateFormat}
              onChange={(e) =>
                updateSettings({ dateFormat: e.target.value as WatermarkDateFormat })
              }
              className="min-h-[38px] w-full rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] px-2.5 font-mono text-xs text-[var(--ink-primary)] disabled:opacity-45"
            >
              {DATE_FORMAT_OPTIONS.map((fmt) => (
                <option key={fmt} value={fmt}>
                  {formatWatermarkTimestamp(effectiveMeta.timestamp, settings.timezone, fmt)}
                </option>
              ))}
            </select>
          </div>

          {/* Author / Callsign */}
          <div className="grid gap-2 border-t border-[var(--border-hairline)] pt-2.5 sm:grid-cols-[160px_1fr] sm:items-center">
            <label className="flex cursor-pointer items-center gap-2 text-xs text-[var(--ink-primary)]">
              <input
                type="checkbox"
                checked={settings.showCallsign}
                onChange={(e) => updateSettings({ showCallsign: e.target.checked })}
                className="accent-[var(--accent-moss)]"
              />
              {t.settings.callsignLabel}
            </label>
            <input
              type="text"
              value={settings.callsign}
              disabled={!settings.showCallsign}
              placeholder={t.settings.callsignPlaceholder}
              onChange={(e) => updateSettings({ callsign: e.target.value })}
              className="min-h-[38px] w-full rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] px-2.5 text-xs text-[var(--ink-primary)] placeholder:text-[var(--ink-secondary)] disabled:opacity-45"
            />
          </div>

          {/* Custom Note */}
          <div className="grid gap-2 sm:grid-cols-[160px_1fr] sm:items-center">
            <label className="flex cursor-pointer items-center gap-2 text-xs text-[var(--ink-primary)]">
              <input
                type="checkbox"
                checked={settings.showCustomNote}
                onChange={(e) => updateSettings({ showCustomNote: e.target.checked })}
                className="accent-[var(--accent-moss)]"
              />
              {t.settings.customNoteLabel}
            </label>
            <input
              type="text"
              value={settings.customNote}
              disabled={!settings.showCustomNote}
              placeholder={t.settings.customNotePlaceholder}
              onChange={(e) => updateSettings({ customNote: e.target.value })}
              className="min-h-[38px] w-full rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] px-2.5 text-xs text-[var(--ink-primary)] placeholder:text-[var(--ink-secondary)] disabled:opacity-45"
            />
          </div>
        </div>

        {/* Style & Layout Section */}
        <div
          className={`mt-5 space-y-3.5 border-t border-[var(--border-hairline)] pt-4 transition-opacity ${
            settings.enabled ? 'opacity-100' : 'opacity-55'
          }`}
        >
          <p className="text-[11px] font-medium uppercase tracking-[0.14em] text-[var(--ink-secondary)]">
            {t.settings.styleHeading}
          </p>

          {/* Position (Top vs Bottom) */}
          <div className="grid gap-2 sm:grid-cols-[160px_1fr] sm:items-center">
            <span className="text-xs text-[var(--ink-primary)]">{t.settings.positionLabel}</span>
            <div className="grid grid-cols-2 rounded-[2px] border border-[var(--border-hairline)] text-xs">
              {positionOptions.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => updateSettings({ position: opt.id })}
                  className={`min-h-[38px] px-2.5 ${
                    settings.position === opt.id
                      ? 'bg-[var(--ink-primary)] text-[var(--bg-paper)]'
                      : 'bg-[var(--bg-paper)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {/* Font Style (Pixel Cubic 11 vs Smooth Mono) */}
          <div className="grid gap-2 sm:grid-cols-[160px_1fr] sm:items-center">
            <span className="text-xs text-[var(--ink-primary)]">{t.settings.fontStyleLabel}</span>
            <div className="grid grid-cols-2 rounded-[2px] border border-[var(--border-hairline)] text-xs">
              {fontStyleOptions.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => updateSettings({ fontStyle: opt.id })}
                  className={`min-h-[38px] px-2.5 ${
                    settings.fontStyle === opt.id
                      ? 'bg-[var(--ink-primary)] text-[var(--bg-paper)]'
                      : 'bg-[var(--bg-paper)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {/* Separator */}
          <div className="grid gap-2 sm:grid-cols-[160px_1fr] sm:items-center">
            <span className="text-xs text-[var(--ink-primary)]">{t.settings.separatorLabel}</span>
            <div className="flex flex-wrap items-center gap-1.5">
              <div className="flex rounded-[2px] border border-[var(--border-hairline)] font-mono text-xs">
                {WATERMARK_SEPARATOR_PRESETS.map((sep) => (
                  <button
                    key={sep}
                    type="button"
                    onClick={() => updateSettings({ separator: sep })}
                    className={`min-h-[36px] min-w-[36px] px-2 ${
                      settings.separator === sep
                        ? 'bg-[var(--ink-primary)] text-[var(--bg-paper)]'
                        : 'bg-[var(--bg-paper)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                    }`}
                  >
                    {sep.trim()}
                  </button>
                ))}
              </div>
              <input
                type="text"
                aria-label={t.settings.separatorLabel}
                value={settings.separator}
                placeholder={t.settings.separatorCustomPlaceholder}
                onChange={(e) => updateSettings({ separator: e.target.value })}
                className="min-h-[36px] w-24 rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] px-2 font-mono text-xs text-[var(--ink-primary)]"
              />
            </div>
          </div>

          {/* Font Size */}
          <div className="space-y-1.5">
            <div className="grid gap-2 sm:grid-cols-[160px_1fr] sm:items-center">
              <span className="text-xs text-[var(--ink-primary)]">{t.settings.fontSizeLabel}</span>
              <div className="grid grid-cols-5 rounded-[2px] border border-[var(--border-hairline)] text-xs">
                {fontSizeOptions.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => updateSettings({ fontSize: opt.id })}
                    className={`min-h-[38px] px-2 ${
                      settings.fontSize === opt.id
                        ? 'bg-[var(--ink-primary)] text-[var(--bg-paper)]'
                        : 'bg-[var(--bg-paper)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
            <p className="text-[11px] text-[var(--ink-secondary)] sm:pl-[168px]">
              {t.settings.fontSizeWrapNote}
            </p>
          </div>

          {/* Alignment */}
          <div className="grid gap-2 sm:grid-cols-[160px_1fr] sm:items-center">
            <span className="text-xs text-[var(--ink-primary)]">{t.settings.alignmentLabel}</span>
            <div className="grid grid-cols-3 rounded-[2px] border border-[var(--border-hairline)] text-xs">
              {alignOptions.map((opt) => {
                const Icon = opt.icon;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => updateSettings({ alignment: opt.id })}
                    className={`flex min-h-[38px] items-center justify-center gap-1.5 px-2 ${
                      settings.alignment === opt.id
                        ? 'bg-[var(--ink-primary)] text-[var(--bg-paper)]'
                        : 'bg-[var(--bg-paper)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                    }`}
                  >
                    <Icon size={13} strokeWidth={1.5} />
                    <span>{opt.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Color Scheme */}
          <div className="grid gap-2 sm:grid-cols-[160px_1fr] sm:items-center">
            <span className="text-xs text-[var(--ink-primary)]">{t.settings.themeLabel}</span>
            <div className="grid grid-cols-2 rounded-[2px] border border-[var(--border-hairline)] text-xs">
              {themeOptions.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => updateSettings({ theme: opt.id })}
                  className={`flex min-h-[38px] items-center justify-center gap-2 px-2.5 ${
                    settings.theme === opt.id
                      ? 'bg-[var(--ink-primary)] text-[var(--bg-paper)]'
                      : 'bg-[var(--bg-paper)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                  }`}
                >
                  <span
                    aria-hidden="true"
                    className={`inline-block h-3 w-3 rounded-[1px] border ${
                      opt.id === 'dark'
                        ? 'border-[#444] bg-[#121212]'
                        : 'border-[#bbb] bg-[#FAF9F6]'
                    }`}
                  />
                  <span>{opt.label}</span>
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Footer Actions */}
        <div className="mt-6 flex items-center justify-between gap-3 border-t border-[var(--border-hairline)] pt-4">
          <button
            type="button"
            onClick={resetSettings}
            className="touch-target flex items-center gap-1.5 rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] px-3 text-xs text-[var(--ink-secondary)] hover:bg-[var(--bg-linen)] hover:text-[var(--ink-primary)]"
          >
            <RotateCcw size={13} strokeWidth={1.5} />
            {t.settings.resetDefaults}
          </button>
          <button
            type="button"
            onClick={closeSettingsModal}
            className="touch-target rounded-[2px] border border-[var(--accent-moss)] bg-[var(--accent-moss)] px-5 text-xs tracking-wider text-[var(--accent-on-solid)] hover:opacity-90"
          >
            {t.settings.doneBtn}
          </button>
        </div>
      </div>
    </div>
  );
}
