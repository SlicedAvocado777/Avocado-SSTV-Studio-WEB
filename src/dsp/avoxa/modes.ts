import type {
  AvoxaAspectCode,
  AvoxaAspectLabel,
  AvoxaChannelProfile,
  AvoxaFrameScheduleEntry,
  AvoxaModeId,
  AvoxaModeSpec,
  AvoxaResolutionTier,
} from './types';

/** Symbol rate in Baud (`48000 / 1600 = 30` exact audio samples/symbol, `4800 / 1600 = 3` baseband samples/symbol). */
export const AVOXA_SYMBOL_RATE = 1600;
/** Passband center carrier frequency in Hz (`500 - 2500 Hz` occupied bandwidth with RRC alpha = 0.25). */
export const AVOXA_CENTER_HZ = 1500;
/** Internal complex baseband processing rate in Hz (`3x` oversampled). */
export const AVOXA_BASEBAND_RATE = 4800;
/** Root-Raised-Cosine roll-off factor (`1600 * 1.25 = 2000 Hz` total passband). */
export const AVOXA_RRC_ALPHA = 0.25;

/** Total symbols per UW-SC-FDE circular FFT block (`256 / 1600 = 160.0 ms`). */
export const AVOXA_BLOCK_SYMBOLS = 256;
/** Known Zadoff-Chu Unique Word length per block (`36 / 1600 = 22.5 ms` multipath guard). */
export const AVOXA_UW_SYMBOLS = 36;
/** Net payload complex symbols per block (`256 - 36 = 220` complex = `440` real dimensions). */
export const AVOXA_DATA_SYMBOLS = 220;
/** Net real analog dimensions per soft frame (`220 * 2 = 440`). */
export const AVOXA_SOFT_DIMS_PER_FRAME = 440;

/** Preamble + Super-Header duration in milliseconds (`1024 symbols @ 1600 Bd = 640.0 ms`). */
export const AVOXA_PREAMBLE_MS = 640;
/** Duration of each payload frame in milliseconds (`256 symbols @ 1600 Bd = 160.0 ms`). */
export const AVOXA_FRAME_MS = 160;
/** Periodic Late-Join Beacon interval in payload frames (`every 10 frames = 1.60 s`). */
export const AVOXA_BEACON_PERIOD = 10;

/** Net L1 wavelet tile payload bytes per frame (excluding 16-bit CRC). */
export const AVOXA_L1_BYTES_STD = 38; // pi/4-QPSK Rate-3/4 IEEE puncture (304 data bits + 4 tag + 16-bit CRC + 6 tail = 330 -> 440 coded)
export const AVOXA_L1_BYTES_DX = 24;  // pi/4-QPSK Rate-1/2 (192 data bits + 6 tag + 16-bit CRC + 6 tail = 220 -> 440 coded)

export const AVOXA_ASPECT_LABELS: Record<AvoxaAspectCode, AvoxaAspectLabel> = {
  0: '4:3',
  1: '3:4',
  2: '16:9',
  3: '1:1',
};

/**
 * Dyadic-aligned (`16px` for 3-level wavelet tiers, `32px` for 4-level `1280p` tier)
 * equal-area resolution matrix. Every aspect ratio within a tier has `<= 4:3` pixel area
 * (within 0% - 3.7%) so all 4 aspect ratios share identical frame counts and transmission seconds.
 */
const TIER_DIMENSIONS: Record<
  AvoxaResolutionTier,
  Record<AvoxaAspectCode, readonly [number, number]>
