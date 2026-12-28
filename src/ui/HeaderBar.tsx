import { useState } from 'react';
import { Settings } from 'lucide-react';
import type { AudioLifecycleState, WorkspaceMode } from '../audio';
import { useI18n } from '../i18n';
import { useWatermarkSettings } from '../settings';
import {
  AudioAlertBanners,
  LanguageMenuButton,
  ThemeMenuButton,
  getHeaderStatusInfo,
} from './HeaderControls';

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
  const { t } = useI18n();
  const { openSettingsModal } = useWatermarkSettings();
  const [openMenu, setOpenMenu] = useState<'theme' | 'lang' | null>(null);

  const modeLabels: ReadonlyArray<{ id: WorkspaceMode; label: string }> = [
    { id: 'encode', label: t.header.modeEncode },
    { id: 'decode', label: t.header.modeDecode },
    { id: 'adjust', label: t.header.modeAdjust },
  ];

  const status = getHeaderStatusInfo(audioState, receiving, t);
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
      className={`h-2 w-2 shrink-0 rounded-full ${status.dotClass} ${className}`}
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
      <AudioAlertBanners audioState={audioState} onResumeAudio={onResumeAudio} />

      <div className="safe-x mx-auto flex h-13 max-w-[1080px] items-center justify-between gap-2 md:h-14 md:gap-4">
        <div className="flex min-w-0 items-baseline">
          <h1 className="font-editorial truncate text-sm tracking-[0.06em] text-[var(--ink-primary)] sm:text-base sm:tracking-[0.08em]">
            Avocado SSTV Studio
          </h1>
        </div>

        {/* Desktop Mode Switcher (inline center) */}
        {renderModeNav('hidden items-stretch gap-1 md:flex')}

        <div className="flex shrink-0 items-center gap-1.5 sm:gap-2.5">
          {/* Desktop Global Settings Button */}
          <button
            type="button"
            aria-label={t.header.settingsAria}
            onClick={() => {
              setOpenMenu(null);
              openSettingsModal('all');
            }}
            className="hidden min-h-[38px] min-w-[38px] items-center justify-center rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] px-2 text-[var(--ink-primary)] transition-opacity duration-300 hover:bg-[var(--bg-linen)] md:flex"
          >
            <Settings size={14} strokeWidth={1.5} className="shrink-0" />
          </button>

          <ThemeMenuButton
            open={openMenu === 'theme'}
            onToggle={() => setOpenMenu((m) => (m === 'theme' ? null : 'theme'))}
            onClose={() => setOpenMenu(null)}
          />

          <LanguageMenuButton
            open={openMenu === 'lang'}
            onToggle={() => setOpenMenu((m) => (m === 'lang' ? null : 'lang'))}
            onClose={() => setOpenMenu(null)}
          />

          {renderStatusDot('hidden md:block lg:hidden')}
          <div className="hidden items-center gap-1.5 whitespace-nowrap text-[11px] tracking-wider text-[var(--ink-secondary)] lg:flex">
            <span className={`h-1.5 w-1.5 shrink-0 rounded-[1px] ${status.dotClass}`} />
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

      {/* Mobile / Narrow Viewport Mode Switcher Sub-Row */}
      <div className="border-t border-[var(--border-hairline)] md:hidden">
        <div className="safe-x mx-auto grid max-w-[1080px] grid-cols-[1fr_auto_1fr] items-center">
          <div className="flex">{renderStatusDot('')}</div>
          {renderModeNav('flex items-stretch justify-center gap-1')}
          <div className="flex justify-end">
            <button
              type="button"
              aria-label={t.header.settingsAria}
              onClick={() => {
                setOpenMenu(null);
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
