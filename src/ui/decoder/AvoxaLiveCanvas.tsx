import { useEffect, useRef, useState } from 'react';
import type { AvoxaLivePicture } from '../../audio';
import type { AvoxaDecoderStatus, ImageBuffer } from '../../dsp';
import { formatMessage, useI18n } from '../../i18n';

const CANVAS_BG = '#232220';
/** Tint of blocks that only have the blurred base so far. */
const MISSING_BLOCK_RGBA = [198, 96, 74, 110] as const;

interface AvoxaLiveCanvasProps {
  readonly status: AvoxaDecoderStatus;
  readonly showCoverage: boolean;
  readonly isTxMonitor: boolean;
  readonly maxHeightCss: string;
  readonly offlineProgress: number | null;
  /** The final version of the picture shown is still being computed. */
  readonly isRestoring: boolean;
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

/** Live AVOXA picture: every update replaces the whole image with a sharper one in a short cross-fade. */
export function AvoxaLiveCanvas({
  status,
  showCoverage,
  isTxMonitor,
  maxHeightCss,
  offlineProgress,
  isRestoring,
  subscribePicture,
}: AvoxaLiveCanvasProps) {
  const { t } = useI18n();
  const baseRef = useRef<HTMLCanvasElement | null>(null);
  const topRef = useRef<HTMLCanvasElement | null>(null);
  const coverageRef = useRef<HTMLCanvasElement | null>(null);
  const [size, setSize] = useState({ width: 4, height: 3 });

  useEffect(() => {
    if (status.width > 0) setSize({ width: status.width, height: status.height });
  }, [status.width, status.height]);

  useEffect(
    () =>
      subscribePicture((picture) => {
        const base = baseRef.current;
        const top = topRef.current;
        const coverage = coverageRef.current;
        if (!base || !top || !coverage) return;
        if (!picture) {
          for (const canvas of [base, top, coverage]) {
            canvas.getContext('2d')?.clearRect(0, 0, canvas.width, canvas.height);
          }
          return;
        }

        const { image } = picture;
        setSize({ width: image.width, height: image.height });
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

        const { columns, rows, blocks } = picture.coverage;
        const tint = new Uint8ClampedArray(blocks.length * 4);
        blocks.forEach((complete, i) => {
          if (!complete) tint.set(MISSING_BLOCK_RGBA, i * 4);
        });
        paint(coverage, { width: columns, height: rows, data: tint });
      }),
    [subscribePicture],
  );

  const receiving = isAvoxaReceiving(status);
  const caption = isTxMonitor
    ? t.decoder.badgeTxMonitor
    : receiving && status.mode
      ? `${status.mode.name} · ${status.width}×${status.height} · ${formatMessage(t.avoxa.remaining, {
          seconds: Math.ceil(status.remainingMs / 1000),
        })}`
      : isRestoring
        ? t.avoxa.restoring
        : null;
  const layers = status.mode?.analogCutoff
    ? [{ label: t.avoxa.stepPicture, value: status.l0Progress }]
    : [
        { label: t.avoxa.stepBase, value: status.l0Progress },
        {
          label: t.avoxa.stepEdges,
          value: status.totalL1Tiles > 0 ? status.validL1Tiles / status.totalL1Tiles : 0,
        },
        { label: t.avoxa.stepTexture, value: status.l2Progress },
      ];

  return (
    <div className="space-y-1.5">
      <div
        className="relative mx-auto overflow-hidden border border-[var(--border-hairline)]"
        style={{
          aspectRatio: `${size.width} / ${size.height}`,
          width: `min(100%, calc(${maxHeightCss} * ${(size.width / size.height).toFixed(4)}))`,
          maxHeight: maxHeightCss,
          backgroundColor: CANVAS_BG,
        }}
      >
        <canvas ref={baseRef} aria-hidden="true" className="absolute inset-0 h-full w-full" />
        <canvas
          ref={topRef}
          role="img"
          aria-label={t.avoxa.rxTitle}
          className="absolute inset-0 h-full w-full transition-opacity duration-500 motion-reduce:transition-none"
        />
        <canvas
          ref={coverageRef}
          aria-hidden="true"
          className={`pointer-events-none absolute inset-0 h-full w-full ${showCoverage ? '' : 'hidden'}`}
          style={{ imageRendering: 'pixelated' }}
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

      {/* Below the picture, never on it: callsigns are often in the corners */}
      <p
        className={`min-h-4 text-[11px] tracking-wider tabular-nums ${
          isTxMonitor ? 'text-[var(--accent-terracotta-text)]' : 'text-[var(--accent-moss-text)]'
        }`}
      >
        {caption}
      </p>

      {/* Base -> outlines -> texture (or the one analog layer): how much of each has arrived */}
      <div className="grid auto-cols-fr grid-flow-col gap-1.5 text-[10px] tracking-wider text-[var(--ink-secondary)]">
        {layers.map(({ label, value }) => {
          const pct = Math.round(Math.min(1, value) * 100);
          return (
            <div
              key={label}
              role="progressbar"
              aria-label={label}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={pct}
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
        })}
      </div>
    </div>
  );
}
