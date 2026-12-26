import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import {
  DEFAULT_WATERMARK_SETTINGS,
  WATERMARK_STORAGE_KEY,
  ensureWatermarkFontLoaded,
  resetWatermarkOptions,
  sanitizeWatermarkSettings,
} from './watermark';
import type { WatermarkMetadata, WatermarkPixelFont, WatermarkSettings } from './watermark';

export * from './watermark';

function readStoredWatermarkSettings(): WatermarkSettings {
  if (typeof window === 'undefined') return { ...DEFAULT_WATERMARK_SETTINGS };
  try {
    const raw = window.localStorage.getItem(WATERMARK_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_WATERMARK_SETTINGS };
    return sanitizeWatermarkSettings(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_WATERMARK_SETTINGS };
  }
}

function writeStoredWatermarkSettings(settings: WatermarkSettings): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(WATERMARK_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage access errors in private/restricted contexts
  }
}

/** What the settings dialog shows: everything, or only the watermark options. */
export type SettingsView = 'all' | 'watermark';

interface WatermarkSettingsContextValue {
  readonly settings: WatermarkSettings;
  /** The files of the chosen font are loaded. */
  readonly watermarkFontReady: boolean;
  readonly updateSettings: (patch: Partial<WatermarkSettings>) => void;
  /** Restores the defaults of everything that `view` shows. */
  readonly resetSettings: (view: SettingsView) => void;
  /** `null` = closed. */
  readonly settingsView: SettingsView | null;
  readonly previewMeta: WatermarkMetadata | null;
  readonly openSettingsModal: (view: SettingsView, meta?: WatermarkMetadata | null) => void;
  readonly closeSettingsModal: () => void;
}

const WatermarkSettingsContext = createContext<WatermarkSettingsContextValue | null>(null);

export function WatermarkSettingsProvider({ children }: { readonly children: ReactNode }) {
  const [settings, setSettingsState] = useState<WatermarkSettings>(readStoredWatermarkSettings);
  const [loadedPixelFont, setLoadedPixelFont] = useState<WatermarkPixelFont | null>(null);
  const [settingsView, setSettingsView] = useState<SettingsView | null>(null);
  const [previewMeta, setPreviewMeta] = useState<WatermarkMetadata | null>(null);

  const { fontStyle, pixelFont } = settings;
  const watermarkFontReady = fontStyle === 'smooth' || loadedPixelFont === pixelFont;

  // Preload the chosen font whenever the watermark is on or the settings dialog opens
  useEffect(() => {
    if (watermarkFontReady) return;
    if (!settings.enabled && !settingsView) return;
    let cancelled = false;
    void ensureWatermarkFontLoaded({ fontStyle, pixelFont }).then((loaded) => {
      if (!cancelled && loaded) {
        setLoadedPixelFont(pixelFont);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [watermarkFontReady, settings.enabled, fontStyle, pixelFont, settingsView]);

  const updateSettings = useCallback((patch: Partial<WatermarkSettings>) => {
    setSettingsState((prev) => {
      const next = sanitizeWatermarkSettings({ ...prev, ...patch });
      writeStoredWatermarkSettings(next);
      return next;
    });
  }, []);

  const resetSettings = useCallback((view: SettingsView) => {
    setSettingsState((prev) => {
      const next = view === 'watermark' ? resetWatermarkOptions(prev) : { ...DEFAULT_WATERMARK_SETTINGS };
      writeStoredWatermarkSettings(next);
      return next;
    });
  }, []);

  const openSettingsModal = useCallback((view: SettingsView, meta?: WatermarkMetadata | null) => {
    setPreviewMeta(meta ?? null);
    setSettingsView(view);
  }, []);

  const closeSettingsModal = useCallback(() => {
    setSettingsView(null);
  }, []);

  const value = useMemo<WatermarkSettingsContextValue>(
    () => ({
      settings,
      watermarkFontReady,
      updateSettings,
      resetSettings,
      settingsView,
      previewMeta,
      openSettingsModal,
      closeSettingsModal,
    }),
    [
      settings,
      watermarkFontReady,
      updateSettings,
      resetSettings,
      settingsView,
      previewMeta,
      openSettingsModal,
      closeSettingsModal,
    ],
  );

  return (
    <WatermarkSettingsContext.Provider value={value}>
      {children}
    </WatermarkSettingsContext.Provider>
  );
}

export function useWatermarkSettings(): WatermarkSettingsContextValue {
  const ctx = useContext(WatermarkSettingsContext);
  if (!ctx) {
    throw new Error('useWatermarkSettings must be used within a WatermarkSettingsProvider');
  }
  return ctx;
}
