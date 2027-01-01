import { useCallback, useEffect, useRef, useState } from 'react';
import { RAW_FILE_EXTENSION, SstvAudioEngine, isRawFile } from '../audio';
import type {
  AvoxaLivePicture,
  AvoxaReceivedFrame,
  CompletedAvoxaCaptureEvent,
  AudioInputDeviceInfo,
  AudioLifecycleState,
  CompletedCaptureEvent,
  CompletedWefaxCaptureEvent,
  RadioProtocol,
  ScanLinePatch,
  SerializedFrameSummary,
  SerializedWefaxFrameSummary,
  SpectrumFrame,
  TxPlaybackState,
  WefaxScanLinePatch,
  WorkspaceMode,
} from '../audio';
import {
  AVOXA_IDLE_STATUS,
  WEFAX_MAX_LINES,
  getAvoxaModeById,
  getWefaxLineMs,
  getWefaxWidth,
} from '../dsp';
import type {
  AvoxaDecoderStatus,
  AvoxaModeId,
  AvoxaRedrawAdjustments,
  DecoderStatus,
  ImageBuffer,
  RowShift,
  SstvModeSpec,
  WefaxColorLineShift,
  WefaxDecoderStatus,
  WefaxIoc,
  WefaxLpm,
} from '../dsp';
import { formatMessage, useI18n } from '../i18n';
import {
  PROTOCOL_UPSCALE_KEYS,
  buildExportFilename,
  ensureWatermarkFontLoaded,
  normalizeRotationDeg,
  renderExportDataUrl,
  rotateImageBuffer,
  useWatermarkSettings,
} from '../settings';
import type {
  ExportCanvasResult,
  ImageRotationDeg,
  WatermarkMetadata,
  WatermarkSettings,
} from '../settings';

export interface WefaxCaptureMeta {
  readonly ioc: WefaxIoc;
  readonly lpm: WefaxLpm;
  readonly color: boolean;
  readonly aptStartDetected: boolean;
  readonly aptStopDetected: boolean;
  readonly phasingLocked: boolean;
  readonly phasingInverted: boolean;
}

export type AvoxaCaptureMeta = Omit<
  AvoxaReceivedFrame,
  'frameId' | 'image' | 'restoring'
>;

export interface AvoxaPictureAdjustments extends AvoxaRedrawAdjustments {
  /** The picture has been restored (no ripples and grain). */
  readonly restore?: boolean;
}

/** Finished share (`0..1`) of the AVOXA restoration that is running or ended last. */
export interface AvoxaRestoreProgress {
  readonly frameId: string;
  readonly progress: number;
}

export type CapturedSourceKind = 'decoded' | 'imported';

export interface CapturedGalleryItem {
  readonly frameId: string;
  readonly sourceKind: CapturedSourceKind;
  readonly protocol: RadioProtocol;
  readonly mode: SstvModeSpec;
  readonly wefaxMeta?: WefaxCaptureMeta;
  readonly avoxaMeta?: AvoxaCaptureMeta;
  readonly avoxaAdjustments?: AvoxaPictureAdjustments;
  /** The final version without ripples and grain is still being computed. */
  readonly avoxaRestoring?: boolean;
  readonly image: ImageBuffer;
  /** Immutable original RGBA buffer retained for non-destructive pixel-domain adjustments (imported / fallback frames). */
  readonly originalImage?: ImageBuffer;
  readonly previewUrl: string;
  readonly timestamp: number;
  readonly syncQuality: number;
  readonly slantPpm: number;
  /** SSTV: slant that belongs to the line positions found while receiving. */
  readonly receivedSlantPpm?: number;
  readonly phaseMs: number;
  readonly horizontalShiftPx?: number;
  readonly verticalShiftRows: number;
  readonly rotationDeg?: ImageRotationDeg;
  readonly rowShifts?: readonly RowShift[];
  readonly straighten?: boolean;
  readonly colorLineShift?: WefaxColorLineShift;
  /** The received signal is no longer in memory. */
  readonly signalDropped?: boolean;
  readonly frequencyOffsetHz: number;
  readonly visDetected: boolean;
  readonly visParityOk: boolean | null;
}

/** How the picture is redrawn from the received signal (imported pictures: from their pixels). */
export type PictureGeometry = Pick<
  CapturedGalleryItem,
  | 'slantPpm'
  | 'phaseMs'
  | 'horizontalShiftPx'
  | 'verticalShiftRows'
  | 'rowShifts'
  | 'straighten'
  | 'colorLineShift'
>;

export function buildImportedDisplayMode(
  label: string,
  width: number,
  height: number,
): SstvModeSpec {
  const safeW = Math.max(1, width);
  const safeH = Math.max(1, height);
  return {
    id: 'imported',
    name: label,
    shortName: 'IMG',
    family: 'robot-color',
    visCode: 0,
    width: safeW,
    height: safeH,
    linesPerFrame: 1,
    aspectRatio: safeW / safeH,
    colorEncoding: 'rgb',
    syncMs: 0,
    porchMs: 0,
    separatorMs: 0,
    separatorPorchMs: 0,
    channelMs: 0,
    chromaMs: 0,
    frameMs: 0,
  };
}

const MAX_IMPORT_PIXELS = 6_000_000;

