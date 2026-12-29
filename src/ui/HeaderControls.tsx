import { useEffect, useRef } from 'react';
import { AlertTriangle, Check, Globe, Monitor, Moon, Sun, Volume2, X } from 'lucide-react';
import type { AudioLifecycleState } from '../audio';
import { LOCALE_OPTIONS, useI18n } from '../i18n';
import type { Messages } from '../i18n';
import { useTheme } from '../theme';
import type { ThemePreference } from '../theme';
import { Win95AvocadoIcon, Win95MenuCheckIcon, Win95MenuRadioIcon } from './win95/Win95Icons';

export interface HeaderStatusInfo {
  readonly label: string;
  readonly tone: 'tx' | 'receiving' | 'rx' | 'idle';
  readonly dotClass: string;
}

export function getHeaderStatusInfo(
  audioState: AudioLifecycleState,
  receiving: boolean,
  t: Messages,
): HeaderStatusInfo {
  const receivingNow = receiving && (audioState.micActive || audioState.realtimeFileActive);
  if (audioState.txPlaying) {
    return {
      label: t.header.statusTx,
      tone: 'tx',
      dotClass: 'bg-[var(--accent-terracotta)]',
    };
  }
  if (receivingNow) {
    return {
      label: t.header.statusReceiving,
      tone: 'receiving',
      dotClass: 'bg-[var(--accent-moss)] animate-pulse motion-reduce:animate-none',
    };
  }
  if (audioState.micActive) {
    return {
      label: t.header.statusRx,
      tone: 'rx',
      dotClass: 'bg-[var(--accent-moss)]',
    };
  }
  return {
    label: t.header.statusIdle,
    tone: 'idle',
    dotClass: 'bg-[var(--border-hairline)]',
  };
}

export function AudioAlertBanners({
  audioState,
  onResumeAudio,
}: {
  readonly audioState: AudioLifecycleState;
  readonly onResumeAudio: () => void;
}) {
  const { t } = useI18n();
  return (
    <>
      {!audioState.secureContext && (
        <div
          role="alert"
          className="border-b border-[var(--border-hairline)] bg-[var(--bg-linen)] px-4 py-2 text-xs text-[var(--accent-terracotta-text)]"
        >
          <div className="mx-auto flex max-w-[1080px] items-center gap-2">
            <AlertTriangle size={14} strokeWidth={1.5} className="shrink-0" />
            <span>{t.header.insecureWarning}</span>
          </div>
        </div>
      )}

      {audioState.needsUserResume && (
        <div
          role="alert"
          className="border-b border-[var(--accent-terracotta)] bg-[var(--bg-linen)] px-4 py-2 fade-in-subtle"
        >
          <div className="mx-auto flex max-w-[1080px] items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-xs text-[var(--ink-primary)]">
              <Volume2
                size={15}
                strokeWidth={1.5}
                className="shrink-0 text-[var(--accent-terracotta-text)]"
              />
              <span>{t.header.audioInterrupted}</span>
            </div>
            <button
              type="button"
              onClick={onResumeAudio}
              className="touch-target shrink-0 rounded-[2px] border border-[var(--accent-terracotta)] bg-[var(--accent-terracotta)] px-4 text-xs tracking-wider text-[var(--accent-on-solid)] transition-opacity duration-300 hover:opacity-90"
            >
              {t.header.resumeAudio}
            </button>
          </div>
        </div>
      )}
    </>
  );
}

interface MenuControlProps {
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly onClose: () => void;
  readonly compact?: boolean;
  readonly shortOnNarrow?: boolean;
}

const SHORT_LOCALE_LABEL: Readonly<Record<string, string>> = {
  en: 'EN',
  'zh-TW': '繁',
  'zh-CN': '简',
  ja: '日',
  de: 'DE',
  es: 'ES',
  ko: '한',
  fr: 'FR',
  ru: 'RU',
};

function useMenuDismiss(
  open: boolean,
  ref: React.RefObject<HTMLDivElement | null>,
  onClose: () => void,
) {
  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [open, ref, onClose]);
}

