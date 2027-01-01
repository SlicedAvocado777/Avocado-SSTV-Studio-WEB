import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties, PointerEvent, RefObject, SyntheticEvent } from 'react';

/** How long the preview stays after the last change. */
const LINGER_MS = 1000;
const MAX_HEIGHT_SHARE = 0.4;
/** Distance to the screen edge, and padding plus border of the preview box. */
const MARGIN_PX = 8;
const FRAME_PX = 10;
/** Label and value above a slider, which should stay visible too. */
const LABEL_PX = 44;

interface FloatingPreview {
  readonly box: CSSProperties;
  readonly picture: CSSProperties;
  /** Height of the gap the box leaves in the page. */
  readonly slotHeight: number;
}

/**
 * On phones the preview lies far above the controls. While a value changes, this lifts it over the page, away from
 * the control in use, and puts it back shortly after the finger has left.
 */
export function useFloatingPreview(boxRef: RefObject<HTMLElement | null>, aspect: number) {
  const slotRef = useRef<HTMLDivElement | null>(null);
  const [floating, setFloating] = useState<FloatingPreview | null>(null);
  const controlRef = useRef<Element | null>(null);
  const heldRef = useRef(false);
  const timerRef = useRef(0);
  const scrollRef = useRef({ left: 0, top: 0 });

  const hide = useCallback(() => {
    window.clearTimeout(timerRef.current);
    setFloating(null);
  }, []);

  const hideLater = useCallback(() => {
    window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(hide, LINGER_MS);
  }, [hide]);

  useEffect(() => () => window.clearTimeout(timerRef.current), []);

  // A zoomed preview keeps the part it showed
  const isFloating = floating !== null;
  useLayoutEffect(() => {
    if (!isFloating) boxRef.current?.scrollTo(scrollRef.current);
  }, [boxRef, isFloating]);

  /** Call after each change of a value. */
  const show = () => {
    const box = boxRef.current;
    const slot = slotRef.current ?? box;
    if (!box || !slot) return;
    window.clearTimeout(timerRef.current);
    const { top, bottom, left, width, height } = slot.getBoundingClientRect();
    const visible = Math.min(bottom, window.innerHeight) - Math.max(top, 0);
    const control = controlRef.current?.getBoundingClientRect();
    const sideBySide = control !== undefined && control.left >= left + width;
    if (!slotRef.current && (sideBySide || visible > height * 0.6)) return;

    if (!slotRef.current) scrollRef.current = { left: box.scrollLeft, top: box.scrollTop };
    const maxHeight = window.innerHeight * MAX_HEIGHT_SHARE - FRAME_PX;
    const pictureWidth = Math.min(width - FRAME_PX, maxHeight * aspect);
    const boxHeight = pictureWidth / aspect + FRAME_PX;
    const edge = (control?.top ?? Infinity) - LABEL_PX < boxHeight + MARGIN_PX ? 'bottom' : 'top';
    setFloating({
      box: {
        position: 'fixed',
        zIndex: 45, // above the page, below messages and dialogs
        [edge]: `calc(env(safe-area-inset-${edge}, 0px) + ${MARGIN_PX}px)`,
        left,
        width,
        height: boxHeight,
        margin: 0,
        padding: 4,
        overflow: 'hidden',
      },
      picture: { width: pictureWidth, height: pictureWidth / aspect, flexShrink: 0 },
      slotHeight: height,
    });
    if (!heldRef.current) hideLater();
  };

  const onPointerDownCapture = ({ target, pointerType }: PointerEvent<HTMLElement>) => {
    controlRef.current = target as Element;
    if (!(target instanceof HTMLInputElement) || target.type !== 'range') return;
    heldRef.current = true;
    // The browser may cancel the pointer of a finger that is still on the slider
    const ends = pointerType === 'touch' ? ['touchend', 'touchcancel'] : ['pointerup', 'pointercancel'];
    const release = () => {
      heldRef.current = false;
      hideLater();
      for (const type of ends) window.removeEventListener(type, release, true);
    };
    for (const type of ends) window.addEventListener(type, release, true);
  };

  const onFocusCapture = ({ target }: SyntheticEvent<HTMLElement>) => {
    controlRef.current = target as Element;
  };

  return { floating, slotRef, show, hide, controlEvents: { onPointerDownCapture, onFocusCapture } };
}
