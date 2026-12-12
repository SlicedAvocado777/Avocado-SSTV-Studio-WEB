import type { ImageBuffer, ResampleMethod } from '../types';

export type WefaxIoc = 576 | 288;
export type WefaxLpm = 60 | 90 | 120 | 240;
export type WefaxTimingPreset = 'standard' | 'fast';
export type WefaxState = 'idle' | 'phasing' | 'receiving' | 'complete';
export type WefaxModeId = 'ioc576-bw' | 'ioc576-color' | 'ioc288-bw' | 'ioc288-color';
export type WefaxColorLineShift = 0 | 1 | 2;

export interface WefaxModePreset {
  readonly id: WefaxModeId;
  readonly ioc: WefaxIoc;
  readonly color: boolean;
}

export const WEFAX_SUPPORTED_IOCS: readonly WefaxIoc[] = [576, 288] as const;
export const WEFAX_SUPPORTED_LPMS: readonly WefaxLpm[] = [60, 90, 120, 240] as const;

/** Ordered WEFAX mode presets: IOC 576 -> IOC 576 Color -> IOC 288 -> IOC 288 Color. */
export const WEFAX_MODE_PRESETS: readonly WefaxModePreset[] = [
  { id: 'ioc576-bw', ioc: 576, color: false },
  { id: 'ioc576-color', ioc: 576, color: true },
  { id: 'ioc288-bw', ioc: 288, color: false },
  { id: 'ioc288-color', ioc: 288, color: true },
] as const;

export function getWefaxModeId(ioc: WefaxIoc, color: boolean): WefaxModeId {
  if (ioc === 576) return color ? 'ioc576-color' : 'ioc576-bw';
  return color ? 'ioc288-color' : 'ioc288-bw';
}

export function parseWefaxModeId(id: WefaxModeId): { readonly ioc: WefaxIoc; readonly color: boolean } {
  switch (id) {
    case 'ioc576-color':
      return { ioc: 576, color: true };
    case 'ioc288-bw':
      return { ioc: 288, color: false };
    case 'ioc288-color':
      return { ioc: 288, color: true };
    default:
      return { ioc: 576, color: false };
  }
}

/** Standard HF Radiofax FM carrier & deviation (WMO-No. 386). */
export const WEFAX_FREQ_CENTER = 1900;
export const WEFAX_FREQ_DEVIATION = 400;
export const WEFAX_FREQ_BLACK = 1500;
export const WEFAX_FREQ_WHITE = 2300;

/** APT square-wave modulation frequencies (1500 Hz <-> 2300 Hz). */
export const WEFAX_APT_START_COLOR_HZ = 200;
export const WEFAX_APT_START_IOC576_HZ = 300;
export const WEFAX_APT_START_IOC288_HZ = 675;
export const WEFAX_APT_STOP_HZ = 450;

/** Phasing pulse duty cycle (5% white / 95% black, centered at x = 0). */
export const WEFAX_PHASING_PULSE_RATIO = 0.05;

/** Hard safety ceiling for open-loop mobile/browser WEFAX reception height. */
export const WEFAX_MAX_LINES = 2400;

/** Target stored raw frequency sample rate (~4 kHz) for compact Int16Array retention. */
export const WEFAX_TARGET_STORE_RATE_HZ = 4000;

/** Fixed-point scaling factor for Int16Array raw frequency storage (0.1 Hz resolution). */
export const WEFAX_FREQ_STORAGE_SCALE = 10;

export interface WefaxTimingConfig {
  /** APT Start tone duration in seconds. */
  readonly startSec: number;
  /** Phasing signal duration in seconds. */
  readonly phasingSec: number;
  /** APT Stop tone duration in seconds. */
  readonly stopSec: number;
  /** Trailing black carrier tail duration in seconds. */
  readonly blackTailSec: number;
}

export const WEFAX_TIMING_PRESETS: Readonly<Record<WefaxTimingPreset, WefaxTimingConfig>> = {
  /** Standard WMO-No. 386 timing (5s Start / 30s Phasing / 5s Stop / 10s Black). */
  standard: {
    startSec: 5,
    phasingSec: 30,
    stopSec: 5,
    blackTailSec: 10,
  },
  /** Compact test timing (2s Start / 5s Phasing / 2s Stop / 1s Black). */
  fast: {
    startSec: 2,
    phasingSec: 5,
    stopSec: 2,
    blackTailSec: 1,
  },
};

