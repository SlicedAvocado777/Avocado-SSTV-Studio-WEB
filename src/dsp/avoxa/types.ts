import type { ImageBuffer, ResampleMethod } from '../types';
import type { BaseLayerState } from './baseLayer';

export type AvoxaModeId =
  | 'avoxa_xs6'
  | 'avoxa_xs12_dx'
  | 'avoxa_s16'
  | 'avoxa_m24'
  | 'avoxa_m36_dx'
  | 'avoxa_l48'
  | 'avoxa_l64_dx'
  | 'avoxa_uhd72'
  | 'avoxa_xs5_bw'
  | 'avoxa_m16_bw'
  | 'avoxa_l32_bw'
  | 'avoxa_uhd48_bw'
  | 'avoxa_uq9'
  | 'avoxa_uq13'
  | 'avoxa_uq47'
  | 'avoxa_uq64'
  | 'avoxa_uq96'
  | 'avoxa_uq144'
  | 'avoxa_uq47s'
  | 'avoxa_uq96s'
  | 'avoxa_uq144s';

/**
 * 2-bit aspect ratio code transmitted in Preamble and periodic 1.6s Beacon headers:
 * - `0` (`4:3`): Classic landscape
 * - `1` (`3:4`): Native smartphone portrait
 * - `2` (`16:9`): Modern widescreen
 * - `3` (`1:1`): Square QSL / avatar / chart
 */
export type AvoxaAspectCode = 0 | 1 | 2 | 3;

export type AvoxaAspectLabel = '4:3' | '3:4' | '16:9' | '1:1';

export type AvoxaResolutionTier = '320p' | '512p' | '640p' | '960p' | '1280p';

export type AvoxaChannelProfile = 'std' | 'dx';

export interface AvoxaModeSpec {
  readonly id: AvoxaModeId;
  /** Compact 4-bit wire index (0..14) carried in Preamble and Beacon micro-headers. */
  readonly wireIndex: number;
  /**
   * Tells apart the modes that share wire index 14; sent in the header's otherwise unused L2 scale. A mode with
   * more than 64 beacons also takes the next variant.
   */
  readonly wireVariant?: number;
  readonly name: string;
  readonly shortName: string;
  readonly tier: AvoxaResolutionTier;
  readonly profile: AvoxaChannelProfile;
  readonly color: boolean;
  /** Wavelet decomposition depth (3 for 320p..960p, 4 for 1280p Ultra-HD). */
  readonly waveletLevels: 3 | 4;
  /**
   * Only set for the all-analog modes: instead of a thumbnail plus wavelet detail, L0 carries the full-size
   * picture up to these spatial frequencies (lightness, colour; fraction of the plane's resolution).
   */
  readonly analogCutoff?: readonly [number, number];
  /** All-analog modes only: coarse structure gets more airtime than detail, for cleaner skies and backgrounds. */
  readonly coarsePriority?: boolean;
  /** Total payload UW-SC-FDE blocks (each 256 symbols = 160.0 ms at 1600 Bd). */
  readonly totalFrames: number;
  /** Number of L0 (soft-analog LL base) frames. */
  readonly l0Frames: number;
  /** Number of L1 (spatially-tiled FEC wavelet edge) frames. */
  readonly l1Frames: number;
  /** Number of L2 (Wiener soft-analog fine residual) frames. */
  readonly l2Frames: number;
  /** Number of periodic Late-Join Beacon + L0 side-info frames (1 every 10 frames). */
  readonly beaconFrames: number;
  /** Exact total audio transmission duration in milliseconds (640 ms preamble + totalFrames * 160 ms). */
  readonly durationMs: number;
}

export type AvoxaFrameRole = 'l0' | 'beacon' | 'l1' | 'l2';

export interface AvoxaFrameScheduleEntry {
  readonly frameIndex: number;
  readonly role: AvoxaFrameRole;
  /** Role-local sequential index (e.g. 0..l1Frames-1 for 'l1'). */
  readonly roleSlot: number;
  /** Dispersed packet index for 'l1' frames (0..l1Frames-1), sequential index for all other roles. */
  readonly targetIndex: number;
}

export interface AvoxaEncodeOptions {
  readonly sampleRate: number;
  readonly mode?: AvoxaModeId;
  /** Explicit aspect ratio code; if omitted, auto-matched from input image dimensions. */
  readonly aspectCode?: AvoxaAspectCode;
  readonly amplitude?: number;
  readonly resampleMethod?: ResampleMethod;
  readonly sharpenStrength?: number;
  /** Leading tones that open a VOX-keyed transmitter before the preamble. */
  readonly includeVox?: boolean;
}

