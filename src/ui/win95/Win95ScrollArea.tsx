import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTheme } from '../../theme';

const MOBILE_WIN95_MQ = '(max-width: 1023px)';
const MIN_THUMB_HEIGHT = 24;
const ARROW_TAP_STEP = 44;
const ARROW_HOLD_DELAY_MS = 280;
const ARROW_HOLD_INTERVAL_MS = 50;
const ARROW_HOLD_STEP = 28;
const TRACK_HOLD_DELAY_MS = 320;
const TRACK_HOLD_INTERVAL_MS = 100;

function useIsMobileWin95Viewport(): boolean {
  const [matches, setMatches] = useState<boolean>(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return false;
    return window.matchMedia(MOBILE_WIN95_MQ).matches;
  });

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia(MOBILE_WIN95_MQ);
    const onChange = (e: MediaQueryListEvent) => setMatches(e.matches);
    setMatches(mq.matches);
    if (mq.addEventListener) {
      mq.addEventListener('change', onChange);
      return () => mq.removeEventListener('change', onChange);
    }
    mq.addListener(onChange);
    return () => mq.removeListener(onChange);
  }, []);

  return matches;
}

export interface Win95ScrollAreaProps {
  /** Padding / extra classes applied to the scrollable body container. */
  className?: string;
  /** Optional key that resets scroll position to top when changed (e.g. sheet tab kind). */
  resetKey?: string | number | null;
  children: React.ReactNode;
}

/**
 * Scrollable modal/sheet/drawer body container.
 * - On Desktop or Standard (Light/Dark) themes: renders the exact plain native scroll `<div>`.
 * - On Mobile (<1024px) + AvocadoSSTV 95 theme: keeps 100% native touch scrolling while hiding
 *   iOS Safari's floating scroll indicator and rendering an authentic narrow (14px) interactive
 *   Win9x 3D scrollbar rail on the right (clickable/holdable up/down arrows, page-step track,
 *   and draggable 3D thumb) whenever content overflows.
 */
