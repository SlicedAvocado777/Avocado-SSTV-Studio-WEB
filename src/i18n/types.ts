import type { ModeFamily, ResampleMethod } from '../dsp';

export type Locale = 'en' | 'zh-TW' | 'zh-CN' | 'ja' | 'de' | 'es' | 'ko' | 'fr';

export const DEFAULT_LOCALE: Locale = 'en';

export interface LocaleOption {
  readonly code: Locale;
  readonly nativeName: string;
}

export const LOCALE_OPTIONS: readonly LocaleOption[] = [
  { code: 'en', nativeName: 'English' },
  { code: 'zh-TW', nativeName: '繁體中文' },
  { code: 'zh-CN', nativeName: '简体中文' },
  { code: 'ja', nativeName: '日本語' },
  { code: 'de', nativeName: 'Deutsch' },
  { code: 'es', nativeName: 'Español' },
  { code: 'ko', nativeName: '한국어' },
  { code: 'fr', nativeName: 'Français' },
] as const;

export interface Messages {
  readonly header: {
    readonly modeEncode: string;
    readonly modeDecode: string;
    readonly modeSimultaneous: string;
    readonly modeNavAria: string;
    readonly insecureWarning: string;
    readonly audioInterrupted: string;
    readonly resumeAudio: string;
    readonly statusTx: string;
    readonly statusRx: string;
    readonly statusIdle: string;
    readonly languageSwitcherAria: string;
    readonly themeSwitcherAria: string;
    readonly themeSystem: string;
    readonly themeLight: string;
    readonly themeDark: string;
  };
  readonly modeFamilies: Readonly<Record<ModeFamily, string>>;
  readonly resample: Readonly<
    Record<ResampleMethod, { readonly label: string; readonly description: string }>
  >;
  readonly composer: {
    readonly sectionAria: string;
    readonly eyebrow: string;
    readonly title: string;
    readonly selectModeAria: string;
    readonly setTestPattern: string;
    readonly setTestPatternShort: string;
    readonly setTestPatternTitle: string;
    readonly setTestPatternFull: string;
    readonly undoAria: string;
    readonly redoAria: string;
    readonly tabLayers: string;
    readonly tabText: string;
    readonly tabSharpen: string;
    readonly mobileLayersTab: string;
    readonly mobileTextTab: string;
    readonly mobileOutputTab: string;
    readonly mobileSheetLayersTitle: string;
    readonly mobileSheetTextTitle: string;
    readonly mobileSheetOutputTitle: string;
    readonly closePanelAria: string;
    readonly addImage: string;
    readonly addText: string;
    readonly imageFitAndFlip: string;
    readonly lockAspectRatio: string;
    readonly fitCover: string;
    readonly fitContain: string;
    readonly fitStretch: string;
    readonly flipHorizontal: string;
    readonly flipVertical: string;
    readonly opacity: string;
    readonly rotationAngle: string;
    readonly resetAngle: string;
    readonly layerOrder: string;
    readonly layerCount: string;
    readonly emptyLayersHint: string;
    readonly layerTypeImage: string;
    readonly layerTypeText: string;
    readonly defaultImageLayerName: string;
    readonly defaultTextLayerName: string;
    readonly ntscLayerName: string;
    readonly replyImageLayerName: string;
    readonly copySuffix: string;
    readonly moveUpAria: string;
    readonly moveDownAria: string;
    readonly hideLayerAria: string;
    readonly showLayerAria: string;
    readonly unlockLayerAria: string;
    readonly lockLayerAria: string;
    readonly duplicateLayerAria: string;
    readonly deleteLayerAria: string;
    readonly canvasBackground: string;
    readonly grayscalePreview: string;
    readonly hamTemplatesTitle: string;
    readonly selectTextHint: string;
    readonly textContentLabel: string;
    readonly fontLabel: string;
    readonly fontSans: string;
    readonly fontSerif: string;
    readonly fontMono: string;
    readonly logicalFontSize: string;
    readonly bold: string;
    readonly italic: string;
    readonly alignLeft: string;
    readonly alignCenter: string;
    readonly alignRight: string;
    readonly textColor: string;
    readonly strokeColor: string;
    readonly strokeWidth: string;
    readonly textShadow: string;
    readonly bgTagBox: string;
    readonly includeVis: string;
    readonly includeVox: string;
    readonly resampleAria: string;
    readonly resamplePrefix: string;
    readonly estimatedDuration: string;
    readonly transmittingProgress: string;
    readonly stopPlayback: string;
    readonly encoding: string;
    readonly transmitNow: string;
    readonly exportWav: string;
    readonly softwareLoopback: string;
    readonly stageOutputMeta: string;
    readonly stageGrayscaleTag: string;
    readonly stageGestureHint: string;
    readonly toastNtscApplied: string;
    readonly toastClipboardPasted: string;
    readonly toastEncodeFailed: string;
    readonly toastWavExported: string;
    readonly toastWavExportFailed: string;
    readonly toastLoopbackRunning: string;
    readonly toastLoopbackFailed: string;
  };
  readonly sharpen: {
    readonly title: string;
    readonly subtitle: string;
    readonly originalZero: string;
    readonly resampleLabel: string;
    readonly comparingOriginal: string;
    readonly previewBadge: string;
    readonly strengthLabel: string;
    readonly presetOff: string;
    readonly presetLow: string;
    readonly presetMedium: string;
    readonly presetHigh: string;
    readonly holdingOriginalBtn: string;
    readonly holdToCompareBtn: string;
  };
  readonly decoder: {
    readonly sectionAria: string;
    readonly eyebrow: string;
    readonly title: string;
    readonly stopMic: string;
    readonly startMic: string;
    readonly cancelDecode: string;
    readonly stopSim: string;
    readonly manualCapture: string;
    readonly badgeTxMonitor: string;
    readonly badgeFreeRun: string;
    readonly badgeVisLocked: string;
    readonly offlineDecoding: string;
    readonly telemetryModeVis: string;
    readonly telemetryIdle: string;
    readonly telemetryRxState: string;
    readonly telemetryScanLines: string;
    readonly telemetrySlantOffset: string;
    readonly stateFreeRun: string;
    readonly stateVisFlywheel: string;
    readonly stateVisLocked: string;
    readonly stateManualLocked: string;
    readonly stateManualFlywheel: string;
    readonly stateManualSearching: string;
    readonly stateIdle: string;
    readonly controlsTitle: string;
    readonly autoVisLabel: string;
    readonly fallbackModeAria: string;
    readonly forceStart: string;
    readonly autoSave: string;
    readonly adjustLatestSlantPhase: string;
    readonly openFullView: string;
    readonly reset: string;
    readonly inlineRescueTitle: string;
    readonly autoSlant: string;
    readonly resetZero: string;
    readonly slantLabel: string;
    readonly phaseLabel: string;
    readonly verticalRollLabel: string;
    readonly verticalRollUnit: string;
    readonly slantLeftAria: string;
    readonly slantSliderAria: string;
    readonly slantRightAria: string;
    readonly phaseLeftAria: string;
    readonly phaseSliderAria: string;
    readonly phaseRightAria: string;
    readonly verticalRollDownAria: string;
    readonly verticalRollSliderAria: string;
    readonly verticalRollUpAria: string;
    readonly inputGainLabel: string;
    readonly audioInputAria: string;
    readonly defaultMicOption: string;
    readonly txMuteRxLabel: string;
    readonly loadAudioFile: string;
    readonly speedFast: string;
    readonly speed1x: string;
    readonly monitor1xAudio: string;
    readonly galleryTitle: string;
    readonly galleryEmpty: string;
    readonly discardFrameAria: string;
    readonly toastMicFailed: string;
    readonly toastDecodeCancelled: string;
    readonly toastNoSstvSignal: string;
    readonly toastSimStarted: string;
    readonly toastFileParseFailed: string;
    readonly toastNotInRedrawCache: string;
    readonly toastAutoSlantDone: string;
    readonly toastAutoSlantFailed: string;
  };
  readonly spectrum: {
    readonly peakLabel: string;
    readonly refSync: string;
    readonly refBlack: string;
    readonly refVis: string;
    readonly refWhite: string;
  };
  readonly modal: {
    readonly dialogAria: string;
    readonly eyebrow: string;
    readonly syncLockRate: string;
    readonly modeAutoVis: string;
    readonly modeManual: string;
    readonly closeAria: string;
    readonly decodedAlt: string;
    readonly rescueTitle: string;
    readonly autoSlantBtn: string;
    readonly resetZero: string;
    readonly slantLabel: string;
    readonly phaseLabel: string;
    readonly verticalRollLabel: string;
    readonly forceAspect43: string;
    readonly shareOrSave: string;
    readonly downloadPng: string;
    readonly downloadJpg: string;
    readonly copy: string;
    readonly sendToComposer: string;
    readonly discard: string;
    readonly toastShareOpened: string;
    readonly toastShareFailed: string;
    readonly toastCopied: string;
    readonly toastCopyFailed: string;
    readonly toastPngDownloaded: string;
    readonly toastJpgDownloaded: string;
    readonly toastDiscarded: string;
  };
  readonly session: {
    readonly toastNoFrameToCapture: string;
    readonly toastSentToComposer: string;
  };
}
