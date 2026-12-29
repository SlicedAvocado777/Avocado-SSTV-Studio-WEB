import { useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';

interface HorizontalResizeHandleProps {
  readonly value: number;
  readonly min: number;
  readonly max: number;
  readonly defaultValue: number;
  readonly ariaLabel: string;
  readonly onChange: (nextPx: number) => void;
  readonly onCommit?: (finalPx: number) => void;
}

/**
 * Compact vertical-height drag handle (horizontal divider) used on desktop workspaces.
 * Drag vertically to resize, double-click or press Home/Enter to reset, or use ArrowUp/ArrowDown.
 */
export function HorizontalResizeHandle({
  value,
  min,
  max,
  defaultValue,
  ariaLabel,
  onChange,
  onCommit,
}: HorizontalResizeHandleProps) {
  const [dragging, setDragging] = useState(false);

  const clamp = (px: number) => Math.round(Math.max(min, Math.min(max, px)));

  const handlePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const startY = e.clientY;
    const startValue = value;
    setDragging(true);

    const prevCursor = document.body.style.cursor;
    const prevSelect = document.body.style.userSelect;
    document.body.style.cursor = 'row-resize';
    document.body.style.userSelect = 'none';

    let latest = startValue;
    const handleMove = (ev: PointerEvent) => {
      latest = clamp(startValue + (ev.clientY - startY));
      onChange(latest);
    };
    const handleUp = () => {
      setDragging(false);
      document.body.style.cursor = prevCursor;
      document.body.style.userSelect = prevSelect;
      onCommit?.(latest);
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
      window.removeEventListener('pointercancel', handleUp);
    };

    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
    window.addEventListener('pointercancel', handleUp);
  };

  return (
    <div
      role="separator"
      aria-orientation="horizontal"
      aria-label={ariaLabel}
      aria-valuemin={Math.round(min)}
      aria-valuemax={Math.round(max)}
      aria-valuenow={Math.round(value)}
      tabIndex={0}
      data-w95-hsplit="true"
      data-dragging={dragging ? 'true' : undefined}
      onPointerDown={handlePointerDown}
      onDoubleClick={() => {
        const next = clamp(defaultValue);
        onChange(next);
        onCommit?.(next);
      }}
      onKeyDown={(e) => {
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          const next = clamp(value + 20);
          onChange(next);
          onCommit?.(next);
        } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          const next = clamp(value - 20);
          onChange(next);
          onCommit?.(next);
        } else if (e.key === 'Home' || e.key === 'Enter') {
          e.preventDefault();
          const next = clamp(defaultValue);
          onChange(next);
          onCommit?.(next);
        }
      }}
      className="group flex h-3 w-full cursor-row-resize select-none items-center justify-center focus:outline-none"
    >
      <span
        aria-hidden="true"
        className={`relative flex h-[1px] w-full items-center justify-center transition-colors ${
          dragging
            ? 'bg-[var(--accent-moss)]'
            : 'bg-[var(--border-hairline)] group-hover:bg-[var(--accent-moss)] group-focus-visible:bg-[var(--accent-moss)]'
        }`}
      >
        <span
          className={`h-[3px] w-9 rounded-[1px] transition-opacity ${
            dragging
              ? 'bg-[var(--accent-moss)] opacity-100'
              : 'bg-[var(--ink-secondary)] opacity-45 group-hover:opacity-90 group-focus-visible:opacity-100'
          }`}
        />
      </span>
    </div>
  );
}
