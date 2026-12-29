import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';

export type ThemePreference = 'system' | 'light' | 'dark' | 'win95';
export type ResolvedTheme = 'light' | 'dark' | 'win95';
export type Win95Tone = 'classic' | 'dark';

export const DEFAULT_THEME_PREFERENCE: ThemePreference = 'system';
export const THEME_STORAGE_KEY = 'sstv-studio-theme';
export const WIN95_TONE_STORAGE_KEY = 'sstv-studio-win95-tone';
export const WIN95_HINT_DISMISSED_KEY = 'sstv-studio-win95-hint-dismissed';
export const THEME_COLOR_LIGHT = '#FAF9F6';
export const THEME_COLOR_DARK = '#1C1B19';
export const THEME_COLOR_WIN95 = '#008080';
export const THEME_COLOR_WIN95_DARK = '#0E2B2B';
export const THEME_COLOR_WIN95_MOBILE = '#000080';
export const THEME_COLOR_WIN95_MOBILE_DARK = '#001B5E';

export function isThemePreference(value: unknown): value is ThemePreference {
  return value === 'system' || value === 'light' || value === 'dark' || value === 'win95';
}

export function isWin95Tone(value: unknown): value is Win95Tone {
  return value === 'classic' || value === 'dark';
}

export function resolveTheme(
  preference: ThemePreference,
  systemPrefersDark: boolean,
): ResolvedTheme {
  if (preference === 'light' || preference === 'dark' || preference === 'win95') {
    return preference;
  }
  return systemPrefersDark ? 'dark' : 'light';
}

function readUrlThemePreference(): ThemePreference | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = new URLSearchParams(window.location.search).get('theme')?.toLowerCase();
    if (isThemePreference(raw)) return raw;
  } catch {
    // Ignore URL parsing errors
  }
  return null;
}

function readUrlWin95Tone(): Win95Tone | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = new URLSearchParams(window.location.search).get('tone')?.toLowerCase();
    if (isWin95Tone(raw)) return raw;
  } catch {
    // Ignore URL parsing errors
  }
  return null;
}

function clearThemeUrlParams(): void {
  if (typeof window === 'undefined' || !window.history?.replaceState) return;
  try {
    const url = new URL(window.location.href);
    let changed = false;
    if (url.searchParams.has('theme')) {
      url.searchParams.delete('theme');
      changed = true;
    }
    if (url.searchParams.has('tone')) {
      url.searchParams.delete('tone');
      changed = true;
    }
    if (changed) {
      window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
    }
  } catch {
    // Ignore history API restrictions
  }
}

function readStoredPreference(): ThemePreference {
  const fromUrl = readUrlThemePreference();
  if (fromUrl) return fromUrl;
  if (typeof window === 'undefined') return DEFAULT_THEME_PREFERENCE;
  try {
    const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (isThemePreference(saved)) return saved;
  } catch {
    // Ignore storage access errors in private/restricted browsing contexts
  }
  return DEFAULT_THEME_PREFERENCE;
}

function readStoredWin95Tone(): Win95Tone {
  const fromUrl = readUrlWin95Tone();
  if (fromUrl) return fromUrl;
  if (typeof window === 'undefined') return 'classic';
  try {
    const saved = window.localStorage.getItem(WIN95_TONE_STORAGE_KEY);
    if (isWin95Tone(saved)) return saved;
  } catch {
    // Ignore storage access errors
  }
  return 'classic';
}

function readInitialShowWin95Hint(initialPref: ThemePreference): boolean {
  if (initialPref === 'win95' || typeof window === 'undefined') return false;
  try {
    if (window.localStorage.getItem(WIN95_HINT_DISMISSED_KEY) === '1') return false;
    if (window.localStorage.getItem(THEME_STORAGE_KEY) === 'win95') return false;
  } catch {
    return false;
  }
  return true;
}

