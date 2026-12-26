import type { RadioProtocol } from '../audio/protocol';
import type { ImageBuffer } from '../dsp';

export type WatermarkTimezone = 'utc' | 'local';
export type WatermarkDateFormat =
  | 'ymd-hms'
  | 'ymd-hm'
  | 'slash-hms'
  | 'slash-hm'
  | 'date-only'
  | 'time-only';
export type WatermarkFontStyle = 'pixel' | 'smooth';
export type WatermarkFontSize = 'xs' | 'sm' | 'md' | 'lg' | 'xl';
export type WatermarkAlignment = 'left' | 'center' | 'right';
export type WatermarkTheme = 'dark' | 'light';
export type WatermarkPosition = 'top' | 'bottom';
export type ExportFilenameOrder = 'date-first' | 'mode-first';
export type ExportUpscaleFactor = 2 | 3 | 4;
export type LivePreviewMode = 'scanline' | 'waterfall-up';
export type PostDecodeAutoSwitch = 'always' | 'manual-only' | 'never';

export interface ProtocolUpscaleConfig {
  readonly enabled: boolean;
  readonly factor: ExportUpscaleFactor;
}

export interface WatermarkSettings {
  readonly enabled: boolean;
  readonly filenameOrder: ExportFilenameOrder;
  readonly livePreviewMode: LivePreviewMode;
  /** Cross-fade between the pictures of the live AVOXA view. */
  readonly avoxaSmoothTransition: boolean;
  readonly postDecodeAutoSwitch: PostDecodeAutoSwitch;
  readonly sstvUpscale: ProtocolUpscaleConfig;
  readonly wefaxUpscale: ProtocolUpscaleConfig;
  readonly avoxaUpscale: ProtocolUpscaleConfig;
  readonly showSoftwareName: boolean;
  readonly softwareName: string;
  readonly showMode: boolean;
  readonly showTimestamp: boolean;
  readonly timezone: WatermarkTimezone;
  readonly dateFormat: WatermarkDateFormat;
  readonly showCallsign: boolean;
  readonly callsign: string;
  readonly showCustomNote: boolean;
  readonly customNote: string;
  readonly separator: string;
  readonly fontStyle: WatermarkFontStyle;
  readonly fontSize: WatermarkFontSize;
  readonly alignment: WatermarkAlignment;
  readonly position: WatermarkPosition;
  readonly theme: WatermarkTheme;
}

export interface WatermarkMetadata {
  readonly modeName: string;
  readonly timestamp: number;
  readonly previewWidth?: number;
  readonly previewHeight?: number;
  readonly protocol?: RadioProtocol;
}

export interface WatermarkRenderResult {
  readonly imageWidth: number;
  readonly imageHeight: number;
  readonly imageOffsetY: number;
  readonly totalWidth: number;
  readonly totalHeight: number;
  readonly barHeight: number;
  readonly lines: readonly string[];
  readonly fontPx: number;
  readonly pixelScale: number;
}

export const WATERMARK_STORAGE_KEY = 'sstv-studio-watermark-settings';

export const WATERMARK_SEPARATOR_PRESETS: readonly string[] = [' | ', ' · ', ' - ', ' / '];

// Cubic 11 is derived from M+ gothic 12r: 11x11 glyph inside an exact 12px em grid.
// Rasterizing at 12px (and integer multiples 12*k) yields 0.000 subpixel antialiasing loss.
export const PIXEL_FONT_NATIVE_PX = 12;
export const PIXEL_FONT_FAMILY = '"Cubic 11", monospace';

export const EXPORT_UPSCALE_FACTORS: readonly ExportUpscaleFactor[] = [2, 3, 4];

/** Settings field holding the export upscale of each protocol. */
export const PROTOCOL_UPSCALE_KEYS = {
  sstv: 'sstvUpscale',
  wefax: 'wefaxUpscale',
  avoxa: 'avoxaUpscale',
} as const satisfies Record<RadioProtocol, keyof WatermarkSettings>;

export const DEFAULT_PROTOCOL_UPSCALE: ProtocolUpscaleConfig = {
  enabled: false,
  factor: 2,
};

export const DEFAULT_WATERMARK_SETTINGS: WatermarkSettings = {
  enabled: false,
  filenameOrder: 'date-first',
  livePreviewMode: 'scanline',
  avoxaSmoothTransition: false,
  postDecodeAutoSwitch: 'always',
  sstvUpscale: { ...DEFAULT_PROTOCOL_UPSCALE },
  wefaxUpscale: { ...DEFAULT_PROTOCOL_UPSCALE },
  avoxaUpscale: { ...DEFAULT_PROTOCOL_UPSCALE },
  showSoftwareName: true,
  softwareName: 'Avocado SSTV',
  showMode: true,
  showTimestamp: true,
  timezone: 'utc',
  dateFormat: 'ymd-hms',
  showCallsign: true,
  callsign: '',
  showCustomNote: false,
  customNote: '',
  separator: ' | ',
  fontStyle: 'pixel',
  fontSize: 'md',
  alignment: 'left',
  position: 'top',
  theme: 'dark',
};

const VALID_TIMEZONES = new Set<WatermarkTimezone>(['utc', 'local']);
const VALID_DATE_FORMATS = new Set<WatermarkDateFormat>([
  'ymd-hms',
  'ymd-hm',
  'slash-hms',
  'slash-hm',
  'date-only',
  'time-only',
]);
const VALID_FONT_STYLES = new Set<WatermarkFontStyle>(['pixel', 'smooth']);
const VALID_FONT_SIZES = new Set<WatermarkFontSize>(['xs', 'sm', 'md', 'lg', 'xl']);
const VALID_ALIGNMENTS = new Set<WatermarkAlignment>(['left', 'center', 'right']);
const VALID_POSITIONS = new Set<WatermarkPosition>(['top', 'bottom']);
const VALID_THEMES = new Set<WatermarkTheme>(['dark', 'light']);
const VALID_FILENAME_ORDERS = new Set<ExportFilenameOrder>(['date-first', 'mode-first']);
const VALID_PREVIEW_MODES = new Set<LivePreviewMode>(['scanline', 'waterfall-up']);
const VALID_POST_DECODE_AUTO_SWITCH = new Set<PostDecodeAutoSwitch>([
  'always',
  'manual-only',
  'never',
]);
const VALID_UPSCALE_FACTORS = new Set<ExportUpscaleFactor>([2, 3, 4]);

