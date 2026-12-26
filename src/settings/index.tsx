import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import {
  DEFAULT_WATERMARK_SETTINGS,
  WATERMARK_STORAGE_KEY,
  ensurePixelWatermarkFontLoaded,
  resetWatermarkOptions,
  sanitizeWatermarkSettings,
} from './watermark';
import type { WatermarkMetadata, WatermarkSettings } from './watermark';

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
  readonly pixelFontReady: boolean;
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
  const [pixelFontReady, setPixelFontReady] = useState(false);
  const [settingsView, setSettingsView] = useState<SettingsView | null>(null);
  const [previewMeta, setPreviewMeta] = useState<WatermarkMetadata | null>(null);

  // Preload bundled Cubic 11 pixel font whenever pixel style is enabled or settings modal opens
  useEffect(() => {
    if (pixelFontReady) return;
    if (settings.fontStyle !== 'pixel') return;
    if (!settings.enabled && !settingsView) return;
    let cancelled = false;
    void ensurePixelWatermarkFontLoaded().then((loaded) => {
      if (!cancelled && loaded) {
        setPixelFontReady(true);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [pixelFontReady, settings.enabled, settings.fontStyle, settingsView]);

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
      pixelFontReady,
      updateSettings,
      resetSettings,
      settingsView,
      previewMeta,
      openSettingsModal,
      closeSettingsModal,
    }),
    [
      settings,
      pixelFontReady,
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
