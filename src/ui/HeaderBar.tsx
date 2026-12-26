import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Globe,
  Monitor,
  Moon,
  Settings,
  Sun,
  Volume2,
} from 'lucide-react';
import type { AudioLifecycleState, WorkspaceMode } from '../audio';
import { LOCALE_OPTIONS, useI18n } from '../i18n';
import { useWatermarkSettings } from '../settings';
import { useTheme } from '../theme';
import type { ThemePreference } from '../theme';

interface HeaderBarProps {
  readonly workspaceMode: WorkspaceMode;
  readonly onChangeMode: (mode: WorkspaceMode) => void;
  readonly hasUnreadAdjust?: boolean;
  readonly audioState: AudioLifecycleState;
  /** The decoder has locked on to a transmission. */
  readonly receiving: boolean;
  readonly onResumeAudio: () => void;
}

export function HeaderBar({
  workspaceMode,
  onChangeMode,
  hasUnreadAdjust = false,
  audioState,
  receiving,
  onResumeAudio,
}: HeaderBarProps) {
  const { locale, setLocale, currentLocaleOption, t } = useI18n();
  const { preference, resolvedTheme, setPreference } = useTheme();
  const { openSettingsModal } = useWatermarkSettings();
  const [langMenuOpen, setLangMenuOpen] = useState(false);
  const [themeMenuOpen, setThemeMenuOpen] = useState(false);
  const langMenuRef = useRef<HTMLDivElement | null>(null);
  const themeMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!langMenuOpen && !themeMenuOpen) return;
    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (langMenuOpen && langMenuRef.current && !langMenuRef.current.contains(target)) {
        setLangMenuOpen(false);
      }
      if (themeMenuOpen && themeMenuRef.current && !themeMenuRef.current.contains(target)) {
        setThemeMenuOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setLangMenuOpen(false);
        setThemeMenuOpen(false);
      }
    };
    window.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [langMenuOpen, themeMenuOpen]);

  const modeLabels: ReadonlyArray<{ id: WorkspaceMode; label: string }> = [
    { id: 'encode', label: t.header.modeEncode },
    { id: 'decode', label: t.header.modeDecode },
    { id: 'adjust', label: t.header.modeAdjust },
  ];

  const themeOptions: ReadonlyArray<{
    readonly id: ThemePreference;
    readonly label: string;
    readonly icon: typeof Monitor;
  }> = [
    { id: 'system', label: t.header.themeSystem, icon: Monitor },
    { id: 'light', label: t.header.themeLight, icon: Sun },
    { id: 'dark', label: t.header.themeDark, icon: Moon },
  ];

  const CurrentThemeIcon = resolvedTheme === 'dark' ? Moon : Sun;

  // The decoder keeps its state when the audio stops in the middle of a picture
  const receivingNow = receiving && (audioState.micActive || audioState.realtimeFileActive);
  const status = audioState.txPlaying
    ? { label: t.header.statusTx, dot: 'bg-[var(--accent-terracotta)]' }
    : receivingNow
      ? {
          label: t.header.statusReceiving,
          dot: 'bg-[var(--accent-moss)] animate-pulse motion-reduce:animate-none',
        }
      : audioState.micActive
        ? { label: t.header.statusRx, dot: 'bg-[var(--accent-moss)]' }
        : { label: t.header.statusIdle, dot: 'bg-[var(--border-hairline)]' };
  const statusLabels = [
    t.header.statusTx,
    t.header.statusReceiving,
    t.header.statusRx,
    t.header.statusIdle,
  ];

  const renderStatusDot = (className: string) => (
    <span
      role="img"
      aria-label={status.label}
      title={status.label}
      className={`h-2 w-2 shrink-0 rounded-full ${status.dot} ${className}`}
    />
  );

  const renderModeNav = (className: string) => (
    <nav aria-label={t.header.modeNavAria} className={className}>
      {modeLabels.map((item) => {
        const active = workspaceMode === item.id;
        const showUnreadDot = item.id === 'adjust' && hasUnreadAdjust && !active;
        return (
          <button
            key={item.id}
            type="button"
            aria-pressed={active}
            onClick={() => onChangeMode(item.id)}
            className={`touch-target relative whitespace-nowrap px-2.5 text-xs tracking-[0.08em] transition-opacity duration-300 sm:px-4 sm:text-sm sm:tracking-[0.12em] ${
              active
                ? 'font-medium text-[var(--ink-primary)]'
                : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
            }`}
          >
            <span className="inline-flex items-center gap-1.5">
              <span>{item.label}</span>
              {showUnreadDot && (
                <span
                  aria-hidden="true"
                  className="inline-block h-1.5 w-1.5 rounded-[1px] bg-[var(--accent-moss)]"
                />
              )}
            </span>
            <span
              aria-hidden="true"
              className={`absolute inset-x-2 bottom-0 h-[1.5px] bg-[var(--accent-moss)] transition-opacity duration-300 ${
                active ? 'opacity-100' : 'opacity-0'
              }`}
            />
          </button>
        );
      })}
    </nav>
  );

  return (
    <header className="sticky top-0 z-30 border-b border-[var(--border-hairline)] bg-[var(--bg-paper)] safe-top">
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

      <div className="safe-x mx-auto flex h-13 max-w-[1080px] items-center justify-between gap-2 md:h-14 md:gap-4">
        <div className="flex min-w-0 items-baseline">
          <h1 className="font-editorial truncate text-sm tracking-[0.06em] text-[var(--ink-primary)] sm:text-base sm:tracking-[0.08em]">
            Avocado SSTV Studio
          </h1>
        </div>

        {/* Desktop Mode Switcher (inline center) */}
        {renderModeNav('hidden items-stretch gap-1 md:flex')}

        <div className="flex shrink-0 items-center gap-1.5 sm:gap-2.5">
          {/* Desktop Global Settings Button (to the left of Theme Switcher) */}
          <button
            type="button"
            aria-label={t.header.settingsAria}
            onClick={() => {
              setLangMenuOpen(false);
              setThemeMenuOpen(false);
              openSettingsModal('all');
            }}
            className="hidden min-h-[38px] min-w-[38px] items-center justify-center rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] px-2 text-[var(--ink-primary)] transition-opacity duration-300 hover:bg-[var(--bg-linen)] md:flex"
          >
            <Settings size={14} strokeWidth={1.5} className="shrink-0" />
          </button>

          {/* Theme Switcher (System / Light / Dark) */}
          <div ref={themeMenuRef} className="relative">
            <button
              type="button"
              aria-label={t.header.themeSwitcherAria}
              aria-haspopup="listbox"
              aria-expanded={themeMenuOpen}
              onClick={() => {
                setThemeMenuOpen((open) => !open);
                setLangMenuOpen(false);
              }}
              className="flex min-h-[38px] min-w-[38px] items-center justify-center rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] px-2 text-[var(--ink-primary)] transition-opacity duration-300 hover:bg-[var(--bg-linen)]"
            >
              <CurrentThemeIcon size={14} strokeWidth={1.5} className="shrink-0" />
            </button>

            {themeMenuOpen && (
              <ul
                role="listbox"
                aria-label={t.header.themeSwitcherAria}
                className="absolute right-0 top-full z-50 mt-1 min-w-[144px] rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] py-1 fade-in-subtle"
              >
                {themeOptions.map((opt) => {
                  const Icon = opt.icon;
                  const selected = opt.id === preference;
                  return (
                    <li key={opt.id} role="option" aria-selected={selected}>
                      <button
                        type="button"
                        onClick={() => {
                          setPreference(opt.id);
                          setThemeMenuOpen(false);
                        }}
                        className={`flex min-h-[40px] w-full items-center justify-between gap-3 px-3 text-left text-xs transition-colors ${
                          selected
                            ? 'bg-[var(--bg-linen)] font-medium text-[var(--ink-primary)]'
                            : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-linen)] hover:text-[var(--ink-primary)]'
                        }`}
                      >
                        <span className="flex items-center gap-2">
                          <Icon size={13} strokeWidth={1.5} className="shrink-0" />
                          {opt.label}
                        </span>
                        {selected && (
                          <Check
                            size={13}
                            strokeWidth={1.6}
                            className="shrink-0 text-[var(--accent-moss-text)]"
                          />
                        )}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          {/* Language Switcher Button: globe icon / current language */}
          <div ref={langMenuRef} className="relative">
            <button
              type="button"
              aria-label={t.header.languageSwitcherAria}
              aria-haspopup="listbox"
              aria-expanded={langMenuOpen}
              onClick={() => {
                setLangMenuOpen((open) => !open);
                setThemeMenuOpen(false);
              }}
              className="flex min-h-[38px] items-center gap-1 rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] px-2 text-[11px] tracking-wider text-[var(--ink-primary)] transition-opacity duration-300 hover:bg-[var(--bg-linen)] sm:px-2.5 sm:text-xs"
            >
              <Globe size={14} strokeWidth={1.5} className="shrink-0" />
              <span className="whitespace-nowrap">/ {currentLocaleOption.nativeName}</span>
            </button>

            {langMenuOpen && (
              <ul
                role="listbox"
                aria-label={t.header.languageSwitcherAria}
                className="absolute right-0 top-full z-50 mt-1 min-w-[164px] rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] py-1 fade-in-subtle"
              >
                {LOCALE_OPTIONS.map((opt) => {
                  const selected = opt.code === locale;
                  return (
                    <li key={opt.code} role="option" aria-selected={selected}>
                      <button
                        type="button"
                        onClick={() => {
                          setLocale(opt.code);
                          setLangMenuOpen(false);
                        }}
                        className={`flex min-h-[40px] w-full items-center justify-between gap-3 px-3 text-left text-xs transition-colors ${
                          selected
                            ? 'bg-[var(--bg-linen)] font-medium text-[var(--ink-primary)]'
                            : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-linen)] hover:text-[var(--ink-primary)]'
                        }`}
                      >
                        <span>{opt.nativeName}</span>
                        {selected && (
                          <Check
                            size={13}
                            strokeWidth={1.6}
                            className="shrink-0 text-[var(--accent-moss-text)]"
                          />
                        )}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          {renderStatusDot('hidden md:block lg:hidden')}
          <div className="hidden items-center gap-1.5 whitespace-nowrap text-[11px] tracking-wider text-[var(--ink-secondary)] lg:flex">
            <span className={`h-1.5 w-1.5 shrink-0 rounded-[1px] ${status.dot}`} />
            {/* All labels share one cell: as wide as the longest, so a change never moves the header */}
            <span className="grid">
              {statusLabels.map((label) => (
                <span
                  key={label}
                  className={`col-start-1 row-start-1 ${label === status.label ? '' : 'invisible'}`}
                >
                  {label}
                </span>
              ))}
            </span>
          </div>
        </div>
      </div>

      {/* Mobile / Narrow Viewport Mode Switcher Sub-Row (3-col grid keeps tabs strictly centered) */}
      <div className="border-t border-[var(--border-hairline)] md:hidden">
        <div className="safe-x mx-auto grid max-w-[1080px] grid-cols-[1fr_auto_1fr] items-center">
          <div className="flex">{renderStatusDot('')}</div>
          {renderModeNav('flex items-stretch justify-center gap-1')}
          <div className="flex justify-end">
            <button
              type="button"
              aria-label={t.header.settingsAria}
              onClick={() => {
                setLangMenuOpen(false);
                setThemeMenuOpen(false);
                openSettingsModal('all');
              }}
              className="touch-target flex items-center justify-center text-[var(--ink-secondary)] transition-colors hover:text-[var(--ink-primary)]"
            >
              <Settings size={16} strokeWidth={1.5} className="shrink-0" />
            </button>
          </div>
        </div>
      </div>
    </header>
  );
}