function sanitizeProtocolUpscale(raw: unknown): ProtocolUpscaleConfig {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_PROTOCOL_UPSCALE };
  }
  const obj = raw as Record<string, unknown>;
  return {
    enabled: typeof obj.enabled === 'boolean' ? obj.enabled : DEFAULT_PROTOCOL_UPSCALE.enabled,
    factor: VALID_UPSCALE_FACTORS.has(obj.factor as ExportUpscaleFactor)
      ? (obj.factor as ExportUpscaleFactor)
      : DEFAULT_PROTOCOL_UPSCALE.factor,
  };
}

/** Default look and content of the watermark. All other settings, and whether it is on, stay as they are. */
export function resetWatermarkOptions(settings: WatermarkSettings): WatermarkSettings {
  const {
    enabled,
    filenameOrder,
    livePreviewMode,
    avoxaSmoothTransition,
    postDecodeAutoSwitch,
    sstvUpscale,
    wefaxUpscale,
    avoxaUpscale,
  } = settings;
  return {
    ...DEFAULT_WATERMARK_SETTINGS,
    enabled,
    filenameOrder,
    livePreviewMode,
    avoxaSmoothTransition,
    postDecodeAutoSwitch,
    sstvUpscale,
    wefaxUpscale,
    avoxaUpscale,
  };
}

export function sanitizeWatermarkSettings(raw: unknown): WatermarkSettings {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_WATERMARK_SETTINGS };
  }
  const obj = raw as Record<string, unknown>;
  return {
    enabled: typeof obj.enabled === 'boolean' ? obj.enabled : DEFAULT_WATERMARK_SETTINGS.enabled,
    filenameOrder: VALID_FILENAME_ORDERS.has(obj.filenameOrder as ExportFilenameOrder)
      ? (obj.filenameOrder as ExportFilenameOrder)
      : DEFAULT_WATERMARK_SETTINGS.filenameOrder,
    livePreviewMode: VALID_PREVIEW_MODES.has(obj.livePreviewMode as LivePreviewMode)
      ? (obj.livePreviewMode as LivePreviewMode)
      : DEFAULT_WATERMARK_SETTINGS.livePreviewMode,
    avoxaSmoothTransition:
      typeof obj.avoxaSmoothTransition === 'boolean'
        ? obj.avoxaSmoothTransition
        : DEFAULT_WATERMARK_SETTINGS.avoxaSmoothTransition,
    postDecodeAutoSwitch: VALID_POST_DECODE_AUTO_SWITCH.has(
      obj.postDecodeAutoSwitch as PostDecodeAutoSwitch,
    )
      ? (obj.postDecodeAutoSwitch as PostDecodeAutoSwitch)
      : DEFAULT_WATERMARK_SETTINGS.postDecodeAutoSwitch,
    sstvUpscale: sanitizeProtocolUpscale(obj.sstvUpscale),
    wefaxUpscale: sanitizeProtocolUpscale(obj.wefaxUpscale),
    avoxaUpscale: sanitizeProtocolUpscale(obj.avoxaUpscale),
    showSoftwareName:
      typeof obj.showSoftwareName === 'boolean'
        ? obj.showSoftwareName
        : DEFAULT_WATERMARK_SETTINGS.showSoftwareName,
    softwareName:
      typeof obj.softwareName === 'string'
        ? obj.softwareName.slice(0, 64)
        : DEFAULT_WATERMARK_SETTINGS.softwareName,
    showMode:
      typeof obj.showMode === 'boolean' ? obj.showMode : DEFAULT_WATERMARK_SETTINGS.showMode,
    showTimestamp:
      typeof obj.showTimestamp === 'boolean'
        ? obj.showTimestamp
        : DEFAULT_WATERMARK_SETTINGS.showTimestamp,
    timezone: VALID_TIMEZONES.has(obj.timezone as WatermarkTimezone)
      ? (obj.timezone as WatermarkTimezone)
      : DEFAULT_WATERMARK_SETTINGS.timezone,
    dateFormat: VALID_DATE_FORMATS.has(obj.dateFormat as WatermarkDateFormat)
      ? (obj.dateFormat as WatermarkDateFormat)
      : DEFAULT_WATERMARK_SETTINGS.dateFormat,
    showCallsign:
      typeof obj.showCallsign === 'boolean'
        ? obj.showCallsign
        : DEFAULT_WATERMARK_SETTINGS.showCallsign,
    callsign:
      typeof obj.callsign === 'string'
        ? obj.callsign.slice(0, 48)
        : DEFAULT_WATERMARK_SETTINGS.callsign,
    showCustomNote:
      typeof obj.showCustomNote === 'boolean'
        ? obj.showCustomNote
        : DEFAULT_WATERMARK_SETTINGS.showCustomNote,
    customNote:
      typeof obj.customNote === 'string'
        ? obj.customNote.slice(0, 160)
        : DEFAULT_WATERMARK_SETTINGS.customNote,
    separator:
      typeof obj.separator === 'string'
        ? obj.separator.slice(0, 12)
        : DEFAULT_WATERMARK_SETTINGS.separator,
    fontStyle: VALID_FONT_STYLES.has(obj.fontStyle as WatermarkFontStyle)
      ? (obj.fontStyle as WatermarkFontStyle)
      : DEFAULT_WATERMARK_SETTINGS.fontStyle,
    fontSize: VALID_FONT_SIZES.has(obj.fontSize as WatermarkFontSize)
      ? (obj.fontSize as WatermarkFontSize)
      : DEFAULT_WATERMARK_SETTINGS.fontSize,
    alignment: VALID_ALIGNMENTS.has(obj.alignment as WatermarkAlignment)
      ? (obj.alignment as WatermarkAlignment)
      : DEFAULT_WATERMARK_SETTINGS.alignment,
    position: VALID_POSITIONS.has(obj.position as WatermarkPosition)
      ? (obj.position as WatermarkPosition)
      : DEFAULT_WATERMARK_SETTINGS.position,
    theme: VALID_THEMES.has(obj.theme as WatermarkTheme)
      ? (obj.theme as WatermarkTheme)
      : DEFAULT_WATERMARK_SETTINGS.theme,
  };
}

let pixelFontLoadPromise: Promise<boolean> | null = null;

/**
 * Ensures the locally bundled Cubic 11 WOFF2 font is loaded before Canvas rasterization.
 */