export function Win95ScrollArea({ className = '', resetKey, children }: Win95ScrollAreaProps) {
  const { isWin95 } = useTheme();
  const isMobileViewport = useIsMobileWin95Viewport();
  const useCustomRail = isWin95 && isMobileViewport;

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const thumbRef = useRef<HTMLDivElement | null>(null);

  const [scrollable, setScrollable] = useState(false);

  // Live metric cache (updated outside React state so scroll events cause zero re-renders)
  const metricsRef = useRef({
    maxScroll: 0,
    thumbH: MIN_THUMB_HEIGHT,
    thumbY: 0,
    maxThumbY: 0,
  });

  // Active thumb drag state
  const dragRef = useRef<{
    pointerId: number;
    startY: number;
    startScrollTop: number;
    maxScroll: number;
    maxThumbY: number;
  } | null>(null);

  // Active press-and-hold timer (arrow buttons or track page-stepping)
  const holdTimerRef = useRef<{
    timeoutId: number | null;
    intervalId: number | null;
  }>({ timeoutId: null, intervalId: null });

  const clearHoldTimers = useCallback(() => {
    const t = holdTimerRef.current;
    if (t.timeoutId !== null) {
      window.clearTimeout(t.timeoutId);
      t.timeoutId = null;
    }
    if (t.intervalId !== null) {
      window.clearInterval(t.intervalId);
      t.intervalId = null;
    }
  }, []);

  useEffect(() => clearHoldTimers, [clearHoldTimers]);

  const syncThumb = useCallback(() => {
    const vp = viewportRef.current;
    const track = trackRef.current;
    const thumb = thumbRef.current;
    if (!vp) return;

    const clientH = vp.clientHeight;
    const scrollH = vp.scrollHeight;
    const maxScroll = Math.max(0, scrollH - clientH);
    const canScroll = maxScroll > 1;

    setScrollable((prev) => (prev === canScroll ? prev : canScroll));

    if (!canScroll || !track || !thumb) {
      metricsRef.current.maxScroll = maxScroll;
      return;
    }

    const trackH = track.clientHeight;
    if (trackH <= 0) return;

    const thumbH = Math.max(
      MIN_THUMB_HEIGHT,
      Math.min(trackH, Math.round((clientH / Math.max(1, scrollH)) * trackH)),
    );
    const maxThumbY = Math.max(0, trackH - thumbH);
    // Clamp ratio to [0, 1] so iOS rubber-band overscroll never pushes the thumb outside the track
    const ratio = maxScroll > 0 ? Math.max(0, Math.min(1, vp.scrollTop / maxScroll)) : 0;
    const thumbY = Math.round(ratio * maxThumbY);

    metricsRef.current = { maxScroll, thumbH, thumbY, maxThumbY };
    thumb.style.height = `${thumbH}px`;
    thumb.style.transform = `translate3d(0, ${thumbY}px, 0)`;
  }, []);

  // Reset scroll to top when switching between sheet tabs if resetKey changes
  useLayoutEffect(() => {
    if (!useCustomRail || resetKey === undefined) return;
    if (viewportRef.current) {
      viewportRef.current.scrollTop = 0;
    }
    syncThumb();
  }, [useCustomRail, resetKey, syncThumb]);

  // Measure immediately once the rail switches from hidden -> visible
  useLayoutEffect(() => {
    if (!useCustomRail) return;
    syncThumb();
  }, [useCustomRail, scrollable, syncThumb]);

  // Observe viewport size, inner content size, and passive native scroll events
  useEffect(() => {
    if (!useCustomRail) return;
    const vp = viewportRef.current;
    const content = contentRef.current;
    if (!vp) return;

    const onScroll = () => syncThumb();
    vp.addEventListener('scroll', onScroll, { passive: true });

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => syncThumb());
      ro.observe(vp);
      if (content) ro.observe(content);
    }

    // Re-check one frame later after fonts/images settle
    const rafId = window.requestAnimationFrame(() => syncThumb());

    return () => {
      vp.removeEventListener('scroll', onScroll);
      ro?.disconnect();
      window.cancelAnimationFrame(rafId);
    };
  }, [useCustomRail, syncThumb]);

  // Arrow button press-and-hold (instant pressed bevel + repeat scroll)
  const startArrowHold = useCallback(
    (dir: -1 | 1, e: React.PointerEvent<HTMLButtonElement>) => {
      e.preventDefault();
      e.stopPropagation();
      e.currentTarget.dataset.pressed = 'true';
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // Ignore if capture is unavailable
      }

      const step = (amount: number) => {
        const vp = viewportRef.current;
        if (!vp) return;
        const maxScroll = Math.max(0, vp.scrollHeight - vp.clientHeight);
        vp.scrollTop = Math.max(0, Math.min(maxScroll, vp.scrollTop + dir * amount));
        syncThumb();
      };

      clearHoldTimers();
      step(ARROW_TAP_STEP);
      holdTimerRef.current.timeoutId = window.setTimeout(() => {
        holdTimerRef.current.intervalId = window.setInterval(() => {
          step(ARROW_HOLD_STEP);
        }, ARROW_HOLD_INTERVAL_MS);
      }, ARROW_HOLD_DELAY_MS);
    },
    [clearHoldTimers, syncThumb],
  );

  const stopArrowHold = useCallback(
    (e: React.PointerEvent<HTMLButtonElement>) => {
      delete e.currentTarget.dataset.pressed;
      clearHoldTimers();
    },
    [clearHoldTimers],
  );

  // Track tap / hold (page up or page down toward tapped position)
  const handleTrackPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.target !== trackRef.current) return;
      e.preventDefault();
      e.stopPropagation();

      const track = trackRef.current;
      const vp = viewportRef.current;
      if (!track || !vp) return;

      try {
        track.setPointerCapture(e.pointerId);
      } catch {
        // Ignore if capture is unavailable
      }

      const tapY = e.clientY - track.getBoundingClientRect().top;

      const pageStep = () => {
        const { thumbY, thumbH, maxScroll } = metricsRef.current;
        if (tapY >= thumbY && tapY <= thumbY + thumbH) {
          clearHoldTimers();
          return;
        }
        const dir = tapY < thumbY ? -1 : 1;
        const delta = Math.max(48, Math.round(vp.clientHeight * 0.85));
        vp.scrollTop = Math.max(0, Math.min(maxScroll, vp.scrollTop + dir * delta));
        syncThumb();
      };

      clearHoldTimers();
      pageStep();
      holdTimerRef.current.timeoutId = window.setTimeout(() => {
        holdTimerRef.current.intervalId = window.setInterval(pageStep, TRACK_HOLD_INTERVAL_MS);
      }, TRACK_HOLD_DELAY_MS);
    },
    [clearHoldTimers, syncThumb],
  );

  const stopTrackHold = useCallback(() => {
    clearHoldTimers();
  }, [clearHoldTimers]);

  // Thumb direct drag via pointer capture
  const handleThumbPointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    const vp = viewportRef.current;
    if (!vp) return;

    syncThumb();
    const { maxScroll, maxThumbY } = metricsRef.current;
    if (maxScroll <= 0 || maxThumbY <= 0) return;

    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore if capture is unavailable
    }

    e.currentTarget.dataset.dragging = 'true';
    dragRef.current = {
      pointerId: e.pointerId,
      startY: e.clientY,
      startScrollTop: vp.scrollTop,
      maxScroll,
      maxThumbY,
    };
  }, [syncThumb]);

  const handleThumbPointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const drag = dragRef.current;
      const vp = viewportRef.current;
      if (!drag || !vp || drag.pointerId !== e.pointerId) return;

      e.preventDefault();
      const dy = e.clientY - drag.startY;
      const nextTop = drag.startScrollTop + (dy / drag.maxThumbY) * drag.maxScroll;
      vp.scrollTop = Math.max(0, Math.min(drag.maxScroll, nextTop));
      syncThumb();
    },
    [syncThumb],
  );

  const handleThumbPointerEnd = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (dragRef.current && dragRef.current.pointerId === e.pointerId) {
      dragRef.current = null;
    }
    delete e.currentTarget.dataset.dragging;
  }, []);

  if (!useCustomRail) {
    return (
      <div
        data-w95-modal-body="true"
        className={`min-h-0 flex-1 overflow-y-auto overscroll-contain ${className}`}
      >
        {children}
      </div>
    );
  }

  return (
    <div className="w95m-scroll-wrap flex min-h-0 flex-1 overflow-hidden">
      <div
        ref={viewportRef}
        data-w95-modal-body="true"
        data-w95-custom-sb="true"
        className={`min-h-0 flex-1 overflow-y-auto overscroll-contain ${className}`}
      >
        <div ref={contentRef} className="flow-root w-full">
          {children}
        </div>
      </div>

      <div
        className="w95m-sb-rail"
        style={{ display: scrollable ? 'flex' : 'none' }}
        aria-hidden="true"
      >
        <button
          type="button"
          tabIndex={-1}
          data-w95-sb-btn="true"
          className="w95m-sb-btn"
          onPointerDown={(e) => startArrowHold(-1, e)}
          onPointerUp={stopArrowHold}
          onPointerCancel={stopArrowHold}
          onLostPointerCapture={stopArrowHold}
        >
          <svg width="7" height="4" viewBox="0 0 7 4" shapeRendering="crispEdges">
            <path fill="currentColor" d="M3 0h1v1H2v1H1v1H0v1h7V3H6V2H5V1H4z" />
          </svg>
        </button>

        <div
          ref={trackRef}
          className="w95m-sb-track"
          onPointerDown={handleTrackPointerDown}
          onPointerUp={stopTrackHold}
          onPointerCancel={stopTrackHold}
          onLostPointerCapture={stopTrackHold}
        >
          <div
            ref={thumbRef}
            className="w95m-sb-thumb"
            onPointerDown={handleThumbPointerDown}
            onPointerMove={handleThumbPointerMove}
            onPointerUp={handleThumbPointerEnd}
            onPointerCancel={handleThumbPointerEnd}
            onLostPointerCapture={handleThumbPointerEnd}
          />
        </div>

        <button
          type="button"
          tabIndex={-1}
          data-w95-sb-btn="true"
          className="w95m-sb-btn"
          onPointerDown={(e) => startArrowHold(1, e)}
          onPointerUp={stopArrowHold}
          onPointerCancel={stopArrowHold}
          onLostPointerCapture={stopArrowHold}
        >
          <svg width="7" height="4" viewBox="0 0 7 4" shapeRendering="crispEdges">
            <path fill="currentColor" d="M0 0h7v1H6v1H5v1H4v1H3V3H2V2H1V1H0z" />
          </svg>
        </button>
      </div>
    </div>
  );
}
