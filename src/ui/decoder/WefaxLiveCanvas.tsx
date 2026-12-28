import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import type { MouseEvent } from 'react';
import type { WefaxScanLinePatch } from '../../audio';
import { WEFAX_MAX_LINES } from '../../dsp';
import type { ImageBuffer } from '../../dsp';
import type { LivePreviewMode } from '../../settings';
import { mapClientPointToImageCoords } from './canvasCoords';

const BLOCK_ROWS = 256;
const CANVAS_BG = '#232220';

export interface WefaxLiveCanvasHandle {
  resetCanvas: (width: number) => void;
  paintImage: (image: ImageBuffer) => void;
}

interface WefaxLiveCanvasProps {
  readonly width: number;
  readonly currentLine: number;
  readonly autoScroll: boolean;
  readonly previewMode: LivePreviewMode;
  readonly tapAlignActive: boolean;
  readonly maxHeightCss: string;
  readonly badgeText: string | null;
  readonly badgeTone: 'neutral' | 'moss' | 'terracotta';
  readonly offlineProgress: number | null;
  readonly offlineProgressText: string;
  readonly tapHintText: string;
  readonly subscribeScanPatch: (listener: (patch: WefaxScanLinePatch) => void) => () => void;
  readonly subscribeCanvasReset: (listener: (width: number) => void) => () => void;
  readonly onTapPixelX: (pixelX: number, imageWidth: number) => void;
}

/**
 * High-performance long-chart WEFAX Canvas:
 * - Pre-allocates and grows canvas height strictly in 256-row blocks (never per-line resize!)
 * - Renders incoming grayscale scanlines incrementally via local `putImageData` patches
 * - Auto-scrolls vertically to follow new scanlines without jank on mobile Safari/Chrome
 * - Computes exact `object-fit: contain` image coordinates for Tap-to-Align Left Edge
 */
