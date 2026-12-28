import { useState } from 'react';
import type { ReactNode } from 'react';
import { useI18n } from '../../i18n';
import {
  Win95AvocadoIcon,
  Win95CloseIcon,
  Win95MaxIcon,
  Win95MinIcon,
  Win95PcIcon,
  Win95TriDownIcon,
  Win95TriUpIcon,
} from './Win95Icons';
import { useDraggableDialog } from './useDraggableDialog';

type McItemId = 'floppy' | 'hdd' | 'printers' | 'control' | 'dialup';

function McBackIcon() {
  return (
    <svg width="16" height="14" viewBox="0 0 16 14" shapeRendering="crispEdges" aria-hidden="true">
      <path d="M7 2v3h6v4H7v3L2 7z" fill="#808080" />
    </svg>
  );
}

function McFwdIcon() {
  return (
    <svg width="16" height="14" viewBox="0 0 16 14" shapeRendering="crispEdges" aria-hidden="true">
      <path d="M9 2v3H3v4h6v3l5-5z" fill="#808080" />
    </svg>
  );
}

function McUpIcon() {
  return (
    <svg width="16" height="14" viewBox="0 0 16 14" shapeRendering="crispEdges" aria-hidden="true">
      <path d="M1 2h5v1h1v1h8v9H1z" fill="#000" />
      <path d="M2 3h4v1h8v8H2z" fill="#DFDFDF" />
      <path d="M8 5l3 3H9v3H7V8H5z" fill="#000" />
    </svg>
  );
}

function McMapIcon() {
  return (
    <svg width="16" height="14" viewBox="0 0 16 14" shapeRendering="crispEdges" aria-hidden="true">
      <rect x="2" y="7" width="12" height="5" fill="#000" />
      <rect x="3" y="8" width="10" height="3" fill="#C0C0C0" />
      <rect x="10" y="9" width="2" height="1" fill="#00A800" />
      <rect x="4" y="2" width="1" height="4" fill="#000" />
      <rect x="2" y="3" width="5" height="1" fill="#000" />
    </svg>
  );
}

function McFloppyIcon() {
  return (
    <svg width="32" height="32" viewBox="0 0 16 16" shapeRendering="crispEdges" aria-hidden="true">
      <rect x="8" y="1" width="7" height="8" fill="#000" />
      <rect x="9" y="2" width="5" height="6" fill="#008080" />
      <rect x="10" y="2" width="3" height="3" fill="#FFF" />
      <rect x="10" y="6" width="3" height="2" fill="#C0C0C0" />
      <rect x="1" y="7" width="13" height="6" fill="#000" />
      <rect x="2" y="8" width="11" height="4" fill="#C0C0C0" />
      <rect x="3" y="9" width="7" height="1" fill="#000" />
      <rect x="11" y="10" width="2" height="1" fill="#00A800" />
    </svg>
  );
}

function McHddIcon() {
  return (
    <svg width="32" height="32" viewBox="0 0 16 16" shapeRendering="crispEdges" aria-hidden="true">
      <path d="M2 5h12l1 2v5H1V7z" fill="#000" />
      <rect x="2" y="6" width="12" height="2" fill="#DFDFDF" />
      <rect x="2" y="8" width="12" height="3" fill="#C0C0C0" />
      <rect x="3" y="9" width="6" height="1" fill="#808080" />
      <rect x="11" y="9" width="2" height="1" fill="#00A800" />
    </svg>
  );
}

function McPrinterIcon() {
  return (
    <svg width="32" height="32" viewBox="0 0 16 16" shapeRendering="crispEdges" aria-hidden="true">
      <path d="M1 3h5v1h1v1h8v9H1z" fill="#000" />
      <path d="M2 4h4v1h8v8H2z" fill="#FFFF80" />
      <path d="M2 6h12v7H2z" fill="#E6C200" />
      <rect x="6" y="7" width="7" height="5" fill="#000" />
      <rect x="7" y="8" width="5" height="3" fill="#FFF" />
      <rect x="8" y="6" width="3" height="2" fill="#FFF" />
      <rect x="7" y="10" width="5" height="2" fill="#C0C0C0" />
    </svg>
  );
}

function McControlIcon() {
  return (
    <svg width="32" height="32" viewBox="0 0 16 16" shapeRendering="crispEdges" aria-hidden="true">
      <path d="M1 3h5v1h1v1h8v9H1z" fill="#000" />
      <path d="M2 4h4v1h8v8H2z" fill="#FFFF80" />
      <path d="M2 6h12v7H2z" fill="#E6C200" />
      <rect x="5" y="7" width="3" height="2" fill="#808080" />
      <rect x="6" y="9" width="1" height="4" fill="#000" />
      <rect x="9" y="7" width="2" height="2" fill="#C0C0C0" />
      <rect x="10" y="9" width="1" height="4" fill="#FF0000" />
    </svg>
  );
}

