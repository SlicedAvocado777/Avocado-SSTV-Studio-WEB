import { RotateCcw } from 'lucide-react';
import type { AvoxaDecoderStatus } from '../../dsp';
import { useI18n } from '../../i18n';
import { isAvoxaReceiving } from './AvoxaLiveCanvas';

const signed = (value: number, digits: number): string =>
  `${value >= 0 ? '+' : ''}${value.toFixed(digits)}`;

export function AvoxaTelemetryStrip({ status }: { readonly status: AvoxaDecoderStatus }) {
  const { t } = useI18n();
  const receiving = isAvoxaReceiving(status);
  const stateText =
    status.stage === 'idle'
      ? t.avoxa.stateIdle
      : status.stage === 'preamble'
        ? t.avoxa.stateLocked
        : status.stage === 'complete'
          ? t.avoxa.stateComplete
          : t.avoxa.stateReceiving;
  const isAnalog = status.mode?.analogCutoff !== undefined;
  const measured = status.mode !== null && status.stage !== 'preamble';
  const cells = [
    {
      label: t.avoxa.telemetryMode,
      value: status.mode
        ? `${status.mode.shortName} (${status.width}×${status.height})`
        : t.decoder.telemetryIdle,
    },
    { label: t.decoder.telemetryRxState, value: stateText, dot: true },
    {
      label: isAnalog ? t.avoxa.stepPicture : t.avoxa.telemetryDetail,
      value: isAnalog
        ? `${Math.round(status.l0Progress * 100)}%`
        : status.mode
          ? `${status.validL1Tiles} / ${status.totalL1Tiles}`
          : '--',
    },
    {
      label: t.avoxa.telemetrySnr,
      value: measured
        ? `${status.estimatedSnrDb.toFixed(0)} dB · ${signed(status.frequencyOffsetHz, 1)} Hz · ${signed(status.clockDriftPpm, 0)} ppm`
        : '--',
    },
  ];

  return (
    <div className="grid grid-cols-2 gap-2.5 border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-2.5 text-xs sm:grid-cols-4">
      {cells.map(({ label, value, dot }) => (
        <div key={label} className="min-w-0">
          <div className="text-[10px] tracking-wider text-[var(--ink-secondary)]">{label}</div>
          <div
            role={dot ? 'status' : undefined}
            className="mt-0.5 flex items-center gap-1.5 font-medium text-[var(--ink-primary)] tabular-nums"
          >
            {dot && (
              <span
                className="inline-block h-2 w-2 shrink-0 rounded-[1px]"
                style={{
                  backgroundColor: receiving ? 'var(--accent-moss)' : 'var(--border-hairline)',
                }}
              />
            )}
            <span>{value}</span>
          </div>
        </div>
      ))}
    </div>
  );
}

interface AvoxaReceiveControlsProps {
  readonly status: AvoxaDecoderStatus;
  readonly showCoverage: boolean;
  readonly onChangeShowCoverage: (show: boolean) => void;
  readonly autoSave: boolean;
  readonly onChangeAutoSave: (enabled: boolean) => void;
  readonly autoRestore: boolean;
  readonly onChangeAutoRestore: (enabled: boolean) => void;
  readonly onReset: () => void;
  /** Opens the latest AVOXA picture on the Adjust page, if there is one. */
  readonly onOpenLatest: (() => void) | null;
}

export function AvoxaReceiveControls({
  status,
  showCoverage,
  onChangeShowCoverage,
  autoSave,
  onChangeAutoSave,
  autoRestore,
  onChangeAutoRestore,
  onReset,
  onOpenLatest,
}: AvoxaReceiveControlsProps) {
  const { t } = useI18n();
  return (
    <div className="space-y-2.5 border-t border-[var(--border-hairline)] pt-3">
      <div className="space-y-1 text-[11px] leading-relaxed text-[var(--ink-secondary)]">
        <p className="text-xs font-medium tracking-wider text-[var(--ink-primary)]">
          {t.avoxa.rxControlsTitle}
        </p>
        <p>{t.avoxa.rxHint}</p>
        {status.lateJoin && (
          <p className="text-[var(--accent-terracotta-text)]">{t.avoxa.lateJoinHint}</p>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-1.5 text-[var(--ink-primary)]">
            <input
              type="checkbox"
              checked={showCoverage}
              onChange={(e) => onChangeShowCoverage(e.target.checked)}
              className="accent-[var(--accent-moss)]"
            />
            {t.avoxa.coverageLabel}
          </label>
          <label className="flex items-center gap-1.5 text-[var(--ink-primary)]">
            <input
              type="checkbox"
              checked={autoSave}
              onChange={(e) => onChangeAutoSave(e.target.checked)}
              className="accent-[var(--accent-moss)]"
            />
            {t.decoder.autoSave}
          </label>
          <label className="flex items-center gap-1.5 text-[var(--ink-primary)]">
            <input
              type="checkbox"
              checked={autoRestore}
              onChange={(e) => onChangeAutoRestore(e.target.checked)}
              className="accent-[var(--accent-moss)]"
            />
            {t.avoxa.autoRestoreLabel}
          </label>
          {onOpenLatest && (
            <button
              type="button"
              onClick={onOpenLatest}
              className="text-xs text-[var(--ink-secondary)] underline hover:text-[var(--ink-primary)]"
            >
              {t.decoder.openFullView}
            </button>
          )}
        </div>
        <button
          type="button"
          onClick={onReset}
          className="touch-target flex items-center gap-1 px-2 text-xs text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
        >
          <RotateCcw size={13} strokeWidth={1.4} />
          {t.decoder.reset}
        </button>
      </div>
    </div>
  );
}
