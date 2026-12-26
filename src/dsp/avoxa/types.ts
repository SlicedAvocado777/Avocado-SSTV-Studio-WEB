import type { ImageBuffer, ResampleMethod } from '../types';
import type { BaseLayerState } from './baseLayer';

export type AvoxaModeId =
  | 'avoxa_uq9'
  | 'avoxa_uq13'
  | 'avoxa_uq47'
  | 'avoxa_uq64'
  | 'avoxa_uq96'
  | 'avoxa_uq144'
  | 'avoxa_uq47s'
  | 'avoxa_uq96s'
  | 'avoxa_uq144s'
  | 'avoxa_bw7'
  | 'avoxa_bw28'
  | 'avoxa_bw60'
  | 'avoxa_bw90';

/**
 * 2-bit aspect ratio code transmitted in Preamble and periodic 1.6s Beacon headers:
 * - `0` (`4:3`): Classic landscape
 * - `1` (`3:4`): Native smartphone portrait
 * - `2` (`16:9`): Modern widescreen
 * - `3` (`1:1`): Square QSL / avatar / chart
 */
export type AvoxaAspectCode = 0 | 1 | 2 | 3;

export type AvoxaAspectLabel = '4:3' | '3:4' | '16:9' | '1:1';

export type AvoxaResolutionTier = '320p' | '640p' | '960p' | '1280p';

export interface AvoxaModeSpec {
  readonly id: AvoxaModeId;
  /** Compact 4-bit wire index (12..14) carried in Preamble and Beacon micro-headers. */
  readonly wireIndex: number;
  /**
   * Tells apart the modes that share a wire index; sent as `scaleCode`. A mode with more than 64 beacons also
   * takes the next variant.
   */
  readonly wireVariant: number;
  readonly name: string;
  readonly shortName: string;
  readonly tier: AvoxaResolutionTier;
  /** `false`: only lightness is sent and the received picture is grey. */
  readonly color: boolean;
  /** The picture is sent up to these spatial frequencies (lightness, colour; fraction of the plane's resolution). */
  readonly analogCutoff: readonly [number, number];
  /** Coarse structure gets more airtime than detail, for cleaner skies and backgrounds. */
  readonly coarsePriority: boolean;
  /** Total payload UW-SC-FDE blocks (each 256 symbols = 160.0 ms at 1600 Bd). */
  readonly totalFrames: number;
  /** Frames with soft-analog picture data. */
  readonly pictureFrames: number;
  /** Periodic Late-Join Beacon + picture statistics frames (1 every 10 frames). */
  readonly beaconFrames: number;
  /** Exact total audio transmission duration in milliseconds (640 ms preamble + totalFrames * 160 ms). */
  readonly durationMs: number;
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
 * - `receiving`: a complete picture that keeps getting sharper
 * - `complete`: the last transmission is finished (until the next one is locked)
 */
export type AvoxaDecodeStage = 'idle' | 'preamble' | 'receiving' | 'complete';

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
  /** Frames received well enough to use, out of those sent so far. */
  readonly usableFrames: number;
  /** Frames sent so far that were missed (also before a Late-Join) or drowned in noise. */
  readonly lostFrames: number;
  /** Share `0..1` of the picture frames received so far. */
  readonly pictureProgress: number;
  readonly estimatedSnrDb: number;
  readonly frequencyOffsetHz: number;
  readonly clockDriftPpm: number;
  readonly lateJoin: boolean;
}

export interface AvoxaRedrawAdjustments {
  /** Extra noise reduction when the picture is redrawn from the received data (`0` = none, `1` = strongest). */
  readonly denoiseStrength?: number;
}

export interface AvoxaDecodedFrame {
  readonly mode: AvoxaModeSpec;
  readonly aspectCode: AvoxaAspectCode;
  readonly image: ImageBuffer;
  readonly width: number;
  readonly height: number;
  /** All demodulated frames, however noisy. */
  readonly receivedFrames: number;
  /** Frames received well enough to use. */
  readonly usableFrames: number;
  /** Frames up to the last one received that were missed or drowned in noise. */
  readonly lostFrames: number;
  readonly receivedPictureFrames: number;
  /** `false` until a beacon delivered the picture statistics: the picture is still meaningless. */
  readonly baseReady: boolean;
  readonly totalFrames: number;
  readonly estimatedSnrDb: number;
  readonly frequencyOffsetHz: number;
  readonly clockDriftPpm: number;
  readonly lateJoin: boolean;
  /** Received data, from which the picture can be redrawn with other settings. */
  readonly retainedState: BaseLayerState;
}
