import { describe, expect, it } from 'vitest';
import { DEFAULT_LOCALE, LOCALE_OPTIONS, MESSAGES, formatMessage } from '../src/i18n';
import type { Locale } from '../src/i18n';

function flattenStrings(obj: unknown, prefix = ''): Record<string, string> {
  const out: Record<string, string> = {};
  if (typeof obj === 'string') {
    out[prefix] = obj;
    return out;
  }
  if (obj && typeof obj === 'object') {
    for (const [k, v] of Object.entries(obj)) {
      const next = prefix ? `${prefix}.${k}` : k;
      Object.assign(out, flattenStrings(v, next));
    }
  }
  return out;
}

function extractPlaceholders(str: string): string[] {
  const matches = str.match(/\{(\w+)\}/g) ?? [];
  return [...new Set(matches)].sort();
}

describe('i18n Multi-Language Catalog', () => {
  it('defaults to English and exposes all 9 requested locales', () => {
    expect(DEFAULT_LOCALE).toBe('en');
    const codes = LOCALE_OPTIONS.map((o) => o.code);
    expect(codes).toEqual(['en', 'zh-TW', 'zh-CN', 'ja', 'de', 'es', 'ko', 'fr', 'ru']);
  });

  it('has complete, non-empty translations with matching placeholders across all locales', () => {
    const enFlat = flattenStrings(MESSAGES.en);
    const enKeys = Object.keys(enFlat).sort();
    expect(enKeys.length).toBeGreaterThan(120);

    for (const opt of LOCALE_OPTIONS) {
      const flat = flattenStrings(MESSAGES[opt.code as Locale]);
      expect(Object.keys(flat).sort()).toEqual(enKeys);

      for (const key of enKeys) {
        expect(flat[key].trim().length, `Empty translation ${opt.code}:${key}`).toBeGreaterThan(0);
        expect(
          extractPlaceholders(flat[key]),
          `Mismatched placeholders in ${opt.code}:${key}`,
        ).toEqual(extractPlaceholders(enFlat[key]));
      }
    }
  });

  it('formats placeholder variables safely', () => {
    expect(
      formatMessage('Output {w}×{h} px (Logical {lw}×{lh})', {
        w: 320,
        h: 240,
        lw: 960,
        lh: 720,
      }),
    ).toBe('Output 320×240 px (Logical 960×720)');
  });
});
