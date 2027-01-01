import { ChevronLeft, ChevronRight, Crosshair, Scissors, Trash2 } from 'lucide-react';
import type { RowShift } from '../../dsp';
import { formatMessage, useI18n } from '../../i18n';
import type { ImageRotationDeg } from '../../settings';
import { NumericAdjustInput, roundToDecimals } from '../decoder/NumericAdjustInput';

const STEP_BUTTON =
  'touch-target flex shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] text-[var(--ink-primary)] hover:bg-[var(--bg-linen)] disabled:opacity-50';

interface TearRepairPanelProps {
  readonly shifts: readonly RowShift[];
  readonly activeIndex: number;
  /** Range whose rows are being picked on the preview. */
  readonly pickingIndex: number | null;
  readonly rowCount: number;
  readonly offsetLimitMs: number;
  readonly offsetStepMs: number;
  readonly disabled: boolean;
  /** Missing where lines are never tracked one by one (WEFAX). */
  readonly straighten?: { readonly checked: boolean; readonly disabled: boolean };
  readonly toShownRow: (row: number) => number;
  readonly onStraightenChange: (straighten: boolean) => void;
  readonly onAdd: () => void;
  readonly onRemove: (index: number) => void;
  readonly onActivate: (index: number) => void;
  readonly onTogglePick: (index: number) => void;
  /** Rows as they appear on screen, 0-based. */
  readonly onRowsChange: (index: number, firstShown: number, lastShown: number) => void;
  readonly onOffsetChange: (index: number, offsetMs: number, interactive: boolean) => void;
  readonly onSliderRelease: () => void;
}

