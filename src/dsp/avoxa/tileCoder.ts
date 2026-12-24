/**
 * Avoxa L1 Embedded Hierarchical Zero-Tree Tile Coder (`EZBC` + adaptive binary arithmetic coding).
 *
 * Every packet is self-contained: it names the run of Macro-Trees it covers, so the encoder can give
 * detailed regions (callsign text) short runs and flat sky long ones, and a lost packet never affects
 * another one.
 */

import { BitDecoder, BitEncoder, BitModels } from './rangeCoder';

/**
 * Flattened representation of one hierarchical spatial orientation tree (`63` nodes for 3-level,
 * `255` nodes for 4-level):
 * - Nodes `0, 1, 2` are the 3 directional roots (`HL`, `LH`, `HH` at coarsest level `L`).
 * - In general, a node at depth `d` (`0 .. levels-2`, where `d=0` is coarsest level `L`)
 *   has 4 spatial children at `firstChild[node] .. firstChild[node] + 3`!
 */
interface TreeTopology {
  readonly levels: 3 | 4;
  readonly nodesPerTree: number; // 63 for 3-level, 255 for 4-level
  readonly firstChild: Int16Array; // -1 for leaf nodes at finest level 1
  /** Relative `(dx, dy, band, levelFromFinest)` coordinates for building plane indices quickly. */
  readonly relBand: Uint8Array; // 1 = HL (x+subW), 2 = LH (y+subH), 3 = HH (x+subW, y+subH)
  readonly relLevelShift: Uint8Array; // lv = levels - 1 - depth (levels-1 at root .. 0 at finest)
  readonly relDx: Uint8Array;
  readonly relDy: Uint8Array;
}

const TOPO_CACHE = new Map<number, TreeTopology>();

function getTreeTopology(levels: 3 | 4): TreeTopology {
  const cached = TOPO_CACHE.get(levels);
  if (cached) return cached;

  const nodesPerTree = (1 << (2 * levels)) - 1; // 63 or 255
  const firstChild = new Int16Array(nodesPerTree).fill(-1);
  const relBand = new Uint8Array(nodesPerTree);
  const relLevelShift = new Uint8Array(nodesPerTree);
  const relDx = new Uint8Array(nodesPerTree);
  const relDy = new Uint8Array(nodesPerTree);

  // BFS construction so parent < child always holds (enabling bottom-up maxSubtreeAbs in 1 reverse loop!)
  let nextIdx = 3;
  // Roots: 0 = HL, 1 = LH, 2 = HH at coarsest level (lv = levels - 1, dx = 0, dy = 0)
  for (let b = 0; b < 3; b++) {
    relBand[b] = b + 1;
    relLevelShift[b] = levels - 1;
    relDx[b] = 0;
    relDy[b] = 0;
  }

  for (let idx = 0; idx < nodesPerTree; idx++) {
    const lv = relLevelShift[idx];
    if (lv > 0) {
      firstChild[idx] = nextIdx;
      const band = relBand[idx];
      const pdx = relDx[idx] * 2;
      const pdy = relDy[idx] * 2;
      for (let cy = 0; cy < 2; cy++) {
        for (let cx = 0; cx < 2; cx++) {
          relBand[nextIdx] = band;
          relLevelShift[nextIdx] = lv - 1;
          relDx[nextIdx] = pdx + cx;
          relDy[nextIdx] = pdy + cy;
          nextIdx++;
        }
      }
    }
  }

  const topo: TreeTopology = {
    levels,
    nodesPerTree,
    firstChild,
    relBand,
    relLevelShift,
    relDx,
    relDy,
  };
  TOPO_CACHE.set(levels, topo);
  return topo;
}

/**
 * Computes the flat index into a `planeWidth x planeHeight` Mallat wavelet buffer for every node
 * of a spatial tree rooted at `(rootX, rootY)` in the `LL_top` grid.
 */
