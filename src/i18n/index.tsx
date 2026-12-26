import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { DEFAULT_LOCALE, LOCALE_OPTIONS } from './types';
import type { Locale, LocaleOption, Messages } from './types';
import { en } from './locales/en';
import { zhTW } from './locales/zhTW';
import { zhCN } from './locales/zhCN';
import { ja } from './locales/ja';
import { de } from './locales/de';
import { es } from './locales/es';
import { ko } from './locales/ko';
import { fr } from './locales/fr';
import { ru } from './locales/ru';

export { DEFAULT_LOCALE, LOCALE_OPTIONS };
export type { Locale, LocaleOption, Messages };

export const MESSAGES: Readonly<Record<Locale, Messages>> = {
  en,
  'zh-TW': zhTW,
  'zh-CN': zhCN,
  ja,
  de,
  es,
  ko,
  fr,
  ru,
};

const STORAGE_KEY = 'sstv-studio-locale';

function isSupportedLocale(value: unknown): value is Locale {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(MESSAGES, value);
}

function readStoredLocale(): Locale {
  if (typeof window === 'undefined') return DEFAULT_LOCALE;
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (isSupportedLocale(saved)) return saved;
  } catch {
    // Ignore storage access errors in restricted/private contexts
  }
  return DEFAULT_LOCALE;
}

export function formatMessage(
  template: string,
  params: Readonly<Record<string, string | number>>,
): string {
  return template.replace(/\{(\w+)\}/g, (_, key: string) =>
    Object.prototype.hasOwnProperty.call(params, key) ? String(params[key]) : `{${key}}`,
  );
}

interface I18nContextValue {
  readonly locale: Locale;
  readonly setLocale: (locale: Locale) => void;
  readonly currentLocaleOption: LocaleOption;
  readonly t: Messages;
}

const I18nContext = createContext<I18nContextValue | null>(null);

export function I18nProvider({ children }: { readonly children: ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>(readStoredLocale);

  const setLocale = useCallback((next: Locale) => {
    setLocaleState(next);
    try {
      window.localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // Ignore storage access errors
    }
  }, []);

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.lang = locale;
    }
  }, [locale]);

  const value = useMemo<I18nContextValue>(() => {
    const currentLocaleOption =
      LOCALE_OPTIONS.find((opt) => opt.code === locale) ?? LOCALE_OPTIONS[0];
    return {
      locale,
      setLocale,
      currentLocaleOption,
      t: MESSAGES[locale],
    };
  }, [locale, setLocale]);

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (!ctx) {
    throw new Error('useI18n must be used within an I18nProvider');
  }
  return ctx;
}