export const WefaxLiveCanvas = forwardRef<WefaxLiveCanvasHandle, WefaxLiveCanvasProps>(
  function WefaxLiveCanvas(
    {
      width,
      currentLine,
      autoScroll,
      previewMode,
      tapAlignActive,
      maxHeightCss,
      badgeText,
      badgeTone,
      offlineProgress,
      offlineProgressText,
      tapHintText,
      subscribeScanPatch,
      subscribeCanvasReset,
      onTapPixelX,
    },
    ref,
  ) {
    const scrollBoxRef = useRef<HTMLDivElement | null>(null);
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const shiftScratchRef = useRef<HTMLCanvasElement | null>(null);
    const autoScrollRef = useRef(autoScroll);
    autoScrollRef.current = autoScroll;
    const previewModeRef = useRef<LivePreviewMode>(previewMode);
    previewModeRef.current = previewMode;

    const getShiftScratch = (w: number, h: number): HTMLCanvasElement => {
      if (!shiftScratchRef.current) {
        shiftScratchRef.current = document.createElement('canvas');
      }
      const scratch = shiftScratchRef.current;
      if (scratch.width !== w || scratch.height !== h) {
        scratch.width = w;
        scratch.height = h;
      }
      return scratch;
    };

    const resetBackingCanvas = (targetW: number) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      canvas.width = Math.max(1, targetW);
      canvas.height = BLOCK_ROWS;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.fillStyle = CANVAS_BG;
        ctx.fillRect(0, 0, canvas.width, canvas.height);
      }
      if (scrollBoxRef.current) {
        scrollBoxRef.current.scrollTop =
          previewModeRef.current === 'waterfall-up' ? scrollBoxRef.current.scrollHeight : 0;
      }
    };

    const ensureCanvasBlockHeight = (
      targetW: number,
      neededRows: number,
      anchorBottom = false,
    ) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const safeNeeded = Math.min(WEFAX_MAX_LINES, Math.max(BLOCK_ROWS, neededRows));
      if (canvas.width !== targetW) {
        resetBackingCanvas(targetW);
      }
      if (canvas.height >= safeNeeded) return;

      const prevH = canvas.height;
      const nextH = Math.min(
        WEFAX_MAX_LINES,
        Math.ceil(safeNeeded / BLOCK_ROWS) * BLOCK_ROWS,
      );

      // Preserve existing rows via offscreen snapshot once per 256-row block expansion
      const snapshot = document.createElement('canvas');
      snapshot.width = canvas.width;
      snapshot.height = prevH;
      const sctx = snapshot.getContext('2d');
      if (sctx) {
        sctx.drawImage(canvas, 0, 0);
      }

      canvas.height = nextH;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.fillStyle = CANVAS_BG;
        ctx.fillRect(0, 0, canvas.width, nextH);
        ctx.drawImage(snapshot, 0, anchorBottom ? nextH - prevH : 0);
      }
    };

    useImperativeHandle(ref, () => ({
      resetCanvas(w: number) {
        resetBackingCanvas(w);
      },
      paintImage(img: ImageBuffer) {
        const canvas = canvasRef.current;
        if (!canvas || img.width <= 0 || img.height <= 0) return;
        const targetH = Math.max(1, img.height);
        if (canvas.width !== img.width || canvas.height !== targetH) {
          canvas.width = img.width;
          canvas.height = targetH;
        }
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.putImageData(
          new ImageData(new Uint8ClampedArray(img.data), img.width, img.height),
          0,
          0,
        );
      },
    }));

    // Initialize blank first 256-row block on mount
    useEffect(() => {
      resetBackingCanvas(width);
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // Reset on fresh WEFAX decode start / IOC width change
    useEffect(() => {
      return subscribeCanvasReset((nextW) => {
        resetBackingCanvas(nextW);
      });
    }, [subscribeCanvasReset]);

    // Incremental local putImageData for incoming WEFAX patches (supports Scanline, Waterfall Up & Down)
    useEffect(() => {
      return subscribeScanPatch((patch) => {
        const canvas = canvasRef.current;
        if (!canvas || patch.rowCount <= 0 || patch.width <= 0) return;

        const mode = previewModeRef.current;
        const neededRows = patch.startRow + patch.rowCount;
        ensureCanvasBlockHeight(patch.width, neededRows, mode === 'waterfall-up');

        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        const pxCount = patch.width * patch.rowCount;
        const rgba = new Uint8ClampedArray(pxCount * 4);
        if (patch.color && patch.rgb) {
          const rgb = patch.rgb;
          for (let i = 0, s = 0, o = 0; i < pxCount; i++, s += 3, o += 4) {
            rgba[o] = rgb[s];
            rgba[o + 1] = rgb[s + 1];
            rgba[o + 2] = rgb[s + 2];
            rgba[o + 3] = 255;
          }
        } else if (patch.grayscale) {
          const gray = patch.grayscale;
          for (let i = 0, o = 0; i < pxCount; i++, o += 4) {
            const v = gray[i];
            rgba[o] = v;
            rgba[o + 1] = v;
            rgba[o + 2] = v;
            rgba[o + 3] = 255;
          }
        } else {
          return;
        }

        if (mode === 'scanline') {
          ctx.putImageData(new ImageData(rgba, patch.width, patch.rowCount), 0, patch.startRow);
          if (autoScrollRef.current && scrollBoxRef.current && canvas.height > 0) {
            const box = scrollBoxRef.current;
            const renderedH = canvas.clientHeight;
            const latestY = ((patch.startRow + patch.rowCount) / canvas.height) * renderedH;
            const desiredBottom = latestY + 24;
            if (desiredBottom > box.scrollTop + box.clientHeight) {
              box.scrollTop = Math.max(0, desiredBottom - box.clientHeight);
            }
          }
          return;
        }

        const w = canvas.width;
        const h = canvas.height;

        // mode === 'waterfall-up': newest scanlines enter from bottom and push older rows upward
        if (patch.isFullRedraw) {
          ctx.fillStyle = CANVAS_BG;
          ctx.fillRect(0, 0, w, h);
          const yDst = Math.max(0, h - patch.rowCount);
          ctx.putImageData(new ImageData(rgba, patch.width, patch.rowCount), 0, yDst);
        } else {
          const shift = Math.min(h, patch.rowCount);
          if (shift < h) {
            const scratch = getShiftScratch(w, h);
            const sctx = scratch.getContext('2d');
            if (sctx) {
              sctx.drawImage(canvas, 0, 0);
              ctx.fillStyle = CANVAS_BG;
              ctx.fillRect(0, 0, w, h);
              ctx.drawImage(scratch, 0, shift, w, h - shift, 0, 0, w, h - shift);
            }
          }
          const srcRowOffset = patch.rowCount - shift;
          const patchSlice =
            srcRowOffset > 0 ? rgba.subarray(srcRowOffset * w * 4) : rgba;
          ctx.putImageData(new ImageData(new Uint8ClampedArray(patchSlice), w, shift), 0, h - shift);
        }
        if (autoScrollRef.current && scrollBoxRef.current) {
          scrollBoxRef.current.scrollTop = scrollBoxRef.current.scrollHeight;
        }
      });
    }, [subscribeScanPatch]);

    const handleCanvasClick = (e: MouseEvent<HTMLCanvasElement>) => {
      if (!tapAlignActive) return;
      const canvas = canvasRef.current;
      if (!canvas || canvas.width <= 0 || canvas.height <= 0) return;
      const rect = canvas.getBoundingClientRect();
      const mapped = mapClientPointToImageCoords(
        e.clientX,
        e.clientY,
        rect,
        canvas.width,
        canvas.height,
      );
      if (!mapped.inside) return;
      onTapPixelX(mapped.x, canvas.width);
    };

    const badgeStyle =
      badgeTone === 'moss'
        ? 'border-[var(--accent-moss)] text-[var(--accent-moss-text)]'
        : badgeTone === 'terracotta'
          ? 'border-[var(--accent-terracotta)] text-[var(--accent-terracotta-text)]'
          : 'border-[var(--border-hairline)] text-[var(--ink-secondary)]';

    const progressPct = Math.min(100, (currentLine / WEFAX_MAX_LINES) * 100);

    return (
      <div className="space-y-1.5">
        {tapAlignActive && (
          <div className="border border-[var(--accent-moss)] bg-[var(--bg-linen)] px-3 py-1.5 text-xs text-[var(--accent-moss-text)]">
            {tapHintText}
          </div>
        )}

        <div
          data-w95-canvas-frame="true"
          className="relative border border-[var(--border-hairline)] bg-[var(--ink-deep-canvas)]"
        >
          <div
            ref={scrollBoxRef}
            className="w-full overflow-y-auto"
            style={{ maxHeight: maxHeightCss }}
          >
            <canvas
              ref={canvasRef}
              onClick={handleCanvasClick}
              className={`block w-full h-auto object-contain ${
                tapAlignActive ? 'cursor-crosshair' : ''
              }`}
            />
          </div>

          {badgeText && (
            <div className="pointer-events-none absolute left-2 top-2">
              <span
                className={`rounded-[2px] border bg-[var(--bg-paper)] px-2 py-0.5 text-[10px] tracking-wider ${badgeStyle}`}
              >
                {badgeText}
              </span>
            </div>
          )}

          {offlineProgress !== null && (
            <div className="absolute inset-0 flex flex-col items-center justify-center bg-[var(--ink-deep-canvas)]/85 px-6 text-[var(--accent-on-solid)]">
              <div className="mb-2 text-xs tracking-wider tabular-nums">
                {offlineProgressText}
              </div>
              <div className="h-[2px] w-48 bg-[var(--ink-secondary)]">
                <div
                  className="h-full bg-[var(--accent-on-solid)]"
                  style={{ width: `${Math.round(offlineProgress * 100)}%` }}
                />
              </div>
            </div>
          )}
        </div>

        {/* Hairline Long-Chart Capacity Bar */}
        <div
          data-w95-progress-track="true"
          className="h-[2px] w-full bg-[var(--border-hairline)]"
        >
          <div
            data-w95-progress-fill="true"
            className="h-full bg-[var(--accent-moss)] transition-all duration-150"
            style={{ width: `${progressPct}%` }}
          />
        </div>
      </div>
    );
  },
);