function buildTreePlaneIndices(
  topo: TreeTopology,
  planeWidth: number,
  planeHeight: number,
  rootX: number,
  rootY: number,
  outIndices: Int32Array,
  outOffset: number,
): void {
  const n = topo.nodesPerTree;
  for (let i = 0; i < n; i++) {
    const lv = topo.relLevelShift[i];
    const subW = planeWidth >> (lv + 1);
    const subH = planeHeight >> (lv + 1);
    const scale = 1 << (topo.levels - 1 - lv);
    let x = rootX * scale + topo.relDx[i];
    let y = rootY * scale + topo.relDy[i];
    const band = topo.relBand[i];
    if (band === 1 || band === 3) x += subW; // HL or HH
    if (band === 2 || band === 3) y += subH; // LH or HH
    outIndices[outOffset + i] = y * planeWidth + x;
  }
}

export interface MacroTreeSliceSpec {
  readonly width: number;
  readonly height: number;
  readonly color: boolean;
  readonly levels: 3 | 4;
}

export function getMacroTreeGrid(spec: MacroTreeSliceSpec): {
  readonly gridW: number;
  readonly gridH: number;
  readonly totalMacroTrees: number;
} {
  const macroPx = 1 << (spec.levels + 1); // 16px for 3-level, 32px for 4-level
  const gridW = spec.width / macroPx;
  const gridH = spec.height / macroPx;
  return { gridW, gridH, totalMacroTrees: gridW * gridH };
}

/**
 * Gathers the wavelet plane indices of every tree in a run, luma trees first so lightness edges get
 * bitplane priority over chroma.
 */
function buildTileNodeMapping(
  spec: MacroTreeSliceSpec,
  run: MacroTreeRun,
): {
  readonly topo: TreeTopology;
  readonly numTrees: number;
  readonly lumaTrees: number;
  readonly planeIdPerTree: Uint8Array; // 0 = L, 1 = A, 2 = B
  readonly planeIndices: Int32Array;   // length = numTrees * nodesPerTree
} {
  const topo = getTreeTopology(spec.levels);
  const { gridW } = getMacroTreeGrid(spec);
  const quarters = PART_QUARTERS[run.part];
  const trees: Array<{ readonly plane: number; readonly x: number; readonly y: number }> = [];
  for (let mt = run.start; mt < run.start + run.count; mt++) {
    const gx = mt % gridW;
    const gy = Math.floor(mt / gridW);
    for (const q of quarters) trees.push({ plane: 0, x: gx * 2 + (q & 1), y: gy * 2 + (q >> 1) });
  }
  const lumaTrees = trees.length;
  if (spec.color) {
    for (let mt = run.start; mt < run.start + run.count; mt++) {
      for (const q of quarters) {
        if (CHROMA_OF_QUARTER[q]) trees.push({ plane: CHROMA_OF_QUARTER[q], x: mt % gridW, y: Math.floor(mt / gridW) });
      }
    }
  }
  const planeIdPerTree = Uint8Array.from(trees, (t) => t.plane);
  const planeIndices = new Int32Array(trees.length * topo.nodesPerTree);
  trees.forEach((t, i) => {
    const shift = t.plane === 0 ? 0 : 1;
    buildTreePlaneIndices(topo, spec.width >> shift, spec.height >> shift, t.x, t.y, planeIndices, i * topo.nodesPerTree);
  });
  return { topo, numTrees: trees.length, lumaTrees, planeIdPerTree, planeIndices };
}

// Item kinds in queue:
// 0 = full real wavelet subtree rooted at `gNode < totalRealNodes` (root + descendants)
// 1 = single pixel `gNode < totalRealNodes` (LIP)
// 2 = descendants-only of `gNode < totalRealNodes` (SPIHT Type-B)
// 3 = virtual binary super-tree internal node `gNode >= totalRealNodes` (groups roots hierarchically!)
interface QueueEntry {
  readonly gNode: number;
  readonly kind: 0 | 1 | 2 | 3;
}