export interface WefaxEncodeOptions {
  readonly sampleRate: number;
  readonly ioc?: WefaxIoc;
  readonly lpm?: WefaxLpm;
  /** Enable HamFax/Fldigi-compatible line-sequential RGB color transmission (3 scanlines per row). */
  readonly color?: boolean;
  readonly timingPreset?: WefaxTimingPreset;
  /** Optional custom timing overrides (in seconds). */
  readonly timingOverride?: Partial<WefaxTimingConfig>;
  /** Invert phasing polarity (5% black pulse on 95% white body) for compatibility testing. */
  readonly invertPhasing?: boolean;
  /** Apply meteorological high-contrast curve before encoding. */
  readonly highContrast?: boolean;
  /** Invert image black/white polarity before encoding. */
  readonly invertImage?: boolean;
  readonly amplitude?: number;
  readonly resampleMethod?: ResampleMethod;
}

export interface WefaxEncodeResult {
  readonly samples: Float32Array;
  readonly sampleRate: number;
  readonly durationMs: number;
  readonly ioc: WefaxIoc;
  readonly lpm: WefaxLpm;
  readonly color: boolean;
  readonly width: number;
  readonly height: number;
  readonly timing: WefaxTimingConfig;
}

export interface WefaxDecoderStatus {
  readonly state: WefaxState;
  readonly ioc: WefaxIoc;
  readonly lpm: WefaxLpm;
  readonly color: boolean;
  readonly width: number;
  readonly currentLine: number;
  readonly maxLines: number;
  readonly aptToneHz: number | null;
  readonly phasingLocked: boolean;
  readonly phasingLinesMatched: number;
  readonly phasingInverted: boolean;
  readonly slantPpm: number;
  readonly stopDetected: boolean;
}

export interface WefaxSplitPhase {
  /** First row index (0..height-1) where the lower-half phase correction begins. */
  readonly startRow: number;
  /** Additional horizontal phase shift (ms) applied to rows `y >= startRow`. */
  readonly deltaPhaseMs: number;
}

export interface WefaxRedrawAdjustments {
  /** Clock slant correction in ppm relative to nominal LPM rate. */
  readonly slantPpm: number;
  /** Horizontal phase offset in milliseconds relative to locked anchor. */
  readonly phaseMs: number;
  /** Optional single-tear lower-half phase rescue applied only to rows `y >= startRow`. */
  readonly splitPhase?: WefaxSplitPhase | null;
  /**
   * Optional physical scanline offset (`0 | 1 | 2`) for Color WEFAX RGB channel alignment
   * (rescues manual mid-stream reception that began on a Green or Blue line).
   */
  readonly colorLineShift?: WefaxColorLineShift;
  /**
   * Optional interactive preview downsampling factor (`2` = 1/2 width & 1/2 height for 60fps
   * slider dragging on >1MP WEFAX charts; `1` or omitted = 100% native lossless resolution).
   */
  readonly previewScale?: 1 | 2;
}

export interface WefaxAutoSlantResult {
  /** Recommended target slantPpm (already includes `frame.slantPpm` baseline). */
  readonly slantPpm: number;
  /** Residual slant adjustment applied relative to `frame.slantPpm`. */
  readonly deltaSlantPpm: number;
  /** True if a statistically confident improvement passed all anti-regression guardrails. */
  readonly applied: boolean;
  /** Number of inlier row-edge pairs supporting the estimate. */
  readonly inlierPairs: number;
}

export interface WefaxDecodedFrame {
  readonly ioc: WefaxIoc;
  readonly lpm: WefaxLpm;
  readonly color: boolean;
  readonly width: number;
  readonly height: number;
  /** Compact 1-byte-per-pixel grayscale luminance image (length = width * height; also retained in color mode for Auto Slant). */
  readonly grayscale: Uint8Array;
  /** Packed 3-byte-per-pixel RGB image (length = width * height * 3) when `color === true`. */
  readonly rgb?: Uint8Array;
  /** Applied physical RGB line offset (`0 | 1 | 2`) for Color WEFAX. */
  readonly colorLineShift?: WefaxColorLineShift;
  /** Whether APT Start tone automatically selected IOC/color and initiated capture. */
  readonly aptStartDetected: boolean;
  /** Whether APT 450 Hz Stop tone cleanly terminated reception. */
  readonly aptStopDetected: boolean;
  /** Whether Phasing pulses locked x = 0 automatically. */
  readonly phasingLocked: boolean;
  /** True if inverted phasing (5% black pulse on 95% white) was detected. */
  readonly phasingInverted: boolean;
  /** Estimated clock slant in ppm (from Phasing pulses or 0 if manual). */
  readonly slantPpm: number;
  /** Applied horizontal phase offset in milliseconds. */
  readonly phaseMs: number;
  /**
   * Compact Int16Array of downsampled (~4 kHz) demodulated frequencies in 0.1 Hz units
   * (`freqHz = rawFreqDeciHz[i] / 10`), keeping a 15-minute chart well under 10-15 MB.
   */
  readonly rawFreqDeciHz: Int16Array;
  /** Exact sample rate (Hz) of `rawFreqDeciHz`. */
  readonly storeSampleRate: number;
  /** Fractional sample index in `rawFreqDeciHz` corresponding to row 0, x = 0. */
  readonly anchorSample: number;
}