export function ensurePixelWatermarkFontLoaded(): Promise<boolean> {
  if (typeof document === 'undefined' || !document.fonts?.load) {
    return Promise.resolve(false);
  }
  if (document.fonts.check(`400 ${PIXEL_FONT_NATIVE_PX}px "Cubic 11"`)) {
    return Promise.resolve(true);
  }
  if (!pixelFontLoadPromise) {
    pixelFontLoadPromise = document.fonts
      .load(`400 ${PIXEL_FONT_NATIVE_PX}px "Cubic 11"`, 'Avocado SSTV 0123456789 繁體簡体日本')
      .then((faces) => faces.length > 0 || document.fonts.check(`400 ${PIXEL_FONT_NATIVE_PX}px "Cubic 11"`))
      .catch(() => false);
  }
  return pixelFontLoadPromise;
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : `${n}`;
}

/**
 * Formats a timestamp in local timezone as `YYYYMMDD-HHmmss` for safe, sortable export filenames.
 */
export function formatLocalFilenameTimestamp(timestampMs: number): string {
  const date = new Date(Number.isFinite(timestampMs) ? timestampMs : 0);
  const y = date.getFullYear();
  const mo = pad2(date.getMonth() + 1);
  const d = pad2(date.getDate());
  const h = pad2(date.getHours());
  const mi = pad2(date.getMinutes());
  const s = pad2(date.getSeconds());
  return `${y}${mo}${d}-${h}${mi}${s}`;
}

/**
 * Builds a unified export filename for both decoded images (PNG/JPG/Share) and encoded WAV files,
 * honoring the user's global ordering preference (`date-first` default vs `mode-first`).
 */
export function buildExportFilename(params: {
  readonly prefix: RadioProtocol | 'img';
  readonly modeTag: string;
  readonly timestamp: number;
  readonly ext: string;
  readonly order?: ExportFilenameOrder;
}): string {
  const ts = formatLocalFilenameTimestamp(params.timestamp);
  const cleanMode = params.modeTag
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const modePart = cleanMode ? `${params.prefix}-${cleanMode}` : params.prefix;
  const order = params.order ?? DEFAULT_WATERMARK_SETTINGS.filenameOrder;
  return order === 'mode-first'
    ? `${modePart}_${ts}.${params.ext}`
    : `${ts}_${modePart}.${params.ext}`;
}

/**
 * Formats a capture timestamp locked to the exact decode moment in either UTC or local timezone.
 */
export function formatWatermarkTimestamp(
  timestampMs: number,
  timezone: WatermarkTimezone,
  format: WatermarkDateFormat,
): string {
  const date = new Date(Number.isFinite(timestampMs) ? timestampMs : 0);
  const useUtc = timezone === 'utc';
  const y = useUtc ? date.getUTCFullYear() : date.getFullYear();
  const mo = pad2((useUtc ? date.getUTCMonth() : date.getMonth()) + 1);
  const d = pad2(useUtc ? date.getUTCDate() : date.getDate());
  const h = pad2(useUtc ? date.getUTCHours() : date.getHours());
  const mi = pad2(useUtc ? date.getUTCMinutes() : date.getMinutes());
  const s = pad2(useUtc ? date.getUTCSeconds() : date.getSeconds());
  const suffix = useUtc ? ' UTC' : '';

  switch (format) {
    case 'ymd-hms':
      return `${y}-${mo}-${d} ${h}:${mi}:${s}${suffix}`;
    case 'ymd-hm':
      return `${y}-${mo}-${d} ${h}:${mi}${suffix}`;
    case 'slash-hms':
      return `${y}/${mo}/${d} ${h}:${mi}:${s}${suffix}`;
    case 'slash-hm':
      return `${y}/${mo}/${d} ${h}:${mi}${suffix}`;
    case 'date-only':
      return `${y}-${mo}-${d}${suffix}`;
    case 'time-only':
      return `${h}:${mi}:${s}${suffix}`;
  }
}

/**
 * Assembles the watermark caption string, automatically omitting disabled or empty fields
 * so no stray colons or redundant leading/trailing/duplicate separators remain.
 */
export function buildWatermarkText(
  settings: WatermarkSettings,
  meta: WatermarkMetadata,
): string {
  if (!settings.enabled) return '';

  const segments: string[] = [];

  if (settings.showSoftwareName) {
    const name = settings.softwareName.trim();
    if (name.length > 0) segments.push(name);
  }

  if (settings.showMode) {
    const mode = meta.modeName.trim();
    if (mode.length > 0) segments.push(mode);
  }

  if (settings.showTimestamp) {
    const ts = formatWatermarkTimestamp(meta.timestamp, settings.timezone, settings.dateFormat);
    if (ts.length > 0) segments.push(ts);
  }

  if (settings.showCallsign) {
    const call = settings.callsign.trim();
    if (call.length > 0) segments.push(call);
  }

  if (settings.showCustomNote) {
    const note = settings.customNote.trim();
    if (note.length > 0) segments.push(note);
  }

  if (segments.length === 0) return '';

  const sep = settings.separator.length > 0 ? settings.separator : ' ';
  return segments.join(sep);
}

const SMOOTH_FONT_SIZE_SPEC: Readonly<
  Record<WatermarkFontSize, { readonly ratio: number; readonly minPx: number }>
> = {
  xs: { ratio: 0.025, minPx: 9 },
  sm: { ratio: 0.032, minPx: 10 },
  md: { ratio: 0.039, minPx: 12 },
  lg: { ratio: 0.048, minPx: 14 },
  xl: { ratio: 0.058, minPx: 16 },
};

const PIXEL_FONT_SCALE_SPEC: Readonly<
  Record<WatermarkFontSize, { readonly ratio: number; readonly minScale: number }>
> = {
  xs: { ratio: 0.024, minScale: 1 },
  sm: { ratio: 0.031, minScale: 1 },
  md: { ratio: 0.038, minScale: 1 },
  lg: { ratio: 0.050, minScale: 2 },
  xl: { ratio: 0.062, minScale: 3 },
};

/**
 * Computes an exact integer pixel magnification `k >= 1` for Cubic 11 (native 11px grid),
 * ensuring zero stroke distortion from 160 px SSTV up to 1809 px WEFAX.
 */
export function computeWatermarkPixelScale(
  imageWidth: number,
  fontSize: WatermarkFontSize,
): number {
  const safeWidth = Math.max(1, imageWidth);
  const spec = PIXEL_FONT_SCALE_SPEC[fontSize] ?? PIXEL_FONT_SCALE_SPEC.md;
  const minScale = fontSize === 'xl' && safeWidth < 280 ? 2 : spec.minScale;
  return Math.max(minScale, Math.round((safeWidth * spec.ratio) / PIXEL_FONT_NATIVE_PX));
}

/**
 * Computes watermark font size in target-canvas pixels.
 * In `'pixel'` mode, strictly snaps to integer multiples of Cubic 11's 11px native grid.
 */