interface VirtualSuperForest {
  readonly totalVirtualNodes: number;
  readonly leftChild: Int32Array;     // indexed by (vNode - totalRealNodes)
  readonly rightChild: Int32Array;    // -1 if single passthrough
  readonly leftKind: Uint8Array;      // 0 (real root) or 3 (virtual)
  readonly rightKind: Uint8Array;
  readonly initialRoots: readonly QueueEntry[];
}

function buildVirtualSuperForest(
  topo: TreeTopology,
  numTrees: number,
  lumaTrees: number,
): VirtualSuperForest {
  const totalReal = numTrees * topo.nodesPerTree;
  const chromaTrees = numTrees - lumaTrees;

  const leftList: number[] = [];
  const rightList: number[] = [];
  const lKindList: number[] = [];
  const rKindList: number[] = [];

  const buildHierarchy = (rootEntries: QueueEntry[]): QueueEntry[] => {
    if (rootEntries.length <= 1) return rootEntries;
    let current = rootEntries;
    while (current.length > 1) {
      const next: QueueEntry[] = [];
      for (let i = 0; i < current.length; i += 2) {
        if (i + 1 >= current.length) {
          next.push(current[i]);
        } else {
          const vId = totalReal + leftList.length;
          leftList.push(current[i].gNode);
          lKindList.push(current[i].kind);
          rightList.push(current[i + 1].gNode);
          rKindList.push(current[i + 1].kind);
          next.push({ gNode: vId, kind: 3 });
        }
      }
      current = next;
    }
    return current;
  };

  const lumaLeaves: QueueEntry[] = [];
  for (let t = 0; t < lumaTrees; t++) {
    const base = t * topo.nodesPerTree;
    lumaLeaves.push({ gNode: base + 0, kind: 0 }, { gNode: base + 1, kind: 0 }, { gNode: base + 2, kind: 0 });
  }
  const initRoots: QueueEntry[] = [...buildHierarchy(lumaLeaves)];

  if (chromaTrees > 0) {
    const chromaLeaves: QueueEntry[] = [];
    for (let t = lumaTrees; t < numTrees; t++) {
      const base = t * topo.nodesPerTree;
      chromaLeaves.push({ gNode: base + 0, kind: 0 }, { gNode: base + 1, kind: 0 }, { gNode: base + 2, kind: 0 });
    }
    initRoots.push(...buildHierarchy(chromaLeaves));
  }

  return {
    totalVirtualNodes: leftList.length,
    leftChild: Int32Array.from(leftList),
    rightChild: Int32Array.from(rightList),
    leftKind: Uint8Array.from(lKindList),
    rightKind: Uint8Array.from(rKindList),
    initialRoots: initRoots,
  };
}

/** What one packet codes: consecutive whole Macro-Trees (raster order), or a fraction of a single one. */
export interface MacroTreeRun {
  readonly start: number;
  readonly count: number;
  /** `0` = whole Macro-Trees, `1..2` = upper / lower half, `3..6` = one quarter. */
  readonly part: number;
}

/** Luma quarters (`0..3`, raster order) contained in each `part`. */
const PART_QUARTERS: ReadonlyArray<readonly number[]> = [[0, 1, 2, 3], [0, 1], [2, 3], [0], [1], [2], [3]];
/** Chroma plane that travels with each luma quarter (`0` = none). */
const CHROMA_OF_QUARTER = [1, 0, 2, 0] as const;
/** `validMacroTrees` value once all four quarters of a Macro-Tree have arrived. */
export const MACRO_TREE_COMPLETE = 0b1111;

const RUN_START_BITS = 12; // up to 2704 Macro-Trees (960p)
const RUN_COUNT_BITS = 7;
/** The top count codes name the six fractions of a single Macro-Tree. */
export const MAX_RUN_LENGTH = (1 << RUN_COUNT_BITS) - 6;
const SCALE_BITS = 6;
const HEADER_BITS = RUN_START_BITS + RUN_COUNT_BITS + SCALE_BITS;