> = {
  '320p': {
    0: [320, 240], // 76,800 px (mn = 300)
    1: [240, 320], // 76,800 px (mn = 300)
    2: [368, 208], // 76,544 px (mn = 299)
    3: [272, 272], // 73,984 px (mn = 289)
  },
  '512p': {
    0: [512, 384], // 196,608 px (mn = 768)
    1: [384, 512], // 196,608 px (mn = 768)
    2: [576, 336], // 193,536 px (mn = 756)
    3: [432, 432], // 186,624 px (mn = 729)
  },
  '640p': {
    0: [640, 480], // 307,200 px (mn = 1200)
    1: [480, 640], // 307,200 px (mn = 1200)
    2: [736, 416], // 306,176 px (mn = 1196)
    3: [544, 544], // 295,936 px (mn = 1156)
  },
  '960p': {
    0: [960, 720],  // 691,200 px (mn = 2700)
    1: [720, 960],  // 691,200 px (mn = 2700)
    2: [1104, 624], // 688,896 px (mn = 2691)
    3: [832, 832],  // 692,224 px (mn = 2704 -> 16,224 <= 37*440=16,280)
  },
  '1280p': {
    0: [1280, 960],  // 1,228,800 px (32px grid M*N = 1200)
    1: [960, 1280],  // 1,228,800 px (M*N = 1200)
    2: [1472, 832],  // 1,224,704 px (M*N = 1196)
    3: [1088, 1088], // 1,183,744 px (M*N = 1156)
  },
};

export function getAvoxaDimensions(
  tier: AvoxaResolutionTier,
  aspectCode: AvoxaAspectCode = 0,
): { readonly width: number; readonly height: number } {
  const pair = TIER_DIMENSIONS[tier][aspectCode] ?? TIER_DIMENSIONS[tier][0];
  return { width: pair[0], height: pair[1] };
}

/**
 * Automatically selects the closest of the 4 supported aspect ratio codes (`4:3`, `3:4`, `16:9`, `1:1`)
 * for an input image of `width x height`.
 */
export function selectBestAvoxaAspect(width: number, height: number): AvoxaAspectCode {
  if (width <= 0 || height <= 0) return 0;
  const ratio = width / height;
  const candidates: ReadonlyArray<readonly [AvoxaAspectCode, number]> = [
    [0, 4 / 3],
    [1, 3 / 4],
    [2, 16 / 9],
    [3, 1.0],
  ];
  let best: AvoxaAspectCode = 0;
  let bestDist = Infinity;
  for (const [code, target] of candidates) {
    const dist = Math.abs(Math.log(ratio / target));
    if (dist < bestDist) {
      bestDist = dist;
      best = code;
    }
  }
  return best;
}

function buildMode(
  wireIndex: number,
  id: AvoxaModeId,
  shortSuffix: string,
  tier: AvoxaResolutionTier,
  profile: AvoxaChannelProfile,
  color: boolean,
  totalFrames: number,
  l0Frames: number,
  l1Frames: number,
  analogCutoff?: readonly [number, number],
  wireVariant?: number,
  coarsePriority?: boolean,
): AvoxaModeSpec {
  const waveletLevels: 3 | 4 = tier === '1280p' ? 4 : 3;
  // Every 10th frame (frames 9, 19, 29, ...) is a Late-Join Beacon + L0 side-info frame
  const beaconFrames = Math.floor(totalFrames / AVOXA_BEACON_PERIOD);
  const l2Frames = totalFrames - l0Frames - l1Frames - beaconFrames;
  if (l2Frames < 0) {
    throw new Error(`Invalid Avoxa frame budget for ${id}: l2Frames=${l2Frames}`);
  }
  return {
    id,
    wireIndex,
    wireVariant,
    name: `Avoxa ${shortSuffix}`,
    shortName: shortSuffix,
    tier,
    profile,
    color,
    waveletLevels,
    analogCutoff,
    coarsePriority,
    totalFrames,
    l0Frames,
    l1Frames,
    l2Frames,
    beaconFrames,
    durationMs: AVOXA_PREAMBLE_MS + totalFrames * AVOXA_FRAME_MS,
  };
}

/**
 * Wire index shared by all further modes without L2 frames: their headers carry `wireVariant` in place of the
 * L2 scale, which leaves room for up to 256 of them.
 */
const EXTENDED_WIRE_INDEX = 14;

/**
 * Complete Avoxa mode lineup:
 * 1..8: Color series (Standard Rate-3/4 & Tough HF-DX Rate-1/2, both pi/4-QPSK)
 * 9..12: Monochrome / BW Express series (~33% faster, pure OKLab L channel)
 * 13..18: UQ series, all-analog: evenly soft instead of patchy, no digital detail that can break up. The
 *         cut-offs are as high as one transmission of every coefficient allows
 * 19..21: UQ S series (experimental): a little less detail, the airtime goes to coarse structure instead
 */