async function decodeImageFileToBuffer(file: File): Promise<ImageBuffer> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Failed to decode image file.'));
      el.src = objectUrl;
    });
    let width = img.naturalWidth || img.width;
    let height = img.naturalHeight || img.height;
    if (width <= 0 || height <= 0) {
      throw new Error('Image has empty dimensions.');
    }
    if (width * height > MAX_IMPORT_PIXELS) {
      const scale = Math.sqrt(MAX_IMPORT_PIXELS / (width * height));
      width = Math.max(1, Math.round(width * scale));
      height = Math.max(1, Math.round(height * scale));
    }
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Canvas 2D context unavailable.');
    }
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, width, height);
    const imgData = ctx.getImageData(0, 0, width, height);
    return {
      width: imgData.width,
      height: imgData.height,
      data: imgData.data,
    };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export function buildWefaxDisplayMode(
  ioc: WefaxIoc,
  lpm: WefaxLpm,
  height: number,
  color = false,
): SstvModeSpec {
  const width = getWefaxWidth(ioc);
  const lineMs = getWefaxLineMs(lpm);
  return {
    id: color ? `wefax-${ioc}c-${lpm}` : `wefax-${ioc}-${lpm}`,
    name: color ? `WEFAX IOC ${ioc} Color · ${lpm} LPM` : `WEFAX IOC ${ioc} · ${lpm} LPM`,
    shortName: color ? `WF${ioc}C` : `WF${ioc}`,
    family: 'robot-bw',
    visCode: 0,
    width,
    height: Math.max(1, height),
    linesPerFrame: 1,
    aspectRatio: width / Math.max(1, height),
    colorEncoding: color ? 'rgb' : 'bw',
    syncMs: 0,
    porchMs: 0,
    separatorMs: 0,
    separatorPorchMs: 0,
    channelMs: lineMs,
    chromaMs: 0,
    frameMs: lineMs,
  };
}

export function buildAvoxaDisplayMode(
  modeId: AvoxaModeId,
  width: number,
  height: number,
): SstvModeSpec {
  const mode = getAvoxaModeById(modeId);
  return {
    ...buildImportedDisplayMode(mode.name, width, height),
    id: mode.id,
    shortName: mode.shortName,
    colorEncoding: mode.color ? 'rgb' : 'bw',
  };
}

export function buildSstvGalleryItem(
  frame: SerializedFrameSummary,
  timestamp: number,
): CapturedGalleryItem {
  return {
    frameId: frame.frameId,
    sourceKind: 'decoded',
    protocol: 'sstv',
    mode: frame.mode,
    image: frame.image,
    previewUrl: imageBufferToThumbnailUrl(frame.image),
    timestamp,
    syncQuality: frame.syncQuality,
    slantPpm: frame.slantPpm,
    receivedSlantPpm: frame.slantPpm,
    phaseMs: frame.phaseMs,
    verticalShiftRows: 0,
    frequencyOffsetHz: frame.frequencyOffsetHz,
    visDetected: frame.visDetected,
    visParityOk: frame.visParityOk,
  };
}

export function buildWefaxGalleryItem(
  frame: SerializedWefaxFrameSummary,
  timestamp: number,
): CapturedGalleryItem {
  return {
    frameId: frame.frameId,
    sourceKind: 'decoded',
    protocol: 'wefax',
    mode: buildWefaxDisplayMode(frame.ioc, frame.lpm, frame.image.height, frame.color),
    wefaxMeta: {
      ioc: frame.ioc,
      lpm: frame.lpm,
      color: frame.color,
      aptStartDetected: frame.aptStartDetected,
      aptStopDetected: frame.aptStopDetected,
      phasingLocked: frame.phasingLocked,
      phasingInverted: frame.phasingInverted,
    },
    image: frame.image,
    previewUrl: imageBufferToThumbnailUrl(frame.image),
    timestamp,
    syncQuality: frame.phasingLocked ? 1 : 0,
    slantPpm: frame.slantPpm,
    phaseMs: frame.phaseMs,
    verticalShiftRows: 0,
    colorLineShift: 0,
    frequencyOffsetHz: 0,
    visDetected: frame.aptStartDetected,
    visParityOk: frame.aptStartDetected ? true : null,
  };
}

/** Picture from a RAW file, with the settings it was saved with. */
function buildRawGalleryItem(
  result: Awaited<ReturnType<SstvAudioEngine['importRaw']>>,
): CapturedGalleryItem {
  const { settings } = result;
  const { timestamp, rotationDeg } = settings;
  const withRotation = (item: CapturedGalleryItem): CapturedGalleryItem => ({
    ...item,
    rotationDeg,
    previewUrl:
      rotationDeg === 0
        ? item.previewUrl
        : imageBufferToThumbnailUrl(rotateImageBuffer(item.image, rotationDeg)),
  });
  if (result.protocol === 'avoxa') {
    const { denoiseStrength, restore } = settings;
    const item = buildAvoxaGalleryItem(result.frame, timestamp);
    // While it is being restored, the picture counts as not restored yet
    return withRotation({ ...item, avoxaAdjustments: { denoiseStrength, ...(!restore && { restore }) } });
  }
  const { slantPpm, phaseMs, verticalShiftRows, rowShifts, straighten, colorLineShift } = settings;
  return withRotation({
    ...(result.protocol === 'sstv'
      ? buildSstvGalleryItem(result.frame, timestamp)
      : buildWefaxGalleryItem(result.frame, timestamp)),
    slantPpm,
    phaseMs,
    verticalShiftRows,
    rowShifts,
    straighten,
    colorLineShift,
  });
}

/** Whether the received signal of the picture is still there to be saved. */
export function canExportRaw(item: CapturedGalleryItem): boolean {
  return (
    item.sourceKind === 'decoded' && !item.signalDropped && !item.frameId.startsWith('manual-')
  );
}