/** Relative weight of chroma detail: OKLab a/b edges are far less visible than lightness edges. */
const CHROMA_DETAIL_WEIGHT = 0.6;

// Tile peak amplitude, log-quantized over `1 .. 2048`; code 0 = nothing worth coding
const MAX_SCALE_CODE = (1 << SCALE_BITS) - 1;
const MIN_PEAK = 1;
const PEAK_RANGE_LOG2 = 11;
const peakToCode = (peak: number): number =>
  peak < MIN_PEAK
    ? 0
    : Math.min(MAX_SCALE_CODE, 1 + Math.ceil((Math.log2(peak / MIN_PEAK) / PEAK_RANGE_LOG2) * (MAX_SCALE_CODE - 1) - 1e-6));
const codeToPeak = (code: number): number => MIN_PEAK * 2 ** (((code - 1) / (MAX_SCALE_CODE - 1)) * PEAK_RANGE_LOG2);

function writeBits(bytes: Uint8Array, pos: number, value: number, count: number): void {
  for (let i = 0; i < count; i++) {
    if ((value >>> (count - 1 - i)) & 1) bytes[(pos + i) >>> 3] |= 0x80 >>> ((pos + i) & 7);
  }
}
function readBits(bytes: Uint8Array, pos: number, count: number): number {
  let v = 0;
  for (let i = 0; i < count; i++) v = (v << 1) | ((bytes[(pos + i) >>> 3] >>> (7 - ((pos + i) & 7))) & 1);
  return v;
}

// ---- Context modelling ----
// Decision types: 0 = super-node significant, 1 = subtree significant, 2 = node itself significant,
// 3 = descendants significant, 4 = isolated pixel, 5 = sign, 6 = refinement
const LEVEL_CLASSES = 4;
const CTX_COUNT = 7 * LEVEL_CLASSES * 2;
const contextOf = (type: number, level: number, chroma: number): number =>
  (type * LEVEL_CLASSES + Math.min(level, LEVEL_CLASSES - 1)) * 2 + chroma;

interface SymbolCoder {
  /** Codes one binary decision, or returns `-1` when the packet is full. `bit` is ignored when decoding. */
  code(ctx: number, bit: number): number;
}

interface TreeValues {
  readonly vals: Float32Array;
  readonly maxSub: Float32Array;
  readonly maxDesc: Float32Array;
}

/**
 * Single EZBC traversal shared by encoder and decoder (`src` is null when decoding), so both sides can
 * never disagree about symbol order. Decisions implied by earlier ones are never transmitted.
 */
