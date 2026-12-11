import type { SstvModeSpec } from './types';

// Standard SSTV frequency constants (Hz)
export const FREQ_VIS_BIT_1 = 1100;
export const FREQ_SYNC = 1200;
export const FREQ_VIS_BIT_0 = 1300;
export const FREQ_BLACK = 1500;
export const FREQ_LEADER = 1900;
export const FREQ_WHITE = 2300;
export const FREQ_RANGE = FREQ_WHITE - FREQ_BLACK; // 800 Hz

// Calibration header & VIS timing (ms)
export const HEADER_LEADER_MS = 300;
export const HEADER_BREAK_MS = 10;
export const VIS_BIT_MS = 30;
export const VIS_TOTAL_BITS = 10; // Start + 7 data + Even Parity + Stop
export const HEADER_AND_VIS_MS =
  HEADER_LEADER_MS + HEADER_BREAK_MS + HEADER_LEADER_MS + VIS_BIT_MS * VIS_TOTAL_BITS; // 910 ms

export const VOX_TONES_HZ = [1900, 1500, 1900, 1500, 2300, 1500, 2300, 1500] as const;
export const VOX_TONE_MS = 100;

function makeRobotBw(
  id: string,
  name: string,
  shortName: string,
  visCode: number,
  width: number,
  height: number,
  scanMs: number,
): SstvModeSpec {
  const syncMs = 7.0;
  return {
    id,
    name,
    shortName,
    family: 'robot-bw',
    visCode,
    width,
    height,
    linesPerFrame: 1,
    aspectRatio: 4 / 3,
    colorEncoding: 'bw',
    syncMs,
    porchMs: 0,
    separatorMs: 0,
    separatorPorchMs: 0,
    channelMs: scanMs,
    chromaMs: 0,
    frameMs: syncMs + scanMs,
  };
}

function makeMartin(
  id: string,
  name: string,
  shortName: string,
  visCode: number,
  height: number,
  channelMs: number,
): SstvModeSpec {
  const syncMs = 4.862;
  const separatorMs = 0.572;
  // Sync + Porch(sep) + G + sep + B + sep + R + sep
  const frameMs = syncMs + separatorMs + 3 * (channelMs + separatorMs);
  return {
    id,
    name,
    shortName,
    family: 'martin',
    visCode,
    width: 320,
    height,
    linesPerFrame: 1,
    aspectRatio: 320 / 256,
    colorEncoding: 'gbr',
    syncMs,
    porchMs: separatorMs,
    separatorMs,
    separatorPorchMs: 0,
    channelMs,
    chromaMs: channelMs,
    frameMs,
  };
}

function makeScottie(
  id: string,
  name: string,
  shortName: string,
  visCode: number,
  height: number,
  channelMs: number,
): SstvModeSpec {
  const syncMs = 9.0;
  const separatorMs = 1.5;
  // Per line: sep + G + sep + B + sync + sep + R
  const frameMs = syncMs + 3 * (separatorMs + channelMs);
  return {
    id,
    name,
    shortName,
    family: 'scottie',
    visCode,
    width: 320,
    height,
    linesPerFrame: 1,
    aspectRatio: 320 / 256,
    colorEncoding: 'gbr',
    syncMs,
    porchMs: separatorMs,
    separatorMs,
    separatorPorchMs: 0,
    channelMs,
    chromaMs: channelMs,
    frameMs,
    isScottie: true,
  };
}

function makePd(
  id: string,
  name: string,
  shortName: string,
  visCode: number,
  width: number,
  height: number,
  pixelMs: number,
): SstvModeSpec {
  const syncMs = 20.0;
  const porchMs = 2.08;
  const channelMs = pixelMs * width;
  const frameMs = syncMs + porchMs + 4 * channelMs;
  return {
    id,
    name,
    shortName,
    family: 'pd',
    visCode,
    width,
    height,
    linesPerFrame: 2,
    aspectRatio: width / height,
    colorEncoding: 'pd-yuv',
    syncMs,
    porchMs,
    separatorMs: 0,
    separatorPorchMs: 0,
    channelMs,
    chromaMs: channelMs,
    frameMs,
  };
}