/** Downloads the received signal of a picture with the settings given in `item`. */
export async function downloadRawFile(
  engine: SstvAudioEngine,
  item: CapturedGalleryItem,
  filenameOrder: WatermarkSettings['filenameOrder'],
): Promise<void> {
  const { avoxaMeta, avoxaAdjustments } = item;
  const bytes = await engine.exportRaw(
    item.frameId,
    {
      timestamp: item.timestamp,
      rotationDeg: normalizeRotationDeg(item.rotationDeg),
      slantPpm: item.slantPpm,
      phaseMs: item.phaseMs,
      verticalShiftRows: item.verticalShiftRows,
      rowShifts: item.rowShifts ?? [],
      straighten: item.straighten ?? false,
      colorLineShift: item.colorLineShift ?? 0,
      denoiseStrength: avoxaAdjustments?.denoiseStrength,
      restore: avoxaAdjustments?.restore ?? false,
    },
    avoxaMeta && { ...avoxaMeta, width: item.image.width, height: item.image.height },
  );
  const url = URL.createObjectURL(
    new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'application/octet-stream' }),
  );
  const a = document.createElement('a');
  a.href = url;
  a.download = buildExportFilename({
    prefix: item.protocol,
    modeTag: item.mode.shortName,
    timestamp: item.timestamp,
    ext: RAW_FILE_EXTENSION,
    order: filenameOrder,
  });
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function buildAvoxaGalleryItem(
  frame: AvoxaReceivedFrame,
  timestamp: number,
): CapturedGalleryItem {
  const { frameId, image, restoring, ...avoxaMeta } = frame;
  return {
    frameId,
    sourceKind: 'decoded',
    protocol: 'avoxa',
    mode: buildAvoxaDisplayMode(frame.modeId, image.width, image.height),
    avoxaMeta,
    avoxaRestoring: restoring,
    image,
    previewUrl: imageBufferToThumbnailUrl(image),
    timestamp,
    syncQuality: frame.receivedFrames / frame.totalFrames,
    slantPpm: 0,
    phaseMs: 0,
    verticalShiftRows: 0,
    frequencyOffsetHz: frame.frequencyOffsetHz,
    visDetected: true,
    visParityOk: true,
  };
}

/** Progress to show for a picture; `null` if it is not being restored. */
export function getAvoxaRestoreProgress(
  item: CapturedGalleryItem | null | undefined,
  running: AvoxaRestoreProgress | null,
  isRestoring = item?.avoxaRestoring ?? false,
): number | null {
  if (!item || !isRestoring) return null;
  return running?.frameId === item.frameId ? running.progress : 0;
}

const AVOXA_AUTO_RESTORE_KEY = 'sstv-studio-avoxa-auto-restore';

function loadAvoxaAutoRestore(): boolean {
  try {
    return window.localStorage.getItem(AVOXA_AUTO_RESTORE_KEY) !== 'off';
  } catch {
    return true;
  }
}

let sharedThumbSrcCanvas: HTMLCanvasElement | null = null;
let sharedThumbDstCanvas: HTMLCanvasElement | null = null;

/**
 * Generates a lightweight downscaled JPEG thumbnail data URL (`<= 360 px`) in `< 2 ms`
 * for gallery cards, avoiding synchronous multi-megapixel PNG zlib compression on the main thread.
 */
export function imageBufferToThumbnailUrl(image: ImageBuffer, maxDim = 360): string {
  if (typeof document === 'undefined' || image.width <= 0 || image.height <= 0) {
    return '';
  }
  if (!sharedThumbSrcCanvas) {
    sharedThumbSrcCanvas = document.createElement('canvas');
  }
  if (
    sharedThumbSrcCanvas.width !== image.width ||
    sharedThumbSrcCanvas.height !== image.height
  ) {
    sharedThumbSrcCanvas.width = image.width;
    sharedThumbSrcCanvas.height = image.height;
  }
  const srcCtx = sharedThumbSrcCanvas.getContext('2d');
  if (!srcCtx) return '';

  srcCtx.putImageData(
    new ImageData(new Uint8ClampedArray(image.data), image.width, image.height),
    0,
    0,
  );

  const longest = Math.max(image.width, image.height);
  if (longest <= maxDim) {
    return sharedThumbSrcCanvas.toDataURL('image/jpeg', 0.88);
  }

  const scale = maxDim / longest;
  const dstW = Math.max(1, Math.round(image.width * scale));
  const dstH = Math.max(1, Math.round(image.height * scale));
  if (!sharedThumbDstCanvas) {
    sharedThumbDstCanvas = document.createElement('canvas');
  }
  if (sharedThumbDstCanvas.width !== dstW || sharedThumbDstCanvas.height !== dstH) {
    sharedThumbDstCanvas.width = dstW;
    sharedThumbDstCanvas.height = dstH;
  }
  const dstCtx = sharedThumbDstCanvas.getContext('2d');
  if (!dstCtx) {
    return sharedThumbSrcCanvas.toDataURL('image/jpeg', 0.85);
  }
  dstCtx.imageSmoothingEnabled = true;
  dstCtx.imageSmoothingQuality = 'medium';
  dstCtx.drawImage(sharedThumbSrcCanvas, 0, 0, dstW, dstH);
  return sharedThumbDstCanvas.toDataURL('image/jpeg', 0.88);
}

export function resolveProtocolUpscaleFactor(
  protocol: RadioProtocol | undefined,
  settings?: WatermarkSettings,
): number {
  if (!settings) return 1;
  const cfg = settings[PROTOCOL_UPSCALE_KEYS[protocol ?? 'sstv']];
  return cfg.enabled ? cfg.factor : 1;
}

export function imageBufferToDataUrl(
  image: ImageBuffer,
  options?: {
    format?: 'image/png' | 'image/jpeg';
    quality?: number;
    forceAspect43?: boolean;
    rotationDeg?: ImageRotationDeg;
    upscaleFactor?: number;
    watermark?: {
      readonly settings: WatermarkSettings;
      readonly meta: WatermarkMetadata;
    } | null;
  },
): string {
  return renderExportDataUrl(image, options).dataUrl;
}

export function triggerImageDownload(
  item: {
    sourceKind?: CapturedSourceKind;
    protocol?: RadioProtocol;
    mode: SstvModeSpec;
    image: ImageBuffer;
    rotationDeg?: ImageRotationDeg;
    timestamp: number;
  },
  format: 'png' | 'jpg' = 'png',
  forceAspect43 = false,
  watermarkSettings?: WatermarkSettings,
): ExportCanvasResult {
  const mime = format === 'jpg' ? 'image/jpeg' : 'image/png';
  const upscaleFactor = resolveProtocolUpscaleFactor(item.protocol, watermarkSettings);
  const res = renderExportDataUrl(item.image, {
    format: mime,
    quality: format === 'jpg' ? 0.92 : undefined,
    forceAspect43: (item.protocol ?? 'sstv') === 'sstv' && forceAspect43,
    rotationDeg: item.rotationDeg,
    upscaleFactor,
    watermark: watermarkSettings
      ? {
          settings: watermarkSettings,
          meta: {
            modeName: item.mode.name,
            timestamp: item.timestamp,
          },
        }
      : null,
  });
  const a = document.createElement('a');
  a.href = res.dataUrl;
  a.download = buildExportFilename({
    prefix: item.sourceKind === 'imported' ? 'img' : (item.protocol ?? 'sstv'),
    modeTag: item.sourceKind === 'imported' ? item.mode.name : item.mode.shortName,
    timestamp: item.timestamp,
    ext: format,
    order: watermarkSettings?.filenameOrder,
  });
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  return res;
}