export function computeWatermarkFontPx(
  imageWidth: number,
  fontSize: WatermarkFontSize,
  fontStyle: WatermarkFontStyle = 'smooth',
): number {
  if (fontStyle === 'pixel') {
    return computeWatermarkPixelScale(imageWidth, fontSize) * PIXEL_FONT_NATIVE_PX;
  }
  const safeWidth = Math.max(1, imageWidth);
  const spec = SMOOTH_FONT_SIZE_SPEC[fontSize] ?? SMOOTH_FONT_SIZE_SPEC.md;
  return Math.max(spec.minPx, Math.round(safeWidth * spec.ratio));
}

export function buildWatermarkFontCss(
  fontPx: number,
  fontStyle: WatermarkFontStyle = 'smooth',
): string {
  if (fontStyle === 'pixel') {
    return `400 ${fontPx}px ${PIXEL_FONT_FAMILY}`;
  }
  return `500 ${fontPx}px "SF Mono", "JetBrains Mono", ui-monospace, Menlo, Consolas, "Noto Sans TC", "PingFang TC", "Hiragino Sans", "Malgun Gothic", sans-serif`;
}

/**
 * Wraps watermark text into multiple lines without ever shrinking the font size.
 * Prefers word/whitespace boundaries, falling back to character-level breaking for
 * long CJK phrases or unbroken tokens so text never clips horizontally.
 */
export function wrapWatermarkLines(
  text: string,
  maxWidth: number,
  measureText: (sample: string) => number,
): string[] {
  const trimmed = text.trim();
  if (trimmed.length === 0) return [];
  const safeMaxWidth = Math.max(1, maxWidth);

  const outputLines: string[] = [];
  const paragraphs = trimmed.split(/\r?\n/);

  for (const para of paragraphs) {
    const cleanPara = para.trim();
    if (cleanPara.length === 0) continue;

    if (measureText(cleanPara) <= safeMaxWidth) {
      outputLines.push(cleanPara);
      continue;
    }

    // Split into alternating non-whitespace tokens and whitespace runs
    const tokens = cleanPara.match(/\S+|\s+/g) ?? [cleanPara];
    let current = '';

    const pushCharWrapped = (word: string) => {
      const chars = Array.from(word);
      let chunk = '';
      for (const ch of chars) {
        const candidate = chunk + ch;
        if (chunk.length > 0 && measureText(candidate) > safeMaxWidth) {
          outputLines.push(chunk);
          chunk = ch;
        } else {
          chunk = candidate;
        }
      }
      current = chunk;
    };

    for (const token of tokens) {
      const isSpace = /^\s+$/.test(token);
      if (isSpace) {
        if (current.length === 0) continue;
        const candidate = current + token;
        if (measureText(candidate) <= safeMaxWidth) {
          current = candidate;
        } else {
          outputLines.push(current.trimEnd());
          current = '';
        }
        continue;
      }

      const candidate = current + token;
      if (measureText(candidate) <= safeMaxWidth) {
        current = candidate;
        continue;
      }

      if (current.trim().length > 0) {
        outputLines.push(current.trimEnd());
        current = '';
      }

      if (measureText(token) <= safeMaxWidth) {
        current = token;
      } else {
        pushCharWrapped(token);
      }
    }

    if (current.trim().length > 0) {
      outputLines.push(current.trimEnd());
    }
  }

  return outputLines;
}

export interface WatermarkLayoutMetrics {
  readonly fontPx: number;
  readonly pixelScale: number;
  readonly padX: number;
  readonly padY: number;
  readonly lineHeight: number;
  readonly barHeight: number;
  readonly lines: readonly string[];
}

const PIXEL_BASE_PAD_X = 4;
const PIXEL_BASE_PAD_Y = 3;
const PIXEL_BASE_LINE_HEIGHT = 15;
const PIXEL_BASE_BORDER_HEIGHT = 1;

export function computeWatermarkLayout(
  imageWidth: number,
  text: string,
  fontSize: WatermarkFontSize,
  measureText: (sample: string) => number,
  fontStyle: WatermarkFontStyle = 'smooth',
): WatermarkLayoutMetrics {
  if (fontStyle === 'pixel') {
    const pixelScale = computeWatermarkPixelScale(imageWidth, fontSize);
    const fontPx = pixelScale * PIXEL_FONT_NATIVE_PX;
    const baseWidth = Math.max(PIXEL_FONT_NATIVE_PX, Math.floor(imageWidth / pixelScale));
    const maxBaseTextWidth = Math.max(PIXEL_FONT_NATIVE_PX, baseWidth - PIXEL_BASE_PAD_X * 2);
    const lines = wrapWatermarkLines(text, maxBaseTextWidth, measureText);
    const baseBarHeight =
      lines.length > 0
        ? PIXEL_BASE_BORDER_HEIGHT + PIXEL_BASE_PAD_Y * 2 + lines.length * PIXEL_BASE_LINE_HEIGHT
        : 0;
    return {
      fontPx,
      pixelScale,
      padX: PIXEL_BASE_PAD_X * pixelScale,
      padY: PIXEL_BASE_PAD_Y * pixelScale,
      lineHeight: PIXEL_BASE_LINE_HEIGHT * pixelScale,
      barHeight: baseBarHeight * pixelScale,
      lines,
    };
  }

  const fontPx = computeWatermarkFontPx(imageWidth, fontSize, 'smooth');
  const padX = Math.max(6, Math.round(fontPx * 0.65));
  const padY = Math.max(5, Math.round(fontPx * 0.45));
  const lineHeight = Math.max(fontPx + 2, Math.round(fontPx * 1.32));
  const maxTextWidth = Math.max(fontPx, imageWidth - padX * 2);
  const lines = wrapWatermarkLines(text, maxTextWidth, measureText);
  const barHeight = lines.length > 0 ? padY * 2 + lines.length * lineHeight : 0;

  return {
    fontPx,
    pixelScale: 1,
    padX,
    padY,
    lineHeight,
    barHeight,
    lines,
  };
}

let sharedScratchImageCanvas: HTMLCanvasElement | null = null;
let sharedPixelTextCanvas: HTMLCanvasElement | null = null;
let sharedScaledWatermarkCanvas: HTMLCanvasElement | null = null;

