import { useEffect, useMemo, useRef, useState } from 'react';
import { AlignCenter, AlignLeft, AlignRight } from 'lucide-react';
import { useI18n } from '../i18n';
import {
  PIXEL_FONTS,
  WATERMARK_DATE_FORMATS,
  WATERMARK_PIXEL_FONTS,
  WATERMARK_PIXEL_SCALES,
  WATERMARK_SEPARATOR_PRESETS,
  buildWatermarkText,
  formatWatermarkTimestamp,
  renderWatermarkFooterPreviewToCanvas,
  useWatermarkSettings,
} from '../settings';
import type {
  WatermarkAlignment,
  WatermarkDateFormat,
  WatermarkFontSize,
  WatermarkFontStyle,
  WatermarkLayoutMetrics,
  WatermarkMetadata,
  WatermarkPosition,
  WatermarkTheme,
  WatermarkTimezone,
} from '../settings';

const PIXEL_FONT_CREDITS = [
  {
    name: 'Cubic 11',
    author: 'ACh, Cubic 11 Project Authors',
    source: 'https://github.com/ACh-K/Cubic-11',
    license: 'SIL OFL 1.1',
    licenseFile: new URL('../assets/fonts/LICENSE-Cubic-11.txt', import.meta.url).href,
  },
  {
    name: 'Galmuri9',
    author: 'Lee Minseo (quiple)',
    source: 'https://github.com/quiple/galmuri',
    license: 'SIL OFL 1.1',
    licenseFile: new URL('../assets/fonts/LICENSE-Galmuri9.txt', import.meta.url).href,
  },
  {
    name: 'WebPlus IBM VGA 8x16',
    author: 'VileR',
    source: 'https://int10h.org/oldschool-pc-fonts/',
    license: 'CC BY-SA 4.0',
    licenseFile: new URL('../assets/fonts/LICENSE-WebPlus-IBM-VGA-8x16.txt', import.meta.url).href,
  },
  {
    name: 'Pixelated MS Sans Serif (98.css)',
    author: 'Jordan Scales (jdan)',
    source: 'https://github.com/jdan/98.css',
    license: 'MIT',
    licenseFile: new URL('../assets/fonts/LICENSE-98css-MS-Sans-Serif.txt', import.meta.url).href,
  },
] as const;

/** Text size buttons of the chosen font, also shown on the Adjust page. */
export function WatermarkFontSizePicker() {
  const { t } = useI18n();
  const { settings, updateSettings } = useWatermarkSettings();
  const smoothSizes: ReadonlyArray<{ readonly id: WatermarkFontSize; readonly label: string }> = [
    { id: 'xs', label: t.settings.fontSizeXs },
    { id: 'sm', label: t.settings.fontSizeSm },
    { id: 'md', label: t.settings.fontSizeMd },
    { id: 'lg', label: t.settings.fontSizeLg },
    { id: 'xl', label: t.settings.fontSizeXl },
  ];
  const options =
    settings.fontStyle === 'pixel'
      ? WATERMARK_PIXEL_SCALES.map((scale) => ({
          label: `${scale}×`,
          chosen: settings.pixelScale === scale,
          choose: () => updateSettings({ pixelScale: scale }),
        }))
      : smoothSizes.map(({ id, label }) => ({
          label,
          chosen: settings.fontSize === id,
          choose: () => updateSettings({ fontSize: id }),
        }));

  return (
    <div
      data-w95-seg="true"
      className="grid grid-cols-5 rounded-[2px] border border-[var(--border-hairline)] text-xs"
    >
      {options.map((opt) => (
        <button
          key={opt.label}
          type="button"
          aria-pressed={opt.chosen}
          onClick={opt.choose}
          className={`min-h-[38px] px-2 ${
            opt.chosen
              ? 'bg-[var(--ink-primary)] text-[var(--bg-paper)]'
              : 'bg-[var(--bg-paper)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
          }`}
        >
          {opt.label}
        </button>
      ))}
    </div>
  );
}