const INITIAL_LIFECYCLE: AudioLifecycleState = {
  contextState: 'suspended',
  sampleRate: 48000,
  micActive: false,
  txPlaying: false,
  realtimeFileActive: false,
  needsUserResume: false,
  wakeLockActive: false,
  secureContext: typeof window !== 'undefined' ? window.isSecureContext : true,
  lastError: null,
};

const INITIAL_RX_STATUS: DecoderStatus = {
  state: 'idle',
  syncState: 'searching',
  mode: null,
  visDetected: false,
  visParityOk: null,
  currentLine: 0,
  totalLines: 0,
  slantPpm: 0,
  frequencyOffsetHz: 0,
  syncQuality: 0,
};

const INITIAL_TX_PROGRESS: TxPlaybackState = {
  isPlaying: false,
  mode: null,
  elapsedMs: 0,
  durationMs: 0,
  currentLine: 0,
  totalLines: 0,
};

const INITIAL_WEFAX_STATUS: WefaxDecoderStatus = {
  state: 'idle',
  ioc: 576,
  lpm: 120,
  color: false,
  width: 1809,
  currentLine: 0,
  maxLines: WEFAX_MAX_LINES,
  aptToneHz: null,
  phasingLocked: false,
  phasingLinesMatched: 0,
  phasingInverted: false,
  slantPpm: 0,
  stopDetected: false,
};