export function ThemeMenuButton({ open, onToggle, onClose, compact = false }: MenuControlProps) {
  const { t } = useI18n();
  const {
    preference,
    resolvedTheme,
    win95Tone,
    showWin95Hint,
    dismissWin95Hint,
    requestPreference,
    toggleWin95Tone,
  } = useTheme();
  const ref = useRef<HTMLDivElement | null>(null);
  useMenuDismiss(open, ref, onClose);
  const showHintPill = !compact && !open && showWin95Hint && resolvedTheme !== 'win95';

  const themeOptions: ReadonlyArray<{
    readonly id: ThemePreference;
    readonly label: string;
    readonly icon: 'system' | 'light' | 'dark' | 'win95';
  }> = [
    { id: 'system', label: t.header.themeSystem, icon: 'system' },
    { id: 'light', label: t.header.themeLight, icon: 'light' },
    { id: 'dark', label: t.header.themeDark, icon: 'dark' },
    { id: 'win95', label: t.header.themeWin95, icon: 'win95' },
  ];

  const renderIcon = (kind: 'system' | 'light' | 'dark' | 'win95') => {
    if (kind === 'win95') return <Win95AvocadoIcon size={14} />;
    if (kind === 'system') return <Monitor size={13} strokeWidth={1.5} className="shrink-0" />;
    if (kind === 'dark') return <Moon size={13} strokeWidth={1.5} className="shrink-0" />;
    return <Sun size={13} strokeWidth={1.5} className="shrink-0" />;
  };

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        aria-label={t.header.themeSwitcherAria}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => {
          if (showWin95Hint) dismissWin95Hint();
          onToggle();
        }}
        data-w95-top-btn={compact ? 'true' : undefined}
        className={
          compact
            ? 'w95-top-btn inline-flex items-center justify-center gap-1'
            : 'flex min-h-[38px] min-w-[38px] items-center justify-center rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] px-2 text-[var(--ink-primary)] transition-opacity duration-300 hover:bg-[var(--bg-linen)]'
        }
      >
        {resolvedTheme === 'win95' ? (
          <Win95AvocadoIcon size={14} />
        ) : resolvedTheme === 'dark' ? (
          <Moon size={14} strokeWidth={1.5} className="shrink-0" />
        ) : (
          <Sun size={14} strokeWidth={1.5} className="shrink-0" />
        )}
      </button>

      {showHintPill && (
        <div
          role="note"
          className="absolute right-0 top-full z-40 mt-2 flex items-center rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] fade-in-subtle"
        >
          <span
            aria-hidden="true"
            className="pointer-events-none absolute -top-[5px] right-3.5 h-2 w-2 rotate-45 border-l border-t border-[var(--border-hairline)] bg-[var(--bg-paper)]"
          />
          <button
            type="button"
            onClick={() => {
              dismissWin95Hint();
              requestPreference('win95');
            }}
            className="flex items-center gap-2 whitespace-nowrap py-1.5 pl-2.5 pr-2 text-[11px] tracking-wider text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-linen)]"
          >
            <Win95AvocadoIcon size={14} />
            <span>{t.header.themeWin95Hint}</span>
          </button>
          <span aria-hidden="true" className="h-3.5 w-px bg-[var(--border-hairline)]" />
          <button
            type="button"
            aria-label={t.modal.closeAria}
            onClick={dismissWin95Hint}
            className="flex items-center justify-center p-1.5 text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-linen)] hover:text-[var(--ink-primary)]"
          >
            <X size={12} strokeWidth={1.5} />
          </button>
        </div>
      )}

      {open && (
        <ul
          role="listbox"
          aria-label={t.header.themeSwitcherAria}
          data-w95-menu="true"
          className={`absolute right-0 top-full z-50 mt-1 min-w-[176px] rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] py-1 ${
            resolvedTheme === 'win95' ? '' : 'fade-in-subtle'
          }`}
        >
          {themeOptions.map((opt) => {
            const selected = opt.id === preference;
            return (
              <li key={opt.id} role="option" aria-selected={selected}>
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    requestPreference(opt.id);
                  }}
                  className={
                    resolvedTheme === 'win95'
                      ? 'w95-ctx-item'
                      : `flex min-h-[40px] w-full items-center justify-between gap-3 px-3 text-left text-xs transition-colors ${
                          selected
                            ? 'bg-[var(--bg-linen)] font-medium text-[var(--ink-primary)]'
                            : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-linen)] hover:text-[var(--ink-primary)]'
                        }`
                  }
                >
                  {resolvedTheme === 'win95' ? (
                    <>
                      <span className="w95-ctx-gutter" aria-hidden="true">
                        {selected && <Win95MenuCheckIcon />}
                      </span>
                      <span className="w95-ctx-icon" aria-hidden="true">
                        {renderIcon(opt.icon)}
                      </span>
                      <span className="w95-ctx-label">{opt.label}</span>
                    </>
                  ) : (
                    <>
                      <span className="flex items-center gap-2 whitespace-nowrap">
                        {renderIcon(opt.icon)}
                        {opt.label}
                      </span>
                      {selected && (
                        <Check
                          size={13}
                          strokeWidth={1.6}
                          className="shrink-0 text-[var(--accent-moss-text)]"
                        />
                      )}
                    </>
                  )}
                </button>
              </li>
            );
          })}
          {resolvedTheme === 'win95' && (
            <>
              <li
                aria-hidden="true"
                data-w95-menu-sep="true"
                className="my-1 border-t border-[var(--border-hairline)]"
              />
              {(
                [
                  { tone: 'classic' as const, label: t.win95.toneClassic, icon: 'light' as const },
                  { tone: 'dark' as const, label: t.win95.toneDark, icon: 'dark' as const },
                ] as const
              ).map((item) => {
                const selected = win95Tone === item.tone;
                return (
                  <li key={item.tone} role="option" aria-selected={selected}>
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        if (!selected) toggleWin95Tone();
                      }}
                      className="w95-ctx-item"
                    >
                      <span className="w95-ctx-gutter" aria-hidden="true">
                        {selected && <Win95MenuRadioIcon />}
                      </span>
                      <span className="w95-ctx-icon" aria-hidden="true">
                        {renderIcon(item.icon)}
                      </span>
                      <span className="w95-ctx-label">{item.label}</span>
                    </button>
                  </li>
                );
              })}
            </>
          )}
        </ul>
      )}
    </div>
  );
}

