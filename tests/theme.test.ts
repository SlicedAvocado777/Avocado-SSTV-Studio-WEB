import { describe, expect, it } from 'vitest';
import {
  DEFAULT_THEME_PREFERENCE,
  THEME_COLOR_DARK,
  THEME_COLOR_LIGHT,
  isThemePreference,
  resolveTheme,
} from '../src/theme';

describe('Theme Preference & System Dark Mode Resolution', () => {
  it('defaults to system preference', () => {
    expect(DEFAULT_THEME_PREFERENCE).toBe('system');
  });

  it('follows system color scheme when preference is system', () => {
    expect(resolveTheme('system', false)).toBe('light');
    expect(resolveTheme('system', true)).toBe('dark');
  });

  it('respects explicit manual light, dark, and win95 overrides regardless of system scheme', () => {
    expect(resolveTheme('light', true)).toBe('light');
    expect(resolveTheme('light', false)).toBe('light');
    expect(resolveTheme('dark', false)).toBe('dark');
    expect(resolveTheme('dark', true)).toBe('dark');
    expect(resolveTheme('win95', false)).toBe('win95');
    expect(resolveTheme('win95', true)).toBe('win95');
  });

  it('validates stored preference values and uses non-pure minimalist theme colors', () => {
    expect(isThemePreference('system')).toBe(true);
    expect(isThemePreference('light')).toBe(true);
    expect(isThemePreference('dark')).toBe(true);
    expect(isThemePreference('win95')).toBe(true);
    expect(isThemePreference('auto')).toBe(false);
    expect(isThemePreference(null)).toBe(false);

    // Anti-AI Japanese Minimalism check: never pure #FFFFFF or #000000
    expect(THEME_COLOR_LIGHT).not.toBe('#FFFFFF');
    expect(THEME_COLOR_DARK).not.toBe('#000000');
  });
});
