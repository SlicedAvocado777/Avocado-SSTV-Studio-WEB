import type {
  AvoxaAspectCode,
  AvoxaAspectLabel,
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

export const AVOXA_ASPECT_LABELS: Record<AvoxaAspectCode, AvoxaAspectLabel> = {
  0: '4:3',
  1: '3:4',
  2: '16:9',
  3: '1:1',
};

/**
 * Equal-area resolution matrix: the aspect ratios of a tier differ by less than 4% in pixel area, so all of
 * them share the same frame counts and transmission seconds.
 */
const TIER_DIMENSIONS: Record<
  AvoxaResolutionTier,
  Record<AvoxaAspectCode, readonly [number, number]>
> = {
  '320p': {
    0: [320, 240],
    1: [240, 320],
    2: [368, 208],
    3: [272, 272],
  },
  '640p': {
    0: [640, 480],
    1: [480, 640],
    2: [736, 416],
    3: [544, 544],
  },
  '960p': {
    0: [960, 720],
    1: [720, 960],
    2: [1104, 624],
    3: [832, 832],
  },
  '1280p': {
    0: [1280, 960],
    1: [960, 1280],
    2: [1472, 832],
    3: [1088, 1088],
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

/** `analogCutoff` without a colour part makes a black and white mode. */
function buildMode(
  shortName: string,
  tier: AvoxaResolutionTier,
  totalFrames: number,
  [lightnessCutoff, colorCutoff = 0]: readonly [number, number?],
  wireIndex: number,
  wireVariant = 0,
  coarsePriority = false,
): AvoxaModeSpec {
  const beaconFrames = Math.floor(totalFrames / AVOXA_BEACON_PERIOD);
  return {
    id: `avoxa_${shortName.toLowerCase()}` as AvoxaModeId,
    wireIndex,
    wireVariant,
    name: `Avoxa ${shortName}`,
    shortName,
    tier,
    color: colorCutoff > 0,
    analogCutoff: [lightnessCutoff, colorCutoff],
    coarsePriority,
    totalFrames,
    pictureFrames: totalFrames - beaconFrames,
    beaconFrames,
    durationMs: AVOXA_PREAMBLE_MS + totalFrames * AVOXA_FRAME_MS,
  };
}

/** Wire index shared by most modes, told apart by `wireVariant`. Variants from 13 on are free for new modes. */
const EXTENDED_WIRE_INDEX = 14;

/**
 * All modes in menu order. The cut-offs are as high as one transmission of every coefficient allows. The S modes
 * send a little less detail and spend the airtime on coarse structure, for cleaner skies and backgrounds. The BW
 * modes do the same for lightness alone, which takes about 40% less time than an S mode of the same size.
 */
export const AVOXA_MODES: readonly AvoxaModeSpec[] = [
  // 47.20 s; lightness keeps the cut-off of UQ47 for small text
  buildMode('UQ47S', '640p', 291, [0.5635, 0.35], EXTENDED_WIRE_INDEX, 8, true),
  // 96.00 s
  buildMode('UQ96S', '960p', 596, [0.45, 0.3], EXTENDED_WIRE_INDEX, 5, true),
  // 143.84 s; variants 6 and 7
  buildMode('UQ144S', '1280p', 895, [0.48, 0.3], EXTENDED_WIRE_INDEX, 6, true),
  // 9.44 s: replaces Robot 36 in a quarter of its time
  buildMode('UQ9', '320p', 55, [0.5, 0.4], EXTENDED_WIRE_INDEX, 0),
  // 13.28 s: small text stays readable
  buildMode('UQ13', '320p', 79, [0.6, 0.5], EXTENDED_WIRE_INDEX, 1),
  // 47.20 s
  buildMode('UQ47', '640p', 291, [0.5635, 0.5635], 12),
  // 63.84 s: finer lightness detail than UQ47
  buildMode('UQ64', '640p', 395, [0.697, 0.5635], 13),
  // 96.00 s
  buildMode('UQ96', '960p', 596, [0.55, 0.42], EXTENDED_WIRE_INDEX, 2),
  // 143.84 s; variants 3 and 4
  buildMode('UQ144', '1280p', 895, [0.52, 0.35], EXTENDED_WIRE_INDEX, 3),
  // 7.36 s: the lightness of UQ9
  buildMode('BW7', '320p', 42, [0.5], EXTENDED_WIRE_INDEX, 9),
  // 28.64 s
  buildMode('BW28', '640p', 175, [0.5], EXTENDED_WIRE_INDEX, 10, true),
  // 60.64 s: the lightness detail of UQ96S
  buildMode('BW60', '960p', 375, [0.45], EXTENDED_WIRE_INDEX, 11, true),
  // 90.24 s
  buildMode('BW90', '1280p', 560, [0.42], EXTENDED_WIRE_INDEX, 12, true),
];

export const DEFAULT_AVOXA_MODE_ID: AvoxaModeId = 'avoxa_uq47s';

const MODE_BY_ID = new Map<AvoxaModeId, AvoxaModeSpec>(AVOXA_MODES.map((m) => [m.id, m]));
/** Beacons that the 6-bit slot of a header can count; longer modes continue with the next variant. */
const HEADER_SLOTS = 64;
/** Slot value that marks a preamble. The one beacon of a long mode with this value cannot serve a late join. */
export const AVOXA_PREAMBLE_SLOT = 63;

const wireKey = (wireIndex: number, variant: number): number => 256 * wireIndex + variant;
const MODE_BY_WIRE = new Map(
  AVOXA_MODES.flatMap((m) =>
    Array.from({ length: Math.ceil(m.beaconFrames / HEADER_SLOTS) }, (_, part) => [
      wireKey(m.wireIndex, m.wireVariant + part),
      m,
    ] as const),
  ),
);

export function getAvoxaModeById(id: string): AvoxaModeSpec {
  return MODE_BY_ID.get(id as AvoxaModeId) ?? MODE_BY_ID.get(DEFAULT_AVOXA_MODE_ID)!;
}

/** `null` for unknown formats: receivers must not guess a mode. Wire indices 0..11 and 15 are unused. */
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
  return header.beaconSlot + HEADER_SLOTS * (header.scaleCode - mode.wireVariant);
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
 * so `(slot * s) % n` visits `0..n-1` evenly dispersed.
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

/** Every 10th frame is a beacon for late joiners with the picture statistics. The others carry the picture in order. */
export const isAvoxaBeaconFrame = (frame: number): boolean => frame % AVOXA_BEACON_PERIOD === AVOXA_BEACON_PERIOD - 1;

/** Number of beacons before a frame. */
export const countAvoxaBeacons = (frame: number): number => Math.floor(frame / AVOXA_BEACON_PERIOD);