function runEzbc(
  coder: SymbolCoder,
  topo: TreeTopology,
  totalRealNodes: number,
  lumaNodes: number,
  forest: VirtualSuperForest,
  peak: number,
  src: TreeValues | null,
  outMag: Float32Array,
  outSign: Int8Array,
): void {
  let queue: QueueEntry[] = [...forest.initialRoots];
  const lsp: number[] = [];
  const v = forest;
  let thresh = peak * 0.5;
  const isChroma = (g: number): number => {
    let n = g;
    while (n >= totalRealNodes) n = v.leftChild[n - totalRealNodes];
    return n >= lumaNodes ? 1 : 0;
  };

  for (let pass = 0; pass < 12 && thresh >= 0.5; pass++, thresh *= 0.5) {
    const refineCount = lsp.length;
    const next: QueueEntry[] = [];
    const implied = new Set<number>(); // queue positions whose significance follows from their sibling

    const setSignificant = (g: number, lv: number, ch: number): boolean => {
      const sign = coder.code(contextOf(5, lv, ch), src && src.vals[g] >= 0 ? 1 : 0);
      if (sign < 0) return false;
      outSign[g] = sign ? 1 : -1;
      outMag[g] = 1.42 * thresh;
      lsp.push(g);
      return true;
    };

    for (let q = 0; q < queue.length; q++) {
      const item = queue[q];
      const g = item.gNode;
      const ch = isChroma(g);
      if (item.kind === 3) {
        const known = implied.has(q);
        const sig = known ? 1 : coder.code(contextOf(0, 0, ch), src && src.maxSub[g] >= thresh ? 1 : 0);
        if (sig < 0) return;
        if (!sig) {
          next.push(item);
          continue;
        }
        const i = g - totalRealNodes;
        const left = { gNode: v.leftChild[i], kind: v.leftKind[i] as 0 | 3 };
        const right = { gNode: v.rightChild[i], kind: v.rightKind[i] as 0 | 3 };
        // Depth-first pair: code the left child now, so an insignificant left implies the right
        const leftLv = left.kind === 0 ? topo.relLevelShift[left.gNode % topo.nodesPerTree] : 0;
        const leftCtx = left.kind === 3 ? contextOf(0, 1, ch) : contextOf(1, leftLv, ch);
        const leftSig = coder.code(leftCtx, src && src.maxSub[left.gNode] >= thresh ? 1 : 0);
        if (leftSig < 0) return;
        if (leftSig) {
          implied.add(queue.length);
          queue.push(left);
        } else {
          next.push(left);
          implied.add(queue.length);
        }
        queue.push(right);
        continue;
      }

      const local = g % topo.nodesPerTree;
      const lv = topo.relLevelShift[local];
      const fc = topo.firstChild[local];
      if (item.kind === 1) {
        const sig = coder.code(contextOf(4, lv, ch), src && Math.abs(src.vals[g]) >= thresh ? 1 : 0);
        if (sig < 0) return;
        if (!sig) next.push(item);
        else if (!setSignificant(g, lv, ch)) return;
        continue;
      }

      let descSig: number;
      if (item.kind === 0) {
        const sub = implied.has(q) ? 1 : coder.code(contextOf(1, lv, ch), src && src.maxSub[g] >= thresh ? 1 : 0);
        if (sub < 0) return;
        if (!sub) {
          next.push(item);
          continue;
        }
        const self = fc < 0 ? 1 : coder.code(contextOf(2, lv, ch), src && Math.abs(src.vals[g]) >= thresh ? 1 : 0);
        if (self < 0) return;
        if (!self) next.push({ gNode: g, kind: 1 });
        else if (!setSignificant(g, lv, ch)) return;
        if (fc < 0) continue;
        descSig = self ? coder.code(contextOf(3, lv, ch), src && src.maxDesc[g] >= thresh ? 1 : 0) : 1;
      } else {
        descSig = coder.code(contextOf(3, lv, ch), src && src.maxDesc[g] >= thresh ? 1 : 0);
      }
      if (descSig < 0) return;
      if (!descSig) {
        next.push({ gNode: g, kind: 2 });
        continue;
      }
      const base = g - local + fc;
      for (let c = 0; c < 4; c++) queue.push({ gNode: base + c, kind: 0 });
    }

    for (let k = 0; k < refineCount; k++) {
      const g = lsp[k];
      const hi = coder.code(contextOf(6, 0, 0), src && Math.abs(src.vals[g]) >= outMag[g] ? 1 : 0);
      if (hi < 0) return;
      outMag[g] += (hi ? 0.46 : -0.42) * thresh;
    }
    queue = next;
  }
}