export interface AvoxaEncodeResult {
  readonly samples: Float32Array;
  readonly sampleRate: number;
  readonly durationMs: number;
  readonly mode: AvoxaModeSpec;
  readonly aspectCode: AvoxaAspectCode;
  readonly width: number;
  readonly height: number;
}

/**
 * - `idle`: listening
 * - `preamble`: signal locked, mode and size known, no picture yet
 * - `l0-base` / `l1-edges` / `l2-texture`: blurred base, then contours, then fine texture arriving
 * - `complete`: the last transmission is finished (until the next one is locked)
 */
export type AvoxaDecodeStage = 'idle' | 'preamble' | 'l0-base' | 'l1-edges' | 'l2-texture' | 'complete';

export interface AvoxaDecoderStatus {
  readonly stage: AvoxaDecodeStage;
  readonly mode: AvoxaModeSpec | null;
  readonly aspectCode: AvoxaAspectCode;
  readonly width: number;
  readonly height: number;
  /** Frames on air so far (counted from the start of the transmission, also after a Late-Join). */
  readonly currentFrame: number;
  readonly totalFrames: number;
  readonly remainingMs: number;
  readonly validL1Tiles: number;
  readonly totalL1Tiles: number;
  /** Share `0..1` of each layer's frames received so far. */
  readonly l0Progress: number;
  readonly l2Progress: number;
  readonly estimatedSnrDb: number;
  readonly frequencyOffsetHz: number;
  readonly clockDriftPpm: number;
  readonly lateJoin: boolean;
}

export interface AvoxaRedrawAdjustments {
  /**
   * Multiplier on soft-analog L2 residual Wiener gain (`0.0` = maximum noise suppression,
   * `1.0` = theoretical MMSE optimal default, `1.5` = extra fine texture boost).
   */
  readonly residualGain?: number;
  /**
   * Soft wavelet shrinkage / spatial smoothing strength (`0.0` = off/default, `1.0` = heavy DX denoise)
   * applied non-destructively to noisy L0 base coefficients when SNR is very low.
   */
  readonly denoiseStrength?: number;
}

/** Which image blocks already have their digital detail (row by row, `1` = yes). */
export interface AvoxaCoverage {
  readonly columns: number;
  readonly rows: number;
  readonly blocks: Uint8Array;
}

export interface AvoxaWaveletRetainedState {
  readonly width: number;
  readonly height: number;
  readonly color: boolean;
  readonly levels: 3 | 4;
  /** Combined soft-analog observations of the L0 `LL` thumbnails and their band statistics. */
  readonly base: BaseLayerState;
  /** Decoded digital L1 AC wavelet coefficients across the full wavelet buffers (empty in all-analog modes). */
  readonly l1WaveletL: Float32Array;
  readonly l1WaveletA: Float32Array | null;
  readonly l1WaveletB: Float32Array | null;
  /** Per-macro-tree boolean mask (1 = valid CRC-checked L1 tile received, 0 = fallback to L0). */
  readonly validMacroTrees: Uint8Array;
  /** LLSE-weighted L2 residual estimates aligned to the L2 target coefficient map. */
  readonly l2Residual: Float32Array;
  readonly l2ReceivedMask: Uint8Array;
  readonly estimatedSnrDb: number;
}

export interface AvoxaDecodedFrame {
  readonly mode: AvoxaModeSpec;
  readonly aspectCode: AvoxaAspectCode;
  readonly image: ImageBuffer;
  readonly width: number;
  readonly height: number;
  readonly receivedFrames: number;
  readonly receivedL0Frames: number;
  readonly receivedL2Frames: number;
  /** `false` until a beacon delivered the base-layer statistics: the picture is still meaningless. */
  readonly baseReady: boolean;
  readonly totalFrames: number;
  readonly validL1Tiles: number;
  readonly totalL1Tiles: number;
  readonly estimatedSnrDb: number;
  readonly frequencyOffsetHz: number;
  readonly clockDriftPpm: number;
  readonly lateJoin: boolean;
  readonly syncQuality: number;
  /** Compact retained wavelet subband state enabling instant lossless post-decode Denoise/Detail redraw. */
  readonly retainedState: AvoxaWaveletRetainedState;
}