/** Device pixels per CSS pixel; changes with the browser zoom and between monitors. */
function useDevicePixelRatio(): number {
  const [ratio, setRatio] = useState(window.devicePixelRatio);
  useEffect(() => {
    const query = window.matchMedia(`(resolution: ${ratio}dppx)`);
    const update = () => setRatio(window.devicePixelRatio);
    query.addEventListener('change', update);
    window.addEventListener('resize', update);
    return () => {
      query.removeEventListener('change', update);
      window.removeEventListener('resize', update);
    };
  }, [ratio]);
  return ratio;
}

interface WatermarkOptionsProps {
  /** Picture that the preview strip is made for. */
  readonly meta: WatermarkMetadata & {
    /** Width of the exported picture. */
    readonly barWidth: number;
  };
}

/** All watermark options with a live preview strip. */
export function WatermarkOptions({ meta }: WatermarkOptionsProps) {
  const { t } = useI18n();
  const { settings, watermarkFontReady, updateSettings } = useWatermarkSettings();
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const previewBoxRef = useRef<HTMLDivElement | null>(null);
  const [previewBoxWidth, setPreviewBoxWidth] = useState(0);
  const pixelRatio = useDevicePixelRatio();
  const [previewMetrics, setPreviewMetrics] = useState<WatermarkLayoutMetrics | null>(null);

  // Render preview text even when master toggle is currently off so user sees what turning it on produces
  const previewCaption = useMemo(
    () => buildWatermarkText({ ...settings, enabled: true }, meta),
    [settings, meta],
  );

  useEffect(() => {
    const canvas = previewCanvasRef.current;
    if (!canvas || !previewCaption) {
      setPreviewMetrics(null);
      return;
    }
    const metrics = renderWatermarkFooterPreviewToCanvas(
      canvas,
      meta.barWidth,
      settings,
      meta,
    );
    setPreviewMetrics(metrics);
  }, [previewCaption, settings, meta, watermarkFontReady]);

  useEffect(() => {
    const box = previewBoxRef.current;
    if (!box) return;
    const measure = () => setPreviewBoxWidth(box.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    return () => observer.disconnect();
  }, []);

  // Every picture pixel covers the same whole number of screen pixels. Only pictures wider than the box are
  // shown smaller than they are; they are smoothed, as dropping whole pixels would garble the letters.
  const previewZoom = Math.floor((previewBoxWidth * pixelRatio) / meta.barWidth);
  const previewStyle =
    previewZoom >= 1
      ? { width: `${(previewZoom * meta.barWidth) / pixelRatio}px`, imageRendering: 'pixelated' as const }
      : { width: '100%' };

  const fontStyleOptions: ReadonlyArray<{ readonly id: WatermarkFontStyle; readonly label: string }> =
    [
      { id: 'pixel', label: t.settings.fontStylePixel },
      { id: 'smooth', label: t.settings.fontStyleSmooth },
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

  return (
    <>
      {/* Master Toggle */}
      <div
        data-w95-panel="true"
        className="mt-4 border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-3.5"
      >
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
              {meta.barWidth}px ·{' '}
              {settings.fontStyle === 'pixel'
                ? `${previewMetrics.fontPx}px (${previewMetrics.pixelScale}×)`
                : `${previewMetrics.fontPx}px`}
            </span>
          )}
        </div>
        <div
          ref={previewBoxRef}
          className="overflow-hidden border border-[var(--border-hairline)] bg-[var(--ink-deep-canvas)]"
        >
          {settings.position === 'bottom' && (
            <div className="h-3 bg-[var(--ink-deep-canvas)]" aria-hidden="true" />
          )}
          {previewCaption ? (
            <canvas
              ref={previewCanvasRef}
              aria-label={t.settings.previewLabel}
              style={previewStyle}
              className={`mx-auto block h-auto transition-opacity ${
                settings.enabled ? 'opacity-100' : 'opacity-45'
              }`}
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
            {meta.modeName}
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

            <div
              data-w95-seg="true"
              className="flex rounded-[2px] border border-[var(--border-hairline)] text-[11px]"
            >
              {tzOptions.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={settings.timezone === opt.id}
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
            {WATERMARK_DATE_FORMATS.map((fmt) => (
              <option key={fmt} value={fmt}>
                {formatWatermarkTimestamp(meta.timestamp, settings.timezone, fmt)}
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
          <div
            data-w95-seg="true"
            className="grid grid-cols-2 rounded-[2px] border border-[var(--border-hairline)] text-xs"
          >
            {positionOptions.map((opt) => (
              <button
                key={opt.id}
                type="button"
                aria-pressed={settings.position === opt.id}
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

        {/* Font Style */}
        <div className="grid gap-2 sm:grid-cols-[160px_1fr] sm:items-center">
          <span className="text-xs text-[var(--ink-primary)]">{t.settings.fontStyleLabel}</span>
          <div
            data-w95-seg="true"
            className="grid grid-cols-2 rounded-[2px] border border-[var(--border-hairline)] text-xs"
          >
            {fontStyleOptions.map((opt) => (
              <button
                key={opt.id}
                type="button"
                aria-pressed={settings.fontStyle === opt.id}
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

        {/* Pixel Font */}
        {settings.fontStyle === 'pixel' && (
          <div className="grid gap-2 sm:grid-cols-[160px_1fr] sm:items-center">
            <span className="text-xs text-[var(--ink-primary)]">{t.settings.pixelFontLabel}</span>
            <div
              data-w95-seg="true"
              className="grid grid-cols-3 rounded-[2px] border border-[var(--border-hairline)] text-xs"
            >
              {WATERMARK_PIXEL_FONTS.map((font) => (
                <button
                  key={font}
                  type="button"
                  aria-pressed={settings.pixelFont === font}
                  onClick={() => updateSettings({ pixelFont: font })}
                  className={`min-h-[38px] px-2.5 ${
                    settings.pixelFont === font
                      ? 'bg-[var(--ink-primary)] text-[var(--bg-paper)]'
                      : 'bg-[var(--bg-paper)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                  }`}
                >
                  {PIXEL_FONTS[font].label}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Separator */}
        <div className="grid gap-2 sm:grid-cols-[160px_1fr] sm:items-center">
          <span className="text-xs text-[var(--ink-primary)]">{t.settings.separatorLabel}</span>
          <div className="flex flex-wrap items-center gap-1.5">
            <div
              data-w95-seg="true"
              className="flex rounded-[2px] border border-[var(--border-hairline)] font-mono text-xs"
            >
              {WATERMARK_SEPARATOR_PRESETS.map((sep) => (
                <button
                  key={sep}
                  type="button"
                  aria-pressed={settings.separator === sep}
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
            <WatermarkFontSizePicker />
          </div>
          <p className="text-[11px] text-[var(--ink-secondary)] sm:pl-[168px]">
            {t.settings.fontSizeWrapNote}
          </p>
        </div>

        {/* Alignment */}
        <div className="grid gap-2 sm:grid-cols-[160px_1fr] sm:items-center">
          <span className="text-xs text-[var(--ink-primary)]">{t.settings.alignmentLabel}</span>
          <div
            data-w95-seg="true"
            className="grid grid-cols-3 rounded-[2px] border border-[var(--border-hairline)] text-xs"
          >
            {alignOptions.map((opt) => {
              const Icon = opt.icon;
              return (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={settings.alignment === opt.id}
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
          <div
            data-w95-seg="true"
            className="grid grid-cols-2 rounded-[2px] border border-[var(--border-hairline)] text-xs"
          >
            {themeOptions.map((opt) => (
              <button
                key={opt.id}
                type="button"
                aria-pressed={settings.theme === opt.id}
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

      {/* Credits and licenses of the bundled fonts */}
      <details className="mt-5 border-t border-[var(--border-hairline)] pt-3 text-[11px] text-[var(--ink-secondary)]">
        <summary className="cursor-pointer py-1 hover:text-[var(--ink-primary)]">
          {t.settings.fontLicenses}
        </summary>
        <ul className="mt-1.5 space-y-1.5 leading-relaxed">
          {PIXEL_FONT_CREDITS.map((font) => (
            <li key={font.name}>
              <a href={font.source} target="_blank" rel="noreferrer" className="underline hover:text-[var(--ink-primary)]">
                {font.name}
              </a>{' '}
              © {font.author} ·{' '}
              <a href={font.licenseFile} target="_blank" rel="noreferrer" className="underline hover:text-[var(--ink-primary)]">
                {font.license}
              </a>
            </li>
          ))}
        </ul>
      </details>
    </>
  );
}
