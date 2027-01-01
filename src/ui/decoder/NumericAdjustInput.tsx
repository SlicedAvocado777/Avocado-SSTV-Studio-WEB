import { useEffect, useRef, useState } from 'react';

/**
 * Rounds a finite number to at most `maxDecimals` fractional digits and normalizes `-0` to `0`.
 */
export function roundToDecimals(value: number, maxDecimals: number): number {
  if (!Number.isFinite(value)) return 0;
  const decimals = Math.max(0, Math.min(6, Math.trunc(maxDecimals)));
  const scale = 10 ** decimals;
  const rounded = Math.round(value * scale) / scale;
  return Object.is(rounded, -0) || rounded === 0 ? 0 : rounded;
}

/**
 * Formats an adjustment number with an explicit `+` sign for positive values,
 * keeping at least `minDecimals` and at most `maxDecimals` fractional digits.
 */
export function formatSignedDecimal(
  value: number,
  minDecimals = 0,
  maxDecimals = 2,
): string {
  const rounded = roundToDecimals(value, maxDecimals);
  const abs = Math.abs(rounded);
  let body = abs.toFixed(maxDecimals);
  if (maxDecimals > minDecimals) {
    // Strip trailing zeros beyond minDecimals
    const dotIdx = body.indexOf('.');
    if (dotIdx !== -1) {
      let end = body.length;
      const minLen = minDecimals > 0 ? dotIdx + 1 + minDecimals : dotIdx;
      while (end > minLen && body[end - 1] === '0') {
        end -= 1;
      }
      if (end === dotIdx + 1 && minDecimals === 0) {
        end = dotIdx;
      }
      body = body.slice(0, end);
    }
  }
  if (rounded > 0) return `+${body}`;
  if (rounded < 0) return `-${body}`;
  return body;
}

/**
 * Parses user-typed decimal text (normalizing full-width CJK digits/signs/decimal points),
 * clamps to `[min, max]`, and rounds to `maxDecimals`. Returns `null` for empty/invalid input.
 */
export function parseClampedDecimal(
  raw: string,
  min: number,
  max: number,
  maxDecimals = 2,
): number | null {
  const normalized = raw
    .trim()
    .replace(/[\uFF10-\uFF19]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/[＋]/g, '+')
    .replace(/[－−–—]/g, '-')
    .replace(/[．，,]/g, '.');

  if (!normalized || !/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(normalized)) {
    return null;
  }

  const parsed = Number(normalized);
  if (!Number.isFinite(parsed)) {
    return null;
  }

  const clamped = Math.max(min, Math.min(max, parsed));
  return roundToDecimals(clamped, maxDecimals);
}

interface NumericAdjustInputProps {
  readonly id?: string;
  readonly ariaLabel: string;
  readonly value: number;
  readonly min: number;
  readonly max: number;
  readonly unit?: string;
  readonly minDecimals?: number;
  readonly maxDecimals?: number;
  /** `false`: no `+` before positive values. */
  readonly signed?: boolean;
  readonly widthClass?: string;
  readonly disabled?: boolean;
  readonly onCommit: (nextValue: number) => void;
}

/**
 * Minimalist inline numeric input that supports negative & decimal numbers cleanly
 * (including CJK full-width characters and iOS keyboards) and commits redraws strictly
 * on Enter or blur.
 */
export function NumericAdjustInput({
  id,
  ariaLabel,
  value,
  min,
  max,
  unit,
  minDecimals = 0,
  maxDecimals = 2,
  signed = true,
  widthClass = 'w-[78px]',
  disabled = false,
  onCommit,
}: NumericAdjustInputProps) {
  const format = (n: number): string => {
    const text = formatSignedDecimal(n, minDecimals, maxDecimals);
    return signed ? text : text.replace('+', '');
  };
  const formatted = format(value);
  const [isEditing, setIsEditing] = useState(false);
  const [draft, setDraft] = useState(formatted);
  const skipNextBlurRef = useRef(false);

  // Sync external slider / button / Auto Slant updates when not actively typing
  useEffect(() => {
    if (!isEditing) {
      setDraft(formatted);
    }
  }, [formatted, isEditing]);

  const commitDraft = () => {
    setIsEditing(false);
    const parsed = parseClampedDecimal(draft, min, max, maxDecimals);
    if (parsed === null) {
      setDraft(formatted);
      return;
    }
    setDraft(format(parsed));
    if (parsed !== roundToDecimals(value, maxDecimals)) {
      onCommit(parsed);
    }
  };

  return (
    <div className="flex items-center gap-1">
      <input
        id={id}
        type="text"
        autoComplete="off"
        spellCheck={false}
        disabled={disabled}
        aria-label={ariaLabel}
        value={isEditing ? draft : formatted}
        onFocus={(e) => {
          skipNextBlurRef.current = false;
          setIsEditing(true);
          setDraft(formatted);
          // Select all on focus so users can immediately type a replacement value
          const target = e.currentTarget;
          window.requestAnimationFrame(() => {
            try {
              target.select();
            } catch {
              // Ignore selection errors if unmounted
            }
          });
        }}
        onChange={(e) => {
          setDraft(e.target.value);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            skipNextBlurRef.current = true;
            commitDraft();
            e.currentTarget.blur();
          } else if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            skipNextBlurRef.current = true;
            setIsEditing(false);
            setDraft(formatted);
            e.currentTarget.blur();
          }
        }}
        onBlur={() => {
          if (skipNextBlurRef.current) {
            skipNextBlurRef.current = false;
            return;
          }
          if (isEditing) {
            commitDraft();
          }
        }}
        className={`${widthClass} rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] px-1.5 py-0.5 text-right font-mono text-xs tabular-nums text-[var(--ink-primary)] focus:border-[var(--accent-moss)] focus:outline-none disabled:opacity-50`}
      />
      {unit && <span className="text-[11px] text-[var(--ink-secondary)]">{unit}</span>}
    </div>
  );
}
