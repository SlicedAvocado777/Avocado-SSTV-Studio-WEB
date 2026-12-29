import { useRef } from 'react';
import { useI18n } from '../i18n';
import { useTheme } from '../theme';

interface TxVolumePopoverProps {
  readonly txVolume: number;
  readonly onChangeTxVolume: (volume: number) => void;
  readonly align?: 'left' | 'right';
  readonly extraClass?: string;
}

/**
 * Shared TX audio volume popover used by both the Encode workspace and the Win95 desktop taskbar
 * speaker icon. In AvocadoSSTV 95, renders an authentic vertical Windows 95 volume mixer (`sndvol32`);
 * in Light/Dark themes, keeps the minimalist horizontal slider popover.
 */
export function TxVolumePopover({
  txVolume,
  onChangeTxVolume,
  align = 'right',
  extraClass = '',
}: TxVolumePopoverProps) {
  const { t } = useI18n();
  const { isWin95 } = useTheme();
  const lastNonZeroRef = useRef<number>(txVolume > 0.001 ? txVolume : 0.5);
  if (txVolume > 0.001) {
    lastNonZeroRef.current = txVolume;
  }

  const muted = txVolume <= 0.001;
  const pct = Math.round(txVolume * 100);
  const posClass = align === 'left' ? 'left-0' : 'right-0';

  if (isWin95) {
    return (
      <div
        data-w95-popover="true"
        data-w95-vol-vertical="true"
        className={`w95-vol-popup absolute bottom-full z-50 mb-1.5 flex flex-col items-center p-2.5 font-sans fade-in-subtle ${posClass} ${extraClass}`}
      >
        <div className="w-full truncate text-center font-bold text-[var(--ink-primary)]">
          {t.composer.txVolumeLabel}
        </div>
        <div className="mt-0.5 tabular-nums text-[var(--ink-secondary)]">{pct}%</div>

        <div className="w95-vol-slider-stage my-2 flex items-center justify-center">
          <div className="w95-vol-ticks" aria-hidden="true">
            <span />
            <span />
            <span />
            <span />
            <span />
            <span />
            <span />
          </div>
          <div className="w95-vol-rot-box">
            <input
              type="range"
              aria-label={t.composer.txVolumeAria}
              min={0}
              max={100}
              step={1}
              value={pct}
              onChange={(e) => onChangeTxVolume(Number(e.target.value) / 100)}
              className="w95-vol-rot-range"
            />
          </div>
          <div className="w95-vol-ticks w95-vol-ticks-right" aria-hidden="true">
            <span />
            <span />
            <span />
            <span />
            <span />
            <span />
            <span />
          </div>
        </div>

        <div className="w95-vol-foot w-full pt-1.5">
          <label className="flex items-center justify-center gap-1.5 text-[var(--ink-primary)]">
            <input
              type="checkbox"
              checked={muted}
              onChange={(e) =>
                onChangeTxVolume(e.target.checked ? 0 : Math.max(0.1, lastNonZeroRef.current))
              }
            />
            <span>{t.composer.txVolumeMute}</span>
          </label>
        </div>
      </div>
    );
  }

  return (
    <div
      data-w95-popover="true"
      className={`absolute bottom-full z-40 mb-1.5 w-56 max-w-[calc(100vw-2rem)] rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] p-3 fade-in-subtle ${posClass} ${extraClass}`}
    >
      <div className="mb-1.5 flex items-center justify-between gap-2 text-xs tabular-nums">
        <span className="text-[var(--ink-secondary)]">{t.composer.txVolumeLabel}</span>
        <div className="flex items-center gap-2">
          <span className="font-medium text-[var(--ink-primary)]">{pct}%</span>
          <button
            type="button"
            onClick={() => onChangeTxVolume(muted ? Math.max(0.1, lastNonZeroRef.current) : 0)}
            className="text-[11px] text-[var(--ink-secondary)] underline hover:text-[var(--ink-primary)]"
          >
            {muted ? `${Math.round(lastNonZeroRef.current * 100)}%` : t.composer.txVolumeMute}
          </button>
        </div>
      </div>
      <input
        type="range"
        aria-label={t.composer.txVolumeAria}
        min={0}
        max={100}
        step={1}
        value={pct}
        onChange={(e) => onChangeTxVolume(Number(e.target.value) / 100)}
        className="w-full"
      />
    </div>
  );
}
