import { useEffect, useRef, useState } from 'react';
import { PROTOCOL_SPECTRUM_RANGE } from '../../audio';
import type { RadioProtocol, SpectrumFrame } from '../../audio';
import { formatMessage, useI18n } from '../../i18n';
import { useTheme } from '../../theme';
import type { ResolvedTheme } from '../../theme';
import { HorizontalResizeHandle } from '../HorizontalResizeHandle';

const SPECTRUM_HEIGHT_KEY = 'sstv-studio-spectrum-h';
const COMPACT_MIN_SPEC_H = 50;
const COMPACT_MIN_WF_H = 64;
const COMPACT_MIN_TOTAL_H = COMPACT_MIN_SPEC_H + COMPACT_MIN_WF_H; // 114px
const COMPACT_MAX_TOTAL_H = 360;

function loadSavedSpectrumTotalH(): number {
  if (typeof window === 'undefined') return COMPACT_MIN_TOTAL_H;
  try {
    const raw = window.localStorage.getItem(SPECTRUM_HEIGHT_KEY);
    if (!raw) return COMPACT_MIN_TOTAL_H;
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed >= COMPACT_MIN_TOTAL_H && parsed <= COMPACT_MAX_TOTAL_H) {
      return Math.round(parsed);
    }
  } catch {
    // Ignore storage access errors
  }
  return COMPACT_MIN_TOTAL_H;
}

interface SpectrumWaterfallProps {
  readonly subscribeSpectrum: (listener: (frame: SpectrumFrame) => void) => () => void;
  readonly protocol: RadioProtocol;
  readonly active: boolean;
  readonly sampleRate: number;
  readonly compact?: boolean;
  readonly resizable?: boolean;
}

interface SpectrumPalette {
  readonly specBg: string;
  readonly specLine: string;
  readonly wfBg: string;
  readonly refSync: string;
  readonly refBlack: string;
  readonly refVis: string;
  readonly refWhite: string;
}

function getSpectrumPalette(theme: ResolvedTheme): SpectrumPalette {
  const wfBg = `rgb(${CUBEHELIX_LUT[0]}, ${CUBEHELIX_LUT[1]}, ${CUBEHELIX_LUT[2]})`;
  if (theme === 'win95') {
    return {
      specBg: '#000000',
      specLine: '#28C8FF',
      wfBg,
      refSync: '#FF6B57',
      refBlack: '#A0A8B0',
      refVis: '#4CE068',
      refWhite: '#FFFFFF',
    };
  }
  if (theme === 'dark') {
    return {
      specBg: '#252421',
      specLine: '#ECE9E2',
      wfBg,
      refSync: '#D68876',
      refBlack: '#A39F97',
      refVis: '#84A68B',
      refWhite: '#ECE9E2',
    };
  }
  return {
    specBg: '#F2F0EB',
    specLine: '#2B2B2B',
    wfBg,
    refSync: '#8C4A3B',
    refBlack: '#706E6A',
    refVis: '#4A5D4E',
    refWhite: '#2B2B2B',
  };
}

interface ReferenceMark {
  readonly hz: number;
  readonly label: string;
  readonly color: string;
}

/**
 * Dave Green's Cubehelix colormap (2011) precomputed as a 256-entry RGB LUT.
 * Standard parameters: start = 0.5, rotations = -1.5, hue = 1.2, gamma = 1.0,
 * mapped onto [0.04, 0.96] for monotonic perceived luminance without harsh #000000/#FFFFFF clipping.
 */
const CUBEHELIX_LUT: Uint8Array = (() => {
  const lut = new Uint8Array(256 * 3);
  const start = 0.5;
  const rotations = -1.5;
  const hue = 1.2;
  const gamma = 1.0;

  for (let i = 0; i < 256; i++) {
    const t = 0.04 + (i / 255) * 0.92;
    const lum = Math.pow(t, gamma);
    const phi = 2 * Math.PI * (start / 3 + rotations * t);
    const amp = (hue * lum * (1 - lum)) * 0.5;
    const cosP = Math.cos(phi);
    const sinP = Math.sin(phi);

    const r = lum + amp * (-0.14861 * cosP + 1.78277 * sinP);
    const g = lum + amp * (-0.29227 * cosP - 0.90649 * sinP);
    const b = lum + amp * (1.97294 * cosP);

    lut[i * 3] = Math.max(0, Math.min(255, Math.round(r * 255)));
    lut[i * 3 + 1] = Math.max(0, Math.min(255, Math.round(g * 255)));
    lut[i * 3 + 2] = Math.max(0, Math.min(255, Math.round(b * 255)));
  }
  return lut;
})();