export const AVOXA_MODES: readonly AvoxaModeSpec[] = [
  // 1. Avoxa XS6 — 6.40 s (320p Color Fast)
  buildMode(0, 'avoxa_xs6', 'XS6', '320p', 'std', true, 36, 7, 23),
  // 2. Avoxa XS12 DX — 12.00 s (320p Color HF-DX Tough)
  buildMode(1, 'avoxa_xs12_dx', 'XS12 DX', '320p', 'dx', true, 71, 13, 48),
  // 3. Avoxa S16 — 16.00 s (512p Color Standard)
  buildMode(2, 'avoxa_s16', 'S16', '512p', 'std', true, 96, 18, 63),
  // 4. Avoxa M24 — 24.00 s (640p Color Mainstay — PD120 replacement)
  buildMode(3, 'avoxa_m24', 'M24', '640p', 'std', true, 146, 30, 94),
  // 5. Avoxa M36 DX — 36.00 s (640p Color HF-DX Tough — PD180/240 replacement in R36 time)
  buildMode(4, 'avoxa_m36_dx', 'M36 DX', '640p', 'dx', true, 221, 42, 149),
  // 6. Avoxa L48 — 48.00 s (960p Color HD — sub-1-minute TOT-safe)
  buildMode(5, 'avoxa_l48', 'L48', '960p', 'std', true, 296, 60, 192),
  // 7. Avoxa L64 DX — 64.00 s (960p Color HD HF-DX Tough)
  buildMode(6, 'avoxa_l64_dx', 'L64 DX', '960p', 'dx', true, 396, 76, 268),
  // 8. Avoxa UHD72 — 72.00 s (1280p 1.23MP Color Flagship Ultra-HD, 4-level LL4 base)
  buildMode(7, 'avoxa_uhd72', 'UHD72', '1280p', 'std', true, 446, 40, 336),
  // 9. Avoxa XS5 BW — 4.96 s (~5.0 s, 320p Monochrome Express)
  buildMode(8, 'avoxa_xs5_bw', 'XS5 BW', '320p', 'std', false, 27, 5, 18),
  // 10. Avoxa M16 BW — 16.00 s (640p Monochrome Chart / Text)
  buildMode(9, 'avoxa_m16_bw', 'M16 BW', '640p', 'std', false, 96, 18, 63),
  // 11. Avoxa L32 BW — 32.00 s (960p Monochrome Fine Map / Weather)
  buildMode(10, 'avoxa_l32_bw', 'L32 BW', '960p', 'std', false, 196, 42, 126),
  // 12. Avoxa UHD48 BW — 48.00 s (1280p 1.23MP Monochrome Document, TOT-safe)
  buildMode(11, 'avoxa_uhd48_bw', 'UHD48 BW', '1280p', 'std', false, 296, 24, 226),
  // 13. Avoxa UQ9 — 9.44 s (320p Color, all-analog, Robot 36 replacement in a quarter of its time)
  buildMode(EXTENDED_WIRE_INDEX, 'avoxa_uq9', 'UQ9', '320p', 'std', true, 55, 50, 0, [0.5, 0.4], 0),
  // 14. Avoxa UQ13 — 13.28 s (320p Color, all-analog, small text stays readable)
  buildMode(EXTENDED_WIRE_INDEX, 'avoxa_uq13', 'UQ13', '320p', 'std', true, 79, 72, 0, [0.6, 0.5], 1),
  // 15. Avoxa UQ47 — 47.20 s (640p Color, all-analog)
  buildMode(12, 'avoxa_uq47', 'UQ47', '640p', 'std', true, 291, 262, 0, [0.5635, 0.5635]),
  // 16. Avoxa UQ64 — 63.84 s (640p Color, all-analog, finer lightness detail)
  buildMode(13, 'avoxa_uq64', 'UQ64', '640p', 'std', true, 395, 356, 0, [0.697, 0.5635]),
  // 17. Avoxa UQ96 — 96.00 s (960p Color HD, all-analog)
  buildMode(EXTENDED_WIRE_INDEX, 'avoxa_uq96', 'UQ96', '960p', 'std', true, 596, 537, 0, [0.55, 0.42], 2),
  // 18. Avoxa UQ144 — 143.84 s (1280p 1.23MP Color Ultra-HD, all-analog); variants 3 and 4
  buildMode(EXTENDED_WIRE_INDEX, 'avoxa_uq144', 'UQ144', '1280p', 'std', true, 895, 806, 0, [0.52, 0.35], 3),
  // 19. Avoxa UQ47S — 47.20 s (UQ47 with cleaner plain areas; lightness keeps its cut-off for small text)
  buildMode(EXTENDED_WIRE_INDEX, 'avoxa_uq47s', 'UQ47S', '640p', 'std', true, 291, 262, 0, [0.5635, 0.35], 8, true),
  // 20. Avoxa UQ96S — 96.00 s (UQ96 with cleaner plain areas)
  buildMode(EXTENDED_WIRE_INDEX, 'avoxa_uq96s', 'UQ96S', '960p', 'std', true, 596, 537, 0, [0.45, 0.3], 5, true),
  // 21. Avoxa UQ144S — 143.84 s (UQ144 with cleaner plain areas); variants 6 and 7
  buildMode(EXTENDED_WIRE_INDEX, 'avoxa_uq144s', 'UQ144S', '1280p', 'std', true, 895, 806, 0, [0.48, 0.3], 6, true),
];