/** Shifts ranges of rows sideways to close tears that reception left in the picture. */
export function TearRepairPanel({
  shifts,
  activeIndex,
  pickingIndex,
  rowCount,
  offsetLimitMs,
  offsetStepMs,
  disabled,
  straighten,
  toShownRow,
  onStraightenChange,
  onAdd,
  onRemove,
  onActivate,
  onTogglePick,
  onRowsChange,
  onOffsetChange,
  onSliderRelease,
}: TearRepairPanelProps) {
  const { t } = useI18n();

  return (
    <div className="space-y-3 border-t border-[var(--border-hairline)] pt-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-medium tracking-wider text-[var(--ink-primary)]">
          {t.adjust.tearTitle}
        </span>
        <button
          type="button"
          disabled={disabled}
          onClick={onAdd}
          className="touch-target flex items-center gap-1.5 rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] px-2.5 text-xs text-[var(--ink-primary)] hover:bg-[var(--bg-linen)] disabled:opacity-50"
        >
          <Scissors size={13} strokeWidth={1.5} className="shrink-0" />
          {t.adjust.tearAddBtn}
        </button>
      </div>

      {straighten && (
        <div className={`space-y-1 ${straighten.disabled ? 'opacity-50' : ''}`}>
          <label className="flex items-center gap-2 text-xs text-[var(--ink-primary)]">
            <input
              type="checkbox"
              checked={straighten.checked}
              disabled={disabled || straighten.disabled}
              onChange={(e) => onStraightenChange(e.target.checked)}
              className="accent-[var(--accent-moss)]"
            />
            {t.adjust.straightenLabel}
          </label>
          <p className="text-[11px] leading-relaxed text-[var(--ink-secondary)]">
            {t.adjust.straightenHint}
          </p>
        </div>
      )}

      {shifts.map((shift, index) => {
        const n = index + 1;
        const first = toShownRow(shift.startRow);
        const last = toShownRow(shift.endRow);
        const picking = pickingIndex === index;
        const offsetLabel = formatMessage(t.adjust.tearOffsetLabel, { n });
        const changeOffset = (offsetMs: number, interactive = false) =>
          onOffsetChange(
            index,
            roundToDecimals(Math.max(-offsetLimitMs, Math.min(offsetLimitMs, offsetMs)), 2),
            interactive,
          );
        return (
          <div
            key={index}
            onPointerDown={() => onActivate(index)}
            onFocus={() => onActivate(index)}
            className={`space-y-2 border-l-2 pl-2.5 ${
              index === activeIndex
                ? 'border-[var(--accent-terracotta)]'
                : 'border-[var(--border-hairline)]'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs tabular-nums">
              <div className="flex flex-wrap items-center gap-1.5 text-[var(--ink-secondary)]">
                <span>{formatMessage(t.adjust.tearRangeLabel, { n })}</span>
                <NumericAdjustInput
                  ariaLabel={formatMessage(t.adjust.tearFirstRowAria, { n })}
                  value={first + 1}
                  min={1}
                  max={rowCount}
                  maxDecimals={0}
                  signed={false}
                  widthClass="w-[48px]"
                  disabled={disabled}
                  onCommit={(row) => onRowsChange(index, row - 1, Math.max(row - 1, last))}
                />
                <span aria-hidden="true">–</span>
                <NumericAdjustInput
                  ariaLabel={formatMessage(t.adjust.tearLastRowAria, { n })}
                  value={last + 1}
                  min={1}
                  max={rowCount}
                  maxDecimals={0}
                  signed={false}
                  widthClass="w-[48px]"
                  disabled={disabled}
                  onCommit={(row) => onRowsChange(index, Math.min(row - 1, first), row - 1)}
                />
              </div>
              <div className="ml-auto flex gap-1.5">
                <button
                  type="button"
                  aria-label={formatMessage(t.adjust.tearPickAria, { n })}
                  title={formatMessage(t.adjust.tearPickAria, { n })}
                  aria-pressed={picking}
                  disabled={disabled}
                  onClick={() => onTogglePick(index)}
                  className={
                    picking
                      ? 'touch-target flex shrink-0 items-center justify-center rounded-[2px] border border-[var(--accent-moss)] bg-[var(--accent-moss)] text-[var(--accent-on-solid)]'
                      : STEP_BUTTON
                  }
                >
                  <Crosshair size={14} strokeWidth={1.5} />
                </button>
                <button
                  type="button"
                  aria-label={formatMessage(t.adjust.tearRemoveAria, { n })}
                  title={formatMessage(t.adjust.tearRemoveAria, { n })}
                  disabled={disabled}
                  onClick={() => onRemove(index)}
                  className={STEP_BUTTON}
                >
                  <Trash2 size={14} strokeWidth={1.5} />
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 text-xs tabular-nums">
              <span className="text-[var(--ink-secondary)]">{offsetLabel}</span>
              <NumericAdjustInput
                ariaLabel={offsetLabel}
                value={shift.offsetMs}
                min={-offsetLimitMs}
                max={offsetLimitMs}
                unit="ms"
                minDecimals={1}
                maxDecimals={2}
                disabled={disabled}
                onCommit={changeOffset}
              />
            </div>
            <div data-shift-offset={index} className="flex items-center gap-1.5">
              <button
                type="button"
                aria-label={t.decoder.phaseLeftAria}
                disabled={disabled}
                onClick={() => changeOffset(shift.offsetMs - offsetStepMs)}
                className={STEP_BUTTON}
              >
                <ChevronLeft size={16} strokeWidth={1.5} />
              </button>
              <input
                aria-label={offsetLabel}
                type="range"
                min={-offsetLimitMs}
                max={offsetLimitMs}
                step={0.01}
                value={shift.offsetMs}
                disabled={disabled}
                onChange={(e) => changeOffset(Number(e.target.value), true)}
                onPointerUp={onSliderRelease}
                onTouchEnd={onSliderRelease}
                onKeyUp={onSliderRelease}
                className="min-w-0 flex-1"
              />
              <button
                type="button"
                aria-label={t.decoder.phaseRightAria}
                disabled={disabled}
                onClick={() => changeOffset(shift.offsetMs + offsetStepMs)}
                className={STEP_BUTTON}
              >
                <ChevronRight size={16} strokeWidth={1.5} />
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
}

interface RowShiftOverlayProps {
  readonly shifts: readonly RowShift[];
  readonly activeIndex: number;
  readonly rowCount: number;
  readonly rotationDeg: ImageRotationDeg;
  /** Where the picture lies in the preview, as fractions of its height (a watermark bar may be around it). */
  readonly pictureTop: number;
  readonly pictureHeight: number;
  readonly toShownRow: (row: number) => number;
}

/** Marks the shifted ranges on the preview. */
export function RowShiftOverlay({
  shifts,
  activeIndex,
  rowCount,
  rotationDeg,
  pictureTop,
  pictureHeight,
  toShownRow,
}: RowShiftOverlayProps) {
  const sideways = rotationDeg === 90 || rotationDeg === 270;
  const reversed = rotationDeg === 90 || rotationDeg === 180;
  const pct = (fraction: number): string => `${(fraction * 100).toFixed(3)}%`;

  return shifts.flatMap((shift, index) => {
    const first = toShownRow(shift.startRow);
    const end = toShownRow(shift.endRow) + 1;
    const bands = first < end ? [[first, end]] : [[first, rowCount], [0, end]];
    return bands.map(([from, to]) => {
      const start = (reversed ? rowCount - to : from) / rowCount;
      const length = (to - from) / rowCount;
      return (
        <div
          key={`${index}-${from}`}
          aria-hidden="true"
          className={`pointer-events-none absolute border-[var(--accent-terracotta)] shadow-[0_0_0_1px_rgba(255,255,255,0.6)] ${
            sideways ? 'border-x' : 'border-y'
          } ${index === activeIndex ? '' : 'opacity-60'}`}
          style={
            sideways
              ? { left: pct(start), width: pct(length), top: pct(pictureTop), height: pct(pictureHeight) }
              : {
                  left: 0,
                  right: 0,
                  top: pct(pictureTop + start * pictureHeight),
                  height: pct(length * pictureHeight),
                }
          }
        >
          <span className="absolute left-0 top-0 bg-[var(--accent-terracotta)] px-1 text-[10px] leading-[14px] text-[var(--accent-on-solid)]">
            {index + 1}
          </span>
        </div>
      );
    });
  });
}
