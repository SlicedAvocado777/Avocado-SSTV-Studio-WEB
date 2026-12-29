import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { AudioLifecycleState, RadioProtocol, WorkspaceMode } from '../../audio';
import { formatMessage, useI18n } from '../../i18n';
import { useWatermarkSettings } from '../../settings';
import { useTheme } from '../../theme';
import {
  AudioAlertBanners,
  LanguageMenuButton,
  ThemeMenuButton,
  getHeaderStatusInfo,
} from '../HeaderControls';
import { TxVolumePopover } from '../TxVolumePopover';
import {
  Win95AppIcon,
  Win95AvocadoIcon,
  Win95CloseIcon,
  Win95MaxIcon,
  Win95MenuAboutIcon,
  Win95MenuAdjustIcon,
  Win95MenuDecodeIcon,
  Win95MenuEncodeIcon,
  Win95MenuExitIcon,
  Win95MenuGitHubIcon,
  Win95MinIcon,
  Win95PcIcon,
  Win95RestoreIcon,
  Win95SettingsIcon,
  Win95SpeakerIcon,
  Win95TrashIcon,
} from './Win95Icons';
import { Win95MyComputer } from './Win95MyComputer';
import { useDraggableDialog } from './useDraggableDialog';
import { getWin95LatchHandlers } from './win95PressLatch';

interface Win95AboutDialogProps {
  readonly open: boolean;
  readonly onClose: () => void;
}

function Win95AboutDialog({ open, onClose }: Win95AboutDialogProps) {
  const { t } = useI18n();
  const { dialogRef, dragStyle, onTitlePointerDown } = useDraggableDialog(open, open);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t.win95.aboutTitle}
      className="w95-confirm-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div ref={dialogRef} style={dragStyle} className="w95-about-box">
        <div className="w95-titlebar" onPointerDown={onTitlePointerDown}>
          <div className="w95-title-left">
            <Win95AppIcon size={14} />
            <span className="w95-title-text">{t.win95.aboutTitle}</span>
          </div>
          <button
            type="button"
            aria-label={t.win95.closeAria}
            onClick={onClose}
            className="w95-caption-btn w95-caption-close"
          >
            <Win95CloseIcon />
          </button>
        </div>

        <div className="w95-about-body">
          <div className="flex items-center gap-3">
            <Win95AppIcon size={32} />
            <div>
              <div className="font-bold">Avocado SSTV Studio 95</div>
              <div className="text-[var(--ink-secondary)]">{t.win95.aboutSubtitle}</div>
            </div>
          </div>
          <div className="w95-sunken-well p-2 font-mono">{t.win95.aboutBody}</div>
        </div>

        <div className="w95-about-foot">
          <button type="button" onClick={onClose} className="w95-confirm-btn is-default">
            <span>{t.win95.aboutOk}</span>
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * Renders authentic Windows 95 menubar labels:
 * - Alphabetic locales (EN/DE/ES/FR/RU) underline the mnemonic letter directly inside the word
 *   (no parenthesized "(F)" suffix), matching genuine Windows 95.
 * - CJK locales (zh-TW/zh-CN/ja/ko) show clean labels without "(F)" suffixes per user preference.
 */
const ALPHABETIC_MENU_LOCALES: ReadonlySet<string> = new Set(['en', 'de', 'es', 'fr', 'ru']);

function renderWin95MenuLabel(
  label: string,
  locale: string,
  usedKeys: Set<string>,
): ReactNode {
  if (!ALPHABETIC_MENU_LOCALES.has(locale) || label.length === 0) {
    return label;
  }
  const chars = Array.from(label);
  let idx = chars.findIndex((ch) => /\p{L}/u.test(ch) && !usedKeys.has(ch.toLowerCase()));
  if (idx < 0) idx = 0;
  usedKeys.add(chars[idx].toLowerCase());
  return (
    <>
      {chars.slice(0, idx).join('')}
      <u>{chars[idx]}</u>
      {chars.slice(idx + 1).join('')}
    </>
  );
}

