import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import {
  DEFAULT_WATERMARK_SETTINGS,
  WATERMARK_STORAGE_KEY,
  ensurePixelWatermarkFontLoaded,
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

interface WatermarkSettingsContextValue {
  readonly settings: WatermarkSettings;
  readonly pixelFontReady: boolean;
  readonly updateSettings: (patch: Partial<WatermarkSettings>) => void;
  readonly resetSettings: () => void;
  readonly settingsModalOpen: boolean;
  readonly previewMeta: WatermarkMetadata | null;
  readonly openSettingsModal: (meta?: WatermarkMetadata | null) => void;
  readonly closeSettingsModal: () => void;
}

const WatermarkSettingsContext = createContext<WatermarkSettingsContextValue | null>(null);

export function WatermarkSettingsProvider({ children }: { readonly children: ReactNode }) {
  const [settings, setSettingsState] = useState<WatermarkSettings>(readStoredWatermarkSettings);
  const [pixelFontReady, setPixelFontReady] = useState(false);
  const [settingsModalOpen, setSettingsModalOpen] = useState(false);
  const [previewMeta, setPreviewMeta] = useState<WatermarkMetadata | null>(null);

  // Preload bundled Cubic 11 pixel font whenever pixel style is enabled or settings modal opens
  useEffect(() => {
    if (pixelFontReady) return;
    if (settings.fontStyle !== 'pixel') return;
    if (!settings.enabled && !settingsModalOpen) return;
    let cancelled = false;
    void ensurePixelWatermarkFontLoaded().then((loaded) => {
      if (!cancelled && loaded) {
        setPixelFontReady(true);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [pixelFontReady, settings.enabled, settings.fontStyle, settingsModalOpen]);

  const updateSettings = useCallback((patch: Partial<WatermarkSettings>) => {
    setSettingsState((prev) => {
      const next = sanitizeWatermarkSettings({ ...prev, ...patch });
      writeStoredWatermarkSettings(next);
      return next;
    });
  }, []);

  const resetSettings = useCallback(() => {
    const next = { ...DEFAULT_WATERMARK_SETTINGS };
    setSettingsState(next);
    writeStoredWatermarkSettings(next);
  }, []);

  const openSettingsModal = useCallback((meta?: WatermarkMetadata | null) => {
    setPreviewMeta(meta ?? null);
    setSettingsModalOpen(true);
  }, []);

  const closeSettingsModal = useCallback(() => {
    setSettingsModalOpen(false);
  }, []);

  const value = useMemo<WatermarkSettingsContextValue>(
    () => ({
      settings,
      pixelFontReady,
      updateSettings,
      resetSettings,
      settingsModalOpen,
      previewMeta,
      openSettingsModal,
      closeSettingsModal,
    }),
    [
      settings,
      pixelFontReady,
      updateSettings,
      resetSettings,
      settingsModalOpen,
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