export function LanguageMenuButton({
  open,
  onToggle,
  onClose,
  compact = false,
  shortOnNarrow = false,
}: MenuControlProps) {
  const { locale, setLocale, currentLocaleOption, t } = useI18n();
  const { isWin95 } = useTheme();
  const ref = useRef<HTMLDivElement | null>(null);
  useMenuDismiss(open, ref, onClose);
  const shortLabel = SHORT_LOCALE_LABEL[locale] ?? locale.toUpperCase();

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        aria-label={t.header.languageSwitcherAria}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={onToggle}
        data-w95-top-btn={compact ? 'true' : undefined}
        className={
          compact
            ? 'w95-top-btn inline-flex items-center gap-1 whitespace-nowrap'
            : 'flex min-h-[38px] items-center gap-1 rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] px-2 text-[11px] tracking-wider text-[var(--ink-primary)] transition-opacity duration-300 hover:bg-[var(--bg-linen)] sm:px-2.5 sm:text-xs'
        }
      >
        {!compact && <Globe size={14} strokeWidth={1.5} className="shrink-0" />}
        {compact && shortOnNarrow ? (
          <>
            <span className="w95m-lang-full whitespace-nowrap">{currentLocaleOption.nativeName}</span>
            <span className="w95m-lang-short whitespace-nowrap">{shortLabel}</span>
          </>
        ) : (
          <span className="whitespace-nowrap">
            {compact ? currentLocaleOption.nativeName : `/ ${currentLocaleOption.nativeName}`}
          </span>
        )}
      </button>

      {open && (
        <ul
          role="listbox"
          aria-label={t.header.languageSwitcherAria}
          data-w95-menu="true"
          className={`absolute right-0 top-full z-50 mt-1 min-w-[164px] rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] py-1 ${
            isWin95 ? '' : 'fade-in-subtle'
          }`}
        >
          {LOCALE_OPTIONS.map((opt) => {
            const selected = opt.code === locale;
            return (
              <li key={opt.code} role="option" aria-selected={selected}>
                <button
                  type="button"
                  onClick={() => {
                    setLocale(opt.code);
                    onClose();
                  }}
                  className={
                    isWin95
                      ? 'w95-ctx-item'
                      : `flex min-h-[40px] w-full items-center justify-between gap-3 px-3 text-left text-xs transition-colors ${
                          selected
                            ? 'bg-[var(--bg-linen)] font-medium text-[var(--ink-primary)]'
                            : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-linen)] hover:text-[var(--ink-primary)]'
                        }`
                  }
                >
                  {isWin95 ? (
                    <>
                      <span className="w95-ctx-gutter" aria-hidden="true">
                        {selected && <Win95MenuCheckIcon />}
                      </span>
                      <span className="w95-ctx-label">{opt.nativeName}</span>
                    </>
                  ) : (
                    <>
                      <span>{opt.nativeName}</span>
                      {selected && (
                        <Check
                          size={13}
                          strokeWidth={1.6}
                          className="shrink-0 text-[var(--accent-moss-text)]"
                        />
                      )}
                    </>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