const MODE_BY_ID = new Map<AvoxaModeId, AvoxaModeSpec>(AVOXA_MODES.map((m) => [m.id, m]));
/** Beacons that the 6-bit slot of a header can count; longer modes continue with the next variant. */
const HEADER_SLOTS = 64;
/** Slot value that marks a preamble. The one beacon of a long mode with this value cannot serve a late join. */
export const AVOXA_PREAMBLE_SLOT = 63;

const wireKey = (wireIndex: number, variant: number): number =>
  wireIndex === EXTENDED_WIRE_INDEX ? 256 * wireIndex + variant : wireIndex;
const MODE_BY_WIRE = new Map(
  AVOXA_MODES.flatMap((m) =>
    Array.from({ length: Math.ceil(m.beaconFrames / HEADER_SLOTS) }, (_, part) => [
      wireKey(m.wireIndex, (m.wireVariant ?? 0) + part),
      m,
    ] as const),
  ),
);

export function getAvoxaModeById(id: string): AvoxaModeSpec {
  return MODE_BY_ID.get(id as AvoxaModeId) ?? MODE_BY_ID.get('avoxa_m24')!;
}

/**
 * `null` for wire index 15 and unknown variants of index 14: they are reserved for future formats, so receivers
 * must not guess a mode.
 */
export function getAvoxaModeByHeader(header: {
  readonly modeWireIndex: number;
  readonly scaleCode: number;
}): AvoxaModeSpec | null {
  return MODE_BY_WIRE.get(wireKey(header.modeWireIndex, header.scaleCode)) ?? null;
}

/** Header fields that tell where in the transmission beacon `beacon` (0, 1, ...) is. */
export function toAvoxaHeaderSlot(beacon: number, scaleCode: number): { beaconSlot: number; scaleCode: number } {
  return { beaconSlot: beacon % HEADER_SLOTS, scaleCode: scaleCode + Math.floor(beacon / HEADER_SLOTS) };
}

/** Inverse of `toAvoxaHeaderSlot` for a received header of `mode`. */
export function fromAvoxaHeaderSlot(
  mode: AvoxaModeSpec,
  header: { readonly beaconSlot: number; readonly scaleCode: number },
): number {
  return header.beaconSlot + (mode.wireVariant === undefined ? 0 : HEADER_SLOTS * (header.scaleCode - mode.wireVariant));
}

function gcd(a: number, b: number): number {
  let x = Math.abs(a) | 0;
  let y = Math.abs(b) | 0;
  while (y !== 0) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x;
}

/**
 * Finds a golden-ratio coprime step `s` relative to `n` (`gcd(s, n) === 1`)
 * so `(slot * s) % n` visits every spatial tile `0..n-1` uniformly dispersed in time.
 */