function getFooterPalette(theme: WatermarkTheme): {
  readonly bgCss: string;
  readonly borderCss: string;
  readonly fgCss: string;
  readonly bgRgb: readonly [number, number, number];
  readonly borderRgb: readonly [number, number, number];
  readonly fgRgb: readonly [number, number, number];
} {
  if (theme === 'light') {
    return {
      bgCss: '#FAF9F6',
      borderCss: '#D4D1C8',
      fgCss: '#1A1A1A',
      bgRgb: [250, 249, 246],
      borderRgb: [212, 209, 200],
      fgRgb: [26, 26, 26],
    };
  }
  return {
    bgCss: '#121212',
    borderCss: '#2C2C2C',
    fgCss: '#F4F4F0',
    bgRgb: [18, 18, 18],
    borderRgb: [44, 44, 44],
    fgRgb: [244, 244, 240],
  };
}

function measurePixelTextWidth(ctx: CanvasRenderingContext2D, text: string): number {
  let total = 0;
  for (const ch of Array.from(text)) {
    total += Math.max(1, Math.round(ctx.measureText(ch).width));
  }
  return total;
}

/**
 * Draws the footer bar at `yOffset` onto `ctx` (width `drawW`), supporting both:
 * - `'pixel'`: 12px native Cubic 11 glyph-by-glyph integer-snapped rasterization + 1-bit binary threshold + nearest-neighbor integer upscale
 * - `'smooth'`: standard anti-aliased monospace/sans text
 */
function paintFooterBar(
  ctx: CanvasRenderingContext2D,
  drawW: number,
  yOffset: number,
  settings: WatermarkSettings,
  layout: WatermarkLayoutMetrics,
): void {
  if (layout.barHeight <= 0 || layout.lines.length === 0) return;

  const palette = getFooterPalette(settings.theme);

  if (settings.fontStyle === 'pixel') {
    const scale = layout.pixelScale;
    const baseW = Math.max(PIXEL_FONT_NATIVE_PX, Math.floor(drawW / scale));
    const baseH = Math.max(1, Math.round(layout.barHeight / scale));

    if (!sharedPixelTextCanvas) {
      sharedPixelTextCanvas = document.createElement('canvas');
    }
    if (sharedPixelTextCanvas.width !== baseW || sharedPixelTextCanvas.height !== baseH) {
      sharedPixelTextCanvas.width = baseW;
      sharedPixelTextCanvas.height = baseH;
    }
    const offCtx = sharedPixelTextCanvas.getContext('2d', { willReadFrequently: true });
    if (!offCtx) return;

    // 1. Render text glyph-by-glyph at Cubic 11's native 12px em grid on exact integer (x, y).
    // Stepping each character with Math.round(advance) prevents iOS Safari / CoreText subpixel
    // advance accumulation from drifting by 0.5px mid-line and clipping 1px vertical stems.
    offCtx.clearRect(0, 0, baseW, baseH);
    offCtx.font = buildWatermarkFontCss(PIXEL_FONT_NATIVE_PX, 'pixel');
    offCtx.fillStyle = '#ffffff';
    offCtx.textAlign = 'left';
    offCtx.textBaseline = 'alphabetic';
    if ('fontKerning' in offCtx) {
      (offCtx as CanvasRenderingContext2D & { fontKerning?: string }).fontKerning = 'none';
    }

    const borderAtBottom = settings.position === 'top';
    const textTopOffset = borderAtBottom ? 0 : PIXEL_BASE_BORDER_HEIGHT;

    for (let i = 0; i < layout.lines.length; i++) {
      const line = layout.lines[i];
      const lineWidth = measurePixelTextWidth(offCtx, line);
      let cursorX: number;
      if (settings.alignment === 'center') {
        cursorX = Math.max(PIXEL_BASE_PAD_X, Math.floor((baseW - lineWidth) * 0.5));
      } else if (settings.alignment === 'right') {
        cursorX = Math.max(PIXEL_BASE_PAD_X, baseW - PIXEL_BASE_PAD_X - lineWidth);
      } else {
        cursorX = PIXEL_BASE_PAD_X;
      }
      const yBase = textTopOffset + PIXEL_BASE_PAD_Y + i * PIXEL_BASE_LINE_HEIGHT + 10;
      for (const ch of Array.from(line)) {
        offCtx.fillText(ch, cursorX, yBase);
        cursorX += Math.max(1, Math.round(offCtx.measureText(ch).width));
      }
    }

    // 2. Apply strict 1-bit binary threshold (eliminates browser anti-aliasing blur across all OSes)
    const imgData = offCtx.getImageData(0, 0, baseW, baseH);
    const data = imgData.data;
    const [bgR, bgG, bgB] = palette.bgRgb;
    const [bdR, bdG, bdB] = palette.borderRgb;
    const [fgR, fgG, fgB] = palette.fgRgb;

    for (let o = 0; o < data.length; o += 4) {
      if (data[o + 3] >= 128) {
        data[o] = fgR;
        data[o + 1] = fgG;
        data[o + 2] = fgB;
        data[o + 3] = 255;
      } else {
        data[o] = bgR;
        data[o + 1] = bgG;
        data[o + 2] = bgB;
        data[o + 3] = 255;
      }
    }

    // 1px hairline divider row between watermark bar and decoded image
    const borderRow = borderAtBottom ? baseH - 1 : 0;
    const borderRowStart = borderRow * baseW * 4;
    for (let x = 0; x < baseW; x++) {
      const o = borderRowStart + x * 4;
      data[o] = bdR;
      data[o + 1] = bdG;
      data[o + 2] = bdB;
      data[o + 3] = 255;
    }
    offCtx.putImageData(imgData, 0, 0);

    // 3. Fill destination bar background (covers any rightmost drawW % scale remainder pixels)
    const borderPx = PIXEL_BASE_BORDER_HEIGHT * scale;
    ctx.fillStyle = palette.bgCss;
    ctx.fillRect(0, yOffset, drawW, layout.barHeight);
    ctx.fillStyle = palette.borderCss;
    ctx.fillRect(
      0,
      borderAtBottom ? yOffset + layout.barHeight - borderPx : yOffset,
      drawW,
      borderPx,
    );

    // 4. Nearest-neighbor integer upscale for razor-sharp pixel blocks
    const prevSmoothing = ctx.imageSmoothingEnabled;
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(
      sharedPixelTextCanvas,
      0,
      0,
      baseW,
      baseH,
      0,
      yOffset,
      baseW * scale,
      baseH * scale,
    );
    ctx.imageSmoothingEnabled = prevSmoothing;
    return;
  }

  // Smooth monospace/sans rendering path
  const borderAtBottom = settings.position === 'top';
  const borderPx = Math.max(1, Math.round(layout.fontPx / 16));
  ctx.fillStyle = palette.bgCss;
  ctx.fillRect(0, yOffset, drawW, layout.barHeight);

  ctx.fillStyle = palette.borderCss;
  ctx.fillRect(
    0,
    borderAtBottom ? yOffset + layout.barHeight - borderPx : yOffset,
    drawW,
    borderPx,
  );

  ctx.fillStyle = palette.fgCss;
  ctx.font = buildWatermarkFontCss(layout.fontPx, 'smooth');
  ctx.textBaseline = 'middle';

  let xPos: number;
  if (settings.alignment === 'center') {
    ctx.textAlign = 'center';
    xPos = drawW * 0.5;
  } else if (settings.alignment === 'right') {
    ctx.textAlign = 'right';
    xPos = drawW - layout.padX;
  } else {
    ctx.textAlign = 'left';
    xPos = layout.padX;
  }

  for (let i = 0; i < layout.lines.length; i++) {
    const yCenter = yOffset + layout.padY + (i + 0.5) * layout.lineHeight;
    ctx.fillText(layout.lines[i], xPos, yCenter);
  }
}