function gatherTreeValues(
  topo: TreeTopology,
  numTrees: number,
  planeIdPerTree: Uint8Array,
  planeIndices: Int32Array,
  forest: VirtualSuperForest,
  planes: readonly Float32Array[],
): TreeValues & { readonly peak: number } {
  const total = numTrees * topo.nodesPerTree;
  const vals = new Float32Array(total);
  const maxDesc = new Float32Array(total);
  const maxSub = new Float32Array(total + forest.totalVirtualNodes);
  let peak = 0;
  for (let t = 0; t < numTrees; t++) {
    const src = planes[planeIdPerTree[t]];
    const weight = planeIdPerTree[t] === 0 ? 1 : CHROMA_DETAIL_WEIGHT;
    const base = t * topo.nodesPerTree;
    // Parents precede children, so one reverse sweep resolves all subtree maxima
    for (let i = topo.nodesPerTree - 1; i >= 0; i--) {
      const val = src[planeIndices[base + i]] * weight;
      vals[base + i] = val;
      const fc = topo.firstChild[i];
      let desc = 0;
      if (fc >= 0) for (let c = 0; c < 4; c++) desc = Math.max(desc, maxSub[base + fc + c]);
      maxDesc[base + i] = desc;
      maxSub[base + i] = Math.max(Math.abs(val), desc);
      if (maxSub[base + i] > peak) peak = maxSub[base + i];
    }
  }
  for (let i = 0; i < forest.totalVirtualNodes; i++) {
    maxSub[total + i] = Math.max(maxSub[forest.leftChild[i]], maxSub[forest.rightChild[i]]);
  }
  return { vals, maxSub, maxDesc, peak };
}

function scatterTreeValues(
  topo: TreeTopology,
  numTrees: number,
  planeIdPerTree: Uint8Array,
  planeIndices: Int32Array,
  mag: Float32Array,
  sign: Int8Array,
  planes: readonly Float32Array[],
): void {
  for (let t = 0; t < numTrees; t++) {
    const dst = planes[planeIdPerTree[t]];
    const gain = planeIdPerTree[t] === 0 ? 1 : 1 / CHROMA_DETAIL_WEIGHT;
    const base = t * topo.nodesPerTree;
    for (let i = 0; i < topo.nodesPerTree; i++) {
      dst[planeIndices[base + i]] = sign[base + i] * mag[base + i] * gain;
    }
  }
}

/**
 * Encodes one Macro-Tree run into a fixed-size packet and writes the exact decoder-side reconstruction
 * into `recon`.
 */
export function encodeL1TilePacket(
  spec: MacroTreeSliceSpec,
  run: MacroTreeRun,
  packetByteLen: number,
  planes: readonly Float32Array[],
  recon: readonly Float32Array[],
): Uint8Array {
  const bytes = new Uint8Array(packetByteLen);
  writeBits(bytes, 0, run.start, RUN_START_BITS);
  writeBits(bytes, RUN_START_BITS, run.part > 0 ? MAX_RUN_LENGTH + run.part - 1 : run.count - 1, RUN_COUNT_BITS);
  const { topo, numTrees, lumaTrees, planeIdPerTree, planeIndices } = buildTileNodeMapping(spec, run);
  const forest = buildVirtualSuperForest(topo, numTrees, lumaTrees);
  const src = gatherTreeValues(topo, numTrees, planeIdPerTree, planeIndices, forest, planes);
  const code = peakToCode(src.peak);
  writeBits(bytes, RUN_START_BITS + RUN_COUNT_BITS, code, SCALE_BITS);

  const totalReal = numTrees * topo.nodesPerTree;
  const mag = new Float32Array(totalReal);
  const sign = new Int8Array(totalReal);
  if (code > 0) {
    const enc = new BitEncoder(bytes, HEADER_BITS, new BitModels(CTX_COUNT));
    const coder: SymbolCoder = {
      code: (ctx, bit) => {
        if (!enc.fits(ctx)) return -1;
        enc.encode(ctx, bit);
        return bit;
      },
    };
    runEzbc(coder, topo, totalReal, lumaTrees * topo.nodesPerTree, forest, codeToPeak(code), src, mag, sign);
    enc.finish();
  }
  scatterTreeValues(topo, numTrees, planeIdPerTree, planeIndices, mag, sign, recon);
  return bytes;
}