export function useSstvSession() {
  const { t } = useI18n();
  const { settings: watermarkSettings } = useWatermarkSettings();
  const [protocol, setProtocolState] = useState<RadioProtocol>('sstv');
  const [workspaceMode, setWorkspaceModeState] = useState<WorkspaceMode>('decode');
  const [audioState, setAudioState] = useState<AudioLifecycleState>(INITIAL_LIFECYCLE);
  const [txProgress, setTxProgress] = useState<TxPlaybackState>(INITIAL_TX_PROGRESS);
  const [rxStatus, setRxStatus] = useState<DecoderStatus>(INITIAL_RX_STATUS);
  const [wefaxStatus, setWefaxStatus] = useState<WefaxDecoderStatus>(INITIAL_WEFAX_STATUS);
  const [avoxaStatus, setAvoxaStatus] = useState<AvoxaDecoderStatus>(AVOXA_IDLE_STATUS);
  const [wefaxIoc, setWefaxIocState] = useState<WefaxIoc>(576);
  const [wefaxColor, setWefaxColorState] = useState(false);
  const [wefaxLpm, setWefaxLpmState] = useState<WefaxLpm>(120);
  const [wefaxAutoApt, setWefaxAutoAptState] = useState(true);
  const [autoVis, setAutoVisState] = useState(true);
  const [inputGain, setInputGainState] = useState(1.0);
  const [txVolume, setTxVolumeState] = useState(0.5);
  const [autoSave, setAutoSave] = useState(false);
  const [avoxaRestoreProgress, setAvoxaRestoreProgress] = useState<AvoxaRestoreProgress | null>(null);
  const [avoxaAutoRestore, setAvoxaAutoRestoreState] = useState(loadAvoxaAutoRestore);
  const [inputDevices, setInputDevices] = useState<AudioInputDeviceInfo[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState('');
  const [gallery, setGallery] = useState<CapturedGalleryItem[]>([]);
  const [activeAdjustItemId, setActiveAdjustItemId] = useState<string | null>(null);
  const [hasUnreadAdjust, setHasUnreadAdjust] = useState(false);
  const [activeRxDimensions, setActiveRxDimensions] = useState<{ width: number; height: number }>({
    width: 320,
    height: 240,
  });
  const [replyImageUrl, setReplyImageUrl] = useState<string | null>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const autoSaveRef = useRef(autoSave);
  autoSaveRef.current = autoSave;
  const watermarkSettingsRef = useRef(watermarkSettings);
  watermarkSettingsRef.current = watermarkSettings;
  const workspaceModeRef = useRef(workspaceMode);
  workspaceModeRef.current = workspaceMode;
  const activeAdjustItemIdRef = useRef(activeAdjustItemId);
  activeAdjustItemIdRef.current = activeAdjustItemId;
  const toastNewFrameMsgRef = useRef(t.adjust.toastNewFrameInQueue);
  toastNewFrameMsgRef.current = t.adjust.toastNewFrameInQueue;
  // The audio engine is created once, so its callbacks read the current language from here
  const messagesRef = useRef(t);
  messagesRef.current = t;

  // Subscriber refs for zero-React-overhead 60fps canvas updates
  const spectrumListenersRef = useRef(new Set<(frame: SpectrumFrame) => void>());
  const scanPatchListenersRef = useRef(new Set<(patch: ScanLinePatch) => void>());
  const liveCanvasResetListenersRef = useRef(new Set<(w: number, h: number) => void>());
  const wefaxScanPatchListenersRef = useRef(new Set<(patch: WefaxScanLinePatch) => void>());
  const wefaxCanvasResetListenersRef = useRef(new Set<(width: number) => void>());

  const avoxaPictureListenersRef = useRef(new Set<(picture: AvoxaLivePicture | null) => void>());
  const avoxaPictureRef = useRef<AvoxaLivePicture | null>(null);
  /** Pictures that Auto-Save writes once their restoration has ended. */
  const avoxaPendingSavesRef = useRef(new Map<string, CapturedGalleryItem>());

  const engineRef = useRef<SstvAudioEngine | null>(null);
  const thumbTimersRef = useRef(new Map<string, number>());

  const showToast = useCallback((msg: string) => {
    setToastMessage(msg);
  }, []);

  useEffect(() => {
    if (!toastMessage) return;
    const t = window.setTimeout(() => setToastMessage(null), 3200);
    return () => window.clearTimeout(t);
  }, [toastMessage]);

  const registerDecodedCapture = useCallback(
    (item: CapturedGalleryItem, options?: { isLoopback?: boolean }) => {
      setGallery((prev) =>
        prev.some((existing) => existing.frameId === item.frameId)
          ? prev
          : [item, ...prev].slice(0, 24),
      );

      const policy = watermarkSettingsRef.current.postDecodeAutoSwitch;
      const wantsSwitch =
        policy === 'always' || (policy === 'manual-only' && !autoSaveRef.current);
      const curMode = workspaceModeRef.current;
      const curActiveId = activeAdjustItemIdRef.current;

      // Never interrupt active editing in Encode (from background RX) or Adjust —
      // queue the newly decoded frame, prime Adjust if empty, and notify via badge + toast.
      if (
        (curMode === 'encode' && !options?.isLoopback) ||
        (curMode === 'adjust' && curActiveId !== null)
      ) {
        if (!curActiveId) {
          setActiveAdjustItemId(item.frameId);
        }
        setHasUnreadAdjust(true);
        showToast(toastNewFrameMsgRef.current);
        return;
      }

      if (wantsSwitch) {
        setActiveAdjustItemId(item.frameId);
        setHasUnreadAdjust(false);
        engineRef.current?.applyWorkspaceMode('adjust');
        setWorkspaceModeState('adjust');
      } else {
        if (!curActiveId) {
          setActiveAdjustItemId(item.frameId);
        }
        setHasUnreadAdjust(true);
        // The live picture is not visible on the Encode page (software loopback test)
        if (curMode === 'encode') showToast(toastNewFrameMsgRef.current);
      }
    },
    [showToast],
  );

  const autoSaveItem = useCallback((item: CapturedGalleryItem) => {
    const wm = watermarkSettingsRef.current;
    const runAutoDownload = () => {
      const res = triggerImageDownload(item, 'png', false, wm);
      if (res.clamped) {
        showToast(
          formatMessage(t.modal.toastUpscaleClamped, {
            requested: res.requestedFactor,
            effective: res.effectiveFactor,
          }),
        );
      }
    };
    if (wm.enabled) {
      void ensureWatermarkFontLoaded(wm).then(runAutoDownload);
    } else {
      runAutoDownload();
    }
  }, [showToast, t.modal.toastUpscaleClamped]);

  /** Adds a received picture to the gallery and saves it if Auto-Save is on. */
  const storeCapture = useCallback(
    (item: CapturedGalleryItem, options?: { isLoopback?: boolean }) => {
      registerDecodedCapture(item, options);
      if (!autoSaveRef.current) return;
      if (item.avoxaRestoring) avoxaPendingSavesRef.current.set(item.frameId, item);
      else autoSaveItem(item);
    },
    [autoSaveItem, registerDecodedCapture],
  );

  const handleCompletedCapture = useCallback(
    ({ frame, timestamp, isLoopback }: CompletedCaptureEvent) =>
      storeCapture(buildSstvGalleryItem(frame, timestamp), { isLoopback }),
    [storeCapture],
  );

  const handleCompletedWefaxCapture = useCallback(
    ({ frame, timestamp, isLoopback }: CompletedWefaxCaptureEvent) =>
      storeCapture(buildWefaxGalleryItem(frame, timestamp), { isLoopback }),
    [storeCapture],
  );

  const publishAvoxaPicture = useCallback((picture: AvoxaLivePicture | null) => {
    avoxaPictureRef.current = picture;
    for (const fn of avoxaPictureListenersRef.current) fn(picture);
  }, []);

  const handleCompletedAvoxaCapture = useCallback(
    ({ frame, timestamp, isLoopback }: CompletedAvoxaCaptureEvent) =>
      storeCapture(buildAvoxaGalleryItem(frame, timestamp), { isLoopback }),
    [storeCapture],
  );

  const replaceCapturedImage = useCallback(
    (
      frameId: string,
      image: ImageBuffer,
      patch: (item: CapturedGalleryItem) => Partial<CapturedGalleryItem>,
    ) => {
      setGallery((prev) =>
        prev.map((item) => (item.frameId === frameId ? { ...item, ...patch(item), image } : item)),
      );

      const prevTimer = thumbTimersRef.current.get(frameId);
      if (prevTimer !== undefined) {
        window.clearTimeout(prevTimer);
      }
      const nextTimer = window.setTimeout(() => {
        thumbTimersRef.current.delete(frameId);
        setGallery((prev) =>
          prev.map((item) => {
            if (item.frameId !== frameId) return item;
            const rot = normalizeRotationDeg(item.rotationDeg);
            const thumbBuf = rot === 0 ? item.image : rotateImageBuffer(item.image, rot);
            const previewUrl = imageBufferToThumbnailUrl(thumbBuf);
            return previewUrl ? { ...item, previewUrl } : item;
          }),
        );
      }, 180);
      thumbTimersRef.current.set(frameId, nextTimer);
    },
    [],
  );

  const handleAvoxaRestored = useCallback(
    (frameId: string, restored: ImageBuffer | null) => {
      const pendingSave = avoxaPendingSavesRef.current.get(frameId);
      avoxaPendingSavesRef.current.delete(frameId);
      if (pendingSave) autoSaveItem(restored ? { ...pendingSave, image: restored } : pendingSave);
      if (!restored) {
        setGallery((prev) =>
          prev.map((item) => (item.frameId === frameId ? { ...item, avoxaRestoring: false } : item)),
        );
        return;
      }
      replaceCapturedImage(frameId, restored, ({ avoxaAdjustments }) => ({
        avoxaRestoring: false,
        avoxaAdjustments: { ...avoxaAdjustments, restore: true },
      }));
      const shown = avoxaPictureRef.current;
      if (shown?.frameId === frameId) publishAvoxaPicture({ ...shown, image: restored });
    },
    [autoSaveItem, publishAvoxaPicture, replaceCapturedImage],
  );

  if (!engineRef.current) {
    engineRef.current = new SstvAudioEngine({
      onLifecycleChange: (state) => setAudioState(state),
      onTxProgress: (p) => setTxProgress(p),
      onSpectrum: (frame) => {
        for (const fn of spectrumListenersRef.current) fn(frame);
      },
      onRxStatus: (status) => setRxStatus(status),
      onRxModeDetected: (mode) => {
        setActiveRxDimensions({ width: mode.width, height: mode.height });
        for (const fn of liveCanvasResetListenersRef.current) fn(mode.width, mode.height);
      },
      onRxScanPatch: (patch) => {
        for (const fn of scanPatchListenersRef.current) fn(patch);
      },
      onRxFrameComplete: (ev) => handleCompletedCapture(ev),
      onWefaxStatus: (status) => {
        setWefaxStatus((prev) => {
          if (
            (prev.state !== 'receiving' && status.state === 'receiving') ||
            (status.state === 'receiving' && prev.width !== status.width)
          ) {
            for (const fn of wefaxCanvasResetListenersRef.current) fn(status.width);
          }
          return status;
        });
      },
      onWefaxScanPatch: (patch) => {
        for (const fn of wefaxScanPatchListenersRef.current) fn(patch);
      },
      onWefaxFrameComplete: (ev) => handleCompletedWefaxCapture(ev),
      onAvoxaStatus: (status) => setAvoxaStatus(status),
      onAvoxaLock: (status) => {
        setAvoxaStatus(status);
        publishAvoxaPicture(null);
      },
      onAvoxaPicture: (picture) => publishAvoxaPicture(picture),
      onAvoxaFrameComplete: (ev) => handleCompletedAvoxaCapture(ev),
      onAvoxaRestoreProgress: (frameId, progress) => setAvoxaRestoreProgress({ frameId, progress }),
      onAvoxaRestored: (frameId, image) => handleAvoxaRestored(frameId, image),
      onAvoxaUnsupported: () => showToast(messagesRef.current.avoxa.toastUnsupported),
      onFramesDropped: (frameIds) =>
        setGallery((prev) =>
          prev.map((item) =>
            frameIds.includes(item.frameId) ? { ...item, signalDropped: true } : item,
          ),
        ),
      onAudioDropout: (gapMs) =>
        showToast(
          formatMessage(messagesRef.current.wefax.toastAudioDropout, { ms: Math.round(gapMs) }),
        ),
      onError: (msg) => showToast(msg),
    });
    engineRef.current.setAvoxaAutoRestore(avoxaAutoRestore);
  }

  useEffect(() => {
    const engine = engineRef.current;
    const timers = thumbTimersRef.current;
    return () => {
      for (const timerId of timers.values()) {
        window.clearTimeout(timerId);
      }
      timers.clear();
      engine?.dispose();
      engineRef.current = null;
    };
  }, []);

  const setWorkspaceMode = useCallback((next: WorkspaceMode) => {
    engineRef.current?.applyWorkspaceMode(next);
    setWorkspaceModeState(next);
    if (next === 'adjust') {
      setHasUnreadAdjust(false);
    }
  }, []);

  const refreshDevices = useCallback(async () => {
    const engine = engineRef.current;
    if (!engine) return;
    const list = await engine.enumerateAudioInputs();
    setInputDevices(list);
  }, []);

  const setProtocol = useCallback((nextProtocol: RadioProtocol) => {
    setProtocolState(nextProtocol);
    engineRef.current?.setRxProtocol(nextProtocol);
  }, []);

  const setWefaxIoc = useCallback((nextIoc: WefaxIoc) => {
    setWefaxIocState(nextIoc);
    engineRef.current?.configureWefaxRx({ ioc: nextIoc });
  }, []);

  const setWefaxMode = useCallback((nextIoc: WefaxIoc, nextColor: boolean) => {
    setWefaxIocState(nextIoc);
    setWefaxColorState(nextColor);
    engineRef.current?.configureWefaxRx({ ioc: nextIoc, color: nextColor });
  }, []);

  const setWefaxLpm = useCallback((nextLpm: WefaxLpm) => {
    setWefaxLpmState(nextLpm);
    engineRef.current?.configureWefaxRx({ lpm: nextLpm });
  }, []);

  const setWefaxAutoApt = useCallback((enabled: boolean) => {
    setWefaxAutoAptState(enabled);
    engineRef.current?.configureWefaxRx({ autoApt: enabled });
  }, []);

  const setAutoVis = useCallback((enabled: boolean) => {
    setAutoVisState(enabled);
    engineRef.current?.setAutoVis(enabled);
  }, []);

  const setInputGain = useCallback((gain: number) => {
    setInputGainState(gain);
    engineRef.current?.setInputGain(gain);
  }, []);

  const setTxVolume = useCallback((volume: number) => {
    const clamped = Math.max(0, Math.min(1, volume));
    setTxVolumeState(clamped);
    engineRef.current?.setTxVolume(clamped);
  }, []);

  useEffect(() => {
    engineRef.current?.setTxVolume(txVolume);
  }, [txVolume]);

  const subscribeSpectrum = useCallback((listener: (frame: SpectrumFrame) => void) => {
    spectrumListenersRef.current.add(listener);
    return () => {
      spectrumListenersRef.current.delete(listener);
    };
  }, []);

  const subscribeScanPatch = useCallback((listener: (patch: ScanLinePatch) => void) => {
    scanPatchListenersRef.current.add(listener);
    return () => {
      scanPatchListenersRef.current.delete(listener);
    };
  }, []);

  const subscribeLiveCanvasReset = useCallback((listener: (w: number, h: number) => void) => {
    liveCanvasResetListenersRef.current.add(listener);
    return () => {
      liveCanvasResetListenersRef.current.delete(listener);
    };
  }, []);

  const subscribeWefaxScanPatch = useCallback(
    (listener: (patch: WefaxScanLinePatch) => void) => {
      wefaxScanPatchListenersRef.current.add(listener);
      return () => {
        wefaxScanPatchListenersRef.current.delete(listener);
      };
    },
    [],
  );

  const subscribeWefaxCanvasReset = useCallback((listener: (width: number) => void) => {
    wefaxCanvasResetListenersRef.current.add(listener);
    return () => {
      wefaxCanvasResetListenersRef.current.delete(listener);
    };
  }, []);

  /** New subscribers get the current picture at once, so leaving and returning keeps it on screen. */
  const subscribeAvoxaPicture = useCallback(
    (listener: (picture: AvoxaLivePicture | null) => void) => {
      avoxaPictureListenersRef.current.add(listener);
      if (avoxaPictureRef.current) listener(avoxaPictureRef.current);
      return () => {
        avoxaPictureListenersRef.current.delete(listener);
      };
    },
    [],
  );

  const manualCaptureCurrent = useCallback(
    (fallbackCanvas: HTMLCanvasElement | null) => {
      const engine = engineRef.current;
      if (!engine) return;
      // If actively receiving OR scanning in Free-run with decoded lines, capture from Worker
      // so rawFrequencies are preserved for lossless post-capture Slant & Horizontal Phase rescue!
      if (
        rxStatus.state === 'receiving' ||
        (rxStatus.state === 'freerun' && rxStatus.currentLine > 0)
      ) {
        engine.stopAndCaptureRx();
        return;
      }
      if (!fallbackCanvas || fallbackCanvas.width === 0 || fallbackCanvas.height === 0) return;
      const ctx = fallbackCanvas.getContext('2d');
      if (!ctx) return;
      const imgData = ctx.getImageData(0, 0, fallbackCanvas.width, fallbackCanvas.height);
      const mode = rxStatus.mode;
      if (!mode) {
        showToast(t.session.toastNoFrameToCapture);
        return;
      }
      const image: ImageBuffer = {
        width: imgData.width,
        height: imgData.height,
        data: imgData.data,
      };
      const originalImage: ImageBuffer = {
        width: imgData.width,
        height: imgData.height,
        data: new Uint8ClampedArray(imgData.data),
      };
      const item: CapturedGalleryItem = {
        frameId: `manual-${Date.now()}`,
        sourceKind: 'decoded',
        protocol: 'sstv',
        mode,
        image,
        originalImage,
        previewUrl: imageBufferToThumbnailUrl(image),
        timestamp: Date.now(),
        syncQuality: rxStatus.syncQuality,
        slantPpm: 0,
        phaseMs: 0,
        horizontalShiftPx: 0,
        verticalShiftRows: 0,
        frequencyOffsetHz: rxStatus.frequencyOffsetHz,
        visDetected: rxStatus.visDetected,
        visParityOk: rxStatus.visParityOk,
      };
      registerDecodedCapture(item);
    },
    [
      registerDecodedCapture,
      rxStatus,
      showToast,
      t.session.toastNoFrameToCapture,
    ],
  );

  const updateCapturedItemImage = useCallback(
    (frameId: string, image: ImageBuffer, geometry: Partial<PictureGeometry>) =>
      replaceCapturedImage(frameId, image, () => geometry),
    [replaceCapturedImage],
  );

  const setAvoxaAutoRestore = useCallback((enabled: boolean) => {
    setAvoxaAutoRestoreState(enabled);
    engineRef.current?.setAvoxaAutoRestore(enabled);
    try {
      window.localStorage.setItem(AVOXA_AUTO_RESTORE_KEY, enabled ? 'on' : 'off');
    } catch {
      // Private mode: the choice lasts until the page is closed
    }
  }, []);

  const updateAvoxaItemImage = useCallback(
    (frameId: string, image: ImageBuffer, avoxaAdjustments: AvoxaPictureAdjustments) =>
      replaceCapturedImage(frameId, image, () => ({ avoxaAdjustments })),
    [replaceCapturedImage],
  );

  const updateCapturedItemRotation = useCallback(
    (frameId: string, rotationDeg: ImageRotationDeg) => {
      const rot = normalizeRotationDeg(rotationDeg);
      setGallery((prev) =>
        prev.map((item) => {
          if (item.frameId !== frameId) return item;
          const thumbBuf = rot === 0 ? item.image : rotateImageBuffer(item.image, rot);
          const previewUrl = imageBufferToThumbnailUrl(thumbBuf) || item.previewUrl;
          return { ...item, rotationDeg: rot, previewUrl };
        }),
      );
    },
    [],
  );

  const openOrRegisterCapture = useCallback(
    (item: CapturedGalleryItem, options?: { respectAutoSwitch?: boolean }) => {
      if (options?.respectAutoSwitch) {
        registerDecodedCapture(item);
        return;
      }
      setGallery((prev) =>
        prev.some((existing) => existing.frameId === item.frameId)
          ? prev
          : [item, ...prev].slice(0, 24),
      );
      setActiveAdjustItemId(item.frameId);
      setHasUnreadAdjust(false);
      setWorkspaceMode('adjust');
    },
    [registerDecodedCapture, setWorkspaceMode],
  );

  const selectAdjustItem = useCallback((frameId: string) => {
    setActiveAdjustItemId(frameId);
    setHasUnreadAdjust(false);
  }, []);

  /** Takes pictures and RAW files. */
  const importExternalImage = useCallback(
    async (file: File): Promise<CapturedGalleryItem | null> => {
      const open = (item: CapturedGalleryItem, name: string): CapturedGalleryItem => {
        setGallery((prev) => [item, ...prev].slice(0, 24));
        setActiveAdjustItemId(item.frameId);
        setHasUnreadAdjust(false);
        setWorkspaceMode('adjust');
        showToast(formatMessage(t.adjust.toastImageImported, { name }));
        return item;
      };
      if (
        file.name.toLowerCase().endsWith(`.${RAW_FILE_EXTENSION}`) ||
        isRawFile(new Uint8Array(await file.slice(0, 16).arrayBuffer()))
      ) {
        try {
          const bytes = new Uint8Array(await file.arrayBuffer());
          const item = buildRawGalleryItem(await engineRef.current!.importRaw(bytes));
          return open(item, item.mode.name);
        } catch {
          showToast(t.adjust.toastRawImportFailed);
          return null;
        }
      }
      try {
        const decoded = await decodeImageFileToBuffer(file);
        const originalImage: ImageBuffer = {
          width: decoded.width,
          height: decoded.height,
          data: new Uint8ClampedArray(decoded.data),
        };
        const rawStem = file.name.replace(/\.[^/.]+$/, '').trim();
        const label = rawStem ? rawStem.slice(0, 36) : t.adjust.importedFallbackName;
        const item: CapturedGalleryItem = {
          frameId: `import-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          sourceKind: 'imported',
          protocol: 'sstv',
          mode: buildImportedDisplayMode(label, decoded.width, decoded.height),
          image: decoded,
          originalImage,
          previewUrl: imageBufferToThumbnailUrl(decoded),
          timestamp: file.lastModified > 0 ? file.lastModified : Date.now(),
          syncQuality: 1,
          slantPpm: 0,
          phaseMs: 0,
          horizontalShiftPx: 0,
          verticalShiftRows: 0,
          frequencyOffsetHz: 0,
          visDetected: false,
          visParityOk: null,
        };
        return open(item, label);
      } catch {
        showToast(t.adjust.toastImageImportFailed);
        return null;
      }
    },
    [
      setWorkspaceMode,
      showToast,
      t.adjust.importedFallbackName,
      t.adjust.toastImageImportFailed,
      t.adjust.toastImageImported,
      t.adjust.toastRawImportFailed,
    ],
  );

  const discardCapturedItem = useCallback((frameId: string) => {
    const pendingThumb = thumbTimersRef.current.get(frameId);
    if (pendingThumb !== undefined) {
      window.clearTimeout(pendingThumb);
      thumbTimersRef.current.delete(frameId);
    }
    if (frameId.startsWith('avoxa-')) {
      engineRef.current?.evictAvoxaFrame(frameId);
    } else if (frameId.startsWith('wefax-')) {
      engineRef.current?.evictWefaxFrame(frameId);
    } else if (!frameId.startsWith('import-') && !frameId.startsWith('manual-')) {
      engineRef.current?.evictFrame(frameId);
    }
    setGallery((prev) => {
      const idx = prev.findIndex((i) => i.frameId === frameId);
      const next = prev.filter((i) => i.frameId !== frameId);
      setActiveAdjustItemId((cur) => {
        if (cur !== frameId) return cur;
        if (next.length === 0) return null;
        const fallback = next[Math.min(Math.max(0, idx), next.length - 1)];
        return fallback ? fallback.frameId : null;
      });
      return next;
    });
  }, []);

  const sendToComposerReply = useCallback(
    (item: CapturedGalleryItem) => {
      setReplyImageUrl(imageBufferToDataUrl(item.image, { rotationDeg: item.rotationDeg }));
      setWorkspaceMode('encode');
      showToast(t.session.toastSentToComposer);
    },
    [setWorkspaceMode, showToast, t.session.toastSentToComposer],
  );

  const consumeReplyImageUrl = useCallback(() => {
    setReplyImageUrl(null);
  }, []);

  const toggleLiveRx = useCallback(async () => {
    const engine = engineRef.current;
    if (!engine) return;
    if (engine.getLifecycleState().micActive) {
      engine.stopMicCapture();
      return;
    }
    engine.ensureAudioContextSync();
    try {
      await engine.startMicCapture(selectedDeviceId || undefined);
      await refreshDevices();
    } catch (err) {
      showToast(err instanceof Error ? err.message : t.decoder.toastMicFailed);
    }
  }, [refreshDevices, selectedDeviceId, showToast, t.decoder.toastMicFailed]);

  const activeAdjustItem =
    (activeAdjustItemId ? gallery.find((i) => i.frameId === activeAdjustItemId) : null) ??
    gallery[0] ??
    null;

  return {
    engine: engineRef.current,
    protocol,
    setProtocol,
    workspaceMode,
    setWorkspaceMode,
    audioState,
    toggleLiveRx,
    txProgress,
    rxStatus,
    wefaxStatus,
    avoxaStatus,
    subscribeAvoxaPicture,
    publishAvoxaPicture,
    wefaxIoc,
    setWefaxIoc,
    wefaxColor,
    setWefaxMode,
    wefaxLpm,
    setWefaxLpm,
    wefaxAutoApt,
    setWefaxAutoApt,
    activeRxDimensions,
    autoVis,
    setAutoVis,
    inputGain,
    setInputGain,
    txVolume,
    setTxVolume,
    autoSave,
    avoxaRestoreProgress,
    avoxaAutoRestore,
    setAvoxaAutoRestore,
    setAutoSave,
    inputDevices,
    selectedDeviceId,
    setSelectedDeviceId,
    refreshDevices,
    gallery,
    activeAdjustItem,
    hasUnreadAdjust,
    selectAdjustItem,
    importExternalImage,
    openOrRegisterCapture,
    manualCaptureCurrent,
    updateCapturedItemImage,
    updateAvoxaItemImage,
    updateCapturedItemRotation,
    discardCapturedItem,
    sendToComposerReply,
    replyImageUrl,
    consumeReplyImageUrl,
    subscribeSpectrum,
    subscribeScanPatch,
    subscribeLiveCanvasReset,
    subscribeWefaxScanPatch,
    subscribeWefaxCanvasReset,
    toastMessage,
    showToast,
  };
}