function measureLayoutForCanvas(
  ctx: CanvasRenderingContext2D,
  drawW: number,
  caption: string,
  settings: WatermarkSettings,
): WatermarkLayoutMetrics {
  if (caption.length === 0) {
    return {
      fontPx: computeWatermarkFontPx(drawW, settings.fontSize, settings.fontStyle),
      pixelScale:
        settings.fontStyle === 'pixel'
          ? computeWatermarkPixelScale(drawW, settings.fontSize)
          : 1,
      padX: 0,
      padY: 0,
      lineHeight: 0,
      barHeight: 0,
      lines: [],
    };
  }
  const measurePx =
    settings.fontStyle === 'pixel'
      ? PIXEL_FONT_NATIVE_PX
      : computeWatermarkFontPx(drawW, settings.fontSize, 'smooth');
  ctx.font = buildWatermarkFontCss(measurePx, settings.fontStyle);
  if (settings.fontStyle === 'pixel' && 'fontKerning' in ctx) {
    (ctx as CanvasRenderingContext2D & { fontKerning?: string }).fontKerning = 'none';
  }
  return computeWatermarkLayout(
    drawW,
    caption,
    settings.fontSize,
    settings.fontStyle === 'pixel'
      ? (sample) => measurePixelTextWidth(ctx, sample)
      : (sample) => ctx.measureText(sample).width,
    settings.fontStyle,
  );
}

/**
 * Renders ONLY the footer watermark bar onto a preview canvas (used in SettingsModal
 * for 100% WYSIWYG 1-bit pixel & smooth font preview).
 */
export function renderWatermarkFooterPreviewToCanvas(
  targetCanvas: HTMLCanvasElement,
  previewWidth: number,
  settings: WatermarkSettings,
  meta: WatermarkMetadata,
): WatermarkLayoutMetrics {
  const drawW = Math.max(160, Math.round(previewWidth));
  const caption = buildWatermarkText({ ...settings, enabled: true }, meta);
  const ctx = targetCanvas.getContext('2d');
  if (!ctx) {
    return {
      fontPx: 11,
      pixelScale: 1,
      padX: 0,
      padY: 0,
      lineHeight: 0,
      barHeight: 0,
      lines: [],
    };
  }

  const layout = measureLayoutForCanvas(ctx, drawW, caption, settings);
  const canvasH = Math.max(1, layout.barHeight);
  if (targetCanvas.width !== drawW || targetCanvas.height !== canvasH) {
    targetCanvas.width = drawW;
    targetCanvas.height = canvasH;
  }
  ctx.clearRect(0, 0, drawW, canvasH);
  paintFooterBar(ctx, drawW, 0, settings, layout);
  return layout;
}

/**
 * Non-destructively renders an ImageBuffer (with optional 4:3 SSTV aspect correction),
 * optional Nearest-Neighbor integer upscaling, and an RX-SSTV style top/bottom watermark bar
 * directly onto `targetCanvas`.
 *
 * When `maxPreviewPixels` is provided (modal live preview):
 * - If the upscaled frame fits within `maxPreviewPixels` (all SSTV modes up to 4x), renders
 *   at the exact target upscaled dimensions for 100% pixel-identical WYSIWYG preview.
 * - If the upscaled frame exceeds `maxPreviewPixels` (huge WEFAX charts or half-res drag
 *   previews), keeps the preview canvas lightweight while laying out the watermark at the true
 *   export width and scaling the bar proportionally so line wrapping matches export 1:1.
 */