function McDialupIcon() {
  return (
    <svg width="32" height="32" viewBox="0 0 16 16" shapeRendering="crispEdges" aria-hidden="true">
      <path d="M1 3h5v1h1v1h8v9H1z" fill="#000" />
      <path d="M2 4h4v1h8v8H2z" fill="#FFFF80" />
      <path d="M2 6h12v7H2z" fill="#E6C200" />
      <rect x="4" y="7" width="4" height="3" fill="#000080" />
      <rect x="4" y="11" width="4" height="2" fill="#000080" />
      <rect x="9" y="8" width="4" height="4" fill="#808080" />
      <rect x="10" y="9" width="2" height="2" fill="#000" />
    </svg>
  );
}

interface Win95MyComputerProps {
  readonly open: boolean;
  readonly onClose: () => void;
}

/**
 * Purely decorative Windows 95 "My Computer" Easter-egg Explorer window (desktop only).
 */
export function Win95MyComputer({ open, onClose }: Win95MyComputerProps) {
  const { t } = useI18n();
  const [selected, setSelected] = useState<McItemId>('dialup');
  const { dialogRef, dragStyle, onTitlePointerDown } = useDraggableDialog(open, open);

  if (!open) return null;

  const items: ReadonlyArray<{ readonly id: McItemId; readonly lines: readonly string[]; readonly icon: ReactNode }> = [
    { id: 'floppy', lines: ['3½ Floppy (A:)'], icon: <McFloppyIcon /> },
    { id: 'hdd', lines: ['(C:)'], icon: <McHddIcon /> },
    { id: 'printers', lines: ['Printers'], icon: <McPrinterIcon /> },
    { id: 'control', lines: ['Control Panel'], icon: <McControlIcon /> },
    { id: 'dialup', lines: ['Dial-Up', 'Networking'], icon: <McDialupIcon /> },
  ];

  return (
    <div
      ref={dialogRef}
      style={dragStyle}
      role="dialog"
      aria-label={t.win95.mcTitle}
      className="w95-mc-window"
    >
      <div className="w95-titlebar" onPointerDown={onTitlePointerDown}>
        <div className="w95-title-left">
          <Win95PcIcon size={14} />
          <span className="w95-title-text">{t.win95.mcTitle}</span>
        </div>
        <div className="w95-win-btns">
          <button type="button" className="w95-caption-btn w95-caption-min" aria-label={t.win95.minimizeAria}>
            <Win95MinIcon />
          </button>
          <button type="button" className="w95-caption-btn w95-caption-max" aria-label={t.win95.maximizeAria}>
            <Win95MaxIcon />
          </button>
          <button
            type="button"
            className="w95-caption-btn w95-caption-close"
            aria-label={t.win95.closeAria}
            onClick={onClose}
          >
            <Win95CloseIcon />
          </button>
        </div>
      </div>

      <div className="w95-mc-bar-row">
        <div className="w95-mc-toolbar">
          <button type="button" className="w95-mc-tb-btn is-disabled">
            <McBackIcon />
            <span>Back</span>
          </button>
          <span className="w95-mc-tb-caret">▾</span>
          <button type="button" className="w95-mc-tb-btn is-disabled">
            <McFwdIcon />
            <span>Forward</span>
          </button>
          <span className="w95-mc-tb-caret">▾</span>
          <button type="button" className="w95-mc-tb-btn">
            <McUpIcon />
            <span>Up</span>
          </button>
          <button type="button" className="w95-mc-tb-btn">
            <McMapIcon />
            <span>Map Drive</span>
          </button>
          <span className="w95-mc-chev">»</span>
        </div>
        <div className="w95-mc-throbber" aria-hidden="true">
          <Win95AvocadoIcon size={28} darkOutline />
        </div>
      </div>

      <div className="w95-mc-addr-row">
        <span>Address</span>
        <div className="w95-mc-addr-box">
          <Win95PcIcon size={14} />
          <span className="truncate">{t.win95.mcTitle}</span>
          <span className="w95-mc-addr-drop">
            <Win95TriDownIcon />
          </span>
        </div>
        <button type="button" className="w95-mc-file-btn">
          <u>F</u>ile
        </button>
        <span className="w95-mc-chev" style={{ marginLeft: 0 }}>
          »
        </span>
      </div>

      <div className="w95-mc-view">
        <div className="w95-mc-items">
          {items.map((it) => (
            <button
              key={it.id}
              type="button"
              onClick={() => setSelected(it.id)}
              className={`w95-mc-item ${selected === it.id ? 'is-selected' : ''}`}
            >
              <span className="w95-mc-glyph">{it.icon}</span>
              <span className="w95-mc-label">
                {it.lines.map((line, i) => (
                  <span key={line}>
                    {i > 0 && <br />}
                    {line}
                  </span>
                ))}
              </span>
            </button>
          ))}
        </div>
        <div className="w95-mc-vscroll" aria-hidden="true">
          <div className="w95-mc-sbtn">
            <Win95TriUpIcon />
          </div>
          <div className="w95-mc-sthumb" />
          <div style={{ flex: 1 }} />
          <div className="w95-mc-sbtn">
            <Win95TriDownIcon />
          </div>
        </div>
      </div>

      <div className="w95-mc-status">
        <span className="truncate">{t.win95.mcStatus}</span>
        <span className="w95-mc-grip" aria-hidden="true" />
      </div>
    </div>
  );
}