function readSystemPrefersDark(): boolean {
  if (typeof window === 'undefined' || !window.matchMedia) return false;
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

interface ThemeContextValue {
  readonly preference: ThemePreference;
  readonly resolvedTheme: ResolvedTheme;
  readonly isWin95: boolean;
  readonly win95Tone: Win95Tone;
  readonly pendingWin95Confirm: boolean;
  readonly showWin95Hint: boolean;
  readonly dismissWin95Hint: () => void;
  readonly setPreference: (next: ThemePreference) => void;
  readonly requestPreference: (next: ThemePreference) => void;
  readonly confirmWin95: () => void;
  readonly cancelWin95: () => void;
  readonly toggleWin95Tone: () => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

export function ThemeProvider({ children }: { readonly children: ReactNode }) {
  const [preference, setPreferenceState] = useState<ThemePreference>(readStoredPreference);
  const [win95Tone, setWin95ToneState] = useState<Win95Tone>(readStoredWin95Tone);
  const [pendingWin95Confirm, setPendingWin95Confirm] = useState(false);
  const [showWin95Hint, setShowWin95Hint] = useState<boolean>(() =>
    readInitialShowWin95Hint(readStoredPreference()),
  );
  const [systemPrefersDark, setSystemPrefersDark] = useState<boolean>(readSystemPrefersDark);

  const dismissWin95Hint = useCallback(() => {
    setShowWin95Hint(false);
    try {
      window.localStorage.setItem(WIN95_HINT_DISMISSED_KEY, '1');
    } catch {
      // Ignore storage access errors
    }
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const handleChange = (event: MediaQueryListEvent) => {
      setSystemPrefersDark(event.matches);
    };
    setSystemPrefersDark(mq.matches);
    mq.addEventListener('change', handleChange);
    return () => mq.removeEventListener('change', handleChange);
  }, []);

  const setPreference = useCallback(
    (next: ThemePreference) => {
      setPreferenceState(next);
      clearThemeUrlParams();
      if (next === 'win95') {
        dismissWin95Hint();
      }
      try {
        window.localStorage.setItem(THEME_STORAGE_KEY, next);
      } catch {
        // Ignore storage access errors
      }
    },
    [dismissWin95Hint],
  );

  const requestPreference = useCallback(
    (next: ThemePreference) => {
      if (next === 'win95' && preference !== 'win95') {
        dismissWin95Hint();
        setPendingWin95Confirm(true);
        return;
      }
      setPendingWin95Confirm(false);
      setPreference(next);
    },
    [preference, setPreference, dismissWin95Hint],
  );

  const confirmWin95 = useCallback(() => {
    setPendingWin95Confirm(false);
    setPreference('win95');
  }, [setPreference]);

  const cancelWin95 = useCallback(() => {
    setPendingWin95Confirm(false);
  }, []);

  const toggleWin95Tone = useCallback(() => {
    setWin95ToneState((prev) => {
      const next: Win95Tone = prev === 'classic' ? 'dark' : 'classic';
      try {
        window.localStorage.setItem(WIN95_TONE_STORAGE_KEY, next);
      } catch {
        // Ignore storage access errors
      }
      return next;
    });
  }, []);

  const resolvedTheme = resolveTheme(preference, systemPrefersDark);
  const isWin95 = resolvedTheme === 'win95';

  useEffect(() => {
    if (typeof document === 'undefined') return;
    document.documentElement.dataset.theme = resolvedTheme;
    if (resolvedTheme === 'win95') {
      document.documentElement.dataset.win95Tone = win95Tone;
    } else {
      delete document.documentElement.dataset.win95Tone;
    }
    const metaThemeColor = document.querySelector('meta[name="theme-color"]');
    if (metaThemeColor) {
      const isNarrow = typeof window !== 'undefined' && window.innerWidth < 1024;
      metaThemeColor.setAttribute(
        'content',
        resolvedTheme === 'win95'
          ? isNarrow
            ? win95Tone === 'dark'
              ? THEME_COLOR_WIN95_MOBILE_DARK
              : THEME_COLOR_WIN95_MOBILE
            : win95Tone === 'dark'
              ? THEME_COLOR_WIN95_DARK
              : THEME_COLOR_WIN95
          : resolvedTheme === 'dark'
            ? THEME_COLOR_DARK
            : THEME_COLOR_LIGHT,
      );
    }
  }, [resolvedTheme, win95Tone]);

  const value = useMemo<ThemeContextValue>(
    () => ({
      preference,
      resolvedTheme,
      isWin95,
      win95Tone,
      pendingWin95Confirm,
      showWin95Hint,
      dismissWin95Hint,
      setPreference,
      requestPreference,
      confirmWin95,
      cancelWin95,
      toggleWin95Tone,
    }),
    [
      preference,
      resolvedTheme,
      isWin95,
      win95Tone,
      pendingWin95Confirm,
      showWin95Hint,
      dismissWin95Hint,
      setPreference,
      requestPreference,
      confirmWin95,
      cancelWin95,
      toggleWin95Tone,
    ],
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) {
    throw new Error('useTheme must be used within a ThemeProvider');
  }
  return ctx;
}