export function renderImageWithWatermarkToCanvas(
  targetCanvas: HTMLCanvasElement,
  image: ImageBuffer,
  options?: {
    readonly forceAspect43?: boolean;
    readonly upscaleFactor?: number;
    readonly maxPreviewPixels?: number;
    readonly referenceImageWidth?: number;
    readonly referenceImageHeight?: number;
    readonly watermark?: {
      readonly settings: WatermarkSettings;
      readonly meta: WatermarkMetadata;
    } | null;
  },
): WatermarkRenderResult {
  const srcW = Math.max(1, image.width);
  const srcH = Math.max(1, image.height);
  const baseDrawW = srcW;
  const baseDrawH = options?.forceAspect43 ? Math.max(1, Math.round((srcW * 3) / 4)) : srcH;

  const refBaseW = Math.max(1, options?.referenceImageWidth ?? baseDrawW);
  const refBaseH = Math.max(
    1,
    options?.forceAspect43
      ? Math.round((refBaseW * 3) / 4)
      : (options?.referenceImageHeight ?? baseDrawH),
  );

  const requestedFactor = Math.max(1, Math.round(options?.upscaleFactor ?? 1));
  const safeExport = resolveSafeUpscaleFactor(refBaseW, refBaseH, requestedFactor);
  const exportTargetW = refBaseW * safeExport.effectiveFactor;

  const isHalfResDrag = refBaseW !== baseDrawW || refBaseH !== baseDrawH;
  const fullUpscaledPixels =
    baseDrawW * safeExport.effectiveFactor * (baseDrawH * safeExport.effectiveFactor);
  const canDirectUpscale =
    !isHalfResDrag &&
    safeExport.effectiveFactor > 1 &&
    (options?.maxPreviewPixels === undefined || fullUpscaledPixels <= options.maxPreviewPixels);

  const drawW = canDirectUpscale ? baseDrawW * safeExport.effectiveFactor : baseDrawW;
  const drawH = canDirectUpscale ? baseDrawH * safeExport.effectiveFactor : baseDrawH;

  const wm = options?.watermark ?? null;
  const caption = wm ? buildWatermarkText(wm.settings, wm.meta) : '';

  const ctx = targetCanvas.getContext('2d');
  if (!ctx) {
    return {
      imageWidth: drawW,
      imageHeight: drawH,
      imageOffsetY: 0,
      totalWidth: drawW,
      totalHeight: drawH,
      barHeight: 0,
      lines: [],
      fontPx: PIXEL_FONT_NATIVE_PX,
      pixelScale: 1,
    };
  }

  // Always lay out the watermark at the true export width so Preview line wraps match Export 1:1
  const layoutWidth = exportTargetW;
  const layout = wm
    ? measureLayoutForCanvas(ctx, layoutWidth, caption, wm.settings)
    : {
        fontPx: PIXEL_FONT_NATIVE_PX,
        pixelScale: 1,
        padX: 0,
        padY: 0,
        lineHeight: 0,
        barHeight: 0,
        lines: [] as readonly string[],
      };

  const hasBar = Boolean(wm && layout.barHeight > 0 && layout.lines.length > 0);
  const renderedBarHeight = hasBar
    ? layoutWidth === drawW
      ? layout.barHeight
      : Math.max(1, Math.round(layout.barHeight * (drawW / layoutWidth)))
    : 0;

  const isTopBar = hasBar && wm!.settings.position === 'top';
  const imageOffsetY = isTopBar ? renderedBarHeight : 0;
  const barOffsetY = isTopBar ? 0 : drawH;
  const totalW = drawW;
  const totalH = drawH + renderedBarHeight;

  if (targetCanvas.width !== totalW || targetCanvas.height !== totalH) {
    targetCanvas.width = totalW;
    targetCanvas.height = totalH;
  }

  // Paint decoded image pixels untouched at (0, imageOffsetY)
  if (drawW === srcW && drawH === srcH) {
    ctx.putImageData(
      new ImageData(new Uint8ClampedArray(image.data), srcW, srcH),
      0,
      imageOffsetY,
    );
  } else {
    if (!sharedScratchImageCanvas) {
      sharedScratchImageCanvas = document.createElement('canvas');
    }
    if (sharedScratchImageCanvas.width !== srcW || sharedScratchImageCanvas.height !== srcH) {
      sharedScratchImageCanvas.width = srcW;
      sharedScratchImageCanvas.height = srcH;
    }
    const sctx = sharedScratchImageCanvas.getContext('2d');
    if (sctx) {
      sctx.putImageData(new ImageData(new Uint8ClampedArray(image.data), srcW, srcH), 0, 0);
      let drawSource: HTMLCanvasElement = sharedScratchImageCanvas;
      if (baseDrawH !== srcH) {
        // Apply 4:3 SSTV aspect correction first, then nearest-neighbor integer upscale if needed
        const aspectCanvas = document.createElement('canvas');
        aspectCanvas.width = baseDrawW;
        aspectCanvas.height = baseDrawH;
        const actx = aspectCanvas.getContext('2d');
        if (actx) {
          actx.imageSmoothingEnabled = true;
          actx.imageSmoothingQuality = 'high';
          actx.drawImage(sharedScratchImageCanvas, 0, 0, baseDrawW, baseDrawH);
          drawSource = aspectCanvas;
        }
      }
      ctx.imageSmoothingEnabled = !canDirectUpscale;
      if (!canDirectUpscale) {
        ctx.imageSmoothingQuality = 'high';
      }
      ctx.drawImage(drawSource, 0, imageOffsetY, drawW, drawH);
    }
  }

  // Paint extended watermark bar above or below the original image
  if (hasBar && wm) {
    if (layoutWidth === drawW) {
      paintFooterBar(ctx, drawW, barOffsetY, wm.settings, layout);
    } else {
      // Lightweight preview mode for oversized WEFAX: render bar at true export width, then scale
      // cleanly into preview width so line breaks & aspect ratio match final export 1:1.
      if (!sharedScaledWatermarkCanvas) {
        sharedScaledWatermarkCanvas = document.createElement('canvas');
      }
      if (
        sharedScaledWatermarkCanvas.width !== layoutWidth ||
        sharedScaledWatermarkCanvas.height !== layout.barHeight
      ) {
        sharedScaledWatermarkCanvas.width = layoutWidth;
        sharedScaledWatermarkCanvas.height = layout.barHeight;
      }
      const wctx = sharedScaledWatermarkCanvas.getContext('2d');
      if (wctx) {
        wctx.clearRect(0, 0, layoutWidth, layout.barHeight);
        paintFooterBar(wctx, layoutWidth, 0, wm.settings, layout);
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(
          sharedScaledWatermarkCanvas,
          0,
          0,
          layoutWidth,
          layout.barHeight,
          0,
          barOffsetY,
          drawW,
          renderedBarHeight,
        );
      }
    }
  }

  return {
    imageWidth: drawW,
    imageHeight: drawH,
    imageOffsetY,
    totalWidth: totalW,
    totalHeight: totalH,
    barHeight: renderedBarHeight,
    lines: layout.lines,
    fontPx: layout.fontPx,
    pixelScale: layout.pixelScale,
  };
}

export interface SafeUpscaleResolution {
  readonly requestedFactor: number;
  readonly effectiveFactor: number;
  readonly width: number;
  readonly height: number;
  readonly clamped: boolean;
}

/**
 * Resolves the largest safe integer upscale factor (`1..requestedFactor`) that stays within
 * browser `<canvas>` pixel-area and dimension limits (preventing mobile Safari OOM crashes on
 * ultra-high-resolution WEFAX charts).
 */
export function resolveSafeUpscaleFactor(
  baseWidth: number,
  baseHeight: number,
  requestedFactor: number,
  limits?: { readonly maxPixels?: number; readonly maxDim?: number },
): SafeUpscaleResolution {
  const safeW = Math.max(1, Math.round(baseWidth));
  const safeH = Math.max(1, Math.round(baseHeight));
  const req = Math.max(1, Math.round(requestedFactor));

  const isMobileUa =
    typeof navigator !== 'undefined' &&
    /iPhone|iPad|iPod|Android/i.test(navigator.userAgent ?? '');
  // Conservative mobile Safari safe area (~16 MP) vs desktop (~48 MP)
  const maxPixels = limits?.maxPixels ?? (isMobileUa ? 16_000_000 : 48_000_000);
  const maxDim = limits?.maxDim ?? (isMobileUa ? 8192 : 16384);

  let effective = 1;
  for (let k = req; k >= 1; k--) {
    const w = safeW * k;
    const h = safeH * k;
    if (w <= maxDim && h <= maxDim && w * h <= maxPixels) {
      effective = k;
      break;
    }
  }

  return {
    requestedFactor: req,
    effectiveFactor: effective,
    width: safeW * effective,
    height: safeH * effective,
    clamped: effective < req,
  };
}