function energyToRgb(v: number): [number, number, number] {
  const t = v < 0 ? 0 : v > 1 ? 1 : v;
  const idx = Math.round(t * 255) * 3;
  return [CUBEHELIX_LUT[idx], CUBEHELIX_LUT[idx + 1], CUBEHELIX_LUT[idx + 2]];
}

export function SpectrumWaterfall({
  subscribeSpectrum,
  protocol,
  active,
  sampleRate,
  compact = false,
  resizable = false,
}: SpectrumWaterfallProps) {
  const { t } = useI18n();
  const { resolvedTheme } = useTheme();
  const [totalHeightPx, setTotalHeightPx] = useState<number>(loadSavedSpectrumTotalH);
  const clampedTotalH = Math.max(COMPACT_MIN_TOTAL_H, Math.min(COMPACT_MAX_TOTAL_H, totalHeightPx));
  const extraH = clampedTotalH - COMPACT_MIN_TOTAL_H;
  const specHeight = resizable
    ? COMPACT_MIN_SPEC_H + Math.round(extraH * 0.25)
    : compact
      ? 50
      : 62;
  const wfHeight = resizable
    ? clampedTotalH - specHeight
    : compact
      ? 64
      : 84;
  const palette = getSpectrumPalette(resolvedTheme);
  const paletteRef = useRef<SpectrumPalette>(palette);
  paletteRef.current = palette;
  const { minHz, maxHz } = PROTOCOL_SPECTRUM_RANGE[protocol];
  // SSTV and WEFAX assign meaning to single tones; AVOXA fills its whole band
  const marks: readonly ReferenceMark[] =
    protocol === 'avoxa'
      ? [500, 1500, 2500].map((hz) => ({ hz, label: `${hz} Hz`, color: palette.refBlack }))
      : [
          { hz: 1200, label: t.spectrum.refSync, color: palette.refSync },
          { hz: 1500, label: t.spectrum.refBlack, color: palette.refBlack },
          { hz: 1900, label: t.spectrum.refVis, color: palette.refVis },
          { hz: 2300, label: t.spectrum.refWhite, color: palette.refWhite },
        ];
  const drawGuides = (ctx: CanvasRenderingContext2D, w: number, h: number): void => {
    ctx.save();
    ctx.font = '10px ui-monospace, monospace';
    ctx.textBaseline = 'top';
    for (const mark of marks) {
      const x = ((mark.hz - minHz) / (maxHz - minHz)) * w;
      ctx.strokeStyle = mark.color;
      ctx.globalAlpha = 0.45;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
      ctx.stroke();
      ctx.globalAlpha = 0.85;
      ctx.fillStyle = mark.color;
      ctx.fillText(String(mark.hz), Math.min(w - 30, x + 3), 2);
    }
    ctx.restore();
  };
  const drawGuidesRef = useRef(drawGuides);
  drawGuidesRef.current = drawGuides;

  const specCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const wfCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const wfInitializedRef = useRef(false);
  const [vu, setVu] = useState<{ rmsDb: number; peakDb: number; clipping: boolean; peakHz: number }>({
    rmsDb: -90,
    peakDb: -90,
    clipping: false,
    peakHz: 0,
  });
  const lastVuUpdateRef = useRef(0);

  // Initialize / repaint blank spectrum canvas on mount, theme switch, or resize
  useEffect(() => {
    const p = paletteRef.current;
    const spec = specCanvasRef.current;
    if (spec) {
      if (spec.height !== specHeight) {
        spec.height = specHeight;
      }
      const ctx = spec.getContext('2d');
      if (ctx) {
        ctx.fillStyle = p.specBg;
        ctx.fillRect(0, 0, spec.width, spec.height);
        drawGuidesRef.current(ctx, spec.width, spec.height);
      }
    }
  }, [resolvedTheme, protocol, specHeight]);

  // Initialize or resize waterfall canvas while preserving live scrolling history!
  useEffect(() => {
    const wf = wfCanvasRef.current;
    if (!wf) return;
    if (!wfInitializedRef.current) {
      wf.height = wfHeight;
      const ctx = wf.getContext('2d');
      if (ctx) {
        ctx.fillStyle = paletteRef.current.wfBg;
        ctx.fillRect(0, 0, wf.width, wf.height);
      }
      wfInitializedRef.current = true;
      return;
    }
    if (wf.height === wfHeight) return;

    const prevW = wf.width;
    const prevH = wf.height;
    let snapshot: HTMLCanvasElement | null = null;
    if (prevW > 0 && prevH > 0) {
      snapshot = document.createElement('canvas');
      snapshot.width = prevW;
      snapshot.height = prevH;
      const sctx = snapshot.getContext('2d');
      if (sctx) {
        sctx.drawImage(wf, 0, 0);
      }
    }

    wf.height = wfHeight;
    const ctx = wf.getContext('2d');
    if (ctx) {
      ctx.fillStyle = paletteRef.current.wfBg;
      ctx.fillRect(0, 0, wf.width, wf.height);
      if (snapshot) {
        const copyH = Math.min(prevH, wfHeight);
        ctx.drawImage(snapshot, 0, 0, prevW, copyH, 0, 0, wf.width, copyH);
      }
    }
  }, [wfHeight]);

  useEffect(() => {
    return subscribeSpectrum((frame) => {
      const p = paletteRef.current;
      const now = performance.now();
      if (now - lastVuUpdateRef.current > 80) {
        lastVuUpdateRef.current = now;
        setVu({
          rmsDb: frame.rmsDb,
          peakDb: frame.peakDb,
          clipping: frame.clipping,
          peakHz: frame.peakFreqHz,
        });
      }

      // 1. Draw Spectrum Line
      const spec = specCanvasRef.current;
      if (spec) {
        const ctx = spec.getContext('2d');
        if (ctx) {
          const w = spec.width;
          const h = spec.height;
          ctx.fillStyle = p.specBg;
          ctx.fillRect(0, 0, w, h);

          drawGuidesRef.current(ctx, w, h);

          const bins = frame.bins;
          const len = bins.length;
          if (len > 1) {
            ctx.beginPath();
            for (let i = 0; i < len; i++) {
              const x = (i / (len - 1)) * w;
              const y = h - 4 - bins[i] * (h - 20);
              if (i === 0) ctx.moveTo(x, y);
              else ctx.lineTo(x, y);
            }
            ctx.strokeStyle = p.specLine;
            ctx.lineWidth = 1.25;
            ctx.stroke();
          }
        }
      }

      // 2. Scroll Waterfall down by 2px and paint new top row
      const wf = wfCanvasRef.current;
      if (wf) {
        const ctx = wf.getContext('2d');
        if (ctx) {
          const w = wf.width;
          const h = wf.height;
          const rowStep = 2;
          ctx.drawImage(wf, 0, 0, w, h - rowStep, 0, rowStep, w, h - rowStep);

          const rowImg = ctx.createImageData(w, rowStep);
          const bins = frame.bins;
          const len = bins.length;
          for (let x = 0; x < w; x++) {
            const binPos = (x / Math.max(1, w - 1)) * (len - 1);
            const i0 = Math.floor(binPos);
            const i1 = Math.min(len - 1, i0 + 1);
            const frac = binPos - i0;
            const energy = bins[i0] * (1 - frac) + bins[i1] * frac;
            const [r, g, b] = energyToRgb(energy);
            for (let dy = 0; dy < rowStep; dy++) {
              const o = (dy * w + x) * 4;
              rowImg.data[o] = r;
              rowImg.data[o + 1] = g;
              rowImg.data[o + 2] = b;
              rowImg.data[o + 3] = 255;
            }
          }
          ctx.putImageData(rowImg, 0, 0);
        }
      }
    });
  }, [subscribeSpectrum]);

  // Normalize VU bar from -60 dB .. 0 dB
  const vuPercent = Math.max(0, Math.min(100, ((vu.rmsDb + 60) / 60) * 100));

  return (
    <div
      data-w95-panel="true"
      className="space-y-2 border border-[var(--border-hairline)] bg-[var(--bg-paper)] p-3"
    >
      {/* Top VU Meter, Sample Rate & Clipping Bar */}
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-[11px] tabular-nums">
        <div className="flex min-w-[156px] flex-1 items-center gap-2">
          <span className="shrink-0 tracking-wider text-[var(--ink-secondary)]">VU</span>
          <div
            data-w95-vu-track="true"
            className="relative h-1.5 min-w-[36px] flex-1 bg-[var(--border-hairline)]"
          >
            <div
              data-w95-vu-fill="true"
              data-w95-clipping={vu.clipping ? 'true' : undefined}
              className="h-full transition-all duration-75"
              style={{
                width: `${active ? vuPercent : 0}%`,
                backgroundColor: vu.clipping
                  ? 'var(--accent-terracotta)'
                  : 'var(--accent-moss)',
              }}
            />
          </div>
          <span className="shrink-0 whitespace-nowrap text-[var(--ink-secondary)]">
            {(sampleRate / 1000).toFixed(1)} kHz
          </span>
          <span className="shrink-0 whitespace-nowrap text-right text-[var(--ink-secondary)]">
            {active ? `${vu.rmsDb.toFixed(0)} dB` : '-- dB'}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <span className="text-[var(--ink-secondary)]">
            {formatMessage(t.spectrum.peakLabel, {
              value: active && vu.peakHz > 0 ? `${Math.round(vu.peakHz)} Hz` : '---',
            })}
          </span>
          <span
            data-w95-clip-badge="true"
            className={`rounded-[2px] border px-1.5 py-0.5 text-[10px] tracking-wider ${
              active && vu.clipping
                ? 'border-[var(--accent-terracotta)] bg-[var(--accent-terracotta)] text-[var(--accent-on-solid)]'
                : 'border-[var(--border-hairline)] bg-[var(--bg-linen)] text-[var(--ink-secondary)]'
            }`}
          >
            CLIP
          </span>
        </div>
      </div>

      {/* Spectrum Line */}
      <canvas
        ref={specCanvasRef}
        width={480}
        height={specHeight}
        data-w95-canvas-frame="true"
        className="block w-full border border-[var(--border-hairline)]"
        style={{ height: `${specHeight}px` }}
      />

      {/* Scrolling Waterfall with Subtle Reference Overlays */}
      <div
        data-w95-canvas-frame="true"
        className="relative border border-[var(--border-hairline)]"
      >
        <canvas
          ref={wfCanvasRef}
          width={480}
          className="block w-full"
          style={{ height: `${wfHeight}px` }}
        />
        {marks.map((ref) => {
          const leftPct = ((ref.hz - minHz) / (maxHz - minHz)) * 100;
          return (
            <div
              key={ref.hz}
              aria-hidden="true"
              className="pointer-events-none absolute inset-y-0 w-[1px] opacity-65"
              style={{ left: `${leftPct}%`, backgroundColor: '#FAF9F6' }}
            />
          );
        })}
      </div>

      {/* Annotated Frequency Legend Labels */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] tracking-wider text-[var(--ink-secondary)] tabular-nums">
        {marks.map((ref) => (
          <span key={ref.hz} className="flex items-center gap-1">
            <span
              className="inline-block h-1.5 w-1.5 rounded-[1px]"
              style={{ backgroundColor: ref.color }}
            />
            {ref.label}
          </span>
        ))}
      </div>

      {resizable && (
        <HorizontalResizeHandle
          value={clampedTotalH}
          min={COMPACT_MIN_TOTAL_H}
          max={COMPACT_MAX_TOTAL_H}
          defaultValue={COMPACT_MIN_TOTAL_H}
          ariaLabel="Resize spectrum and waterfall height"
          onChange={setTotalHeightPx}
          onCommit={(px) => {
            try {
              window.localStorage.setItem(SPECTRUM_HEIGHT_KEY, String(Math.round(px)));
            } catch {
              // Ignore storage access errors
            }
          }}
        />
      )}
    </div>
  );
}