export interface WefaxScanLineEvent {
  readonly lineIndex: number;
  readonly width: number;
  readonly color: boolean;
  readonly rowGrayscale: Uint8Array;
  readonly rowRgb?: Uint8Array;
}

export interface WefaxDecoderCallbacks {
  onStatusChange?: (status: WefaxDecoderStatus) => void;
  onAptDetected?: (toneHz: 200 | 300 | 675 | 450, ioc: WefaxIoc | null, color?: boolean) => void;
  onPhasingLocked?: (slantPpm: number, inverted: boolean) => void;
  onScanLine?: (event: WefaxScanLineEvent) => void;
  onFrameComplete?: (frame: WefaxDecodedFrame) => void;
}

export interface WefaxDecoderOptions {
  readonly sampleRate: number;
  readonly ioc?: WefaxIoc;
  readonly lpm?: WefaxLpm;
  /** Decode incoming lines as line-sequential R-G-B color rows (default false). */
  readonly color?: boolean;
  /** Enable automatic APT Start/Stop & Phasing detection (default true). */
  readonly autoApt?: boolean;
  /** Maximum logical output lines accepted before auto-completing (default WEFAX_MAX_LINES = 2400). */
  readonly maxLines?: number;
  readonly callbacks?: WefaxDecoderCallbacks;
}

/** Standard WMO scanline pixel width: round(PI * IOC) -> 1809 (IOC 576) or 905 (IOC 288). */
export function getWefaxWidth(ioc: WefaxIoc): number {
  return ioc === 576 ? 1809 : 905;
}

/** Duration of a single WEFAX scanline in milliseconds (`60000 / lpm`). */
export function getWefaxLineMs(lpm: WefaxLpm): number {
  return 60_000 / lpm;
}

/** Resolves effective timing config from preset + optional overrides. */
export function resolveWefaxTiming(
  preset: WefaxTimingPreset = 'standard',
  override?: Partial<WefaxTimingConfig>,
): WefaxTimingConfig {
  const base = WEFAX_TIMING_PRESETS[preset];
  return {
    startSec: override?.startSec ?? base.startSec,
    phasingSec: override?.phasingSec ?? base.phasingSec,
    stopSec: override?.stopSec ?? base.stopSec,
    blackTailSec: override?.blackTailSec ?? base.blackTailSec,
  };
}

/** Estimates total WEFAX transmission duration in milliseconds (including preamble & trailer). */
export function estimateWefaxDurationMs(
  height: number,
  lpm: WefaxLpm,
  timingPreset: WefaxTimingPreset = 'standard',
  timingOverride?: Partial<WefaxTimingConfig>,
  color = false,
): number {
  const t = resolveWefaxTiming(timingPreset, timingOverride);
  const lineMs = getWefaxLineMs(lpm);
  const phasingLines = Math.max(0, Math.round((t.phasingSec * 1000) / lineMs));
  const physicalImageLines = Math.max(0, height) * (color ? 3 : 1);
  return (
    (t.startSec + t.stopSec + t.blackTailSec) * 1000 +
    (phasingLines + physicalImageLines) * lineMs
  );
}

/**
 * Converts a user-clicked horizontal canvas coordinate (`clickedX` in `[0, width)`)
 * into the updated `phaseMs` that moves that column directly to the left margin (`x = 0`).
 * Wraps smoothly within `[-lineMs / 2, +lineMs / 2]` so repeated taps stay bounded.
 */