export interface ExportCanvasResult extends SafeUpscaleResolution {
  readonly dataUrl: string;
}

/**
 * Estimates final export pixel dimensions (upscaled image + native-resolution footer watermark bar
 * if enabled), taking mobile/desktop canvas limits into account.
 */
export function estimateExportDimensions(
  imageWidth: number,
  imageHeight: number,
  requestedFactor: number,
  watermark?: {
    readonly settings: WatermarkSettings;
    readonly meta: WatermarkMetadata;
  } | null,
): SafeUpscaleResolution {
  const safe = resolveSafeUpscaleFactor(imageWidth, imageHeight, requestedFactor);
  if (!watermark || !watermark.settings.enabled || typeof document === 'undefined') {
    return safe;
  }
  const caption = buildWatermarkText(watermark.settings, watermark.meta);
  if (!caption) return safe;
  const probe = sharedScratchImageCanvas ?? document.createElement('canvas');
  sharedScratchImageCanvas = probe;
  const ctx = probe.getContext('2d');
  if (!ctx) return safe;
  const layout = measureLayoutForCanvas(ctx, safe.width, caption, watermark.settings);
  return {
    ...safe,
    height: safe.height + layout.barHeight,
  };
}

/**
 * Unified export pipeline:
 * 1. Renders original decoded pixels (+ optional 4:3 SSTV aspect) and applies Nearest-Neighbor
 *    integer upscaling (`2x / 3x / 4x`) to the image pixels FIRST (with safe canvas limit guard).
 * 2. Renders the optional RX-SSTV footer watermark bar natively at the upscaled width so
 *    Cubic 11 / smooth typography scales cleanly and stays razor-sharp at the exported resolution.
 */
export function renderExportDataUrl(
  image: ImageBuffer,
  options?: {
    readonly format?: 'image/png' | 'image/jpeg';
    readonly quality?: number;
    readonly forceAspect43?: boolean;
    readonly upscaleFactor?: number;
    readonly watermark?: {
      readonly settings: WatermarkSettings;
      readonly meta: WatermarkMetadata;
    } | null;
  },
): ExportCanvasResult {
  const srcW = Math.max(1, image.width);
  const srcH = Math.max(1, image.height);
  const baseDrawW = srcW;
  const baseDrawH = options?.forceAspect43 ? Math.max(1, Math.round((srcW * 3) / 4)) : srcH;

  const requestedFactor = Math.max(1, Math.round(options?.upscaleFactor ?? 1));
  const safe = resolveSafeUpscaleFactor(baseDrawW, baseDrawH, requestedFactor);
  const mime = options?.format ?? 'image/png';
  const quality = options?.quality;

  // Step 1: Paint raw decoded image (at baseDrawW x baseDrawH)
  const srcCanvas = document.createElement('canvas');
  srcCanvas.width = srcW;
  srcCanvas.height = srcH;
  const srcCtx = srcCanvas.getContext('2d');
  if (!srcCtx) {
    return {
      ...safe,
      effectiveFactor: 1,
      width: baseDrawW,
      height: baseDrawH,
      clamped: requestedFactor > 1,
      dataUrl: '',
    };
  }
  srcCtx.putImageData(new ImageData(new Uint8ClampedArray(image.data), srcW, srcH), 0, 0);

  let aspectCanvas: HTMLCanvasElement = srcCanvas;
  if (baseDrawH !== srcH) {
    const corrected = document.createElement('canvas');
    corrected.width = baseDrawW;
    corrected.height = baseDrawH;
    const cctx = corrected.getContext('2d');
    if (cctx) {
      cctx.imageSmoothingEnabled = true;
      cctx.imageSmoothingQuality = 'high';
      cctx.drawImage(srcCanvas, 0, 0, baseDrawW, baseDrawH);
      aspectCanvas = corrected;
    }
  }

  // Step 2: Compute native footer layout at the upscaled image width
  const wm = options?.watermark ?? null;
  const caption = wm ? buildWatermarkText(wm.settings, wm.meta) : '';

  const buildAtFactor = (factor: number): { dataUrl: string; width: number; height: number } | null => {
    const upW = baseDrawW * factor;
    const upH = baseDrawH * factor;
    const outCanvas = document.createElement('canvas');
    const outCtx = outCanvas.getContext('2d');
    if (!outCtx) return null;

    const layout = wm
      ? measureLayoutForCanvas(outCtx, upW, caption, wm.settings)
      : {
          fontPx: PIXEL_FONT_NATIVE_PX,
          pixelScale: 1,
          padX: 0,
          padY: 0,
          lineHeight: 0,
          barHeight: 0,
          lines: [] as readonly string[],
        };

    const hasBar = Boolean(wm && layout.barHeight > 0 && layout.lines.length > 0);
    const isTopBar = hasBar && wm!.settings.position === 'top';
    const imageOffsetY = isTopBar ? layout.barHeight : 0;
    const barOffsetY = isTopBar ? 0 : upH;
    const totalW = upW;
    const totalH = upH + layout.barHeight;
    outCanvas.width = totalW;
    outCanvas.height = totalH;

    // Nearest-neighbor integer upscale of the decoded image pixels
    outCtx.imageSmoothingEnabled = false;
    outCtx.drawImage(aspectCanvas, 0, imageOffsetY, upW, upH);

    // Native-resolution watermark bar rendered cleanly above or below the upscaled image
    if (hasBar && wm) {
      paintFooterBar(outCtx, upW, barOffsetY, wm.settings, layout);
    }

    try {
      const dataUrl = outCanvas.toDataURL(mime, quality);
      if (dataUrl && dataUrl.length > 32) {
        return { dataUrl, width: totalW, height: totalH };
      }
    } catch {
      return null;
    }
    return null;
  };

  const primary = buildAtFactor(safe.effectiveFactor);
  if (primary) {
    return {
      requestedFactor,
      effectiveFactor: safe.effectiveFactor,
      width: primary.width,
      height: primary.height,
      clamped: safe.clamped,
      dataUrl: primary.dataUrl,
    };
  }

  // Safe 1x fallback if browser canvas allocation failed unexpectedly
  const fallback = buildAtFactor(1);
  return {
    requestedFactor,
    effectiveFactor: 1,
    width: fallback?.width ?? baseDrawW,
    height: fallback?.height ?? baseDrawH,
    clamped: requestedFactor > 1,
    dataUrl: fallback?.dataUrl ?? aspectCanvas.toDataURL(mime, quality),
  };
}