export function findGoldenCoprimeStep(n: number): number {
  if (n <= 1) return 1;
  const ideal = Math.max(1, Math.round(n * 0.61803398875));
  for (let delta = 0; delta < n; delta++) {
    const c1 = ideal + delta;
    if (c1 < n && gcd(c1, n) === 1) return c1;
    const c2 = ideal - delta;
    if (c2 >= 1 && gcd(c2, n) === 1) return c2;
  }
  return 1;
}

const SCHEDULE_CACHE = new Map<string, readonly AvoxaFrameScheduleEntry[]>();

/**
 * Builds the deterministic per-frame transmission schedule for a given Avoxa mode:
 * - Every 10th frame (`frameIndex % 10 === 9`) is a Late-Join Beacon with the L0 side info.
 * - L0 opens with one pass over all base coefficients; the remaining L0 frames repeat the strongest ones
 *   between and after the two L1 halves, so a deep QSB fade never hits every copy.
 * - L1 spatial tiles are ordered with a golden-ratio coprime stride for uniform screen sharpening
 *   and time-spatial burst-noise dispersion.
 */
export function getAvoxaFrameSchedule(mode: AvoxaModeSpec): readonly AvoxaFrameScheduleEntry[] {
  const cached = SCHEDULE_CACHE.get(mode.id);
  if (cached) return cached;

  // Base single-pass L0 frame count from max 4:3 dimensions
  const { width, height } = getAvoxaDimensions(mode.tier, 0);
  const topScale = 1 << mode.waveletLevels;
  const lumaTopCount = (width / topScale) * (height / topScale);
  const totalL0Coeffs = mode.color ? lumaTopCount + (lumaTopCount >> 1) : lumaTopCount;
  const singlePassL0Frames = Math.ceil(totalL0Coeffs / AVOXA_SOFT_DIMS_PER_FRAME);

  const primaryL0 = Math.min(mode.l0Frames, singlePassL0Frames);
  const repeatL0 = mode.l0Frames - primaryL0;
  const midL0 = primaryL0 + Math.ceil(repeatL0 / 2);
  const firstHalfL1 = Math.ceil(mode.l1Frames * 0.5);

  const l1Step = findGoldenCoprimeStep(mode.l1Frames);

  const entries: AvoxaFrameScheduleEntry[] = [];
  let l0Slot = 0;
  let beaconSlot = 0;
  let l1Slot = 0;
  let l2Slot = 0;

  for (let f = 0; f < mode.totalFrames; f++) {
    const isBeaconSlot = (f + 1) % AVOXA_BEACON_PERIOD === 0 && beaconSlot < mode.beaconFrames;
    if (isBeaconSlot) {
      entries.push({
        frameIndex: f,
        role: 'beacon',
        roleSlot: beaconSlot,
        targetIndex: beaconSlot,
      });
      beaconSlot++;
      continue;
    }

    if (l0Slot < primaryL0) {
      entries.push({
        frameIndex: f,
        role: 'l0',
        roleSlot: l0Slot,
        targetIndex: l0Slot,
      });
      l0Slot++;
    } else if (l1Slot < firstHalfL1) {
      const tileIdx = (l1Slot * l1Step) % mode.l1Frames;
      entries.push({
        frameIndex: f,
        role: 'l1',
        roleSlot: l1Slot,
        targetIndex: tileIdx,
      });
      l1Slot++;
    } else if (l0Slot < midL0 || (l1Slot >= mode.l1Frames && l0Slot < mode.l0Frames)) {
      // Time-separated L0 repeats: half between the L1 halves, half after them
      entries.push({
        frameIndex: f,
        role: 'l0',
        roleSlot: l0Slot,
        targetIndex: l0Slot,
      });
      l0Slot++;
    } else if (l1Slot < mode.l1Frames) {
      const tileIdx = (l1Slot * l1Step) % mode.l1Frames;
      entries.push({
        frameIndex: f,
        role: 'l1',
        roleSlot: l1Slot,
        targetIndex: tileIdx,
      });
      l1Slot++;
    } else {
      entries.push({
        frameIndex: f,
        role: 'l2',
        roleSlot: l2Slot,
        targetIndex: l2Slot,
      });
      l2Slot++;
    }
  }

  SCHEDULE_CACHE.set(mode.id, entries);
  return entries;
}
