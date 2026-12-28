import { RotateCcw } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useI18n } from '../../i18n';
import { AvoxaProgressBar } from '../decoder/AvoxaProgressBar';

/** Settings of the lossless AVOXA redraw. */
export interface AvoxaAdjustments {
  /** Extra noise reduction, `0..1`. */
  readonly denoiseStrength: number;
  /** Remove ripples and grain. */
  readonly restore: boolean;
}

export const DEFAULT_AVOXA_ADJUSTMENTS: AvoxaAdjustments = { denoiseStrength: 0, restore: true };

/** Scale of the noise reduction slider; its ends stand for strength 0 and 1. */
const NR_MIN = 0.5;
const NR_MAX = 10;
const NR_STEP = 0.5;
const toNrLevel = (strength: number): number =>
  Math.round((NR_MIN + strength * (NR_MAX - NR_MIN)) / NR_STEP) * NR_STEP;
const toStrength = (level: number): number => (level - NR_MIN) / (NR_MAX - NR_MIN);

interface AvoxaAdjustPanelProps {
  readonly value: AvoxaAdjustments;
  /** Finished share (`0..1`) of the running restoration; `null` = none. */
  readonly restoreProgress: number | null;
  readonly onChange: (next: AvoxaAdjustments) => void;
}

export function AvoxaAdjustPanel({ value, restoreProgress, onChange }: AvoxaAdjustPanelProps) {
  const { t } = useI18n();
  const sliderRef = useRef<HTMLInputElement | null>(null);
  const keyHeldRef = useRef(false);
  /** Level shown while the slider is being moved. The picture is only recomputed once it is released. */
  const [draftLevel, setDraftLevel] = useState<number | null>(null);
  const level = draftLevel ?? toNrLevel(value.denoiseStrength);

  const commit = () => {
    if (draftLevel === null) return;
    setDraftLevel(null);
    if (draftLevel !== toNrLevel(value.denoiseStrength)) {
      onChange({ ...value, denoiseStrength: toStrength(draftLevel) });
    }
  };
  const commitRef = useRef(commit);
  commitRef.current = commit;

  // The native `change` event (unlike React's) fires when a pointer lets go, wherever that happens
  useEffect(() => {
    const slider = sliderRef.current;
    const handleChange = () => {
      if (!keyHeldRef.current) commitRef.current();
    };
    slider?.addEventListener('change', handleChange);
    return () => slider?.removeEventListener('change', handleChange);
  }, []);

  return (
    <div
      data-w95-panel="true"
      className="space-y-3 border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-medium tracking-wider text-[var(--ink-primary)]">
          {t.avoxa.adjustTitle}
        </span>
        <button
          type="button"
          onClick={() => onChange(DEFAULT_AVOXA_ADJUSTMENTS)}
          className="touch-target flex items-center gap-1 rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] px-2.5 text-xs text-[var(--ink-primary)] hover:bg-[var(--bg-linen)]"
        >
          <RotateCcw size={13} strokeWidth={1.5} />
          {t.decoder.reset}
        </button>
      </div>
      <label className="flex items-center gap-1.5 text-xs text-[var(--ink-primary)]">
        <input
          type="checkbox"
          checked={value.restore}
          onChange={(e) => onChange({ ...value, restore: e.target.checked })}
          className="accent-[var(--accent-moss)]"
        />
        {t.avoxa.restoreLabel}
      </label>
      <div className="space-y-1.5">
        <div className="flex justify-between text-xs tabular-nums">
          <label htmlFor="avoxa-denoise" className="text-[var(--ink-secondary)]">
            {t.avoxa.denoiseLabel}
          </label>
          <span className="text-[var(--ink-primary)]">{level.toFixed(1)}</span>
        </div>
        <input
          ref={sliderRef}
          id="avoxa-denoise"
          type="range"
          min={NR_MIN}
          max={NR_MAX}
          step={NR_STEP}
          value={level}
          onChange={(e) => setDraftLevel(Number(e.target.value))}
          onKeyDown={() => {
            keyHeldRef.current = true;
          }}
          onKeyUp={() => {
            keyHeldRef.current = false;
            commit();
          }}
          onBlur={() => {
            keyHeldRef.current = false;
            commit();
          }}
          className="w-full"
        />
      </div>
      {/* Keeps its place while idle, so that the page does not jump */}
      <div className={restoreProgress === null ? 'invisible' : ''}>
        <AvoxaProgressBar
          key={restoreProgress === null ? 'idle' : 'running'}
          label={t.avoxa.restoring}
          value={restoreProgress ?? 0}
        />
      </div>
      <p className="text-[11px] leading-relaxed text-[var(--ink-secondary)]">{t.avoxa.adjustNote}</p>
    </div>
  );
}