function formatClock(): string {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export interface Win95ChromeProps {
  readonly isMobile: boolean;
  readonly workspaceMode: WorkspaceMode;
  readonly onChangeMode: (mode: WorkspaceMode) => void;
  readonly protocol: RadioProtocol;
  readonly hasUnreadAdjust: boolean;
  readonly audioState: AudioLifecycleState;
  readonly receiving: boolean;
  readonly galleryCount: number;
  readonly txVolume: number;
  readonly onChangeTxVolume: (volume: number) => void;
  readonly lockBodyScroll?: boolean;
  readonly onResumeAudio: () => void;
  readonly onImportEncodeFiles: (files: File[]) => void;
  readonly onImportDecodeAudio: (file: File) => void;
  readonly onImportAdjustImage: (file: File) => void;
  readonly onToast: (msg: string) => void;
  readonly children: ReactNode;
}

type DeskIconId = 'pc' | 'app' | 'cfg' | 'trash';

/**
 * Unified Windows 95 Classic shell for both Desktop (full Win95 desktop + taskbar + Easter eggs)
 * and Mobile (full-bleed WinCE/Win95 app window, no desktop/taskbar, hidden main-page scrollbar).
 */
export function Win95Shell({
  isMobile,
  workspaceMode,
  onChangeMode,
  protocol,
  hasUnreadAdjust,
  audioState,
  receiving,
  galleryCount,
  txVolume,
  onChangeTxVolume,
  lockBodyScroll = false,
  onResumeAudio,
  onImportEncodeFiles,
  onImportDecodeAudio,
  onImportAdjustImage,
  onToast,
  children,
}: Win95ChromeProps) {
  const { locale, t } = useI18n();
  const { setPreference } = useTheme();
  const { openSettingsModal } = useWatermarkSettings();

  const [minimized, setMinimized] = useState(false);
  const [maximized, setMaximized] = useState(false);
  const [startOpen, setStartOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [myComputerOpen, setMyComputerOpen] = useState(false);
  const [selectedDeskIcon, setSelectedDeskIcon] = useState<DeskIconId | null>(null);
  const [openMenu, setOpenMenu] = useState<'file' | 'theme' | 'lang' | null>(null);
  const [trayVolOpen, setTrayVolOpen] = useState(false);
  const [clock, setClock] = useState<string>(formatClock);

  const startMenuRef = useRef<HTMLDivElement | null>(null);
  const startBtnRef = useRef<HTMLButtonElement | null>(null);
  const fileMenuRef = useRef<HTMLDivElement | null>(null);
  const encodeFileInputRef = useRef<HTMLInputElement | null>(null);
  const decodeFileInputRef = useRef<HTMLInputElement | null>(null);
  const adjustFileInputRef = useRef<HTMLInputElement | null>(null);
  const trayVolRef = useRef<HTMLDivElement | null>(null);
  const mobileChromeTopRef = useRef<HTMLDivElement | null>(null);
  const [mobileTopHeight, setMobileTopHeight] = useState<number | null>(null);

  useEffect(() => {
    if (!isMobile) return;
    const el = mobileChromeTopRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const measure = () => {
      const h = Math.ceil(el.getBoundingClientRect().height);
      if (h > 0) setMobileTopHeight((prev) => (prev === h ? prev : h));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [isMobile]);

  useEffect(() => {
    const id = window.setInterval(() => setClock(formatClock()), 30_000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    if (!startOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (
        startMenuRef.current &&
        !startMenuRef.current.contains(target) &&
        startBtnRef.current &&
        !startBtnRef.current.contains(target)
      ) {
        setStartOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setStartOpen(false);
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [startOpen]);

  useEffect(() => {
    if (!trayVolOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (trayVolRef.current && !trayVolRef.current.contains(e.target as Node)) {
        setTrayVolOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setTrayVolOpen(false);
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [trayVolOpen]);

  useEffect(() => {
    if (openMenu !== 'file') return;
    const onPointerDown = (e: PointerEvent) => {
      if (fileMenuRef.current && !fileMenuRef.current.contains(e.target as Node)) {
        setOpenMenu(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenMenu(null);
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [openMenu]);

  const menuLabels = (() => {
    const used = new Set<string>();
    return {
      file: renderWin95MenuLabel(t.win95.menuFile, locale, used),
      encode: renderWin95MenuLabel(t.win95.menuEncode, locale, used),
      decode: renderWin95MenuLabel(t.win95.menuDecode, locale, used),
      adjust: renderWin95MenuLabel(t.win95.menuAdjust, locale, used),
      options: renderWin95MenuLabel(t.win95.menuOptions, locale, used),
      help: renderWin95MenuLabel(t.win95.menuHelp, locale, used),
    };
  })();

  const status = getHeaderStatusInfo(audioState, receiving, t);
  const ledClass =
    status.tone === 'tx'
      ? 'is-tx'
      : status.tone === 'receiving' || status.tone === 'rx'
        ? 'is-rx'
        : '';

  const modeLabels: ReadonlyArray<{ readonly id: WorkspaceMode; readonly label: string }> = [
    { id: 'encode', label: t.header.modeEncode },
    { id: 'decode', label: t.header.modeDecode },
    { id: 'adjust', label: t.header.modeAdjust },
  ];

  const wsTitle =
    workspaceMode === 'encode'
      ? t.header.modeEncode
      : workspaceMode === 'decode'
        ? t.header.modeDecode
        : t.header.modeAdjust;

  const handleDeskDoubleClick = (id: DeskIconId) => {
    if (id === 'pc') {
      setMyComputerOpen(true);
      setStartOpen(false);
    } else if (id === 'app') {
      setMinimized(false);
      setStartOpen(false);
    } else if (id === 'cfg') {
      openSettingsModal('all');
    } else if (id === 'trash') {
      onToast(t.win95.recycleBinEmpty);
    }
  };

  const navigateFromStart = (mode: WorkspaceMode) => {
    setStartOpen(false);
    setMinimized(false);
    onChangeMode(mode);
  };

  if (isMobile) {
    return (
      <div
        className="w95m-app"
        style={
          mobileTopHeight !== null
            ? ({ '--w95m-top-h': `${mobileTopHeight}px` } as React.CSSProperties)
            : undefined
        }
      >
        <div ref={mobileChromeTopRef} className="w95m-chrome-top">
          <header className="w95m-titlebar">
            <div className="w95m-brand">
              <Win95AvocadoIcon size={14} />
              <span className={`w95-led ${ledClass}`} title={status.label} aria-label={status.label} />
              <span className="w95m-brand-text">Avocado SSTV 95</span>
            </div>
            <div className="w95m-title-actions">
              <button
                type="button"
                onClick={() => {
                  setOpenMenu(null);
                  openSettingsModal('all');
                }}
                className="w95-top-btn"
                aria-label={t.header.settingsAria}
              >
                {t.win95.menuOptions}
              </button>
              <ThemeMenuButton
                compact
                open={openMenu === 'theme'}
                onToggle={() => setOpenMenu((m) => (m === 'theme' ? null : 'theme'))}
                onClose={() => setOpenMenu(null)}
              />
              <LanguageMenuButton
                compact
                shortOnNarrow
                open={openMenu === 'lang'}
                onToggle={() => setOpenMenu((m) => (m === 'lang' ? null : 'lang'))}
                onClose={() => setOpenMenu(null)}
              />
            </div>
          </header>

          <AudioAlertBanners audioState={audioState} onResumeAudio={onResumeAudio} />

          <nav aria-label={t.header.modeNavAria} className="w95m-nav">
            {modeLabels.map((item) => {
              const active = workspaceMode === item.id;
              const showUnread = item.id === 'adjust' && hasUnreadAdjust && !active;
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-pressed={active}
                  {...getWin95LatchHandlers(active)}
                  onClick={() => onChangeMode(item.id)}
                  className={`w95m-nav-btn ${active ? 'is-active' : ''}`}
                >
                  <span>{item.label}</span>
                  {showUnread && <span className="w95-unread">!</span>}
                </button>
              );
            })}
          </nav>
        </div>

        <main className="w95m-body">{children}</main>

        {workspaceMode !== 'encode' && (
          <footer className="w95m-statusbar">
            <div className="w95-status-pane">
              <span className={`w95-led ${ledClass}`} />
              <span>{status.label}</span>
            </div>
            <div className="w95-status-pane font-mono">
              {formatMessage(t.win95.statusBarProtocol, {
                protocol: protocol.toUpperCase(),
                count: galleryCount,
              })}
            </div>
          </footer>
        )}
      </div>
    );
  }

  return (
    <div
      className={`w95-desktop ${maximized ? 'is-maximized' : ''}`}
      onClick={(e) => {
        if (e.target === e.currentTarget) setSelectedDeskIcon(null);
      }}
    >
      {/* Desktop Icons (single-click select, double-click open) */}
      <div className="w95-desk-icons" aria-label="Desktop Icons">
        {(
          [
            { id: 'pc' as const, label: t.win95.deskMyComputer, icon: <Win95PcIcon size={32} /> },
            { id: 'app' as const, label: 'Avocado SSTV 95', icon: <Win95AppIcon size={32} /> },
            {
              id: 'cfg' as const,
              label: t.win95.deskControlPanel,
              icon: <Win95SettingsIcon size={32} />,
            },
            { id: 'trash' as const, label: t.win95.deskRecycleBin, icon: <Win95TrashIcon /> },
          ] as const
        ).map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setSelectedDeskIcon(item.id);
            }}
            onDoubleClick={(e) => {
              e.stopPropagation();
              handleDeskDoubleClick(item.id);
            }}
            className={`w95-desk-icon ${selectedDeskIcon === item.id ? 'is-selected' : ''}`}
          >
            <span className="w95-icon-glyph">{item.icon}</span>
            <span className="w95-icon-label">{item.label}</span>
          </button>
        ))}
      </div>

      {/* Main Vertically-Maximized Fixed-Width Win95 Window */}
      <div
        className={`w95-window ${maximized ? 'is-maximized' : ''} ${minimized ? 'is-minimized' : ''}`}
      >
        <div className="w95-titlebar" onDoubleClick={() => setMaximized((m) => !m)}>
          <div className="w95-title-left">
            <Win95AppIcon size={14} />
            <span className="w95-title-text">
              Avocado SSTV Studio 95 - [{wsTitle} / {protocol.toUpperCase()}]
            </span>
          </div>
          <div className="w95-win-btns" onDoubleClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              aria-label={t.win95.minimizeAria}
              title={t.win95.minimizeAria}
              onClick={() => {
                setMinimized(true);
                setStartOpen(false);
              }}
              className="w95-caption-btn w95-caption-min"
            >
              <Win95MinIcon />
            </button>
            <button
              type="button"
              aria-label={maximized ? t.win95.restoreAria : t.win95.maximizeAria}
              title={maximized ? t.win95.restoreAria : t.win95.maximizeAria}
              onClick={() => setMaximized((m) => !m)}
              className={`w95-caption-btn ${maximized ? 'w95-caption-restore' : 'w95-caption-max'}`}
            >
              {maximized ? <Win95RestoreIcon /> : <Win95MaxIcon />}
            </button>
            <button
              type="button"
              aria-label={t.win95.closeAria}
              title={t.win95.minimizeAria}
              onClick={() => {
                setMinimized(true);
                setStartOpen(false);
              }}
              className="w95-caption-btn w95-caption-close"
            >
              <Win95CloseIcon />
            </button>
          </div>
        </div>

        <div className="w95-menubar" role="menubar">
          <input
            ref={encodeFileInputRef}
            type="file"
            accept="image/*"
            multiple
            className="hidden"
            onChange={(e) => {
              if (e.target.files?.length) {
                onImportEncodeFiles(Array.from(e.target.files));
                e.target.value = '';
              }
            }}
          />
          <input
            ref={decodeFileInputRef}
            type="file"
            accept="audio/*,.wav,.mp3,.ogg,.flac"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) {
                onImportDecodeAudio(f);
                e.target.value = '';
              }
            }}
          />
          <input
            ref={adjustFileInputRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) {
                onImportAdjustImage(f);
                e.target.value = '';
              }
            }}
          />

          <div ref={fileMenuRef} className="relative">
            <button
              type="button"
              role="menuitem"
              aria-haspopup="menu"
              aria-expanded={openMenu === 'file'}
              className={`w95-menu-item ${openMenu === 'file' ? 'is-open' : ''}`}
              onClick={() => setOpenMenu((m) => (m === 'file' ? null : 'file'))}
            >
              {menuLabels.file}
            </button>

            {openMenu === 'file' && (
              <ul
                role="menu"
                aria-label={t.win95.menuFile}
                data-w95-menu="true"
                className="absolute left-0 top-full z-50 min-w-[200px]"
              >
                <li role="none">
                  <button
                    type="button"
                    role="menuitem"
                    className="w95-ctx-item"
                    onClick={() => {
                      setOpenMenu(null);
                      onChangeMode('encode');
                      encodeFileInputRef.current?.click();
                    }}
                  >
                    <span className="w95-ctx-gutter" aria-hidden="true" />
                    <span className="w95-ctx-label">{t.win95.menuFileImportEncode}</span>
                  </button>
                </li>
                <li role="none">
                  <button
                    type="button"
                    role="menuitem"
                    className="w95-ctx-item"
                    onClick={() => {
                      setOpenMenu(null);
                      onChangeMode('decode');
                      decodeFileInputRef.current?.click();
                    }}
                  >
                    <span className="w95-ctx-gutter" aria-hidden="true" />
                    <span className="w95-ctx-label">{t.win95.menuFileImportDecode}</span>
                  </button>
                </li>
                <li role="none">
                  <button
                    type="button"
                    role="menuitem"
                    className="w95-ctx-item"
                    onClick={() => {
                      setOpenMenu(null);
                      onChangeMode('adjust');
                      adjustFileInputRef.current?.click();
                    }}
                  >
                    <span className="w95-ctx-gutter" aria-hidden="true" />
                    <span className="w95-ctx-label">{t.win95.menuFileImportAdjust}</span>
                  </button>
                </li>
              </ul>
            )}
          </div>
          <button
            type="button"
            className="w95-menu-item"
            onClick={() => {
              setOpenMenu(null);
              onChangeMode('encode');
            }}
          >
            {menuLabels.encode}
          </button>
          <button
            type="button"
            className="w95-menu-item"
            onClick={() => {
              setOpenMenu(null);
              onChangeMode('decode');
            }}
          >
            {menuLabels.decode}
          </button>
          <button
            type="button"
            className="w95-menu-item"
            onClick={() => {
              setOpenMenu(null);
              onChangeMode('adjust');
            }}
          >
            {menuLabels.adjust}
          </button>
          <button
            type="button"
            className="w95-menu-item"
            onClick={() => {
              setOpenMenu(null);
              openSettingsModal('all');
            }}
          >
            {menuLabels.options}
          </button>
          <button
            type="button"
            className="w95-menu-item"
            onClick={() => {
              setOpenMenu(null);
              setAboutOpen(true);
            }}
          >
            {menuLabels.help}
          </button>
        </div>

        <div className="w95-toolbar">
          <nav aria-label={t.header.modeNavAria} className="w95-tool-group">
            {modeLabels.map((item) => {
              const active = workspaceMode === item.id;
              const showUnread = item.id === 'adjust' && hasUnreadAdjust && !active;
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-pressed={active}
                  {...getWin95LatchHandlers(active)}
                  onClick={() => onChangeMode(item.id)}
                  className={`w95-tab-btn ${active ? 'is-active' : ''}`}
                >
                  {item.label}
                  {showUnread && <span className="w95-unread">!</span>}
                </button>
              );
            })}
            <span className="w95-sep" aria-hidden="true" />
            <button
              type="button"
              onClick={() => openSettingsModal('all')}
              className="w95-top-btn"
            >
              {t.settings.title}
            </button>
          </nav>

          <div className="w95-tool-group">
            <ThemeMenuButton
              compact
              open={openMenu === 'theme'}
              onToggle={() => setOpenMenu((m) => (m === 'theme' ? null : 'theme'))}
              onClose={() => setOpenMenu(null)}
            />
            <LanguageMenuButton
              compact
              open={openMenu === 'lang'}
              onToggle={() => setOpenMenu((m) => (m === 'lang' ? null : 'lang'))}
              onClose={() => setOpenMenu(null)}
            />
          </div>
        </div>

        <AudioAlertBanners audioState={audioState} onResumeAudio={onResumeAudio} />

        <main className={`w95-body ${lockBodyScroll ? 'w95-body-locked' : ''}`}>
          <div
            className={
              lockBodyScroll
                ? 'flex h-full min-h-0 w-full flex-col overflow-hidden'
                : 'w-full'
            }
          >
            {children}
          </div>
        </main>

        <footer className="w95-statusbar">
          <div className="w95-status-pane">
            <span className={`w95-led ${ledClass}`} />
            <span>{formatMessage(t.win95.statusBarStatus, { status: status.label })}</span>
          </div>
          <div className="w95-status-pane font-mono">
            {formatMessage(t.win95.statusBarProtocol, {
              protocol: protocol.toUpperCase(),
              count: galleryCount,
            })}
          </div>
          <div className="w95-status-pane font-mono">
            AudioWorklet · {audioState.sampleRate || 48000} Hz
          </div>
        </footer>
      </div>

      {/* Fixed Bottom Win95 Taskbar */}
      <div className="w95-taskbar">
        <div className="w95-task-left">
          <button
            ref={startBtnRef}
            type="button"
            aria-expanded={startOpen}
            onClick={() => setStartOpen((o) => !o)}
            className={`w95-start-btn ${startOpen ? 'is-open' : ''}`}
          >
            <Win95AvocadoIcon size={14} />
            <span>{t.win95.start}</span>
          </button>
          <span className="w95-sep" aria-hidden="true" />
          <button
            type="button"
            onClick={() => setMinimized((m) => !m)}
            className={`w95-task-app ${!minimized ? 'is-pressed' : ''}`}
          >
            <Win95AppIcon size={14} />
            <span className="truncate">Avocado SSTV Studio 95</span>
          </button>
        </div>
        <div className="w95-tray font-mono">
          <span className={`w95-led ${ledClass}`} title={status.label} />
          <div ref={trayVolRef} className="relative flex items-center">
            <button
              type="button"
              aria-label={t.composer.txVolumeAria}
              aria-expanded={trayVolOpen}
              title={`${t.composer.txVolumeLabel}: ${Math.round(txVolume * 100)}%`}
              onClick={() => setTrayVolOpen((open) => !open)}
              className={`w95-tray-vol-btn ${trayVolOpen ? 'is-open' : ''}`}
            >
              <Win95SpeakerIcon />
            </button>

            {trayVolOpen && (
              <TxVolumePopover
                txVolume={txVolume}
                onChangeTxVolume={onChangeTxVolume}
                align="right"
                extraClass="mb-2"
              />
            )}
          </div>
          <span>{clock}</span>
        </div>
      </div>

      {/* Start Menu Popup */}
      {startOpen && (
        <div ref={startMenuRef} className="w95-start-menu" role="menu">
          <div className="w95-start-banner">
            AvocadoSSTV&nbsp;<b>95</b>
          </div>
          <div className="w95-start-items">
            <button
              type="button"
              className="w95-start-item"
              onClick={() => navigateFromStart('encode')}
            >
              <Win95MenuEncodeIcon />
              <span>{t.header.modeEncode}</span>
            </button>
            <button
              type="button"
              className="w95-start-item"
              onClick={() => navigateFromStart('decode')}
            >
              <Win95MenuDecodeIcon />
              <span>{t.header.modeDecode}</span>
            </button>
            <button
              type="button"
              className="w95-start-item"
              onClick={() => navigateFromStart('adjust')}
            >
              <Win95MenuAdjustIcon />
              <span>{t.header.modeAdjust}</span>
            </button>
            <div className="w95-start-div" />
            <button
              type="button"
              className="w95-start-item"
              onClick={() => {
                setStartOpen(false);
                openSettingsModal('all');
              }}
            >
              <Win95SettingsIcon size={20} />
              <span>{t.win95.startSettings}</span>
            </button>
            <button
              type="button"
              className="w95-start-item"
              onClick={() => {
                setStartOpen(false);
                setAboutOpen(true);
              }}
            >
              <Win95MenuAboutIcon />
              <span>{t.win95.startAbout}</span>
            </button>
            <a
              href="https://github.com/SlicedAvocado777/Avocado-SSTV-Studio-WEB"
              target="_blank"
              rel="noopener noreferrer"
              className="w95-start-item"
              onClick={() => setStartOpen(false)}
            >
              <Win95MenuGitHubIcon />
              <span>{t.win95.startGitHub}</span>
            </a>
            <div className="w95-start-div" />
            <button
              type="button"
              className="w95-start-item"
              onClick={() => {
                setStartOpen(false);
                setPreference('system');
              }}
            >
              <Win95MenuExitIcon />
              <span>{t.win95.startExit}</span>
            </button>
          </div>
        </div>
      )}

      <Win95MyComputer open={myComputerOpen} onClose={() => setMyComputerOpen(false)} />
      <Win95AboutDialog open={aboutOpen} onClose={() => setAboutOpen(false)} />
    </div>
  );
}
