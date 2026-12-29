interface AvoxaProgressBarProps {
  readonly label: string;
  /** Finished share, `0..1`. */
  readonly value: number;
  /** Glide between values. Only for updates that are further apart than the animation, or the bar falls behind. */
  readonly animated?: boolean;
}

export function AvoxaProgressBar({ label, value, animated = false }: AvoxaProgressBarProps) {
  const pct = Math.round(Math.min(1, value) * 100);
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={pct}
      className="text-[10px] tracking-wider text-[var(--ink-secondary)]"
    >
      <div
        data-w95-progress-track="true"
        className="h-[3px] bg-[var(--border-hairline)]"
      >
        <div
          data-w95-progress-fill="true"
          className={`h-full bg-[var(--accent-moss)] ${
            animated ? 'transition-[width] duration-300 motion-reduce:transition-none' : ''
          }`}
          style={{ width: `${pct}%` }}
        />
      </div>
      <div className="mt-0.5 flex justify-between tabular-nums">
        <span>{label}</span>
        <span>{pct}%</span>
      </div>
    </div>
  );
}