function makeWraase(
  id: string,
  name: string,
  shortName: string,
  visCode: number,
  height: number,
  channelMs: number,
): SstvModeSpec {
  const syncMs = 5.5225;
  const porchMs = 0.5;
  const frameMs = syncMs + porchMs + 3 * channelMs;
  return {
    id,
    name,
    shortName,
    family: 'wraase',
    visCode,
    width: 320,
    height,
    linesPerFrame: 1,
    aspectRatio: 320 / 256,
    colorEncoding: 'rgb',
    syncMs,
    porchMs,
    separatorMs: 0,
    separatorPorchMs: 0,
    channelMs,
    chromaMs: channelMs,
    frameMs,
  };
}

/**
 * Data-driven SSTV Mode Registry verified against N7CXI (2000),
 * xdsopl/robot36, windytan/slowrx, and dnet/pySSTV.
 */
export const SSTV_MODES: readonly SstvModeSpec[] = [
  // Robot B&W
  makeRobotBw('robot8bw', 'Robot 8 B/W', 'BW8', 0x02, 160, 120, 59.9),
  makeRobotBw('robot12bw', 'Robot 12 B/W', 'BW12', 0x06, 160, 120, 93.0),
  makeRobotBw('robot24bw', 'Robot 24 B/W', 'BW24', 0x0a, 320, 240, 93.0),
  makeRobotBw('robot36bw', 'Robot 36 B/W', 'BW36', 0x0e, 320, 240, 143.0),

  // Robot Color
  {
    id: 'robot12',
    name: 'Robot 12 Color',
    shortName: 'R12',
    family: 'robot-color',
    visCode: 0x00,
    width: 160,
    height: 120,
    linesPerFrame: 1,
    aspectRatio: 4 / 3,
    colorEncoding: 'yuv-420',
    syncMs: 9.0,
    porchMs: 3.0,
    separatorMs: 4.5,
    separatorPorchMs: 1.5,
    channelMs: 54.6667,
    chromaMs: 27.3333,
    frameMs: 100.0,
  },
  {
    id: 'robot24',
    name: 'Robot 24 Color',
    shortName: 'R24',
    family: 'robot-color',
    visCode: 0x04,
    width: 160,
    height: 120,
    linesPerFrame: 1,
    aspectRatio: 4 / 3,
    colorEncoding: 'yuv-422',
    syncMs: 9.0,
    porchMs: 3.0,
    separatorMs: 4.5,
    separatorPorchMs: 1.5,
    channelMs: 88.0,
    chromaMs: 44.0,
    frameMs: 200.0,
  },
  {
    id: 'robot36',
    name: 'Robot 36 Color',
    shortName: 'R36',
    family: 'robot-color',
    visCode: 0x08,
    width: 320,
    height: 240,
    linesPerFrame: 1,
    aspectRatio: 4 / 3,
    colorEncoding: 'yuv-420',
    syncMs: 9.0,
    porchMs: 3.0,
    separatorMs: 4.5,
    separatorPorchMs: 1.5,
    channelMs: 88.0,
    chromaMs: 44.0,
    frameMs: 150.0,
  },
  {
    id: 'robot72',
    name: 'Robot 72 Color',
    shortName: 'R72',
    family: 'robot-color',
    visCode: 0x0c,
    width: 320,
    height: 240,
    linesPerFrame: 1,
    aspectRatio: 4 / 3,
    colorEncoding: 'yuv-422',
    syncMs: 9.0,
    porchMs: 3.0,
    separatorMs: 4.5,
    separatorPorchMs: 1.5,
    channelMs: 138.0,
    chromaMs: 69.0,
    frameMs: 300.0,
  },

  // Martin (G-B-R)
  makeMartin('martin1', 'Martin M1', 'M1', 0x2c, 256, 146.432),
  makeMartin('martin2', 'Martin M2', 'M2', 0x28, 256, 73.216),
  makeMartin('martin3', 'Martin M3', 'M3', 0x24, 128, 146.432),
  makeMartin('martin4', 'Martin M4', 'M4', 0x20, 128, 73.216),

  // Scottie (G-B-R, Sync between B and R)
  makeScottie('scottie1', 'Scottie S1', 'S1', 0x3c, 256, 138.24),
  makeScottie('scottie2', 'Scottie S2', 'S2', 0x38, 256, 88.064),
  makeScottie('scottie3', 'Scottie S3', 'S3', 0x34, 128, 138.24),
  makeScottie('scottie4', 'Scottie S4', 'S4', 0x30, 128, 88.064),
  makeScottie('scottieDx', 'Scottie DX', 'SDX', 0x4c, 256, 345.6),

  // PD (Dual-line YCrCb)
  makePd('pd50', 'PD50', 'PD50', 0x5d, 320, 256, 0.286),
  makePd('pd90', 'PD90', 'PD90', 0x63, 320, 256, 0.532),
  makePd('pd120', 'PD120', 'PD120', 0x5f, 640, 496, 0.19),
  makePd('pd160', 'PD160', 'PD160', 0x62, 512, 400, 0.382),
  makePd('pd180', 'PD180', 'PD180', 0x60, 640, 496, 0.286),
  makePd('pd240', 'PD240', 'PD240', 0x61, 640, 496, 0.382),
  makePd('pd290', 'PD290', 'PD290', 0x5e, 800, 616, 0.286),

  // Wraase SC2 (R-G-B)
  makeWraase('wraaseSc2_30', 'Wraase SC2-30', 'SC2-30', 0x33, 128, 78.25),
  makeWraase('wraaseSc2_60', 'Wraase SC2-60', 'SC2-60', 0x3b, 256, 78.25),
  makeWraase('wraaseSc2_120', 'Wraase SC2-120', 'SC2-120', 0x3f, 256, 156.5),
  makeWraase('wraaseSc2_180', 'Wraase SC2-180', 'SC2-180', 0x37, 256, 235.0),
] as const;