/** Decodes a CRC-verified packet into `out` planes and marks its Macro-Tree quarters in `validMacroTrees`. Returns `null` if malformed. */
export function decodeL1TilePacket(
  spec: MacroTreeSliceSpec,
  bytes: Uint8Array,
  out: readonly Float32Array[],
  validMacroTrees: Uint8Array,
): MacroTreeRun | null {
  const start = readBits(bytes, 0, RUN_START_BITS);
  const countCode = readBits(bytes, RUN_START_BITS, RUN_COUNT_BITS);
  const run =
    countCode < MAX_RUN_LENGTH
      ? { start, count: countCode + 1, part: 0 }
      : { start, count: 1, part: countCode - MAX_RUN_LENGTH + 1 };
  if (run.start + run.count > getMacroTreeGrid(spec).totalMacroTrees) return null;
  const code = readBits(bytes, RUN_START_BITS + RUN_COUNT_BITS, SCALE_BITS);
  let mask = 0;
  for (const q of PART_QUARTERS[run.part]) mask |= 1 << q;
  for (let mt = run.start; mt < run.start + run.count; mt++) validMacroTrees[mt] |= mask;
  if (code === 0) return run;

  const { topo, numTrees, lumaTrees, planeIdPerTree, planeIndices } = buildTileNodeMapping(spec, run);
  const forest = buildVirtualSuperForest(topo, numTrees, lumaTrees);
  const totalReal = numTrees * topo.nodesPerTree;
  const mag = new Float32Array(totalReal);
  const sign = new Int8Array(totalReal);
  const dec = new BitDecoder(bytes, HEADER_BITS, new BitModels(CTX_COUNT));
  const coder: SymbolCoder = { code: (ctx) => (dec.fits(ctx) ? dec.decode(ctx) : -1) };
  runEzbc(coder, topo, totalReal, lumaTrees * topo.nodesPerTree, forest, codeToPeak(code), null, mag, sign);
  scatterTreeValues(topo, numTrees, planeIdPerTree, planeIndices, mag, sign, out);
  return run;
}

// ---- Content-adaptive packet allocation ----

/** Candidate thresholds for the demand estimate. */
const DEMAND_THRESHOLDS = [8, 16, 32, 45, 64, 90, 128];
/** Macro-Trees needing more than this many packets' share of detail are split over 2 (or 4) packets. */
const SPLIT_DEMAND = 1.4;

/** Rough bits needed per Macro-Tree quarter (`[mt * 4 + q]`) to code every coefficient above threshold `t`. */
function estimateDemand(spec: MacroTreeSliceSpec, planes: readonly Float32Array[], t: number): Float64Array {
  const { gridW, totalMacroTrees } = getMacroTreeGrid(spec);
  const demand = new Float64Array(totalMacroTrees * 4).fill(0.15);
  planes.forEach((plane, p) => {
    const w = p === 0 ? spec.width : spec.width >> 1;
    const h = p === 0 ? spec.height : spec.height >> 1;
    const weight = p === 0 ? 1 : CHROMA_DETAIL_WEIGHT;
    for (let lv = 0; lv < spec.levels; lv++) {
      const subW = w >> (lv + 1);
      const subH = h >> (lv + 1);
      const shift = spec.levels - 1 - lv; // to tree-root coordinates
      for (let band = 1; band < 4; band++) {
        const ox = band & 1 ? subW : 0;
        const oy = band & 2 ? subH : 0;
        for (let y = 0; y < subH; y++) {
          for (let x = 0; x < subW; x++) {
            const a = Math.abs(plane[(oy + y) * w + ox + x]) * weight;
            if (a < t) continue;
            const tx = x >> shift;
            const ty = y >> shift;
            const unit =
              p === 0
                ? ((ty >> 1) * gridW + (tx >> 1)) * 4 + (ty & 1) * 2 + (tx & 1)
                : (ty * gridW + tx) * 4 + CHROMA_OF_QUARTER.indexOf(p === 1 ? 1 : 2);
            demand[unit] += 3.5 + Math.log2(a / t);
          }
        }
      }
    }
  });
  return demand;
}

