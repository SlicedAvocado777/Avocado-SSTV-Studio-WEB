import type { RowShift } from './rowShift';

export type ModeFamily =
  | 'robot-bw'
  | 'robot-color'
  | 'martin'
  | 'scottie'
  | 'pd'
  | 'wraase';

export type ColorEncoding =
  | 'bw'
  | 'gbr'
  | 'rgb'
  | 'yuv-420' // Robot 12 / 36 (alternating Cr on even, Cb on odd)
  | 'yuv-422' // Robot 24 / 72 (Y, Cr, Cb every line)
  | 'pd-yuv'; // PD modes (Y0, CrAvg, CbAvg, Y1 per 2 image lines)

export interface SstvModeSpec {
  readonly id: string;
  readonly name: string;
  readonly shortName: string;
  readonly family: ModeFamily;
  readonly visCode: number;
  readonly width: number;
  readonly height: number;
  /** Number of image rows encoded per scan frame (2 for PD modes, 1 otherwise). */
  readonly linesPerFrame: 1 | 2;
  /** Display aspect ratio height multiplier (2 for 128-line modes like M3/M4/S3/S4/SC2-30). */
  readonly aspectRatio: number;
  readonly colorEncoding: ColorEncoding;
  /** Horizontal sync pulse duration in milliseconds (1200 Hz). */
  readonly syncMs: number;
  /** Porch after horizontal sync in milliseconds (1500 Hz). */
  readonly porchMs: number;
  /** Channel separator pulse duration in milliseconds. */
  readonly separatorMs: number;
  /** Secondary porch after separator (Robot Color uses 1.5 ms at 1900 Hz). */
  readonly separatorPorchMs: number;
  /** Primary channel scan duration in milliseconds (Y for YUV/BW, or R/G/B). */
  readonly channelMs: number;
  /** Chroma channel scan duration in milliseconds (for Robot Color; equals channelMs otherwise). */
  readonly chromaMs: number;
  /** Total duration of one scan frame (from one sync pulse to the next) in milliseconds. */
  readonly frameMs: number;
  /** True for Scottie modes where sync sits between Blue and Red and line 0 has a 9 ms starting sync. */
  readonly isScottie?: boolean;
}

export interface ImageBuffer {
  readonly width: number;
  readonly height: number;
  /** RGBA 8-bit pixels (length = width * height * 4). */
  readonly data: Uint8ClampedArray;
}

export type ResampleMethod = 'lohalo' | 'lanczos3' | 'mitchell' | 'area';

export interface EncodeOptions {
  readonly sampleRate: number;
  readonly includeVis?: boolean;
  readonly includeVox?: boolean;
  readonly amplitude?: number;
  readonly resampleMethod?: ResampleMethod;
}

export interface EncodeResult {
  readonly samples: Float32Array;
  readonly sampleRate: number;
  readonly durationMs: number;
  readonly mode: SstvModeSpec;
}

export type SyncLockState = 'searching' | 'locked' | 'flywheel';

export interface DecoderStatus {
  readonly state: 'idle' | 'freerun' | 'receiving' | 'complete';
  readonly syncState: SyncLockState;
  readonly mode: SstvModeSpec | null;
  readonly visDetected: boolean;
  readonly visParityOk: boolean | null;
  readonly currentLine: number;
  readonly totalLines: number;
  readonly slantPpm: number;
  readonly frequencyOffsetHz: number;
  readonly syncQuality: number;
}

export interface RedrawAdjustments {
  /** Slant adjustment in parts-per-million relative to nominal sample rate (e.g. +1000 = +0.1%). */
  readonly slantPpm: number;
  /** Horizontal phase shift in milliseconds. */
  readonly phaseMs: number;
  /** Optional circular vertical row shift (positive rolls image upward, wrapping cleanly with zero black bars). */
  readonly verticalShiftRows?: number;
  /** Optional frequency offset override in Hz (defaults to detected offset). */
  readonly frequencyOffsetHz?: number;
  /** Ranges of rows shifted sideways by hand. */
  readonly rowShifts?: readonly RowShift[];
  /** Draw all lines evenly spaced from the first one instead of where sync was found in each of them. */
  readonly straighten?: boolean;
}

/** What the user keeps when slant and phase are measured automatically. */
export type SstvKeptAdjustments = Omit<RedrawAdjustments, 'slantPpm' | 'phaseMs'>;

export interface DecodedFrame {
  readonly mode: SstvModeSpec;
  readonly image: ImageBuffer;
  readonly visDetected: boolean;
  readonly visParityOk: boolean | null;
  readonly slantPpm: number;
  readonly phaseMs: number;
  readonly frequencyOffsetHz: number;
  readonly syncQuality: number;
  readonly decodedLines: number;
  /** Raw demodulated frequency stream (Hz) at internalSampleRate for lossless post-decode Slant/Phase redraw. */
  readonly rawFrequencies: Float32Array;
  readonly internalSampleRate: number;
  /** Sample index in rawFrequencies corresponding to line 0 sync end anchor. */
  readonly anchorSample: number;
  /** Recorded locked sync positions [frameIndex, samplePos] for auto-slant estimation. */
  readonly lockedSyncs: ReadonlyArray<readonly [number, number]>;
  /** Exact sync-end sample index used for each decoded scan frame (0..totalFrames-1). */
  readonly lineSyncEnds?: readonly number[];
  /**
   * Chronological frame order index (0..N-1) for each visual scan frame (0..totalFrames-1).
   * Equals `f` for linear captures; tracks wrap-around order for Free-run manual captures
   * so Slant corrections straighten both halves cleanly across the wrap seam.
   */
  readonly lineChronOrder?: readonly number[];
}
