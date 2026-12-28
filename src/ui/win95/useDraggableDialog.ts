import { useCallback, useEffect, useRef, useState } from 'react';
import type { CSSProperties, PointerEvent as ReactPointerEvent } from 'react';

interface DragPos {
  readonly x: number;
  readonly y: number;
}

/**
 * Allows dragging a Win95 dialog window freely by grabbing its title bar.
 */
export function useDraggableDialog(enabled: boolean, resetKey?: unknown) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<DragPos | null>(null);

  useEffect(() => {
    setPos(null);
  }, [enabled, resetKey]);

  const onTitlePointerDown = useCallback(
    (e: ReactPointerEvent<HTMLElement>) => {
      if (!enabled || e.button !== 0) return;
      if ((e.target as HTMLElement | null)?.closest('button')) return;
      const el = dialogRef.current;
      if (!el) return;
      e.preventDefault();

      const rect = el.getBoundingClientRect();
      const dx = e.clientX - rect.left;
      const dy = e.clientY - rect.top;
      setPos({ x: Math.round(rect.left), y: Math.round(rect.top) });

      const handleMove = (ev: PointerEvent) => {
        const vw = window.innerWidth || 1280;
        const vh = window.innerHeight || 800;
        const mw = el.offsetWidth || 320;
        const x = Math.round(Math.max(40 - mw, Math.min(vw - 40, ev.clientX - dx)));
        const y = Math.round(Math.max(0, Math.min(vh - 60, ev.clientY - dy)));
        setPos({ x, y });
      };

      const handleUp = () => {
        window.removeEventListener('pointermove', handleMove);
        window.removeEventListener('pointerup', handleUp);
        window.removeEventListener('pointercancel', handleUp);
      };

      window.addEventListener('pointermove', handleMove);
      window.addEventListener('pointerup', handleUp);
      window.addEventListener('pointercancel', handleUp);
    },
    [enabled],
  );

  const dragStyle: CSSProperties | undefined = pos
    ? {
        position: 'fixed',
        left: `${pos.x}px`,
        top: `${pos.y}px`,
        margin: 0,
        transform: 'none',
      }
    : undefined;

  return { dialogRef, dragStyle, onTitlePointerDown };
}