/** Splits the raster-ordered Macro-Trees into exactly `packets` runs of roughly equal demand. */
function partitionByDemand(demand: Float64Array, packets: number): MacroTreeRun[] {
  const n = demand.length / 4;
  const perMt = Float64Array.from({ length: n }, (_, m) => demand[m * 4] + demand[m * 4 + 1] + demand[m * 4 + 2] + demand[m * 4 + 3]);
  const runs: MacroTreeRun[] = [];
  let remaining = perMt.reduce((a, b) => a + b, 0);
  let start = 0;
  while (start < n) {
    const packetsLeft = packets - runs.length;
    const target = remaining / packetsLeft;
    const first = perMt[start];

    // One packet caps the detail of its Macro-Trees: dense ones (small text) are spread over 2 or 4
    const parts = first > 2 * SPLIT_DEMAND * target ? 4 : first > SPLIT_DEMAND * target ? 2 : 1;
    if (parts > 1 && packetsLeft - parts >= Math.ceil((n - start - 1) / MAX_RUN_LENGTH)) {
      for (let k = 0; k < parts; k++) runs.push({ start, count: 1, part: parts === 2 ? 1 + k : 3 + k });
      remaining -= first;
      start++;
      continue;
    }

    // Every later packet must be able to cover what is left
    const minCount = Math.max(1, n - start - (packetsLeft - 1) * MAX_RUN_LENGTH);
    const maxCount = Math.min(MAX_RUN_LENGTH, n - start);
    let count = 0;
    let acc = 0;
    while (count < maxCount) {
      const d = perMt[start + count];
      if (count >= minCount && (packetsLeft > 1 && acc + 0.5 * d > target)) break;
      acc += d;
      count++;
    }
    runs.push({ start, count, part: 0 });
    remaining -= acc;
    start += count;
  }
  // Spare airtime repeats packets for extra time diversity
  for (let k = 0; runs.length < packets; k++) runs.push(runs[k]);
  return runs;
}

/**
 * Encodes all L1 packets. Runs are sized by estimated demand; which threshold describes the image best
 * depends on its content, so every candidate is encoded and the least total coefficient error wins.
 */
export function encodeL1Layer(
  spec: MacroTreeSliceSpec,
  packets: number,
  packetByteLen: number,
  planes: readonly Float32Array[],
): { readonly packets: Uint8Array[]; readonly recon: Float32Array[] } {
  let best: { packets: Uint8Array[]; recon: Float32Array[] } | null = null;
  let bestError = Infinity;
  for (const threshold of DEMAND_THRESHOLDS) {
    const runs = partitionByDemand(estimateDemand(spec, planes, threshold), packets);
    const recon = planes.map((p) => new Float32Array(p.length));
    const encoded = runs.map((run) => encodeL1TilePacket(spec, run, packetByteLen, planes, recon));
    const error = detailError(spec, planes, recon);
    if (error < bestError) {
      bestError = error;
      best = { packets: encoded, recon };
    }
  }
  if (!best) throw new Error('Avoxa L1 allocation needs at least one packet');
  return best;
}

/** Weighted squared error of all detail coefficients (the `LL` corner belongs to L0). */
function detailError(spec: MacroTreeSliceSpec, planes: readonly Float32Array[], recon: readonly Float32Array[]): number {
  let error = 0;
  planes.forEach((plane, p) => {
    const w = p === 0 ? spec.width : spec.width >> 1;
    const h = p === 0 ? spec.height : spec.height >> 1;
    const weight = p === 0 ? 1 : CHROMA_DETAIL_WEIGHT ** 2;
    for (let y = 0, i = 0; y < h; y++) {
      for (let x = 0; x < w; x++, i++) {
        if (y < h >> spec.levels && x < w >> spec.levels) continue;
        error += weight * (plane[i] - recon[p][i]) ** 2;
      }
    }
  });
  return error;
}