export function wefaxPixelXToPhaseMs(
  clickedX: number,
  width: number,
  lpm: WefaxLpm,
  currentPhaseMs = 0,
): number {
  if (width <= 0) return currentPhaseMs;
  const lineMs = getWefaxLineMs(lpm);
  const clampedX = Math.max(0, Math.min(width, clickedX));
  let frac = clampedX / width;
  if (frac > 0.5) frac -= 1;
  const deltaMs = frac * lineMs;
  let nextPhase = currentPhaseMs + deltaMs;
  const halfLine = lineMs * 0.5;
  while (nextPhase > halfLine) nextPhase -= lineMs;
  while (nextPhase < -halfLine) nextPhase += lineMs;
  return nextPhase;
}

const IS_LITTLE_ENDIAN_RGBA =
  new Uint8Array(new Uint32Array([0x11223344]).buffer)[0] === 0x44;

/**
 * Converts compact 1-byte/pixel WEFAX grayscale data into a standard RGBA `ImageBuffer`
 * using 32-bit word writes (~4x faster memory throughput on 1809x1000..2400 charts).
 */
export function grayscaleToImageBuffer(
  grayscale: Uint8Array,
  width: number,
  height: number,
): ImageBuffer {
  const pixelCount = width * height;
  const rgba = new Uint8ClampedArray(pixelCount * 4);
  const u32 = new Uint32Array(rgba.buffer);
  if (IS_LITTLE_ENDIAN_RGBA) {
    for (let i = 0; i < pixelCount; i++) {
      const v = grayscale[i];
      u32[i] = 0xff000000 | (v << 16) | (v << 8) | v;
    }
  } else {
    for (let i = 0; i < pixelCount; i++) {
      const v = grayscale[i];
      u32[i] = (v << 24) | (v << 16) | (v << 8) | 0xff;
    }
  }
  return { width, height, data: rgba };
}

/**
 * Converts packed 3-byte/pixel RGB data into a standard RGBA `ImageBuffer`
 * using 32-bit word writes for fast rendering of high-res Color WEFAX charts.
 */
export function rgbToImageBuffer(rgb: Uint8Array, width: number, height: number): ImageBuffer {
  const pixelCount = width * height;
  const rgba = new Uint8ClampedArray(pixelCount * 4);
  const u32 = new Uint32Array(rgba.buffer);
  if (IS_LITTLE_ENDIAN_RGBA) {
    for (let i = 0, o = 0; i < pixelCount; i++, o += 3) {
      u32[i] = 0xff000000 | (rgb[o + 2] << 16) | (rgb[o + 1] << 8) | rgb[o];
    }
  } else {
    for (let i = 0, o = 0; i < pixelCount; i++, o += 3) {
      u32[i] = (rgb[o] << 24) | (rgb[o + 1] << 16) | (rgb[o + 2] << 8) | 0xff;
    }
  }
  return { width, height, data: rgba };
}

/**
 * Converts either a B/W or Color `WefaxDecodedFrame` into a standard RGBA `ImageBuffer`.
 */
export function wefaxFrameToImageBuffer(frame: {
  readonly width: number;
  readonly height: number;
  readonly color?: boolean;
  readonly grayscale: Uint8Array;
  readonly rgb?: Uint8Array;
}): ImageBuffer {
  if (frame.color && frame.rgb) {
    return rgbToImageBuffer(frame.rgb, frame.width, frame.height);
  }
  return grayscaleToImageBuffer(frame.grayscale, frame.width, frame.height);
}

/**
 * Estimates resident DSP memory (bytes) for storing a WEFAX frame of given duration/height
 * (`Int16Array` raw frequency buffer at ~4 kHz + grayscale/RGB image buffer).
 */
export function estimateWefaxMemoryBytes(
  height: number,
  ioc: WefaxIoc = 576,
  lpm: WefaxLpm = 120,
  storeSampleRate = WEFAX_TARGET_STORE_RATE_HZ,
  color = false,
): {
  readonly rawFreqBytes: number;
  readonly grayscaleBytes: number;
  readonly totalBytes: number;
  readonly durationSec: number;
} {
  const width = getWefaxWidth(ioc);
  const physicalLines = height * (color ? 3 : 1);
  const durationSec = (physicalLines * 60) / lpm;
  // Include 2 lines of pre/post roll margin in raw frequency storage
  const rawSamples = Math.ceil((durationSec + (2 * 60) / lpm) * storeSampleRate);
  const rawFreqBytes = rawSamples * Int16Array.BYTES_PER_ELEMENT;
  const grayscaleBytes = width * height * (color ? 4 : 1); // RGB (3B) + luminance cache (1B)
  return {
    rawFreqBytes,
    grayscaleBytes,
    totalBytes: rawFreqBytes + grayscaleBytes,
    durationSec,
  };
}
