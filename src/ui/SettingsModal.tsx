import { useEffect, useMemo, useState } from 'react';
import { RotateCcw, X } from 'lucide-react';
import { useMobileWorkspace } from '../hooks/useMobileWorkspace';
import { useI18n } from '../i18n';
import { useTheme } from '../theme';
import { useBodyScrollLock } from './useBodyScrollLock';
import { WatermarkOptions } from './WatermarkOptions';
import { Win95CloseIcon } from './win95/Win95Icons';
import { Win95ScrollArea } from './win95/Win95ScrollArea';
import { useDraggableDialog } from './win95/useDraggableDialog';
import {
  PROTOCOL_UPSCALE_KEYS,
  EXPORT_UPSCALE_FACTORS,
  buildExportFilename,
  resolveSafeUpscaleFactor,
  useWatermarkSettings,
} from '../settings';
import type {
  ExportFilenameOrder,
  ExportUpscaleFactor,
  LivePreviewMode,
  PostDecodeAutoSwitch,
} from '../settings';

export function SettingsModal() {
  const { t } = useI18n();
  const { isWin95 } = useTheme();
  const isMobile = useMobileWorkspace();
  const {
    settings,
    updateSettings,
    resetSettings,
    settingsView,
    previewMeta,
    closeSettingsModal,
  } = useWatermarkSettings();
  useBodyScrollLock(settingsView !== null);
  const { dialogRef, dragStyle, onTitlePointerDown } = useDraggableDialog(
    isWin95 && !isMobile,
    settingsView,
  );

  // Stable reference timestamp when opened without an active decoded frame
  const [fallbackTimestamp] = useState(() => Date.now());

  useEffect(() => {
    if (!settingsView) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        closeSettingsModal();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [settingsView, closeSettingsModal]);

  const effectiveMeta = useMemo(() => {
    const baseW = previewMeta?.previewWidth ?? 320;
    const baseH = previewMeta?.previewHeight ?? Math.round((baseW * 3) / 4);
    const protocol = previewMeta?.protocol ?? 'sstv';
    const upscaleCfg = settings[PROTOCOL_UPSCALE_KEYS[protocol]];
    const safe = upscaleCfg.enabled
      ? resolveSafeUpscaleFactor(baseW, baseH, upscaleCfg.factor)
      : { width: baseW };
    return {
      modeName: previewMeta?.modeName ?? 'Robot 36 Color',
      timestamp: previewMeta?.timestamp ?? fallbackTimestamp,
      barWidth: safe.width,
    };
  }, [previewMeta, fallbackTimestamp, settings]);

  if (!settingsView) return null;
  const watermarkOnly = settingsView === 'watermark';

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
      aria-label={watermarkOnly ? t.modal.watermarkSettingsBtn : t.settings.dialogAria}
      onClick={(e) => {
        if (e.target === e.currentTarget) closeSettingsModal();
      }}
      className={`fixed inset-0 z-[60] flex items-center justify-center overflow-hidden overscroll-contain bg-[var(--backdrop-scrim)] p-4 ${
        isWin95 ? '' : 'fade-in-subtle'
      }`}
    >
      <div
        ref={dialogRef}
        style={isWin95 ? dragStyle : undefined}
        data-w95-modal="true"
        className={`flex max-h-[92dvh] w-full max-w-[600px] flex-col overflow-hidden border border-[var(--border-hairline)] bg-[var(--bg-paper)] ${
          isWin95 ? '' : 'p-5 sm:p-6'
        }`}
      >
        {/* Header */}
        <div
          data-w95-modal-head="true"
          onPointerDown={onTitlePointerDown}
          className={`flex shrink-0 items-start justify-between gap-4 border-b border-[var(--border-hairline)] ${
            isWin95 ? '' : 'pb-4'
          }`}
        >
          <div>
            <p className="text-[11px] uppercase tracking-[0.16em] text-[var(--ink-secondary)]">
              {t.settings.eyebrow}
            </p>
            <h3 className="font-editorial text-lg text-[var(--ink-primary)]">
              {watermarkOnly ? t.modal.watermarkSettingsBtn : t.settings.title}
            </h3>
          </div>
          {isWin95 ? (
            <button
              type="button"
              aria-label={t.settings.closeAria}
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
              onClick={closeSettingsModal}
              className="w95-caption-btn w95-caption-close"
            >
              <Win95CloseIcon />
            </button>
          ) : (
            <button
              type="button"
              aria-label={t.settings.closeAria}
              onClick={closeSettingsModal}
              className="touch-target flex items-center justify-center text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
            >
              <X size={18} strokeWidth={1.5} />
            </button>
          )}
        </div>

        <Win95ScrollArea
          resetKey={settingsView}
          className={isWin95 ? 'px-4 pb-3' : ''}
        >

        {!watermarkOnly && (
          <>
            {/* 1. Export Filename Ordering (applies to both decoded images and encoded WAV exports) */}
            <div
              data-w95-panel="true"
              className="mt-4 space-y-2 border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-3.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-medium tracking-wider text-[var(--ink-primary)]">
                  {t.settings.filenameOrderLabel}
                </span>
                <span className="font-mono text-[11px] text-[var(--ink-secondary)]">
                  {sampleFilename}
                </span>
              </div>
              <div
                data-w95-seg="true"
                className="grid grid-cols-2 rounded-[2px] border border-[var(--border-hairline)] text-xs"
              >
                {filenameOrderOptions.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    aria-pressed={settings.filenameOrder === opt.id}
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
            <div
              data-w95-panel="true"
              className="mt-3.5 space-y-2 border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-3.5"
            >
              <div>
                <span className="block text-xs font-medium tracking-wider text-[var(--ink-primary)]">
                  {t.settings.livePreviewModeLabel}
                </span>
                <span className="mt-0.5 block text-[11px] text-[var(--ink-secondary)]">
                  {t.settings.livePreviewModeHint}
                </span>
              </div>
              <div
                data-w95-seg="true"
                className="grid grid-cols-2 rounded-[2px] border border-[var(--border-hairline)] text-xs"
              >
                {livePreviewModeOptions.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    aria-pressed={settings.livePreviewMode === opt.id}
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

            {/* 2.2. Cross-fade of the live AVOXA picture */}
            <div
              data-w95-panel="true"
              className="mt-3.5 border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-3.5"
            >
              <label className="flex cursor-pointer items-start gap-3">
                <input
                  type="checkbox"
                  checked={settings.avoxaSmoothTransition}
                  onChange={(e) => updateSettings({ avoxaSmoothTransition: e.target.checked })}
                  className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--accent-moss)]"
                />
                <span className="min-w-0">
                  <span className="block text-xs font-medium tracking-wider text-[var(--ink-primary)]">
                    {t.settings.avoxaSmoothLabel}
                  </span>
                  <span className="mt-0.5 block text-[11px] leading-relaxed text-[var(--ink-secondary)]">
                    {t.settings.avoxaSmoothHint}
                  </span>
                </span>
              </label>
            </div>

            {/* 2.5. Post-Decode Navigation (Auto-switch to Adjust Tab) */}
            <div
              data-w95-panel="true"
              className="mt-3.5 space-y-2 border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-3.5"
            >
              <div>
                <span className="block text-xs font-medium tracking-wider text-[var(--ink-primary)]">
                  {t.settings.postDecodeSwitchLabel}
                </span>
                <span className="mt-0.5 block text-[11px] text-[var(--ink-secondary)]">
                  {t.settings.postDecodeSwitchHint}
                </span>
              </div>
              <div
                data-w95-seg="true"
                className="grid grid-cols-3 rounded-[2px] border border-[var(--border-hairline)] text-xs"
              >
                {postDecodeSwitchOptions.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    aria-pressed={settings.postDecodeAutoSwitch === opt.id}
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
            <div
              data-w95-panel="true"
              className="mt-3.5 space-y-2.5 border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-3.5"
            >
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
                    data-w95-seg="true"
                    className={`grid grid-cols-3 rounded-[2px] border border-[var(--border-hairline)] font-mono text-xs transition-opacity ${
                      cfg.enabled ? 'opacity-100' : 'opacity-40'
                    }`}
                  >
                    {EXPORT_UPSCALE_FACTORS.map((factor: ExportUpscaleFactor) => (
                      <button
                        key={factor}
                        type="button"
                        aria-pressed={cfg.enabled && cfg.factor === factor}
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
          </>
        )}

        {/* 4. Watermark (Always Last Section) */}
        <WatermarkOptions meta={effectiveMeta} />
        </Win95ScrollArea>

        {/* Footer Actions */}
        <div
          className={`flex shrink-0 items-center justify-between gap-3 border-t border-[var(--border-hairline)] ${
            isWin95 ? 'px-4 py-3' : 'mt-6 pt-4'
          }`}
        >
          <button
            type="button"
            onClick={() => resetSettings(settingsView)}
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