const MODE_BY_ID = new Map<string, SstvModeSpec>(SSTV_MODES.map((m) => [m.id, m]));
const MODE_BY_VIS = new Map<number, SstvModeSpec>(SSTV_MODES.map((m) => [m.visCode, m]));

export function getModeById(id: string): SstvModeSpec | undefined {
  return MODE_BY_ID.get(id);
}

export function getModeByVisCode(visCode: number): SstvModeSpec | undefined {
  return MODE_BY_VIS.get(visCode & 0x7f);
}

export function getFrameCount(mode: SstvModeSpec): number {
  return Math.floor(mode.height / mode.linesPerFrame);
}

export function estimateTransmissionMs(
  mode: SstvModeSpec,
  options?: { includeVis?: boolean; includeVox?: boolean },
): number {
  const includeVis = options?.includeVis ?? true;
  const includeVox = options?.includeVox ?? false;
  let total = 0;
  if (includeVox) total += VOX_TONES_HZ.length * VOX_TONE_MS;
  if (includeVis) total += HEADER_AND_VIS_MS;
  if (mode.isScottie) total += mode.syncMs; // 9 ms starting sync before line 0
  total += getFrameCount(mode) * mode.frameMs;
  return total;
}

export function computeVisEvenParity(visCode: number): 0 | 1 {
  let v = visCode & 0x7f;
  let ones = 0;
  while (v > 0) {
    ones += v & 1;
    v >>= 1;
  }
  return (ones & 1) as 0 | 1;
}

export function levelToFreq(value0to255: number): number {
  const clamped = value0to255 < 0 ? 0 : value0to255 > 255 ? 255 : value0to255;
  return FREQ_BLACK + (clamped / 255) * FREQ_RANGE;
}

export function freqToLevel(freqHz: number): number {
  const val = ((freqHz - FREQ_BLACK) / FREQ_RANGE) * 255;
  if (val <= 0) return 0;
  if (val >= 255) return 255;
  return Math.round(val);
}

/**
 * Default horizontal phase offset (ms) to push the right-edge sync/porch green border
 * cleanly outside the decoded frame (~1.8% of frame duration), while allowing users
 * to dial phase back to 0.0 ms to inspect the raw boundary.
 */
export function getDefaultPhaseOffsetMs(mode: SstvModeSpec): number {
  return Number((mode.frameMs * 0.018).toFixed(1));
}
