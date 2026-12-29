import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_WATERMARK_SETTINGS,
  PIXEL_FONTS,
  WATERMARK_PIXEL_SCALES,
  buildExportFilename,
  buildWatermarkText,
  computeWatermarkFontPx,
  computeWatermarkLayout,
  formatLocalFilenameTimestamp,
  formatWatermarkTimestamp,
  normalizeRotationDeg,
  resolveSafeUpscaleFactor,
  resetWatermarkOptions,
  rotateImageBuffer,
  sanitizeWatermarkSettings,
  wrapWatermarkLines,
} from '../src/settings/watermark';

describe('Decoded Image Watermark & Settings', () => {
  const fixedTs = Date.UTC(2026, 11, 13, 4, 5, 9); // 2026-12-13 04:05:09 UTC

  it('uses AvoSSTV, Cubic 11 pixel font, and top position as defaults and sanitizes corrupted storage values', () => {
    expect(DEFAULT_WATERMARK_SETTINGS.softwareName).toBe('AvoSSTV');
    expect(DEFAULT_WATERMARK_SETTINGS.fontStyle).toBe('pixel');
    expect(DEFAULT_WATERMARK_SETTINGS.position).toBe('top');
    expect(DEFAULT_WATERMARK_SETTINGS.enabled).toBe(false);

    const sanitized = sanitizeWatermarkSettings({
      enabled: true,
      timezone: 'invalid-tz',
      dateFormat: 'bogus',
      fontStyle: 'comic-sans',
      fontSize: 'huge',
      alignment: 'justify',
      position: 'middle',
      theme: 'neon',
      softwareName: 'Custom RX',
      callsign: 'BV2XX',
    });

    expect(sanitized.enabled).toBe(true);
    expect(sanitized.softwareName).toBe('Custom RX');
    expect(sanitized.callsign).toBe('BV2XX');
    expect(sanitized.timezone).toBe(DEFAULT_WATERMARK_SETTINGS.timezone);
    expect(sanitized.dateFormat).toBe(DEFAULT_WATERMARK_SETTINGS.dateFormat);
    expect(sanitized.fontStyle).toBe('pixel');
    expect(sanitized.pixelFont).toBe('cubic11');
    expect(sanitized.position).toBe('top');
    expect(sanitizeWatermarkSettings({ position: 'bottom' }).position).toBe('bottom');
    expect(sanitized.fontSize).toBe(DEFAULT_WATERMARK_SETTINGS.fontSize);
    expect(DEFAULT_WATERMARK_SETTINGS.pixelScale).toBe(1);
    expect(sanitizeWatermarkSettings({ pixelScale: 5 }).pixelScale).toBe(5);
    for (const pixelScale of [0, 6, 1.5, '2']) expect(sanitizeWatermarkSettings({ pixelScale }).pixelScale).toBe(1);
    expect(sanitized.alignment).toBe(DEFAULT_WATERMARK_SETTINGS.alignment);
    expect(sanitized.theme).toBe(DEFAULT_WATERMARK_SETTINGS.theme);
  });

  it('formats locked capture timestamps accurately in UTC and local modes across all formats', () => {
    expect(formatWatermarkTimestamp(fixedTs, 'utc', 'ymd-hms')).toBe('2026-12-13 04:05:09 UTC');
    expect(formatWatermarkTimestamp(fixedTs, 'utc', 'ymd-hm')).toBe('2026-12-13 04:05 UTC');
    expect(formatWatermarkTimestamp(fixedTs, 'utc', 'slash-hms')).toBe('2026/12/13 04:05:09 UTC');
    expect(formatWatermarkTimestamp(fixedTs, 'utc', 'slash-hm')).toBe('2026/12/13 04:05 UTC');
    expect(formatWatermarkTimestamp(fixedTs, 'utc', 'date-only')).toBe('2026-12-13 UTC');
    expect(formatWatermarkTimestamp(fixedTs, 'utc', 'yy-hms')).toBe('26-12-13 04:05:09 UTC');
    expect(formatWatermarkTimestamp(fixedTs, 'utc', 'yy-hm')).toBe('26-12-13 04:05 UTC');
    expect(formatWatermarkTimestamp(fixedTs, 'utc', 'yy-slash-hms')).toBe('26/12/13 04:05:09 UTC');
    expect(formatWatermarkTimestamp(fixedTs, 'utc', 'yy-slash-hm')).toBe('26/12/13 04:05 UTC');
    expect(formatWatermarkTimestamp(fixedTs, 'utc', 'yy-date-only')).toBe('26-12-13 UTC');
    expect(formatWatermarkTimestamp(fixedTs, 'utc', 'yy-slash-date-only')).toBe('26/12/13 UTC');
    expect(formatWatermarkTimestamp(Date.UTC(2005, 0, 2), 'utc', 'yy-date-only')).toBe('05-01-02 UTC');
    expect(formatWatermarkTimestamp(fixedTs, 'utc', 'time-only')).toBe('04:05:09 UTC');

    const localStr = formatWatermarkTimestamp(fixedTs, 'local', 'ymd-hms');
    expect(localStr).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
    expect(localStr.endsWith('UTC')).toBe(false);
  });

  it('omits disabled or whitespace-only fields cleanly without stray separators or colons', () => {
    // Disabled master switch -> empty string
    expect(
      buildWatermarkText(
        { ...DEFAULT_WATERMARK_SETTINGS, enabled: false },
        { modeName: 'Robot 36 Color', timestamp: fixedTs },
      ),
    ).toBe('');

    // Enabled with blank callsign & blank customNote -> no trailing separator
    const text1 = buildWatermarkText(
      {
        ...DEFAULT_WATERMARK_SETTINGS,
        enabled: true,
        showCallsign: true,
        callsign: '   ',
        showCustomNote: true,
        customNote: '',
        separator: ' | ',
      },
      { modeName: 'Robot 36 Color', timestamp: fixedTs },
    );
    expect(text1).toBe('AvoSSTV | Robot 36 Color | 2026-12-13 04:05:09 UTC');
    expect(text1.includes('| |')).toBe(false);
    expect(text1.endsWith('|')).toBe(false);

    // Only middle fields disabled -> still clean join
    const text2 = buildWatermarkText(
      {
        ...DEFAULT_WATERMARK_SETTINGS,
        enabled: true,
        showSoftwareName: false,
        showMode: false,
        showTimestamp: false,
        showCallsign: true,
        callsign: 'BV2XX',
        showCustomNote: true,
        customNote: '14.230 MHz USB',
        separator: ' · ',
      },
      { modeName: 'WEFAX IOC 576 · 120 LPM', timestamp: fixedTs },
    );
    expect(text2).toBe('BV2XX · 14.230 MHz USB');

    // All fields disabled or blank -> empty string (no footer bar rendered)
    const text3 = buildWatermarkText(
      {
        ...DEFAULT_WATERMARK_SETTINGS,
        enabled: true,
        showSoftwareName: true,
        softwareName: '  ',
        showMode: false,
        showTimestamp: false,
        showCallsign: false,
        showCustomNote: false,
      },
      { modeName: 'Martin 1', timestamp: fixedTs },
    );
    expect(text3).toBe('');
  });

  it('wraps long Latin and CJK captions onto multiple lines and expands bar height without shrinking font size', () => {
    const fixedCharWidth = (s: string) => Array.from(s).length * 8;

    const latinLines = wrapWatermarkLines(
      'AvoSSTV | WEFAX IOC 576 Color · 120 LPM | 2026-12-13 04:05:09 UTC | BV2XX | 14.230 MHz USB',
      200,
      fixedCharWidth,
    );
    expect(latinLines.length).toBeGreaterThanOrEqual(3);
    for (const line of latinLines) {
      expect(fixedCharWidth(line)).toBeLessThanOrEqual(200);
    }

    // Long unbroken CJK note wraps cleanly by character without overflow
    const cjkLines = wrapWatermarkLines(
      '台灣業餘無線電慢掃描電視接收紀錄測試備註文字超長自動換行驗證',
      120,
      fixedCharWidth,
    );
    expect(cjkLines.length).toBeGreaterThanOrEqual(2);
    for (const line of cjkLines) {
      expect(fixedCharWidth(line)).toBeLessThanOrEqual(120);
    }

    // Verify larger font size and longer text both expand footer bar height downward without shrinking fontPx
    const smooth = { fontStyle: 'smooth', pixelFont: 'cubic11', fontSize: 'md', pixelScale: 1 } as const;
    const fontSm = computeWatermarkFontPx({ ...smooth, fontSize: 'sm' });
    const fontLg = computeWatermarkFontPx({ ...smooth, fontSize: 'lg' });
    expect(fontLg).toBeGreaterThan(fontSm);

    const layoutOf = (text: string) =>
      computeWatermarkLayout(320, text, smooth, (s) => Array.from(s).length * 7);
    const shortLayout = layoutOf('AvoSSTV');
    const longLayout = layoutOf(
      'AvoSSTV | Robot 36 Color | 2026-12-13 04:05:09 UTC | BV2XX | Long receiver station note for wrapping',
    );
    expect(longLayout.fontPx).toBe(shortLayout.fontPx); // NEVER shrinks font to fit single line
    expect(longLayout.lines.length).toBeGreaterThan(shortLayout.lines.length);
    expect(longLayout.barHeight).toBeGreaterThan(shortLayout.barHeight);
  });

  it('draws every pixel font at the chosen magnification of its own grid, whatever the picture size', () => {
    const measure = (s: string) => Array.from(s).length * 7;
    const text = 'AvoSSTV | Robot 36 Color | 2026-12-13 04:05:09 UTC | BV2XX | 繁體中文備註測試';
    for (const [pixelFont, nativePx, padY, lineHeight] of [
      ['cubic11', 12, 3, 15],
      ['galmuri9', 10, 3, 12],
      ['vga', 16, 2, 16],
    ] as const) {
      expect(sanitizeWatermarkSettings({ pixelFont }).pixelFont).toBe(pixelFont);
      for (const pixelScale of WATERMARK_PIXEL_SCALES) {
        const settings = { fontStyle: 'pixel', pixelFont, fontSize: 'xl', pixelScale } as const;
        for (const width of [160, 320, 640, 1809]) {
          const layout = computeWatermarkLayout(width, text, settings, measure);
          expect([layout.pixelScale, layout.fontPx]).toEqual([pixelScale, nativePx * pixelScale]);
          expect(layout.barHeight).toBe((1 + 2 * padY + layout.lines.length * lineHeight) * pixelScale);
        }
      }
    }
  });

  it('resizes the Cubic 11 fallback of the other pixel fonts back to its own grid', () => {
    const css = readFileSync(new URL('../src/index.css', import.meta.url), 'utf8');
    for (const { nativePx } of [PIXEL_FONTS.galmuri9, PIXEL_FONTS.vga]) {
      const face = css.split('@font-face').find((rule) => rule.includes(`"Cubic 11 at ${nativePx}px"`));
      const percent = Number(face?.match(/size-adjust: (\d+)%/)?.[1]);
      expect((nativePx * percent) / 100).toBe(PIXEL_FONTS.cubic11.nativePx);
    }
  });

  it('keeps the text size of both fonts on wider pictures and only gains line length', () => {
    const text = 'AvoSSTV | Robot 36 Color | 2026-12-13 04:05:09 UTC | BV2XX | 14.230 MHz USB';
    for (const settings of [
      { fontStyle: 'pixel', pixelFont: 'cubic11', fontSize: 'md', pixelScale: 1 },
      { fontStyle: 'pixel', pixelFont: 'cubic11', fontSize: 'md', pixelScale: 3 },
      { fontStyle: 'smooth', pixelFont: 'cubic11', fontSize: 'lg', pixelScale: 1 },
    ] as const) {
      const [plain, ...wider] = [1, 2, 3, 4].map((factor) =>
        computeWatermarkLayout(320 * factor, text, settings, (s) => Array.from(s).length * 7),
      );
      for (const { fontPx, lineHeight, padX, lines } of wider) {
        expect([fontPx, lineHeight, padX]).toEqual([plain.fontPx, plain.lineHeight, plain.padX]);
        expect(lines.length).toBeLessThan(plain.lines.length);
      }
    }
  });

  it('builds local-time export filenames defaulting to date-first and supporting mode-first', () => {
    expect(DEFAULT_WATERMARK_SETTINGS.filenameOrder).toBe('date-first');
    expect(sanitizeWatermarkSettings({ filenameOrder: 'invalid' }).filenameOrder).toBe('date-first');
    expect(sanitizeWatermarkSettings({ filenameOrder: 'mode-first' }).filenameOrder).toBe('mode-first');

    const localTs = formatLocalFilenameTimestamp(fixedTs);
    expect(localTs).toMatch(/^\d{8}-\d{6}$/);

    expect(
      buildExportFilename({
        prefix: 'sstv',
        modeTag: 'R36',
        timestamp: fixedTs,
        ext: 'png',
      }),
    ).toBe(`${localTs}_sstv-r36.png`);

    expect(
      buildExportFilename({
        prefix: 'sstv',
        modeTag: 'R36',
        timestamp: fixedTs,
        ext: 'png',
        order: 'mode-first',
      }),
    ).toBe(`sstv-r36_${localTs}.png`);

    expect(
      buildExportFilename({
        prefix: 'wefax',
        modeTag: 'ioc576c-120lpm',
        timestamp: fixedTs,
        ext: 'wav',
        order: 'date-first',
      }),
    ).toBe(`${localTs}_wefax-ioc576c-120lpm.wav`);
  });

  it('stores SSTV and WEFAX export upscale separately, validates live preview modes, and clamps giant canvases safely', () => {
    expect(DEFAULT_WATERMARK_SETTINGS.livePreviewMode).toBe('scanline');
    expect(DEFAULT_WATERMARK_SETTINGS.postDecodeAutoSwitch).toBe('always');
    expect(DEFAULT_WATERMARK_SETTINGS.avoxaSmoothTransition).toBe(false);
    expect(sanitizeWatermarkSettings({ avoxaSmoothTransition: true }).avoxaSmoothTransition).toBe(true);
    expect(sanitizeWatermarkSettings({ avoxaSmoothTransition: 'yes' }).avoxaSmoothTransition).toBe(false);
    expect(DEFAULT_WATERMARK_SETTINGS.sstvUpscale).toEqual({ enabled: false, factor: 2 });
    expect(DEFAULT_WATERMARK_SETTINGS.wefaxUpscale).toEqual({ enabled: false, factor: 2 });

    const sanitized = sanitizeWatermarkSettings({
      livePreviewMode: 'waterfall-up',
      postDecodeAutoSwitch: 'manual-only',
      sstvUpscale: { enabled: true, factor: 4 },
      wefaxUpscale: { enabled: false, factor: 3 },
    });
    expect(sanitized.livePreviewMode).toBe('waterfall-up');
    expect(sanitized.postDecodeAutoSwitch).toBe('manual-only');
    expect(sanitized.sstvUpscale).toEqual({ enabled: true, factor: 4 });
    expect(sanitized.wefaxUpscale).toEqual({ enabled: false, factor: 3 });

    const invalid = sanitizeWatermarkSettings({
      livePreviewMode: 'diagonal',
      postDecodeAutoSwitch: 'sometimes',
      sstvUpscale: { enabled: true, factor: 99 },
      wefaxUpscale: null,
    });
    expect(invalid.livePreviewMode).toBe('scanline');
    expect(invalid.postDecodeAutoSwitch).toBe('always');
    expect(invalid.sstvUpscale).toEqual({ enabled: true, factor: 2 });
    expect(invalid.wefaxUpscale).toEqual({ enabled: false, factor: 2 });

    // SSTV 320x240 at 4x easily fits within mobile limits
    const sstv4x = resolveSafeUpscaleFactor(320, 240, 4, {
      maxPixels: 16_000_000,
      maxDim: 8192,
    });
    expect(sstv4x).toEqual({
      requestedFactor: 4,
      effectiveFactor: 4,
      width: 1280,
      height: 960,
      clamped: false,
    });

    // Huge WEFAX 1809x1800 at 4x (7236x7200 = 52.1 MP) clamps safely on 16 MP mobile limit to 2x (3618x3600 = 13.0 MP)
    const wefaxMobile = resolveSafeUpscaleFactor(1809, 1800, 4, {
      maxPixels: 16_000_000,
      maxDim: 8192,
    });
    expect(wefaxMobile).toEqual({
      requestedFactor: 4,
      effectiveFactor: 2,
      width: 3618,
      height: 3600,
      clamped: true,
    });
  });

  it('resets only the watermark options when asked from the watermark dialog', () => {
    const general = {
      enabled: true,
      filenameOrder: 'mode-first',
      livePreviewMode: 'waterfall-up',
      avoxaSmoothTransition: true,
      postDecodeAutoSwitch: 'never',
      sstvUpscale: { enabled: true, factor: 3 },
      wefaxUpscale: { enabled: true, factor: 4 },
      avoxaUpscale: { enabled: true, factor: 2 },
    } as const;
    const changed = { ...DEFAULT_WATERMARK_SETTINGS, ...general, fontSize: 'xl', pixelScale: 4, theme: 'light', customNote: 'QTH' } as const;
    expect(resetWatermarkOptions(changed)).toEqual({ ...DEFAULT_WATERMARK_SETTINGS, ...general });
  });

  it('rotates ImageBuffers losslessly in 90-degree clockwise steps and normalizes angles', () => {
    expect(normalizeRotationDeg(-90)).toBe(270);
    expect(normalizeRotationDeg(360)).toBe(0);
    expect(normalizeRotationDeg(450)).toBe(90);

    // 2x3 image with distinct pixel red channels 1..6
    const src = {
      width: 2,
      height: 3,
      data: new Uint8ClampedArray([
        1, 0, 0, 255, 2, 0, 0, 255,
        3, 0, 0, 255, 4, 0, 0, 255,
        5, 0, 0, 255, 6, 0, 0, 255,
      ]),
    };

    const cw90 = rotateImageBuffer(src, 90);
    expect(cw90.width).toBe(3);
    expect(cw90.height).toBe(2);
    // Row 0 after 90° CW: [5, 3, 1], Row 1: [6, 4, 2]
    const reds90 = Array.from({ length: 6 }, (_, i) => cw90.data[i * 4]);
    expect(reds90).toEqual([5, 3, 1, 6, 4, 2]);

    const ccw90 = rotateImageBuffer(src, 270);
    expect(ccw90.width).toBe(3);
    expect(ccw90.height).toBe(2);
    // Row 0 after 90° CCW (270° CW): [2, 4, 6], Row 1: [1, 3, 5]
    const reds270 = Array.from({ length: 6 }, (_, i) => ccw90.data[i * 4]);
    expect(reds270).toEqual([2, 4, 6, 1, 3, 5]);

    // 90° CW followed by 90° CCW round-trips bit-identically
    const roundtrip = rotateImageBuffer(cw90, 270);
    expect(roundtrip.width).toBe(src.width);
    expect(roundtrip.height).toBe(src.height);
    expect(Array.from(roundtrip.data)).toEqual(Array.from(src.data));
  });
});
