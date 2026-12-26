import { describe, expect, it } from 'vitest';
import {
  DEFAULT_WATERMARK_SETTINGS,
  PIXEL_FONT_NATIVE_PX,
  buildExportFilename,
  buildWatermarkText,
  computeWatermarkFontPx,
  computeWatermarkLayout,
  computeWatermarkPixelScale,
  formatLocalFilenameTimestamp,
  formatWatermarkTimestamp,
  resolveSafeUpscaleFactor,
  resetWatermarkOptions,
  sanitizeWatermarkSettings,
  wrapWatermarkLines,
} from '../src/settings/watermark';

describe('Decoded Image Watermark & Settings', () => {
  const fixedTs = Date.UTC(2026, 11, 13, 4, 5, 9); // 2026-12-13 04:05:09 UTC

  it('uses Avocado SSTV, Cubic 11 pixel font, and top position as defaults and sanitizes corrupted storage values', () => {
    expect(DEFAULT_WATERMARK_SETTINGS.softwareName).toBe('Avocado SSTV');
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
    expect(sanitized.position).toBe('top');
    expect(sanitizeWatermarkSettings({ position: 'bottom' }).position).toBe('bottom');
    expect(sanitized.fontSize).toBe(DEFAULT_WATERMARK_SETTINGS.fontSize);
    expect(sanitized.alignment).toBe(DEFAULT_WATERMARK_SETTINGS.alignment);
    expect(sanitized.theme).toBe(DEFAULT_WATERMARK_SETTINGS.theme);
  });

  it('formats locked capture timestamps accurately in UTC and local modes across all formats', () => {
    expect(formatWatermarkTimestamp(fixedTs, 'utc', 'ymd-hms')).toBe('2026-12-13 04:05:09 UTC');
    expect(formatWatermarkTimestamp(fixedTs, 'utc', 'ymd-hm')).toBe('2026-12-13 04:05 UTC');
    expect(formatWatermarkTimestamp(fixedTs, 'utc', 'slash-hms')).toBe('2026/12/13 04:05:09 UTC');
    expect(formatWatermarkTimestamp(fixedTs, 'utc', 'slash-hm')).toBe('2026/12/13 04:05 UTC');
    expect(formatWatermarkTimestamp(fixedTs, 'utc', 'date-only')).toBe('2026-12-13 UTC');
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
    expect(text1).toBe('Avocado SSTV | Robot 36 Color | 2026-12-13 04:05:09 UTC');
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
      'Avocado SSTV | WEFAX IOC 576 Color · 120 LPM | 2026-12-13 04:05:09 UTC | BV2XX | 14.230 MHz USB',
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
    const fontSm = computeWatermarkFontPx(320, 'sm');
    const fontLg = computeWatermarkFontPx(320, 'lg');
    expect(fontLg).toBeGreaterThan(fontSm);

    const shortLayout = computeWatermarkLayout(
      320,
      'Avocado SSTV',
      'md',
      (s) => Array.from(s).length * 7,
    );
    const longLayout = computeWatermarkLayout(
      320,
      'Avocado SSTV | Robot 36 Color | 2026-12-13 04:05:09 UTC | BV2XX | Long receiver station note for wrapping',
      'md',
      (s) => Array.from(s).length * 7,
    );
    expect(longLayout.fontPx).toBe(shortLayout.fontPx); // NEVER shrinks font to fit single line
    expect(longLayout.lines.length).toBeGreaterThan(shortLayout.lines.length);
    expect(longLayout.barHeight).toBeGreaterThan(shortLayout.barHeight);
  });

  it('snaps Cubic 11 pixel font to strict integer multiples of its native 12px em grid and expands height on wrap', () => {
    expect(PIXEL_FONT_NATIVE_PX).toBe(12);
    for (const width of [160, 320, 640, 905, 1809]) {
      for (const size of ['xs', 'sm', 'md', 'lg', 'xl'] as const) {
        const scale = computeWatermarkPixelScale(width, size);
        const px = computeWatermarkFontPx(width, size, 'pixel');
        expect(Number.isInteger(scale)).toBe(true);
        expect(scale).toBeGreaterThanOrEqual(1);
        expect(px).toBe(scale * PIXEL_FONT_NATIVE_PX);
      }
    }

    // 320px classic SSTV: md is native 12px (1x), lg is 24px (2x), xl is 36px (3x)
    expect(computeWatermarkFontPx(320, 'md', 'pixel')).toBe(12);
    expect(computeWatermarkFontPx(320, 'lg', 'pixel')).toBe(24);
    expect(computeWatermarkFontPx(320, 'xl', 'pixel')).toBe(36);

    // 1809px WEFAX: monotonically increasing integer multiples of 12px
    const wefaxPxs = (['xs', 'sm', 'md', 'lg', 'xl'] as const).map((s) =>
      computeWatermarkFontPx(1809, s, 'pixel'),
    );
    expect(wefaxPxs).toEqual([48, 60, 72, 96, 108]);

    // Multi-line pixel layout preserves exact 12px scale and grows barHeight in integer multiples
    const measure12px = (s: string) => Array.from(s).length * 7;
    const singlePixel = computeWatermarkLayout(320, 'Avocado SSTV', 'md', measure12px, 'pixel');
    const multiPixel = computeWatermarkLayout(
      320,
      'Avocado SSTV | Robot 36 Color | 2026-12-13 04:05:09 UTC | BV2XX | 繁體中文備註測試',
      'md',
      measure12px,
      'pixel',
    );
    expect(multiPixel.pixelScale).toBe(singlePixel.pixelScale);
    expect(multiPixel.fontPx).toBe(12);
    expect(multiPixel.lines.length).toBeGreaterThanOrEqual(2);
    expect(multiPixel.barHeight).toBeGreaterThan(singlePixel.barHeight);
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
    const changed = { ...DEFAULT_WATERMARK_SETTINGS, ...general, fontSize: 'xl', theme: 'light', customNote: 'QTH' } as const;
    expect(resetWatermarkOptions(changed)).toEqual({ ...DEFAULT_WATERMARK_SETTINGS, ...general });
  });
});
