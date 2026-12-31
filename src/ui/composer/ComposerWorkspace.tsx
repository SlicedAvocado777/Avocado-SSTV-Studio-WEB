import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Contrast,
  Copy,
  Download,
  Eye,
  EyeOff,
  FlipHorizontal2,
  FlipVertical2,
  Grid2x2,
  ImagePlus,
  Layers,
  Lock,
  Play,
  Radio,
  Redo2,
  RotateCcw,
  RotateCw,
  SlidersHorizontal,
  Square,
  Trash2,
  Type,
  Undo2,
  Unlock,
  Volume1,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import type { RadioProtocol, SstvAudioEngine, TxPlaybackState } from '../../audio';
import {
  DEFAULT_RESAMPLE_METHOD,
  RESAMPLE_METHOD_OPTIONS,
  VOX_TONES_HZ,
  VOX_TONE_MS,
  WEFAX_MODE_PRESETS,
  WEFAX_SUPPORTED_LPMS,
  estimateTransmissionMs,
  getAvoxaDimensions,
  DEFAULT_AVOXA_MODE_ID,
  getAvoxaModeById,
  estimateWefaxDurationMs,
  getModeById,
  getWefaxModeId,
  getWefaxWidth,
  parseWefaxModeId,
  selectBestAvoxaAspect,
} from '../../dsp';
import type {
  AvoxaAspectCode,
  AvoxaModeId,
  ImageBuffer,
  ResampleMethod,
  WefaxIoc,
  WefaxLpm,
  WefaxModeId,
  WefaxTimingPreset,
} from '../../dsp';
import { buildAvoxaDisplayMode } from '../../hooks/useSstvSession';
import { formatMessage, useI18n } from '../../i18n';
import { buildExportFilename, useWatermarkSettings } from '../../settings';
import { useTheme } from '../../theme';
import { HorizontalResizeHandle } from '../HorizontalResizeHandle';
import { TxVolumePopover } from '../TxVolumePopover';
import { WorkspaceHeader } from '../WorkspaceHeader';
import { Win95CloseIcon } from '../win95/Win95Icons';
import { Win95ScrollArea } from '../win95/Win95ScrollArea';
import { AvoxaModeControls, isAvoxaTextTooSmall } from './AvoxaModeControls';
import type { AvoxaAspectChoice } from './AvoxaModeControls';
import { ComposerStage } from './ComposerStage';
import type { ComposerStageHandle } from './ComposerStage';
import { SharpenPreviewPanel } from './SharpenPreviewPanel';
import { generateNtscTestPatternDataUrl } from './ntscPattern';
import {
  HAM_TEXT_TEMPLATES,
  formatDuration,
  getLogicalArtboardSize,
  groupModesByFamily,
} from './types';
import type { ComposerLayer, ImageLayer, TextLayer } from './types';

interface ComposerWorkspaceProps {
  readonly engine: SstvAudioEngine;
  readonly protocol: RadioProtocol;
  readonly onChangeProtocol: (protocol: RadioProtocol) => void;
  readonly wefaxIoc: WefaxIoc;
  readonly wefaxColor: boolean;
  readonly onChangeWefaxMode: (ioc: WefaxIoc, color: boolean) => void;
  readonly wefaxLpm: WefaxLpm;
  readonly onChangeWefaxLpm: (lpm: WefaxLpm) => void;
  readonly isMobile: boolean;
  readonly txVolume: number;
  readonly onChangeTxVolume: (volume: number) => void;
  readonly txProgress: TxPlaybackState;
  readonly replyImageUrl: string | null;
  readonly onConsumeReplyImage: () => void;
  readonly pendingImageFiles?: File[] | null;
  readonly onConsumePendingImageFiles?: () => void;
  readonly onToast: (msg: string) => void;
}

type MobileDrawerTab = 'layers' | 'text' | 'output' | null;

const WEFAX_LOGICAL_WIDTH = 1809;
const WEFAX_MIN_LOGICAL_HEIGHT = 100;
const WEFAX_MAX_LOGICAL_HEIGHT = 2400;
const WIN95_ENCODE_STAGE_H_KEY = 'sstv-studio-win95-encode-stage-h';

function getDefaultWin95EncodeStageH(): number {
  const vh = typeof window !== 'undefined' ? window.innerHeight : 900;
  return Math.max(320, Math.min(600, Math.round(vh * 0.64)));
}

function loadSavedWin95EncodeStageH(): number {
  const fallback = getDefaultWin95EncodeStageH();
  if (typeof window === 'undefined') return fallback;
  try {
    const raw = window.localStorage.getItem(WIN95_ENCODE_STAGE_H_KEY);
    if (!raw) return fallback;
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed >= 220 && parsed <= 1600) {
      return Math.round(parsed);
    }
  } catch {
    // Ignore storage access errors
  }
  return fallback;
}

interface ComposerSnapshot {
  readonly layers: ComposerLayer[];
  readonly wefaxLogicalHeight: number;
}

let layerSeq = 1;
function nextLayerId(prefix: string): string {
  return `${prefix}-${Date.now()}-${layerSeq++}`;
}

