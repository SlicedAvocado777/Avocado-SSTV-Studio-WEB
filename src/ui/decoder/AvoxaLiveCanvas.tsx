import { useEffect, useRef, useState } from 'react';
import type { AvoxaLivePicture } from '../../audio';
import type { AvoxaDecoderStatus, ImageBuffer } from '../../dsp';
import { formatMessage, useI18n } from '../../i18n';
import { AvoxaProgressBar } from './AvoxaProgressBar';

const CANVAS_BG = '#232220';

interface AvoxaLiveCanvasProps {
  readonly status: AvoxaDecoderStatus;
  readonly maxHeightCss: string;
  readonly offlineProgress: number | null;
  /** Finished share (`0..1`) of the final version of the picture shown; `null` = nothing to wait for. */
  readonly restoreProgress: number | null;
  /** Cross-fade from each picture to the next instead of replacing it at once. */
  readonly smoothTransition: boolean;
  /** Calls back with every sharper picture, `null` when a new transmission starts. */
  readonly subscribePicture: (
    listener: (picture: AvoxaLivePicture | null) => void,
  ) => () => void;
}

export function isAvoxaReceiving(status: AvoxaDecoderStatus): boolean {
  return status.stage !== 'idle' && status.stage !== 'complete';
}

function paint(canvas: HTMLCanvasElement | null, image: ImageBuffer): void {
  const ctx = canvas?.getContext('2d');
  if (!canvas || !ctx) return;
  if (canvas.width !== image.width || canvas.height !== image.height) {
    canvas.width = image.width;
    canvas.height = image.height;
  }
  ctx.putImageData(new ImageData(new Uint8ClampedArray(image.data), image.width, image.height), 0, 0);
}

/** Live AVOXA picture: every update replaces the whole image with a sharper one. */
export function AvoxaLiveCanvas({
  status,
  maxHeightCss,
  offlineProgress,
  restoreProgress,
  smoothTransition,
  subscribePicture,
}: AvoxaLiveCanvasProps) {
  const { t } = useI18n();
  const baseRef = useRef<HTMLCanvasElement | null>(null);
  const topRef = useRef<HTMLCanvasElement | null>(null);
  const smoothTransitionRef = useRef(smoothTransition);
  smoothTransitionRef.current = smoothTransition;
  const [size, setSize] = useState({ width: 4, height: 3 });

  useEffect(() => {
    if (status.width > 0) setSize({ width: status.width, height: status.height });
  }, [status.width, status.height]);

  useEffect(
    () =>
      subscribePicture((picture) => {
        const base = baseRef.current;
        const top = topRef.current;
        if (!base || !top) return;
        if (!picture) {
          for (const canvas of [base, top]) {
            canvas.getContext('2d')?.clearRect(0, 0, canvas.width, canvas.height);
          }
          return;
        }

        const { image } = picture;
        setSize({ width: image.width, height: image.height });
        if (!smoothTransitionRef.current) {
          top.style.transition = 'none';
          top.style.opacity = '1';
          paint(top, image);
          return;
        }
        // The picture shown so far moves to the back, the new one fades in above it
        if (base.width !== image.width || base.height !== image.height) {
          base.width = image.width;
          base.height = image.height;
        }
        base.getContext('2d')?.drawImage(top, 0, 0, image.width, image.height);
        top.style.transition = 'none';
        top.style.opacity = '0';
        paint(top, image);
        void top.offsetWidth; // apply opacity 0 before the transition starts
        top.style.transition = '';
        top.style.opacity = '1';
      }),
    [subscribePicture],
  );

  const receiving = isAvoxaReceiving(status);
  const caption =
    receiving && status.mode
      ? `${status.mode.name} · ${status.width}×${status.height} · ${formatMessage(t.avoxa.remaining, {
          seconds: Math.ceil(status.remainingMs / 1000),
        })}`
      : null;
  return (
    <div className="space-y-1.5">
      <div
        data-w95-canvas-frame="true"
        className="relative mx-auto overflow-hidden border border-[var(--border-hairline)]"
        style={{
          aspectRatio: `${size.width} / ${size.height}`,
          width: `min(100%, calc(${maxHeightCss} * ${(size.width / size.height).toFixed(4)}))`,
          maxHeight: maxHeightCss,
          backgroundColor: CANVAS_BG,
        }}
      >
        <div className="relative h-full w-full overflow-hidden">
          <canvas ref={baseRef} aria-hidden="true" className="absolute inset-0 h-full w-full" />
          <canvas
            ref={topRef}
            role="img"
            aria-label={t.avoxa.rxTitle}
            className="absolute inset-0 h-full w-full transition-opacity duration-500 motion-reduce:transition-none"
          />

          {status.stage === 'preamble' && (
            <div className="absolute inset-0 flex items-center justify-center text-xs tracking-wider text-[var(--accent-on-solid)]">
              {t.avoxa.stateLocked}
            </div>
          )}

          {offlineProgress !== null && (
            <div className="absolute inset-0 flex items-center justify-center bg-[var(--ink-deep-canvas)]/85 text-xs tracking-wider tabular-nums text-[var(--accent-on-solid)]">
              {formatMessage(t.decoder.offlineDecoding, { pct: Math.round(offlineProgress * 100) })}
            </div>
          )}
        </div>
      </div>

      {/* Below the picture, never on it: callsigns are often in the corners */}
      <p className="min-h-4 text-[11px] tracking-wider tabular-nums text-[var(--accent-moss-text)]">{caption}</p>

      {offlineProgress !== null ? (
        <AvoxaProgressBar key="offline" label={t.avoxa.stepPicture} value={offlineProgress} />
      ) : restoreProgress !== null && !receiving ? (
        <AvoxaProgressBar key="restore" label={t.avoxa.restoring} value={restoreProgress} />
      ) : (
        <AvoxaProgressBar key="receive" label={t.avoxa.stepPicture} value={status.pictureProgress} animated />
      )}
    </div>
  );
}
