import { RotateCcw } from 'lucide-react';
import { useI18n } from '../../i18n';

/** Settings of the lossless AVOXA redraw. */
export interface AvoxaAdjustments {
  readonly residualGain: number;
  readonly denoiseStrength: number;
  /** All-analog modes only: remove ripples and grain. */
  readonly restore: boolean;
}

export const DEFAULT_AVOXA_ADJUSTMENTS: AvoxaAdjustments = {
  residualGain: 1,
  denoiseStrength: 0,
  restore: true,
};

interface AvoxaAdjustPanelProps {
  readonly value: AvoxaAdjustments;
  /** All-analog picture: it has no separate texture layer, but can be restored. */
  readonly isAnalog: boolean;
  readonly isRestoring: boolean;
  readonly onChange: (next: AvoxaAdjustments, interactive: boolean) => void;
  readonly onRelease: () => void;
}

export function AvoxaAdjustPanel({
  value,
  isAnalog,
  isRestoring,
  onChange,
  onRelease,
}: AvoxaAdjustPanelProps) {
  const { t } = useI18n();
  const sliders = [
    ...(isAnalog ? [] : [{ key: 'residualGain' as const, label: t.avoxa.residualLabel, max: 1.5 }]),
    { key: 'denoiseStrength' as const, label: t.avoxa.denoiseLabel, max: 1 },
  ];
  return (
    <div className="space-y-3 border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-medium tracking-wider text-[var(--ink-primary)]">
          {t.avoxa.adjustTitle}
        </span>
        <button
          type="button"
          onClick={() => onChange(DEFAULT_AVOXA_ADJUSTMENTS, false)}
          className="touch-target flex items-center gap-1 rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] px-2.5 text-xs text-[var(--ink-primary)] hover:bg-[var(--bg-linen)]"
        >
          <RotateCcw size={13} strokeWidth={1.5} />
          {t.decoder.reset}
        </button>
      </div>
      {isAnalog && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <label className="flex items-center gap-1.5 text-[var(--ink-primary)]">
            <input
              type="checkbox"
              checked={value.restore}
              onChange={(e) => onChange({ ...value, restore: e.target.checked }, false)}
              className="accent-[var(--accent-moss)]"
            />
            {t.avoxa.restoreLabel}
          </label>
          <span role="status" className="text-[var(--accent-moss-text)]">
            {isRestoring ? t.avoxa.restoring : null}
          </span>
        </div>
      )}
      {sliders.map(({ key, label, max }) => (
        <div key={key} className="space-y-1.5">
          <div className="flex justify-between text-xs tabular-nums">
            <label htmlFor={`avoxa-${key}`} className="text-[var(--ink-secondary)]">
              {label}
            </label>
            <span className="text-[var(--ink-primary)]">{Math.round(value[key] * 100)}%</span>
          </div>
          <input
            id={`avoxa-${key}`}
            type="range"
            min={0}
            max={max * 100}
            step={5}
            value={Math.round(value[key] * 100)}
            onChange={(e) => onChange({ ...value, [key]: Number(e.target.value) / 100 }, true)}
            onPointerUp={onRelease}
            onTouchEnd={onRelease}
            onKeyUp={onRelease}
            className="w-full"
          />
        </div>
      ))}
      <p className="text-[11px] leading-relaxed text-[var(--ink-secondary)]">{t.avoxa.adjustNote}</p>
    </div>
  );
}