export function ComposerWorkspace({
  engine,
  protocol,
  onChangeProtocol,
  wefaxIoc,
  wefaxColor,
  onChangeWefaxMode,
  wefaxLpm,
  onChangeWefaxLpm,
  isMobile,
  txVolume,
  onChangeTxVolume,
  txProgress,
  replyImageUrl,
  onConsumeReplyImage,
  pendingImageFiles,
  onConsumePendingImageFiles,
  onToast,
}: ComposerWorkspaceProps) {
  const { t } = useI18n();
  const { isWin95 } = useTheme();
  const { settings: globalSettings } = useWatermarkSettings();
  const isWefax = protocol === 'wefax';
  const isAvoxa = protocol === 'avoxa';
  const modeGroups = useMemo(() => groupModesByFamily(t.modeFamilies), [t.modeFamilies]);
  const [modeId, setModeId] = useState('robot36');
  const sstvMode = useMemo(
    () => getModeById(modeId) ?? modeGroups[0].modes[0],
    [modeId, modeGroups],
  );
  const [layers, setLayers] = useState<ComposerLayer[]>([]);

  // AVOXA: "auto" follows the shape of the first picture on the artboard
  const [avoxaModeId, setAvoxaModeId] = useState<AvoxaModeId>(DEFAULT_AVOXA_MODE_ID);
  const [avoxaAspectChoice, setAvoxaAspectChoice] = useState<AvoxaAspectChoice>('auto');
  const avoxaMode = getAvoxaModeById(avoxaModeId);
  const avoxaAutoAspect = useMemo<AvoxaAspectCode>(() => {
    const picture = layers.find(
      (l): l is ImageLayer => l.type === 'image' && l.visible && !l.isTestPattern,
    );
    return picture ? selectBestAvoxaAspect(picture.naturalWidth, picture.naturalHeight) : 0;
  }, [layers]);
  const avoxaAspect = avoxaAspectChoice === 'auto' ? avoxaAutoAspect : avoxaAspectChoice;

  /** Picture geometry of the active SSTV or AVOXA mode. */
  const mode = useMemo(() => {
    if (!isAvoxa) return sstvMode;
    const { width, height } = getAvoxaDimensions(avoxaMode.tier, avoxaAspect);
    return buildAvoxaDisplayMode(avoxaMode.id, width, height);
  }, [avoxaAspect, avoxaMode, isAvoxa, sstvMode]);

  // WEFAX 1809px semi-decoupled logical height (single source of truth in Undo history)
  const [wefaxLogicalHeight, setWefaxLogicalHeight] = useState(1200);
  const [wefaxLinesDraft, setWefaxLinesDraft] = useState('1200');
  const [wefaxTimingPreset, setWefaxTimingPreset] = useState<WefaxTimingPreset>('standard');
  const [wefaxHighContrast, setWefaxHighContrast] = useState(false);
  const [wefaxInvertImage, setWefaxInvertImage] = useState(false);

  const wefaxOutputWidth = getWefaxWidth(wefaxIoc);
  const wefaxOutputLines =
    wefaxIoc === 576
      ? wefaxLogicalHeight
      : Math.max(50, Math.min(1200, Math.round(wefaxLogicalHeight / 2)));
  const wefaxMinLines = wefaxIoc === 576 ? 100 : 50;
  const wefaxMaxLines = wefaxIoc === 576 ? 2400 : 1200;

  const logical = useMemo(
    () =>
      isWefax
        ? {
            width: WEFAX_LOGICAL_WIDTH,
            height: wefaxIoc === 576 ? wefaxOutputLines : wefaxOutputLines * 2,
          }
        : getLogicalArtboardSize(mode),
    [isWefax, mode, wefaxIoc, wefaxOutputLines],
  );

  const outputSize = useMemo(
    () =>
      isWefax
        ? { width: wefaxOutputWidth, height: wefaxOutputLines }
        : { width: mode.width, height: mode.height },
    [isWefax, mode.height, mode.width, wefaxOutputLines, wefaxOutputWidth],
  );

  // Keep draft text input synchronized when IOC switches or Undo/Redo changes logical height
  useEffect(() => {
    setWefaxLinesDraft(String(wefaxOutputLines));
  }, [wefaxOutputLines]);

  const [backgroundColor, setBackgroundColor] = useState('#232220');
  const [grayscalePreview, setGrayscalePreview] = useState(false);
  const [txVolumeOpen, setTxVolumeOpen] = useState(false);
  const txVolumeRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!txVolumeOpen) return;
    const handlePointerDown = (e: PointerEvent) => {
      if (txVolumeRef.current && !txVolumeRef.current.contains(e.target as Node)) {
        setTxVolumeOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setTxVolumeOpen(false);
    };
    window.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [txVolumeOpen]);
  const [keepAspectRatio, setKeepAspectRatio] = useState(true);
  const [resampleMethod, setResampleMethod] = useState<ResampleMethod>(DEFAULT_RESAMPLE_METHOD);
  const [sharpenStrength, setSharpenStrength] = useState(0);
  const [includeVis, setIncludeVis] = useState(true);
  const [includeVox, setIncludeVox] = useState(false);
  const [isEncoding, setIsEncoding] = useState(false);

  // Layer list & undo/redo history (stored strictly in resolution-decoupled logical coordinates)
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [history, setHistory] = useState<ComposerSnapshot[]>([
    { layers: [], wefaxLogicalHeight: 1200 },
  ]);
  const [historyIndex, setHistoryIndex] = useState(0);
  const [revision, setRevision] = useState(0);

  // Desktop Inspector tab & Mobile Bottom Sheet tab
  const [desktopTab, setDesktopTab] = useState<'layers' | 'text' | 'sharpen'>('layers');
  const [mobileSheet, setMobileSheet] = useState<MobileDrawerTab>(null);
  const [win95StageH, setWin95StageH] = useState<number>(loadSavedWin95EncodeStageH);
  const [viewportH, setViewportH] = useState<number>(
    typeof window !== 'undefined' ? window.innerHeight : 900,
  );

  useEffect(() => {
    const onResize = () => setViewportH(window.innerHeight);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const win95StageMinH = 220;
  const win95StageMaxH = Math.max(420, Math.round(viewportH * 0.78));
  const clampedWin95StageH = Math.max(win95StageMinH, Math.min(win95StageMaxH, win95StageH));

  const stageRef = useRef<ComposerStageHandle | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const prevLogicalWidthRef = useRef(logical.width);
  const lastEncodedTxRef = useRef<{
    cacheKey: string;
    samples: Float32Array;
    sampleRate: number;
    mode: typeof mode;
  } | null>(null);
  const lastEncodedAvoxaTxRef = useRef<{
    cacheKey: string;
    samples: Float32Array;
    sampleRate: number;
  } | null>(null);
  const lastEncodedWefaxTxRef = useRef<{
    cacheKey: string;
    samples: Float32Array;
    sampleRate: number;
    ioc: WefaxIoc;
    lpm: WefaxLpm;
    color: boolean;
    height: number;
    timingPreset: WefaxTimingPreset;
  } | null>(null);

  const selectedLayer = useMemo(
    () => layers.find((l) => l.id === selectedId) ?? null,
    [layers, selectedId],
  );

  const commitState = useCallback(
    (nextLayers: ComposerLayer[], nextLogicalH = wefaxLogicalHeight, pushToHistory = true) => {
      setLayers(nextLayers);
      setWefaxLogicalHeight(nextLogicalH);
      setRevision((r) => r + 1);
      if (pushToHistory) {
        setHistory((prev) => {
          const truncated = prev.slice(0, historyIndex + 1);
          const updated = [
            ...truncated,
            { layers: nextLayers, wefaxLogicalHeight: nextLogicalH },
          ].slice(-30);
          setHistoryIndex(updated.length - 1);
          return updated;
        });
      }
    },
    [historyIndex, wefaxLogicalHeight],
  );

  const commitLayers = useCallback(
    (next: ComposerLayer[], pushToHistory = true) => {
      commitState(next, wefaxLogicalHeight, pushToHistory);
    },
    [commitState, wefaxLogicalHeight],
  );

  const commitWefaxOutputLines = useCallback(
    (rawLines: number) => {
      if (!Number.isFinite(rawLines)) {
        setWefaxLinesDraft(String(wefaxOutputLines));
        return;
      }
      const clampedLines = Math.max(wefaxMinLines, Math.min(wefaxMaxLines, Math.round(rawLines)));
      const nextLogicalH = Math.max(
        WEFAX_MIN_LOGICAL_HEIGHT,
        Math.min(
          WEFAX_MAX_LOGICAL_HEIGHT,
          wefaxIoc === 576 ? clampedLines : clampedLines * 2,
        ),
      );
      setWefaxLinesDraft(String(clampedLines));
      if (nextLogicalH !== wefaxLogicalHeight) {
        // Canvas-Size semantics: strictly preserve all layer coordinates/sizes & record Undo!
        commitState(layers, nextLogicalH, true);
      }
    },
    [commitState, layers, wefaxIoc, wefaxLogicalHeight, wefaxMaxLines, wefaxMinLines, wefaxOutputLines],
  );

  const handleAutoFitWefaxHeight = useCallback(() => {
    const targetImg =
      (selectedLayer?.type === 'image' ? selectedLayer : null) ??
      layers.find((l): l is ImageLayer => l.type === 'image') ??
      null;
    if (!targetImg || targetImg.naturalWidth <= 0 || targetImg.naturalHeight <= 0) {
      onToast(t.wefax.toastNoBaseImage);
      return;
    }
    const idealLogical = Math.round(
      WEFAX_LOGICAL_WIDTH * (targetImg.naturalHeight / targetImg.naturalWidth),
    );
    const clampedLogical = Math.max(
      WEFAX_MIN_LOGICAL_HEIGHT,
      Math.min(WEFAX_MAX_LOGICAL_HEIGHT, idealLogical),
    );
    const nextLogicalH =
      wefaxIoc === 288 ? Math.max(100, Math.round(clampedLogical / 2) * 2) : clampedLogical;
    const updatedLayers = layers.map((l) =>
      l.id === targetImg.id
        ? {
            ...l,
            x: WEFAX_LOGICAL_WIDTH / 2,
            y: nextLogicalH / 2,
            width: WEFAX_LOGICAL_WIDTH,
            height: nextLogicalH,
            rotation: 0,
          }
        : l,
    );
    commitState(updatedLayers, nextLogicalH, true);
    const nextLines = wefaxIoc === 576 ? nextLogicalH : Math.round(nextLogicalH / 2);
    onToast(formatMessage(t.wefax.toastAutoHeightApplied, { lines: nextLines }));
  }, [commitState, layers, onToast, selectedLayer, t.wefax.toastAutoHeightApplied, t.wefax.toastNoBaseImage, wefaxIoc]);

  // Preserve visual size & centered composition when switching SSTV modes with different aspect ratios
  useEffect(() => {
    const prevW = prevLogicalWidthRef.current;
    if (!isWefax && prevW !== logical.width && prevW !== WEFAX_LOGICAL_WIDTH) {
      const dx = (logical.width - prevW) * 0.5;
      setLayers((prev) =>
        prev.map((layer) => {
          if (layer.type === 'image' && layer.isTestPattern) {
            return {
              ...layer,
              x: logical.width / 2,
              y: logical.height / 2,
              width: logical.width,
              height: logical.height,
            };
          }
          return { ...layer, x: layer.x + dx };
        }),
      );
    }
    prevLogicalWidthRef.current = logical.width;
    setGrayscalePreview((isWefax && !wefaxColor) || (!isWefax && mode.colorEncoding === 'bw'));
    setRevision((r) => r + 1);
  }, [isWefax, wefaxColor, mode.id, mode.colorEncoding, logical.width, logical.height]);

  const addImageFromSrc = useCallback(
    (src: string, label?: string) => {
      const resolvedLabel = label ?? t.composer.defaultImageLayerName;
      const img = new Image();
      img.onload = () => {
        // In AVOXA "auto", the first picture reshapes the artboard: fit it to the coming shape. The mode
        // switch effect then moves it to the new center along with all other layers.
        const reshapes =
          isAvoxa &&
          avoxaAspectChoice === 'auto' &&
          !layers.some((l) => l.type === 'image' && l.visible && !l.isTestPattern);
        const coming = reshapes
          ? getAvoxaDimensions(
              avoxaMode.tier,
              selectBestAvoxaAspect(img.naturalWidth, img.naturalHeight),
            )
          : logical;
        const target = {
          width: (logical.height * coming.width) / coming.height,
          height: logical.height,
        };
        const scale = Math.min(
          target.width / img.naturalWidth,
          target.height / img.naturalHeight,
        );
        const w = Math.max(24, img.naturalWidth * scale);
        const h = Math.max(24, img.naturalHeight * scale);
        const newLayer: ImageLayer = {
          id: nextLayerId('img'),
          type: 'image',
          name: resolvedLabel,
          src,
          naturalWidth: img.naturalWidth,
          naturalHeight: img.naturalHeight,
          x: logical.width / 2,
          y: logical.height / 2,
          width: w,
          height: h,
          rotation: 0,
          flipX: false,
          flipY: false,
          opacity: 1,
          visible: true,
          locked: false,
        };
        commitLayers([...layers, newLayer], true);
        setSelectedId(newLayer.id);
      };
      img.src = src;
    },
    [
      avoxaAspectChoice,
      avoxaMode.tier,
      commitLayers,
      isAvoxa,
      layers,
      logical,
      t.composer.defaultImageLayerName,
    ],
  );

  /**
   * Built-in NTSC / SMPTE Test Pattern action:
   * Replaces any existing test pattern layer or inserts at bottom index 0, preserving all text layers.
   */
  const handleSetNtscTestPattern = useCallback(() => {
    const dataUrl = generateNtscTestPatternDataUrl(logical.width, logical.height);
    if (!dataUrl) return;

    const testLayer: ImageLayer = {
      id: nextLayerId('ntsc'),
      type: 'image',
      name: t.composer.ntscLayerName,
      src: dataUrl,
      naturalWidth: logical.width,
      naturalHeight: logical.height,
      x: logical.width / 2,
      y: logical.height / 2,
      width: logical.width,
      height: logical.height,
      rotation: 0,
      flipX: false,
      flipY: false,
      opacity: 1,
      visible: true,
      locked: false,
      isTestPattern: true,
    };

    const withoutPrevTest = layers.filter(
      (l) => !(l.type === 'image' && l.isTestPattern),
    );
    commitLayers([testLayer, ...withoutPrevTest], true);
    setSelectedId(testLayer.id);
    onToast(t.composer.toastNtscApplied);
  }, [commitLayers, layers, logical.height, logical.width, onToast, t.composer.ntscLayerName, t.composer.toastNtscApplied]);

  // Handle "Send to Composer (Reply)" from Decoder
  useEffect(() => {
    if (!replyImageUrl) return;
    addImageFromSrc(replyImageUrl, t.composer.replyImageLayerName);
    onConsumeReplyImage();
  }, [replyImageUrl, addImageFromSrc, onConsumeReplyImage, t.composer.replyImageLayerName]);

  const handleFiles = useCallback(
    (files: FileList | File[]) => {
      const arr = Array.from(files);
      for (const file of arr) {
        if (!file.type.startsWith('image/')) continue;
        const reader = new FileReader();
        reader.onload = () => {
          if (typeof reader.result === 'string') {
            addImageFromSrc(reader.result, file.name.replace(/\.[^.]+$/, ''));
          }
        };
        reader.readAsDataURL(file);
      }
    },
    [addImageFromSrc],
  );

  // Consume external files queued from Win95 File -> Import Image to Canvas
  useEffect(() => {
    if (!pendingImageFiles?.length) return;
    handleFiles(pendingImageFiles);
    onConsumePendingImageFiles?.();
  }, [pendingImageFiles, handleFiles, onConsumePendingImageFiles]);

  // Clipboard image paste support (Ctrl+V)
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      const imageFiles: File[] = [];
      for (const item of Array.from(items)) {
        if (item.type.startsWith('image/')) {
          const f = item.getAsFile();
          if (f) imageFiles.push(f);
        }
      }
      if (imageFiles.length > 0) {
        e.preventDefault();
        handleFiles(imageFiles);
        onToast(t.composer.toastClipboardPasted);
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [handleFiles, onToast, t.composer.toastClipboardPasted]);

  const addTextLayer = useCallback(
    (initialText = isAvoxa ? 'CQ AVOXA' : 'CQ SSTV') => {
      const layer: TextLayer = {
        id: nextLayerId('txt'),
        type: 'text',
        name: initialText.slice(0, 14) || t.composer.defaultTextLayerName,
        text: initialText,
        x: logical.width / 2,
        y: Math.round(logical.height * 0.16),
        fontSize: isWefax ? 96 : 64, // High-resolution logical font size (invariant across modes!)
        fontFamily: 'sans',
        bold: true,
        italic: false,
        align: 'center',
        fill: '#FAF9F6',
        stroke: '#232220',
        strokeWidth: 4,
        shadowEnabled: false,
        bgBoxEnabled: true,
        bgBoxColor: 'rgba(35, 34, 32, 0.72)',
        rotation: 0,
        scaleX: 1,
        scaleY: 1,
        opacity: 1,
        visible: true,
        locked: false,
      };
      commitLayers([...layers, layer], true);
      setSelectedId(layer.id);
      if (!isMobile) setDesktopTab('text');
    },
    [
      commitLayers,
      isAvoxa,
      isMobile,
      isWefax,
      layers,
      logical.height,
      logical.width,
      t.composer.defaultTextLayerName,
    ],
  );

  const updateLayer = useCallback(
    (id: string, patch: Partial<ComposerLayer>, recordHistory = true) => {
      const next = layers.map((l) =>
        l.id === id ? ({ ...l, ...patch } as ComposerLayer) : l,
      );
      commitLayers(next, recordHistory);
    },
    [commitLayers, layers],
  );

  const handleUndo = () => {
    if (historyIndex <= 0) return;
    const nextIdx = historyIndex - 1;
    const snap = history[nextIdx];
    setHistoryIndex(nextIdx);
    setLayers(snap.layers);
    setWefaxLogicalHeight(snap.wefaxLogicalHeight);
    setRevision((r) => r + 1);
  };

  const handleRedo = () => {
    if (historyIndex >= history.length - 1) return;
    const nextIdx = historyIndex + 1;
    const snap = history[nextIdx];
    setHistoryIndex(nextIdx);
    setLayers(snap.layers);
    setWefaxLogicalHeight(snap.wefaxLogicalHeight);
    setRevision((r) => r + 1);
  };

  const reorderLayer = (id: string, dir: 'up' | 'down' | 'top' | 'bottom') => {
    const idx = layers.findIndex((l) => l.id === id);
    if (idx < 0) return;
    const copy = [...layers];
    const [item] = copy.splice(idx, 1);
    if (dir === 'top') copy.push(item);
    else if (dir === 'bottom') copy.unshift(item);
    else if (dir === 'up') copy.splice(Math.min(copy.length, idx + 1), 0, item);
    else copy.splice(Math.max(0, idx - 1), 0, item);
    commitLayers(copy, true);
  };

  const duplicateSelected = (id: string) => {
    const target = layers.find((l) => l.id === id);
    if (!target) return;
    const copy: ComposerLayer = {
      ...target,
      id: nextLayerId(target.type === 'image' ? 'img' : 'txt'),
      name: formatMessage(t.composer.copySuffix, { name: target.name }),
      x: Math.min(logical.width - 20, target.x + 28),
      y: Math.min(logical.height - 20, target.y + 28),
      locked: false,
      ...(target.type === 'image' ? { isTestPattern: false } : {}),
    };
    commitLayers([...layers, copy], true);
    setSelectedId(copy.id);
  };

  const deleteLayer = (id: string) => {
    const next = layers.filter((l) => l.id !== id);
    commitLayers(next, true);
    if (selectedId === id) setSelectedId(null);
  };

  const rotateSelectedImage = (deltaDeg: -90 | 90) => {
    if (!selectedLayer || selectedLayer.type !== 'image' || selectedLayer.locked) return;
    const raw = (((selectedLayer.rotation + deltaDeg) % 360) + 360) % 360;
    const nextRotation = Math.abs(raw) < 0.01 || Math.abs(raw - 360) < 0.01 ? 0 : raw;
    updateLayer(selectedLayer.id, { rotation: nextRotation });
  };

  const fitSelectedImage = (fit: 'cover' | 'contain' | 'stretch') => {
    if (!selectedLayer || selectedLayer.type !== 'image' || selectedLayer.locked) return;
    const normRot = (((selectedLayer.rotation % 360) + 360) % 360);
    const nearestRightAngle = (Math.round(normRot / 90) * 90) % 360;
    const isRightAngle =
      Math.abs(normRot - nearestRightAngle) < 0.1 || Math.abs(normRot - 360) < 0.1;
    const keptRotation = isRightAngle ? nearestRightAngle : 0;
    const swapped = keptRotation === 90 || keptRotation === 270;
    const nw = selectedLayer.naturalWidth;
    const nh = selectedLayer.naturalHeight;
    let w = swapped ? logical.height : logical.width;
    let h = swapped ? logical.width : logical.height;
    if (fit === 'cover') {
      const s = swapped
        ? Math.max(logical.width / nh, logical.height / nw)
        : Math.max(logical.width / nw, logical.height / nh);
      w = nw * s;
      h = nh * s;
    } else if (fit === 'contain') {
      const s = swapped
        ? Math.min(logical.width / nh, logical.height / nw)
        : Math.min(logical.width / nw, logical.height / nh);
      w = nw * s;
      h = nh * s;
    }
    updateLayer(selectedLayer.id, {
      x: logical.width / 2,
      y: logical.height / 2,
      width: w,
      height: h,
      rotation: keptRotation,
    });
  };

  const estimatedMs = useMemo(
    () =>
      isWefax
        ? estimateWefaxDurationMs(wefaxOutputLines, wefaxLpm, wefaxTimingPreset, undefined, wefaxColor)
        : isAvoxa
          ? avoxaMode.durationMs + (includeVox ? VOX_TONES_HZ.length * VOX_TONE_MS : 0)
          : estimateTransmissionMs(mode, { includeVis, includeVox }),
    [avoxaMode, includeVis, includeVox, isAvoxa, isWefax, mode, wefaxColor, wefaxLpm, wefaxOutputLines, wefaxTimingPreset],
  );

  const avoxaJob = (image: ImageBuffer, createWav: boolean) => ({
    image,
    modeId: avoxaMode.id,
    aspectCode: avoxaAspect,
    includeVox,
    sharpenStrength,
    resampleMethod,
    createWav,
  });

  const smallTextInAvoxa =
    isAvoxa &&
    layers.some(
      (l) =>
        l.type === 'text' &&
        l.visible &&
        isAvoxaTextTooSmall(
          avoxaMode,
          (l.fontSize * Math.abs(l.scaleY) * outputSize.height) / logical.height,
        ),
    );

  const downloadWav = (wavBytes: Uint8Array, prefix: RadioProtocol, modeTag: string) => {
    const blob = new Blob([wavBytes.buffer as ArrayBuffer], { type: 'audio/wav' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = buildExportFilename({
      prefix,
      modeTag,
      timestamp: Date.now(),
      ext: 'wav',
      order: globalSettings.filenameOrder,
    });
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.setTimeout(() => URL.revokeObjectURL(url), 5000);
  };

  // TX Playback: MUST pause background mic RX & prepare iOS Playback audio session + AudioContext synchronously BEFORE any await!
  const handleToggleTransmit = async () => {
    if (txProgress.isPlaying) {
      engine.stopTxPlayback();
      return;
    }
    engine.pauseMicForTx();
    const ctx = engine.prepareTxPlaybackSync();

    if (isAvoxa) {
      const cacheKey = `${revision}|${avoxaMode.id}|${avoxaAspect}|${includeVox}|${resampleMethod}|${sharpenStrength}|${ctx.sampleRate}`;
      const cached = lastEncodedAvoxaTxRef.current;
      if (cached && cached.cacheKey === cacheKey) {
        engine.playAvoxaTxSamples(cached.samples, cached.sampleRate, avoxaMode);
        return;
      }
      const hiRes = stageRef.current?.exportHighResBuffer();
      if (!hiRes) {
        engine.releasePendingTxAudioSession();
        return;
      }
      setIsEncoding(true);
      try {
        const { samples, sampleRate } = await engine.encodeAvoxaImage(avoxaJob(hiRes, false));
        lastEncodedAvoxaTxRef.current = { cacheKey, samples, sampleRate };
        engine.playAvoxaTxSamples(samples, sampleRate, avoxaMode);
      } catch (err) {
        engine.releasePendingTxAudioSession();
        onToast(err instanceof Error ? err.message : t.composer.toastEncodeFailed);
      } finally {
        setIsEncoding(false);
      }
      return;
    }

    if (isWefax) {
      const cacheKey = `wefax|${revision}|${wefaxIoc}|${wefaxColor ? 'c' : 'bw'}|${wefaxLpm}|${wefaxOutputLines}|${wefaxTimingPreset}|${wefaxHighContrast}|${wefaxInvertImage}|${resampleMethod}|${sharpenStrength}|${ctx.sampleRate}`;
      const cached = lastEncodedWefaxTxRef.current;
      if (cached && cached.cacheKey === cacheKey) {
        engine.playWefaxTxSamples(cached.samples, cached.sampleRate, {
          ioc: cached.ioc,
          lpm: cached.lpm,
          color: cached.color,
          height: cached.height,
          timingPreset: cached.timingPreset,
        });
        return;
      }

      const hiRes = stageRef.current?.exportHighResBuffer();
      if (!hiRes) {
        engine.releasePendingTxAudioSession();
        return;
      }
      setIsEncoding(true);
      try {
        const result = await engine.encodeWefaxImage({
          image: hiRes,
          ioc: wefaxIoc,
          lpm: wefaxLpm,
          color: wefaxColor,
          outputLines: wefaxOutputLines,
          timingPreset: wefaxTimingPreset,
          highContrast: wefaxHighContrast,
          invertImage: wefaxInvertImage,
          sharpenStrength,
          resampleMethod,
          createWav: false,
        });
        lastEncodedWefaxTxRef.current = {
          cacheKey,
          samples: result.samples,
          sampleRate: result.sampleRate,
          ioc: result.ioc,
          lpm: result.lpm,
          color: result.color,
          height: result.height,
          timingPreset: wefaxTimingPreset,
        };
        engine.playWefaxTxSamples(result.samples, result.sampleRate, {
          ioc: result.ioc,
          lpm: result.lpm,
          color: result.color,
          height: result.height,
          timingPreset: wefaxTimingPreset,
        });
      } catch (err) {
        engine.releasePendingTxAudioSession();
        onToast(err instanceof Error ? err.message : t.composer.toastEncodeFailed);
      } finally {
        setIsEncoding(false);
      }
      return;
    }

    const cacheKey = `${revision}|${mode.id}|${includeVis}|${includeVox}|${resampleMethod}|${sharpenStrength}|${ctx.sampleRate}`;
    const cached = lastEncodedTxRef.current;
    if (cached && cached.cacheKey === cacheKey) {
      engine.playTxSamples(cached.samples, cached.sampleRate, cached.mode, {
        includeVis,
        includeVox,
      });
      return;
    }

    const hiRes = stageRef.current?.exportHighResBuffer();
    if (!hiRes) {
      engine.releasePendingTxAudioSession();
      return;
    }
    setIsEncoding(true);
    try {
      const result = await engine.encodeImage({
        image: hiRes,
        modeId: mode.id,
        includeVis,
        includeVox,
        sharpenStrength,
        resampleMethod,
        createWav: false,
      });
      lastEncodedTxRef.current = {
        cacheKey,
        samples: result.samples,
        sampleRate: result.sampleRate,
        mode: result.mode,
      };
      engine.playTxSamples(result.samples, result.sampleRate, result.mode, {
        includeVis,
        includeVox,
      });
    } catch (err) {
      engine.releasePendingTxAudioSession();
      onToast(err instanceof Error ? err.message : t.composer.toastEncodeFailed);
    } finally {
      setIsEncoding(false);
    }
  };

  const handleExportWav = async () => {
    const hiRes = stageRef.current?.exportHighResBuffer();
    if (!hiRes) return;
    setIsEncoding(true);
    try {
      if (isAvoxa) {
        const { wavBytes } = await engine.encodeAvoxaImage(avoxaJob(hiRes, true));
        if (!wavBytes) return;
        downloadWav(wavBytes, 'avoxa', avoxaMode.shortName);
        onToast(formatMessage(t.composer.toastWavExported, { mode: avoxaMode.name }));
        return;
      }

      if (isWefax) {
        const result = await engine.encodeWefaxImage({
          image: hiRes,
          ioc: wefaxIoc,
          lpm: wefaxLpm,
          color: wefaxColor,
          outputLines: wefaxOutputLines,
          timingPreset: wefaxTimingPreset,
          highContrast: wefaxHighContrast,
          invertImage: wefaxInvertImage,
          sharpenStrength,
          resampleMethod,
          createWav: true,
        });
        if (!result.wavBytes) return;
        downloadWav(
          result.wavBytes,
          'wefax',
          `ioc${result.ioc}${result.color ? 'c' : ''}-${result.lpm}lpm`,
        );
        onToast(
          formatMessage(t.composer.toastWavExported, {
            mode: result.color
              ? `WEFAX IOC ${result.ioc} ${t.wefax.colorSuffix} · ${result.lpm} LPM`
              : `WEFAX IOC ${result.ioc} · ${result.lpm} LPM`,
          }),
        );
        return;
      }

      const result = await engine.encodeImage({
        image: hiRes,
        modeId: mode.id,
        includeVis,
        includeVox,
        sharpenStrength,
        resampleMethod,
        createWav: true,
      });
      if (!result.wavBytes) return;
      downloadWav(result.wavBytes, 'sstv', mode.shortName);
      onToast(formatMessage(t.composer.toastWavExported, { mode: mode.name }));
    } catch (err) {
      onToast(err instanceof Error ? err.message : t.composer.toastWavExportFailed);
    } finally {
      setIsEncoding(false);
    }
  };

  const handleSoftwareLoopback = async () => {
    const hiRes = stageRef.current?.exportHighResBuffer();
    if (!hiRes) return;
    setIsEncoding(true);
    try {
      if (isAvoxa) {
        onToast(formatMessage(t.composer.toastLoopbackRunning, { mode: avoxaMode.name }));
        await engine.runAvoxaSoftwareLoopback(avoxaJob(hiRes, false));
        return;
      }
      if (isWefax) {
        onToast(
          formatMessage(t.composer.toastLoopbackRunning, {
            mode: wefaxColor
              ? `WEFAX IOC ${wefaxIoc} ${t.wefax.colorSuffix} (${wefaxLpm} LPM)`
              : `WEFAX IOC ${wefaxIoc} (${wefaxLpm} LPM)`,
          }),
        );
        await engine.runWefaxSoftwareLoopback({
          image: hiRes,
          ioc: wefaxIoc,
          lpm: wefaxLpm,
          color: wefaxColor,
          outputLines: wefaxOutputLines,
          timingPreset: wefaxTimingPreset,
          highContrast: wefaxHighContrast,
          invertImage: wefaxInvertImage,
          sharpenStrength,
          resampleMethod,
        });
        return;
      }
      onToast(formatMessage(t.composer.toastLoopbackRunning, { mode: mode.shortName }));
      await engine.runSoftwareLoopback(hiRes, mode.id, {
        sharpenStrength,
        resampleMethod,
        includeVis,
      });
    } catch (err) {
      onToast(err instanceof Error ? err.message : t.composer.toastLoopbackFailed);
    } finally {
      setIsEncoding(false);
    }
  };

  const renderLayersPanel = () => (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          className="touch-target flex items-center justify-center gap-2 rounded-[2px] border border-[var(--ink-primary)] bg-[var(--bg-paper)] px-3 text-xs tracking-wider text-[var(--ink-primary)] hover:bg-[var(--bg-linen)]"
        >
          <ImagePlus size={14} strokeWidth={1.4} />
          {t.composer.addImage}
        </button>
        <button
          type="button"
          onClick={() => addTextLayer()}
          className="touch-target flex items-center justify-center gap-2 rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] px-3 text-xs tracking-wider text-[var(--ink-primary)] hover:bg-[var(--bg-linen)]"
        >
          <Type size={14} strokeWidth={1.4} />
          {t.composer.addText}
        </button>
      </div>

      {/* Built-in NTSC / SMPTE Test Pattern Button */}
      <button
        type="button"
        onClick={handleSetNtscTestPattern}
        className="touch-target flex w-full items-center justify-center gap-2 rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-linen)] px-3 text-xs tracking-wider text-[var(--ink-primary)] hover:opacity-85"
      >
        <Grid2x2 size={14} strokeWidth={1.4} />
        {t.composer.setTestPatternFull}
      </button>

      {/* Selected Image Fit & Transform Controls */}
      {selectedLayer?.type === 'image' && (
        <div className="space-y-3 border-t border-[var(--border-hairline)] pt-3">
          <div className="flex items-center justify-between text-xs text-[var(--ink-secondary)]">
            <span>{t.composer.imageFitAndFlip}</span>
            <label className="flex items-center gap-1.5 text-[var(--ink-primary)]">
              <input
                type="checkbox"
                checked={keepAspectRatio}
                onChange={(e) => setKeepAspectRatio(e.target.checked)}
                className="accent-[var(--accent-moss)]"
              />
              {t.composer.lockAspectRatio}
            </label>
          </div>
          <div className="grid grid-cols-3 gap-1.5">
            <button
              type="button"
              onClick={() => fitSelectedImage('cover')}
              className="touch-target rounded-[2px] border border-[var(--border-hairline)] text-xs hover:bg-[var(--bg-linen)]"
            >
              {t.composer.fitCover}
            </button>
            <button
              type="button"
              onClick={() => fitSelectedImage('contain')}
              className="touch-target rounded-[2px] border border-[var(--border-hairline)] text-xs hover:bg-[var(--bg-linen)]"
            >
              {t.composer.fitContain}
            </button>
            <button
              type="button"
              onClick={() => fitSelectedImage('stretch')}
              className="touch-target rounded-[2px] border border-[var(--border-hairline)] text-xs hover:bg-[var(--bg-linen)]"
            >
              {t.composer.fitStretch}
            </button>
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              onClick={() => updateLayer(selectedLayer.id, { flipX: !selectedLayer.flipX })}
              className="touch-target flex items-center justify-center gap-1.5 rounded-[2px] border border-[var(--border-hairline)] text-xs hover:bg-[var(--bg-linen)]"
            >
              <FlipHorizontal2 size={14} strokeWidth={1.4} />
              {t.composer.flipHorizontal}
            </button>
            <button
              type="button"
              onClick={() => updateLayer(selectedLayer.id, { flipY: !selectedLayer.flipY })}
              className="touch-target flex items-center justify-center gap-1.5 rounded-[2px] border border-[var(--border-hairline)] text-xs hover:bg-[var(--bg-linen)]"
            >
              <FlipVertical2 size={14} strokeWidth={1.4} />
              {t.composer.flipVertical}
            </button>
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              onClick={() => rotateSelectedImage(-90)}
              className="touch-target flex items-center justify-center gap-1.5 rounded-[2px] border border-[var(--border-hairline)] text-xs hover:bg-[var(--bg-linen)]"
            >
              <RotateCcw size={14} strokeWidth={1.4} />
              {t.composer.rotateCcw}
            </button>
            <button
              type="button"
              onClick={() => rotateSelectedImage(90)}
              className="touch-target flex items-center justify-center gap-1.5 rounded-[2px] border border-[var(--border-hairline)] text-xs hover:bg-[var(--bg-linen)]"
            >
              <RotateCw size={14} strokeWidth={1.4} />
              {t.composer.rotateCw}
            </button>
          </div>
          <button
            type="button"
            aria-pressed={Boolean(selectedLayer.grayscale)}
            onClick={() => updateLayer(selectedLayer.id, { grayscale: !selectedLayer.grayscale })}
            className={`touch-target flex w-full items-center justify-center gap-1.5 rounded-[2px] border text-xs transition-colors ${
              selectedLayer.grayscale
                ? 'border-[var(--ink-primary)] bg-[var(--ink-primary)] text-[var(--bg-paper)]'
                : 'border-[var(--border-hairline)] bg-[var(--bg-paper)] text-[var(--ink-primary)] hover:bg-[var(--bg-linen)]'
            }`}
          >
            <Contrast size={14} strokeWidth={1.4} />
            {t.composer.layerBwToggle}
          </button>
        </div>
      )}

      {/* Selected Layer Opacity & Angle Reset */}
      {selectedLayer && (
        <div className="space-y-2 border-t border-[var(--border-hairline)] pt-3">
          <div className="flex items-center justify-between text-xs text-[var(--ink-secondary)]">
            <span>{t.composer.opacity}</span>
            <span className="tabular-nums text-[var(--ink-primary)]">
              {Math.round(selectedLayer.opacity * 100)}%
            </span>
          </div>
          <input
            type="range"
            min={0}
            max={100}
            value={Math.round(selectedLayer.opacity * 100)}
            onChange={(e) =>
              updateLayer(selectedLayer.id, { opacity: Number(e.target.value) / 100 }, false)
            }
            onMouseUp={() => updateLayer(selectedLayer.id, {}, true)}
            onTouchEnd={() => updateLayer(selectedLayer.id, {}, true)}
            className="w-full"
          />
          {Math.abs(selectedLayer.rotation) > 0.1 && (
            <div className="flex items-center justify-between text-[11px] text-[var(--ink-secondary)] tabular-nums">
              <span>
                {formatMessage(t.composer.rotationAngle, {
                  deg: Math.round(selectedLayer.rotation),
                })}
              </span>
              <button
                type="button"
                onClick={() => updateLayer(selectedLayer.id, { rotation: 0 }, true)}
                className="underline hover:text-[var(--ink-primary)]"
              >
                {t.composer.resetAngle}
              </button>
            </div>
          )}
        </div>
      )}

      {/* Layer Stack */}
      <div className="space-y-1.5 border-t border-[var(--border-hairline)] pt-3">
        <div className="flex items-center justify-between text-xs text-[var(--ink-secondary)]">
          <span>{t.composer.layerOrder}</span>
          <span className="tabular-nums">
            {formatMessage(t.composer.layerCount, { count: layers.length })}
          </span>
        </div>

        {layers.length === 0 ? (
          <p
            data-w95-empty="true"
            className="border border-dashed border-[var(--border-hairline)] bg-[var(--bg-linen)] px-3 py-5 text-center text-xs text-[var(--ink-secondary)]"
          >
            {t.composer.emptyLayersHint}
          </p>
        ) : (
          <ul
            data-w95-layer-list="true"
            className="divide-y divide-[var(--border-hairline)] border border-[var(--border-hairline)]"
          >
            {[...layers].reverse().map((layer, revIdx) => {
              const active = layer.id === selectedId;
              const isTop = revIdx === 0;
              const isBottom = revIdx === layers.length - 1;
              return (
                <li
                  key={layer.id}
                  data-w95-layer-item="true"
                  data-selected={active ? 'true' : undefined}
                  onClick={() => setSelectedId(layer.id)}
                  className={`flex items-center justify-between gap-2 px-2.5 py-2 text-xs transition-colors ${
                    active ? 'bg-[var(--bg-linen)]' : 'bg-[var(--bg-paper)]'
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium text-[var(--ink-primary)]">{layer.name}</div>
                    <div className="text-[10px] text-[var(--ink-secondary)]">
                      {layer.type === 'image' ? t.composer.layerTypeImage : t.composer.layerTypeText}{' '}
                      · {Math.round(layer.opacity * 100)}%
                      {layer.type === 'image' && layer.grayscale ? ' · B&W' : ''}
                    </div>
                  </div>
                  <div className="flex items-center gap-0.5">
                    <button
                      type="button"
                      data-w95-icon-xs="true"
                      aria-label={t.composer.moveUpAria}
                      disabled={isTop}
                      onClick={(e) => {
                        e.stopPropagation();
                        reorderLayer(layer.id, 'up');
                      }}
                      className="flex h-9 w-8 items-center justify-center text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] disabled:opacity-30"
                    >
                      <ArrowUp size={13} strokeWidth={1.5} />
                    </button>
                    <button
                      type="button"
                      data-w95-icon-xs="true"
                      aria-label={t.composer.moveDownAria}
                      disabled={isBottom}
                      onClick={(e) => {
                        e.stopPropagation();
                        reorderLayer(layer.id, 'down');
                      }}
                      className="flex h-9 w-8 items-center justify-center text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] disabled:opacity-30"
                    >
                      <ArrowDown size={13} strokeWidth={1.5} />
                    </button>
                    <button
                      type="button"
                      data-w95-icon-xs="true"
                      aria-label={
                        layer.visible ? t.composer.hideLayerAria : t.composer.showLayerAria
                      }
                      onClick={(e) => {
                        e.stopPropagation();
                        updateLayer(layer.id, { visible: !layer.visible });
                      }}
                      className="flex h-9 w-8 items-center justify-center text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                    >
                      {layer.visible ? (
                        <Eye size={13} strokeWidth={1.5} />
                      ) : (
                        <EyeOff size={13} strokeWidth={1.5} />
                      )}
                    </button>
                    <button
                      type="button"
                      data-w95-icon-xs="true"
                      aria-label={
                        layer.locked ? t.composer.unlockLayerAria : t.composer.lockLayerAria
                      }
                      onClick={(e) => {
                        e.stopPropagation();
                        updateLayer(layer.id, { locked: !layer.locked });
                      }}
                      className="flex h-9 w-8 items-center justify-center text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                    >
                      {layer.locked ? (
                        <Lock size={13} strokeWidth={1.5} />
                      ) : (
                        <Unlock size={13} strokeWidth={1.5} />
                      )}
                    </button>
                    <button
                      type="button"
                      data-w95-icon-xs="true"
                      aria-label={t.composer.duplicateLayerAria}
                      onClick={(e) => {
                        e.stopPropagation();
                        duplicateSelected(layer.id);
                      }}
                      className="flex h-9 w-8 items-center justify-center text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                    >
                      <Copy size={13} strokeWidth={1.5} />
                    </button>
                    <button
                      type="button"
                      data-w95-icon-xs="true"
                      aria-label={t.composer.deleteLayerAria}
                      onClick={(e) => {
                        e.stopPropagation();
                        deleteLayer(layer.id);
                      }}
                      className="flex h-9 w-8 items-center justify-center text-[var(--accent-terracotta-text)] hover:opacity-75"
                    >
                      <Trash2 size={13} strokeWidth={1.5} />
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {/* Canvas Background & B&W Preview */}
      <div className="flex items-center justify-between gap-3 border-t border-[var(--border-hairline)] pt-3 text-xs">
        <label className="flex items-center gap-2 text-[var(--ink-secondary)]">
          <span>{t.composer.canvasBackground}</span>
          <input
            type="color"
            value={backgroundColor}
            onChange={(e) => {
              setBackgroundColor(e.target.value);
              setRevision((r) => r + 1);
            }}
            className="h-7 w-9 cursor-pointer border border-[var(--border-hairline)] bg-transparent"
          />
        </label>
        <label className="flex items-center gap-2 text-[var(--ink-primary)]">
          <input
            type="checkbox"
            checked={grayscalePreview}
            onChange={(e) => setGrayscalePreview(e.target.checked)}
            className="accent-[var(--accent-moss)]"
          />
          {t.composer.grayscalePreview}
        </label>
      </div>
    </div>
  );

  const renderTextPanel = () => {
    const txtLayer = selectedLayer?.type === 'text' ? selectedLayer : null;
    return (
      <div className="space-y-4">
        <div className="space-y-2">
          <div className="text-xs text-[var(--ink-secondary)]">{t.composer.hamTemplatesTitle}</div>
          <div className="grid grid-cols-2 gap-1.5">
            {HAM_TEXT_TEMPLATES.map((tpl) => (
              <button
                key={tpl.label}
                type="button"
                onClick={() => addTextLayer(tpl.text)}
                className="touch-target rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] px-2.5 text-xs tracking-wider text-[var(--ink-primary)] hover:bg-[var(--bg-linen)]"
              >
                + {tpl.label}
              </button>
            ))}
          </div>
        </div>

        {!txtLayer ? (
          <p className="border border-dashed border-[var(--border-hairline)] bg-[var(--bg-linen)] px-3 py-5 text-center text-xs text-[var(--ink-secondary)]">
            {t.composer.selectTextHint}
          </p>
        ) : (
          <div className="space-y-3 border-t border-[var(--border-hairline)] pt-3">
            <div>
              <label className="mb-1 block text-xs text-[var(--ink-secondary)]">
                {t.composer.textContentLabel}
              </label>
              <textarea
                rows={2}
                value={txtLayer.text}
                onChange={(e) =>
                  updateLayer(txtLayer.id, {
                    text: e.target.value,
                    name: e.target.value.slice(0, 14) || t.composer.defaultTextLayerName,
                  })
                }
                className="w-full rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] px-2.5 py-2 text-sm text-[var(--ink-primary)] focus:border-[var(--accent-moss)] focus:outline-none"
              />
            </div>

            <div className="grid grid-cols-2 gap-2 text-xs">
              <div>
                <label className="mb-1 block text-[var(--ink-secondary)]">{t.composer.fontLabel}</label>
                <select
                  value={txtLayer.fontFamily}
                  onChange={(e) =>
                    updateLayer(txtLayer.id, {
                      fontFamily: e.target.value as TextLayer['fontFamily'],
                    })
                  }
                  className="touch-target w-full rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] px-2 text-xs"
                >
                  <option value="sans">{t.composer.fontSans}</option>
                  <option value="serif">{t.composer.fontSerif}</option>
                  <option value="mono">{t.composer.fontMono}</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-[var(--ink-secondary)]">
                  {formatMessage(t.composer.logicalFontSize, { px: txtLayer.fontSize })}
                </label>
                <input
                  type="range"
                  min={20}
                  max={180}
                  value={txtLayer.fontSize}
                  onChange={(e) =>
                    updateLayer(txtLayer.id, { fontSize: Number(e.target.value) })
                  }
                  className="w-full"
                />
              </div>
            </div>

            <div className="grid grid-cols-5 gap-1.5 text-xs">
              <button
                type="button"
                aria-pressed={txtLayer.bold}
                onClick={() => updateLayer(txtLayer.id, { bold: !txtLayer.bold })}
                className={`touch-target rounded-[2px] border ${
                  txtLayer.bold
                    ? 'border-[var(--accent-moss)] bg-[var(--accent-moss)] text-[var(--accent-on-solid)]'
                    : 'border-[var(--border-hairline)] text-[var(--ink-primary)]'
                }`}
              >
                {t.composer.bold}
              </button>
              <button
                type="button"
                aria-pressed={txtLayer.italic}
                onClick={() => updateLayer(txtLayer.id, { italic: !txtLayer.italic })}
                className={`touch-target rounded-[2px] border ${
                  txtLayer.italic
                    ? 'border-[var(--accent-moss)] bg-[var(--accent-moss)] text-[var(--accent-on-solid)]'
                    : 'border-[var(--border-hairline)] text-[var(--ink-primary)]'
                }`}
              >
                {t.composer.italic}
              </button>
              {(['left', 'center', 'right'] as const).map((al) => (
                <button
                  key={al}
                  type="button"
                  aria-pressed={txtLayer.align === al}
                  onClick={() => updateLayer(txtLayer.id, { align: al })}
                  className={`touch-target rounded-[2px] border ${
                    txtLayer.align === al
                      ? 'border-[var(--ink-primary)] bg-[var(--ink-primary)] text-[var(--bg-paper)]'
                      : 'border-[var(--border-hairline)] text-[var(--ink-primary)]'
                  }`}
                >
                  {al === 'left'
                    ? t.composer.alignLeft
                    : al === 'center'
                      ? t.composer.alignCenter
                      : t.composer.alignRight}
                </button>
              ))}
            </div>

            <div className="grid grid-cols-3 gap-2 text-xs">
              <label className="flex flex-col gap-1 text-[var(--ink-secondary)]">
                {t.composer.textColor}
                <input
                  type="color"
                  value={txtLayer.fill}
                  onChange={(e) => updateLayer(txtLayer.id, { fill: e.target.value })}
                  className="h-8 w-full cursor-pointer border border-[var(--border-hairline)]"
                />
              </label>
              <label className="flex flex-col gap-1 text-[var(--ink-secondary)]">
                {t.composer.strokeColor}
                <input
                  type="color"
                  value={txtLayer.stroke}
                  onChange={(e) => updateLayer(txtLayer.id, { stroke: e.target.value })}
                  className="h-8 w-full cursor-pointer border border-[var(--border-hairline)]"
                />
              </label>
              <label className="flex flex-col gap-1 text-[var(--ink-secondary)]">
                {formatMessage(t.composer.strokeWidth, { px: txtLayer.strokeWidth })}
                <input
                  type="range"
                  min={0}
                  max={16}
                  step={1}
                  value={txtLayer.strokeWidth}
                  onChange={(e) =>
                    updateLayer(txtLayer.id, { strokeWidth: Number(e.target.value) })
                  }
                  className="w-full"
                />
              </label>
            </div>

            <div className="flex flex-wrap items-center gap-4 text-xs text-[var(--ink-primary)]">
              <label className="flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={txtLayer.shadowEnabled}
                  onChange={(e) =>
                    updateLayer(txtLayer.id, { shadowEnabled: e.target.checked })
                  }
                  className="accent-[var(--accent-moss)]"
                />
                {t.composer.textShadow}
              </label>
              <label className="flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={txtLayer.bgBoxEnabled}
                  onChange={(e) =>
                    updateLayer(txtLayer.id, { bgBoxEnabled: e.target.checked })
                  }
                  className="accent-[var(--accent-moss)]"
                />
                {t.composer.bgTagBox}
              </label>
            </div>
          </div>
        )}
      </div>
    );
  };

  const renderTxControls = () => (
    <div
      data-w95-panel="true"
      className="space-y-3 border-t border-[var(--border-hairline)] pt-3.5"
    >
      {isWefax ? (
        <div className="space-y-2.5 border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-3 text-xs">
          {/* WEFAX Custom Output Height (Lines) + Auto-Fit + Live Resolution / Aspect / Duration */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <label htmlFor="wefax-height-input" className="text-[var(--ink-secondary)]">
                {t.wefax.outputLinesLabel}
              </label>
              <input
                id="wefax-height-input"
                type="number"
                min={wefaxMinLines}
                max={wefaxMaxLines}
                step={10}
                value={wefaxLinesDraft}
                onChange={(e) => setWefaxLinesDraft(e.target.value)}
                onBlur={() => commitWefaxOutputLines(Number(wefaxLinesDraft))}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    commitWefaxOutputLines(Number(wefaxLinesDraft));
                  }
                }}
                className="h-9 w-24 rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] px-2 text-xs tabular-nums text-[var(--ink-primary)] focus:border-[var(--accent-moss)] focus:outline-none"
              />
              <button
                type="button"
                onClick={handleAutoFitWefaxHeight}
                className="h-9 rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] px-2.5 text-[11px] text-[var(--ink-primary)] hover:bg-[var(--bg-linen)]"
              >
                {t.wefax.autoHeightFromImage}
              </button>
            </div>
            <span className="tabular-nums text-[var(--ink-primary)]">
              {wefaxOutputWidth}×{wefaxOutputLines} · {(wefaxOutputWidth / wefaxOutputLines).toFixed(2)}:1 ·{' '}
              {formatDuration(estimatedMs)} @ {wefaxLpm} LPM
            </span>
          </div>

          {/* WEFAX Timing Preset + Preprocessing Switches + Resampler */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <div className="flex flex-wrap items-center gap-3">
              <select
                aria-label={t.wefax.timingPresetAria}
                value={wefaxTimingPreset}
                onChange={(e) => setWefaxTimingPreset(e.target.value as WefaxTimingPreset)}
                className="h-8 rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] px-2 text-[11px] text-[var(--ink-primary)]"
              >
                <option value="standard">{t.wefax.timingStandard}</option>
                <option value="fast">{t.wefax.timingFast}</option>
              </select>

              <label className="flex items-center gap-1.5 text-[var(--ink-primary)]">
                <input
                  type="checkbox"
                  checked={wefaxHighContrast}
                  onChange={(e) => {
                    setWefaxHighContrast(e.target.checked);
                    setRevision((r) => r + 1);
                  }}
                  className="accent-[var(--accent-moss)]"
                />
                {t.wefax.highContrastLabel}
              </label>

              <label className="flex items-center gap-1.5 text-[var(--ink-primary)]">
                <input
                  type="checkbox"
                  checked={wefaxInvertImage}
                  onChange={(e) => {
                    setWefaxInvertImage(e.target.checked);
                    setRevision((r) => r + 1);
                  }}
                  className="accent-[var(--accent-moss)]"
                />
                {t.wefax.invertImageLabel}
              </label>
            </div>

            {wefaxIoc === 288 && (
              <select
                aria-label={t.composer.resampleAria}
                value={resampleMethod}
                onChange={(e) => setResampleMethod(e.target.value as ResampleMethod)}
                className="h-8 rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] px-2 text-[11px] text-[var(--ink-primary)]"
              >
                {RESAMPLE_METHOD_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {formatMessage(t.composer.resamplePrefix, { label: t.resample[opt.id].label })}
                  </option>
                ))}
              </select>
            )}
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--ink-primary)]">
          <div className="flex flex-wrap items-center gap-3">
            {!isAvoxa && (
              <label className="flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={includeVis}
                  onChange={(e) => setIncludeVis(e.target.checked)}
                  className="accent-[var(--accent-moss)]"
                />
                {t.composer.includeVis}
              </label>
            )}
            <label className="flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={includeVox}
                onChange={(e) => setIncludeVox(e.target.checked)}
                className="accent-[var(--accent-moss)]"
              />
              {t.composer.includeVox}
            </label>
            <select
              aria-label={t.composer.resampleAria}
              value={resampleMethod}
              onChange={(e) => setResampleMethod(e.target.value as ResampleMethod)}
              className="h-8 rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] px-2 text-[11px] text-[var(--ink-primary)]"
            >
              {RESAMPLE_METHOD_OPTIONS.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {formatMessage(t.composer.resamplePrefix, { label: t.resample[opt.id].label })}
                </option>
              ))}
            </select>
          </div>
          <span className="tabular-nums text-[var(--ink-secondary)]">
            {formatMessage(t.composer.estimatedDuration, {
              duration: formatDuration(estimatedMs),
            })}
          </span>
        </div>
      )}

      {isAvoxa && (
        <div className="space-y-1 text-[11px] leading-relaxed">
          <p className="text-[var(--ink-secondary)]">{t.avoxa.experimentalNote}</p>
          {smallTextInAvoxa && (
            <p role="status" className="text-[var(--accent-terracotta-text)]">
              {formatMessage(t.avoxa.smallTextWarning, {
                width: outputSize.width,
                height: outputSize.height,
              })}
            </p>
          )}
        </div>
      )}

      {txProgress.isPlaying && (
        <div className="space-y-1">
          <div className="flex justify-between text-[11px] tabular-nums text-[var(--accent-terracotta-text)]">
            <span>
              {formatMessage(
                txProgress.protocol === 'avoxa'
                  ? t.avoxa.transmittingProgress
                  : t.composer.transmittingProgress,
                {
                  mode: txProgress.label || txProgress.mode?.name || '',
                  current: txProgress.currentLine,
                  total: txProgress.totalLines,
                },
              )}
            </span>
            <span>
              {formatDuration(txProgress.elapsedMs)} / {formatDuration(txProgress.durationMs)}
            </span>
          </div>
          <div
            data-w95-progress-track="true"
            className="h-[2px] w-full bg-[var(--border-hairline)]"
          >
            <div
              data-w95-progress-fill="true"
              data-w95-tx="true"
              className="h-full bg-[var(--accent-terracotta)] transition-all duration-100"
              style={{
                width: `${
                  txProgress.durationMs > 0
                    ? Math.min(100, (txProgress.elapsedMs / txProgress.durationMs) * 100)
                    : 0
                }%`,
              }}
            />
          </div>
        </div>
      )}

      <div className={isMobile ? 'flex flex-col gap-2' : 'flex flex-wrap items-stretch gap-2'}>
        {!isMobile && (
          <button
            type="button"
            disabled={isEncoding}
            onClick={() => void handleToggleTransmit()}
            className={`touch-target flex flex-1 items-center justify-center gap-2 rounded-[2px] border px-4 text-xs tracking-[0.1em] transition-opacity duration-300 ${
              txProgress.isPlaying
                ? 'border-[var(--accent-terracotta)] bg-[var(--accent-terracotta)] text-[var(--accent-on-solid)]'
                : 'border-[var(--accent-moss)] bg-[var(--accent-moss)] text-[var(--accent-on-solid)] hover:opacity-90'
            } disabled:opacity-50`}
          >
            {txProgress.isPlaying ? (
              <>
                <Square size={13} strokeWidth={1.6} />
                {t.composer.stopPlayback}
              </>
            ) : (
              <>
                <Play size={13} strokeWidth={1.6} />
                {isEncoding ? t.composer.encoding : t.composer.transmitNow}
              </>
            )}
          </button>
        )}

        <div className={isMobile ? 'flex w-full items-stretch gap-2' : 'contents'}>
          {/* Live TX Speaker Playback Volume Button & Popover Slider (default 50% on every load) */}
          <div ref={txVolumeRef} className="relative flex shrink-0">
            <button
              type="button"
              aria-label={t.composer.txVolumeAria}
              aria-expanded={txVolumeOpen}
              onClick={() => setTxVolumeOpen((open) => !open)}
              className={`touch-target flex h-full items-center justify-center gap-1.5 rounded-[2px] border px-3 text-xs tabular-nums transition-colors ${
                txVolumeOpen
                  ? 'border-[var(--ink-primary)] bg-[var(--bg-linen)] text-[var(--ink-primary)]'
                  : 'border-[var(--border-hairline)] bg-[var(--bg-paper)] text-[var(--ink-primary)] hover:bg-[var(--bg-linen)]'
              }`}
            >
              {txVolume <= 0.001 ? (
                <VolumeX size={14} strokeWidth={1.5} className="shrink-0" />
              ) : txVolume <= 0.5 ? (
                <Volume1 size={14} strokeWidth={1.5} className="shrink-0" />
              ) : (
                <Volume2 size={14} strokeWidth={1.5} className="shrink-0" />
              )}
              <span>{Math.round(txVolume * 100)}%</span>
            </button>

            {txVolumeOpen && (
              <TxVolumePopover
                txVolume={txVolume}
                onChangeTxVolume={onChangeTxVolume}
                align={isMobile ? 'left' : 'right'}
              />
            )}
          </div>

          <button
            type="button"
            disabled={isEncoding}
            onClick={() => void handleExportWav()}
            className={`touch-target flex items-center justify-center gap-2 rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] px-4 text-xs tracking-wider text-[var(--ink-primary)] hover:bg-[var(--bg-linen)] disabled:opacity-50 ${
              isMobile ? 'min-w-0 flex-1' : ''
            }`}
          >
            <Download size={14} strokeWidth={1.4} />
            {t.composer.exportWav}
          </button>
        </div>
      </div>

      {!isMobile && (
        <button
          type="button"
          disabled={isEncoding}
          onClick={() => void handleSoftwareLoopback()}
          className="touch-target flex w-full items-center justify-center gap-2 rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-linen)] px-3 text-xs tracking-wider text-[var(--ink-primary)] hover:opacity-85 disabled:opacity-50"
        >
          <Radio size={14} strokeWidth={1.4} />
          {t.composer.softwareLoopback}
        </button>
      )}
    </div>
  );

  return (
    <section
      aria-label={t.composer.sectionAria}
      className="flex flex-col gap-5"
      onClick={() => engine.preUnlockAudioSync()}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        if (e.dataTransfer.files?.length) {
          handleFiles(e.dataTransfer.files);
        }
      }}
    >
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        multiple
        className="hidden"
        onChange={(e) => {
          if (e.target.files?.length) {
            handleFiles(e.target.files);
            e.target.value = '';
          }
        }}
      />

      {/* Protocol Switch + Title + Quick TX Button + Mode Selector + NTSC Quick Button + Undo/Redo */}
      <WorkspaceHeader
        protocol={protocol}
        onChangeProtocol={onChangeProtocol}
        eyebrow={isAvoxa ? t.avoxa.txEyebrow : isWefax ? t.wefax.txEyebrow : t.composer.eyebrow}
        title={isAvoxa ? t.avoxa.txTitle : isWefax ? t.wefax.txTitle : t.composer.title}
      >
        {!isMobile && (
          <button
            type="button"
            disabled={isEncoding}
            data-w95-primary-action="true"
            onClick={() => void handleToggleTransmit()}
            className={`touch-target flex items-center justify-center gap-1.5 rounded-[2px] border px-3 text-xs tracking-[0.08em] transition-opacity duration-300 ${
              txProgress.isPlaying
                ? 'border-[var(--accent-terracotta)] bg-[var(--accent-terracotta)] text-[var(--accent-on-solid)]'
                : 'border-[var(--accent-moss)] bg-[var(--accent-moss)] text-[var(--accent-on-solid)] hover:opacity-90'
            } disabled:opacity-50`}
          >
            {txProgress.isPlaying ? (
              <>
                <Square size={13} strokeWidth={1.6} />
                {t.composer.stopPlayback}
              </>
            ) : (
              <>
                <Play size={13} strokeWidth={1.6} />
                {isEncoding ? t.composer.encoding : t.composer.transmitNow}
              </>
            )}
          </button>
        )}

        {isAvoxa ? (
          <AvoxaModeControls
            modeId={avoxaModeId}
            onChangeMode={setAvoxaModeId}
            aspect={avoxaAspectChoice}
            autoAspect={avoxaAutoAspect}
            onChangeAspect={setAvoxaAspectChoice}
          />
        ) : isWefax ? (
          <>
            <select
              aria-label={t.wefax.iocAria}
              value={getWefaxModeId(wefaxIoc, wefaxColor)}
              onChange={(e) => {
                const parsed = parseWefaxModeId(e.target.value as WefaxModeId);
                onChangeWefaxMode(parsed.ioc, parsed.color);
              }}
              className="touch-target rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] px-2.5 text-xs text-[var(--ink-primary)] focus:border-[var(--accent-moss)] focus:outline-none"
            >
              {WEFAX_MODE_PRESETS.map((preset) => (
                <option key={preset.id} value={preset.id}>
                  IOC {preset.ioc}
                  {preset.color ? ` ${t.wefax.colorSuffix}` : ''} ({getWefaxWidth(preset.ioc)} px)
                </option>
              ))}
            </select>
            <select
              aria-label={t.wefax.lpmAria}
              value={wefaxLpm}
              onChange={(e) => onChangeWefaxLpm(Number(e.target.value) as WefaxLpm)}
              className="touch-target rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] px-2.5 text-xs text-[var(--ink-primary)] focus:border-[var(--accent-moss)] focus:outline-none"
            >
              {WEFAX_SUPPORTED_LPMS.map((lpmVal) => (
                <option key={lpmVal} value={lpmVal}>
                  {lpmVal} LPM
                </option>
              ))}
            </select>
          </>
        ) : (
          <select
            aria-label={t.composer.selectModeAria}
            value={modeId}
            onChange={(e) => setModeId(e.target.value)}
            className="touch-target rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] px-3 text-xs text-[var(--ink-primary)] focus:border-[var(--accent-moss)] focus:outline-none"
          >
            {modeGroups.map((group) => (
              <optgroup key={group.family} label={group.label}>
                {group.modes.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name} ({m.width}×{m.height})
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        )}

        <button
          type="button"
          onClick={handleSetNtscTestPattern}
          title={t.composer.setTestPatternTitle}
          className="touch-target flex items-center gap-1.5 rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] px-3 text-xs tracking-wider text-[var(--ink-primary)] hover:bg-[var(--bg-linen)]"
        >
          <Grid2x2 size={14} strokeWidth={1.4} />
          <span className="hidden sm:inline">{t.composer.setTestPattern}</span>
          <span className="sm:hidden">{t.composer.setTestPatternShort}</span>
        </button>

        <button
          type="button"
          aria-label={t.composer.undoAria}
          disabled={historyIndex <= 0}
          onClick={handleUndo}
          className="touch-target flex items-center justify-center rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] px-2.5 text-[var(--ink-primary)] hover:bg-[var(--bg-linen)] disabled:opacity-35"
        >
          <Undo2 size={15} strokeWidth={1.4} />
        </button>
        <button
          type="button"
          aria-label={t.composer.redoAria}
          disabled={historyIndex >= history.length - 1}
          onClick={handleRedo}
          className="touch-target flex items-center justify-center rounded-[2px] border border-[var(--border-hairline)] bg-[var(--bg-paper)] px-2.5 text-[var(--ink-primary)] hover:bg-[var(--bg-linen)] disabled:opacity-35"
        >
          <Redo2 size={15} strokeWidth={1.4} />
        </button>
      </WorkspaceHeader>

      {/* Main Content Grid */}
      <div
        data-w95-encode-grid="true"
        className={`grid gap-3 md:gap-5 lg:gap-7 ${
          isMobile ? 'grid-cols-1' : 'desk:grid-cols-[minmax(0,1fr)_clamp(215px,37%,340px)]'
        }`}
      >
        <div className="space-y-4">
          <ComposerStage
            ref={stageRef}
            mode={mode}
            logicalSize={logical}
            outputSize={outputSize}
            backgroundColor={backgroundColor}
            grayscalePreview={grayscalePreview}
            highContrastPreview={isWefax && wefaxHighContrast}
            invertPreview={isWefax && wefaxInvertImage}
            layers={layers}
            selectedId={selectedId}
            keepAspectRatio={keepAspectRatio}
            txScanLine={
              txProgress.isPlaying && txProgress.protocol !== 'avoxa' ? txProgress.currentLine : null
            }
            txTotalLines={txProgress.isPlaying ? txProgress.totalLines : outputSize.height}
            isMobile={isMobile}
            maxDisplayHeightPx={isWin95 && !isMobile ? clampedWin95StageH : undefined}
            allowFullWidth={isWin95 && !isMobile}
            onSelect={setSelectedId}
            onUpdateLayer={updateLayer}
          />

          {isWin95 && !isMobile && (
            <HorizontalResizeHandle
              value={clampedWin95StageH}
              min={win95StageMinH}
              max={win95StageMaxH}
              defaultValue={getDefaultWin95EncodeStageH()}
              ariaLabel="Resize composer canvas height"
              onChange={setWin95StageH}
              onCommit={(px) => {
                try {
                  window.localStorage.setItem(WIN95_ENCODE_STAGE_H_KEY, String(Math.round(px)));
                } catch {
                  // Ignore storage access errors
                }
              }}
            />
          )}

          {renderTxControls()}
        </div>

        {/* Desktop Inspector Panel */}
        {!isMobile && (
          <aside
            data-w95-inspector="true"
            className="border-t border-[var(--border-hairline)] pt-4 desk:border-l desk:border-t-0 desk:pl-4 desk:pt-0 md:pl-5 lg:pl-6"
          >
            <div
              data-w95-desktop-tabs="true"
              className="mb-4 flex border-b border-[var(--border-hairline)]"
            >
              {(
                [
                  { id: 'layers', label: t.composer.tabLayers },
                  { id: 'text', label: t.composer.tabText },
                  { id: 'sharpen', label: t.composer.tabSharpen },
                ] as const
              ).map((tab) => {
                const active = desktopTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    data-w95-tab-btn="true"
                    data-active={active ? 'true' : undefined}
                    onClick={() => setDesktopTab(tab.id)}
                    className={`touch-target relative flex-1 text-xs tracking-[0.12em] ${
                      active ? 'font-medium text-[var(--ink-primary)]' : 'text-[var(--ink-secondary)]'
                    }`}
                  >
                    {tab.label}
                    <span
                      className={`absolute inset-x-2 bottom-0 h-[1.5px] bg-[var(--accent-moss)] transition-opacity duration-300 ${
                        active ? 'opacity-100' : 'opacity-0'
                      }`}
                    />
                  </button>
                );
              })}
            </div>

            <div data-w95-inspector-body="true">
            {desktopTab === 'layers' && renderLayersPanel()}
            {desktopTab === 'text' && renderTextPanel()}
            {desktopTab === 'sharpen' && (
              <SharpenPreviewPanel
                mode={mode}
                targetWidth={outputSize.width}
                targetHeight={outputSize.height}
                targetAspectRatio={
                  isWefax ? outputSize.width / Math.max(1, outputSize.height) : mode.aspectRatio
                }
                isWefax={isWefax}
                wefaxColor={wefaxColor}
                wefaxHighContrast={wefaxHighContrast}
                wefaxInvertImage={wefaxInvertImage}
                grayscalePreview={grayscalePreview}
                resampleMethod={resampleMethod}
                onChangeResampleMethod={setResampleMethod}
                sharpenStrength={sharpenStrength}
                onChangeStrength={setSharpenStrength}
                getHighResImage={() => stageRef.current?.exportHighResBuffer() ?? null}
                revision={revision}
              />
            )}
            </div>
          </aside>
        )}
      </div>

      {/* Mobile Bottom Action Bar + Slide-up Bottom Sheet Drawer */}
      {isMobile && (
        <>
          <div className="h-[112px]" aria-hidden="true" />
          <div
            data-w95-encode-dock="true"
            className="fixed inset-x-0 bottom-0 z-20 border-t border-[var(--border-hairline)] bg-[var(--bg-paper)] safe-bottom"
          >
            <div
              data-w95-encode-dock-tx="true"
              className="border-b border-[var(--border-hairline)] px-3 py-1.5"
            >
              <button
                type="button"
                disabled={isEncoding}
                data-w95-dock-tx-btn="true"
                onClick={() => void handleToggleTransmit()}
                className={`touch-target flex w-full items-center justify-center gap-2 rounded-[2px] border px-4 text-xs tracking-[0.1em] transition-opacity duration-300 ${
                  txProgress.isPlaying
                    ? 'border-[var(--accent-terracotta)] bg-[var(--accent-terracotta)] text-[var(--accent-on-solid)]'
                    : 'border-[var(--accent-moss)] bg-[var(--accent-moss)] text-[var(--accent-on-solid)] hover:opacity-90'
                } disabled:opacity-50`}
              >
                {txProgress.isPlaying ? (
                  <>
                    <Square size={13} strokeWidth={1.6} />
                    {t.composer.stopPlayback}
                  </>
                ) : (
                  <>
                    <Play size={13} strokeWidth={1.6} />
                    {isEncoding ? t.composer.encoding : t.composer.transmitNow}
                  </>
                )}
              </button>
            </div>
            <div
              data-w95-encode-dock-tabs="true"
              className="grid grid-cols-3 divide-x divide-[var(--border-hairline)]"
            >
              <button
                type="button"
                aria-pressed={mobileSheet === 'layers'}
                onClick={() => setMobileSheet(mobileSheet === 'layers' ? null : 'layers')}
                className={`touch-target flex items-center justify-center gap-1.5 py-2.5 text-xs ${
                  mobileSheet === 'layers'
                    ? 'bg-[var(--bg-linen)] font-medium text-[var(--accent-moss-text)]'
                    : 'text-[var(--ink-primary)]'
                }`}
              >
                <Layers size={15} strokeWidth={1.4} />
                {formatMessage(t.composer.mobileLayersTab, { count: layers.length })}
              </button>
              <button
                type="button"
                aria-pressed={mobileSheet === 'text'}
                onClick={() => setMobileSheet(mobileSheet === 'text' ? null : 'text')}
                className={`touch-target flex items-center justify-center gap-1.5 py-2.5 text-xs ${
                  mobileSheet === 'text'
                    ? 'bg-[var(--bg-linen)] font-medium text-[var(--accent-moss-text)]'
                    : 'text-[var(--ink-primary)]'
                }`}
              >
                <Type size={15} strokeWidth={1.4} />
                {t.composer.mobileTextTab}
              </button>
              <button
                type="button"
                aria-pressed={mobileSheet === 'output'}
                onClick={() => setMobileSheet(mobileSheet === 'output' ? null : 'output')}
                className={`touch-target flex items-center justify-center gap-1.5 py-2.5 text-xs ${
                  mobileSheet === 'output'
                    ? 'bg-[var(--bg-linen)] font-medium text-[var(--accent-moss-text)]'
                    : 'text-[var(--ink-primary)]'
                }`}
              >
                <SlidersHorizontal size={15} strokeWidth={1.4} />
                {formatMessage(t.composer.mobileOutputTab, { strength: sharpenStrength })}
              </button>
            </div>
          </div>

          {mobileSheet && (
            <div
              data-w95-sheet-backdrop="true"
              data-w95-sheet-kind={mobileSheet}
              className="fixed inset-0 z-40 flex flex-col justify-end bg-[var(--backdrop-scrim-soft)] fade-in-subtle"
            >
              {!(isWin95 && mobileSheet === 'output') && (
                <div
                  className="flex-1"
                  onClick={() => setMobileSheet(null)}
                  aria-hidden="true"
                />
              )}
              <div
                data-w95-sheet="true"
                data-w95-sheet-kind={mobileSheet}
                className="flex max-h-[75dvh] flex-col overflow-hidden border-t border-[var(--border-hairline)] bg-[var(--bg-paper)] safe-bottom"
              >
                <div
                  data-w95-modal-head="true"
                  className={`flex shrink-0 items-center justify-between border-b border-[var(--border-hairline)] ${
                    isWin95 ? '' : 'px-4 pb-2 pt-3'
                  }`}
                >
                  <span className="font-editorial text-sm text-[var(--ink-primary)]">
                    {mobileSheet === 'layers'
                      ? t.composer.mobileSheetLayersTitle
                      : mobileSheet === 'text'
                        ? t.composer.mobileSheetTextTitle
                        : t.composer.mobileSheetOutputTitle}
                  </span>
                  {isWin95 ? (
                    <button
                      type="button"
                      aria-label={t.composer.closePanelAria}
                      onPointerDown={(e) => {
                        e.currentTarget.dataset.pressed = 'true';
                      }}
                      onPointerUp={(e) => {
                        delete e.currentTarget.dataset.pressed;
                      }}
                      onPointerCancel={(e) => {
                        delete e.currentTarget.dataset.pressed;
                      }}
                      onPointerLeave={(e) => {
                        delete e.currentTarget.dataset.pressed;
                      }}
                      onClick={() => setMobileSheet(null)}
                      className="w95-caption-btn w95-caption-close"
                    >
                      <Win95CloseIcon />
                    </button>
                  ) : (
                    <button
                      type="button"
                      aria-label={t.composer.closePanelAria}
                      onPointerDown={(e) => {
                        e.currentTarget.dataset.pressed = 'true';
                      }}
                      onPointerUp={(e) => {
                        delete e.currentTarget.dataset.pressed;
                      }}
                      onPointerCancel={(e) => {
                        delete e.currentTarget.dataset.pressed;
                      }}
                      onPointerLeave={(e) => {
                        delete e.currentTarget.dataset.pressed;
                      }}
                      onClick={() => setMobileSheet(null)}
                      className="touch-target flex items-center justify-center text-[var(--ink-secondary)] transition-transform duration-100 active:scale-90 active:opacity-60 data-[pressed=true]:scale-90 data-[pressed=true]:opacity-60"
                    >
                      <X size={18} strokeWidth={1.5} />
                    </button>
                  )}
                </div>
                <Win95ScrollArea
                  resetKey={mobileSheet}
                  className="px-4 pb-6 pt-3"
                >
                {mobileSheet === 'layers' && renderLayersPanel()}
                {mobileSheet === 'text' && renderTextPanel()}
                {mobileSheet === 'output' && (
                  <SharpenPreviewPanel
                    mode={mode}
                    targetWidth={outputSize.width}
                    targetHeight={outputSize.height}
                    targetAspectRatio={
                      isWefax ? outputSize.width / Math.max(1, outputSize.height) : mode.aspectRatio
                    }
                    isWefax={isWefax}
                    wefaxHighContrast={wefaxHighContrast}
                    wefaxInvertImage={wefaxInvertImage}
                    grayscalePreview={grayscalePreview}
                    resampleMethod={resampleMethod}
                    onChangeResampleMethod={setResampleMethod}
                    sharpenStrength={sharpenStrength}
                    onChangeStrength={setSharpenStrength}
                    getHighResImage={() => stageRef.current?.exportHighResBuffer() ?? null}
                    revision={revision}
                  />
                )}
                </Win95ScrollArea>
                {isWin95 && mobileSheet === 'output' && (
                  <div className="w95m-sheet-footer shrink-0 px-3 py-2">
                    <button
                      type="button"
                      onClick={() => setMobileSheet(null)}
                      className="touch-target flex w-full items-center justify-center bg-[var(--accent-moss)] font-bold text-[var(--accent-on-solid)]"
                    >
                      {t.settings.doneBtn}
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}
        </>
      )}
    </section>
  );
}
