interface AvoxaProgressBarProps {
  readonly label: string;
  /** Finished share, `0..1`. */
  readonly value: number;
}

export function AvoxaProgressBar({ label, value }: AvoxaProgressBarProps) {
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
      <div className="h-[3px] bg-[var(--border-hairline)]">
        <div
          className="h-full bg-[var(--accent-moss)] transition-all duration-300 motion-reduce:transition-none"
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
