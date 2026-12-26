import type { ModeFamily, SstvModeSpec } from '../../dsp';
import { SSTV_MODES } from '../../dsp';

/**
 * Fixed high-resolution logical height for the Composer artboard.
 * Decouples visual layout coordinates from target SSTV pixel dimensions so switching
 * between PD290 (800x616), Robot 36 (320x240), and Robot 8 BW (160x120) never scales
 * or crops user layers.
 */
export const LOGICAL_ARTBOARD_HEIGHT = 720;

export function getLogicalArtboardSize(mode: SstvModeSpec): { width: number; height: number } {
  const height = LOGICAL_ARTBOARD_HEIGHT;
  const aspect = mode.aspectRatio > 0 ? mode.aspectRatio : mode.width / mode.height;
  return {
    width: Math.round(height * aspect),
    height,
  };
}

/**
 * Real pixels per logical pixel for the exported artboard: modes larger than it need more real pixels, not an
 * upscaled picture. Canvas sizes are cut to whole pixels, so the tiny surplus keeps rounding from losing a line.
 */
export function getExportPixelRatio(logicalHeight: number, outputHeight: number): number {
  return outputHeight > logicalHeight ? (outputHeight + 0.01) / logicalHeight : 1;
}

export interface BaseLayer {
  readonly id: string;
  readonly name: string;
  readonly x: number;
  readonly y: number;
  readonly rotation: number;
  readonly opacity: number; // 0..1
  readonly visible: boolean;
  readonly locked: boolean;
}

export interface ImageLayer extends BaseLayer {
  readonly type: 'image';
  readonly src: string;
  readonly naturalWidth: number;
  readonly naturalHeight: number;
  readonly width: number;
  readonly height: number;
  readonly flipX: boolean;
  readonly flipY: boolean;
  readonly grayscale?: boolean;
  readonly isTestPattern?: boolean;
}

export interface TextLayer extends BaseLayer {
  readonly type: 'text';
  readonly text: string;
  readonly fontSize: number;
  readonly fontFamily: 'sans' | 'serif' | 'mono';
  readonly bold: boolean;
  readonly italic: boolean;
  readonly align: 'left' | 'center' | 'right';
  readonly fill: string;
  readonly stroke: string;
  readonly strokeWidth: number;
  readonly shadowEnabled: boolean;
  readonly bgBoxEnabled: boolean;
  readonly bgBoxColor: string;
  readonly scaleX: number;
  readonly scaleY: number;
}

export type ComposerLayer = ImageLayer | TextLayer;

export const HAM_TEXT_TEMPLATES: ReadonlyArray<{ label: string; text: string }> = [
  { label: 'CQ SSTV', text: 'CQ SSTV' },
  { label: 'CALLSIGN', text: 'DE BV2XXX' },
  { label: 'RST 595', text: 'RST 595' },
  { label: '73', text: '73 GL' },
];

export const FAMILY_LABELS: Readonly<Record<ModeFamily, string>> = {
  martin: 'Martin (G-B-R)',
  scottie: 'Scottie (G-B-R)',
  'robot-color': 'Robot Color (YCrCb)',
  'robot-bw': 'Robot B&W (Grayscale)',
  pd: 'PD (High-Res Dual-Line YCrCb)',
  wraase: 'Wraase SC2 (R-G-B)',
};

export function groupModesByFamily(
  labels: Readonly<Record<ModeFamily, string>> = FAMILY_LABELS,
): ReadonlyArray<{
  family: ModeFamily;
  label: string;
  modes: SstvModeSpec[];
}> {
  const order: ModeFamily[] = ['robot-color', 'robot-bw', 'pd', 'martin', 'scottie', 'wraase'];
  return order.map((family) => ({
    family,
    label: labels[family],
    modes: SSTV_MODES.filter((m) => m.family === family),
  }));
}

export function formatDuration(ms: number): string {
  const totalSec = ms / 1000;
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec - mins * 60;
  if (mins > 0) {
    return `${mins}:${secs.toFixed(1).padStart(4, '0')}`;
  }
  return `${secs.toFixed(1)}s`;
}
