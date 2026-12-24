/**
 * Avoxa L1 Embedded Hierarchical Zero-Tree Tile Coder (`EZBC`):
 * Encodes each spatial tile (`mtStart .. mtEnd - 1` of `16x16` or `32x32` Macro-Trees)
 * into a strictly self-contained, fixed-size byte packet (`38 Bytes` Std / `24 Bytes` DX)
 * with zero dependency on any other frame or tile.
 */

class BitPacker {
  readonly bytes: Uint8Array;
  private bitPos = 0;
  readonly maxBits: number;

  constructor(byteLen: number) {
    this.bytes = new Uint8Array(byteLen);
    this.maxBits = byteLen * 8;
  }

  get full(): boolean {
    return this.bitPos >= this.maxBits;
  }

  writeBit(bit: number): boolean {
    if (this.bitPos >= this.maxBits) return false;
    if (bit & 1) {
      const byteIdx = this.bitPos >>> 3;
      const shift = 7 - (this.bitPos & 7);
      this.bytes[byteIdx] |= 1 << shift;
    }
    this.bitPos++;
    return true;
  }

  writeUint(val: number, numBits: number): boolean {
    for (let k = numBits - 1; k >= 0; k--) {
      if (!this.writeBit((val >>> k) & 1)) return false;
    }
    return true;
  }
}

class BitUnpacker {
  private readonly bytes: Uint8Array;
  private bitPos = 0;
  private readonly maxBits: number;

  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
    this.maxBits = bytes.length * 8;
  }

  get exhausted(): boolean {
    return this.bitPos >= this.maxBits;
  }

  readBit(): number | null {
    if (this.bitPos >= this.maxBits) return null;
    const byteIdx = this.bitPos >>> 3;
    const shift = 7 - (this.bitPos & 7);
    this.bitPos++;
    return (this.bytes[byteIdx] >>> shift) & 1;
  }

  readUint(numBits: number): number | null {
    let val = 0;
    for (let k = 0; k < numBits; k++) {
      const b = this.readBit();
      if (b === null) return null;
      val = (val << 1) | b;
    }
    return val;
  }
}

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
  readonly totalL1Tiles: number;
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

export function getTileMacroTreeRange(
  tileIndex: number,
  totalL1Tiles: number,
  totalMacroTrees: number,
): readonly [number, number] {
  const start = Math.floor((tileIndex * totalMacroTrees) / totalL1Tiles);
  const end = Math.floor(((tileIndex + 1) * totalMacroTrees) / totalL1Tiles);
  return [start, end];
}

/**
 * Gathers all wavelet plane index pointers for `tileIndex` in Luma-first perceptual order:
 * All Luma trees (`4` per Macro-Tree) first, followed by Chroma `a` and `b` trees (`1` each per Macro-Tree).
 */
function buildTileNodeMapping(
  spec: MacroTreeSliceSpec,
  tileIndex: number,
): {
  readonly topo: TreeTopology;
  readonly numTrees: number;
  readonly planeIdPerTree: Uint8Array; // 0 = L, 1 = A, 2 = B
  readonly planeIndices: Int32Array;   // length = numTrees * nodesPerTree
} {
  const topo = getTreeTopology(spec.levels);
  const { gridW, totalMacroTrees } = getMacroTreeGrid(spec);
  const [mtStart, mtEnd] = getTileMacroTreeRange(tileIndex, spec.totalL1Tiles, totalMacroTrees);
  const mtCount = Math.max(0, mtEnd - mtStart);
  const treesPerMt = spec.color ? 6 : 4;
  const numTrees = mtCount * treesPerMt;

  const planeIdPerTree = new Uint8Array(numTrees);
  const planeIndices = new Int32Array(numTrees * topo.nodesPerTree);

  let tCursor = 0;
  // Pass 1: All Luma trees (4 per Macro-Tree) so luminance edges always get top bitplane priority
  for (let mt = mtStart; mt < mtEnd; mt++) {
    const gx = mt % gridW;
    const gy = Math.floor(mt / gridW);
    for (let dy = 0; dy < 2; dy++) {
      for (let dx = 0; dx < 2; dx++) {
        planeIdPerTree[tCursor] = 0;
        buildTreePlaneIndices(
          topo,
          spec.width,
          spec.height,
          gx * 2 + dx,
          gy * 2 + dy,
          planeIndices,
          tCursor * topo.nodesPerTree,
        );
        tCursor++;
      }
    }
  }

  // Pass 2: Chroma A & B trees (1 each per Macro-Tree)
  if (spec.color) {
    const cw = spec.width >> 1;
    const ch = spec.height >> 1;
    for (let mt = mtStart; mt < mtEnd; mt++) {
      const gx = mt % gridW;
      const gy = Math.floor(mt / gridW);
      planeIdPerTree[tCursor] = 1;
      buildTreePlaneIndices(topo, cw, ch, gx, gy, planeIndices, tCursor * topo.nodesPerTree);
      tCursor++;

      planeIdPerTree[tCursor] = 2;
      buildTreePlaneIndices(topo, cw, ch, gx, gy, planeIndices, tCursor * topo.nodesPerTree);
      tCursor++;
    }
  }

  return { topo, numTrees, planeIdPerTree, planeIndices };
}

function quantizeTileMaxScale(maxAbs: number): number {
  if (maxAbs < 0.6) return 0; // all-zero flat tile
  // Log-quantize maxAbs in [0.6 .. 2048] into [1 .. 255]
  const norm = Math.log2(Math.min(2048, maxAbs) / 0.6) / Math.log2(2048 / 0.6);
  return Math.max(1, Math.min(255, Math.round(1 + norm * 254)));
}

function dequantizeTileMaxScale(code: number): number {
  if (code <= 0) return 0;
  const norm = (code - 1) / 254;
  return 0.6 * Math.pow(2048 / 0.6, norm);
}

/**
 * Encodes a spatial tile's AC wavelet trees into `packetByteLen` (`52` or `24`) bytes AND writes
 * the exact TX-reconstructed quantized coefficients into `reconL / reconA / reconB` so L2
 * computes the exact quantization residual.
 */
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
  color: boolean,
): VirtualSuperForest {
  const totalReal = numTrees * topo.nodesPerTree;
  const lumaTrees = color ? Math.round((numTrees * 4) / 6) : numTrees;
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

export function encodeL1TilePacket(
  spec: MacroTreeSliceSpec,
  tileIndex: number,
  packetByteLen: number,
  waveL: Float32Array,
  waveA: Float32Array | null,
  waveB: Float32Array | null,
  reconL: Float32Array,
  reconA: Float32Array | null,
  reconB: Float32Array | null,
): Uint8Array {
  const packer = new BitPacker(packetByteLen);
  const { topo, numTrees, planeIdPerTree, planeIndices } = buildTileNodeMapping(spec, tileIndex);
  if (numTrees === 0) return packer.bytes;

  const totalNodes = numTrees * topo.nodesPerTree;
  const vals = new Float32Array(totalNodes);
  const planes = [waveL, waveA ?? waveL, waveB ?? waveL];

  for (let t = 0; t < numTrees; t++) {
    const srcPlane = planes[planeIdPerTree[t]];
    const base = t * topo.nodesPerTree;
    for (let i = 0; i < topo.nodesPerTree; i++) {
      vals[base + i] = srcPlane[planeIndices[base + i]];
    }
  }

  const forest = buildVirtualSuperForest(topo, numTrees, spec.color);
  const maxDescAbs = new Float32Array(totalNodes);
  const maxSubAbs = new Float32Array(totalNodes + forest.totalVirtualNodes);

  for (let t = 0; t < numTrees; t++) {
    const base = t * topo.nodesPerTree;
    for (let i = topo.nodesPerTree - 1; i >= 0; i--) {
      const fc = topo.firstChild[i];
      let desc = 0;
      if (fc >= 0) {
        for (let c = 0; c < 4; c++) {
          const cs = maxSubAbs[base + fc + c];
          if (cs > desc) desc = cs;
        }
      }
      maxDescAbs[base + i] = desc;
      maxSubAbs[base + i] = Math.max(Math.abs(vals[base + i]), desc);
    }
  }
  // Bottom-up maxSubAbs for virtual binary super-nodes (created bottom-up so index order is topological!)
  for (let v = 0; v < forest.totalVirtualNodes; v++) {
    const lc = forest.leftChild[v];
    const rc = forest.rightChild[v];
    maxSubAbs[totalNodes + v] = Math.max(maxSubAbs[lc], rc >= 0 ? maxSubAbs[rc] : 0);
  }

  const reconMag = new Float32Array(totalNodes);
  const reconSign = new Int8Array(totalNodes);
  runEzbcEncode(packer, topo, totalNodes, forest, vals, maxSubAbs, maxDescAbs, reconMag, reconSign);

  const dstPlanes = [reconL, reconA ?? reconL, reconB ?? reconL];
  for (let t = 0; t < numTrees; t++) {
    const dstPlane = dstPlanes[planeIdPerTree[t]];
    const base = t * topo.nodesPerTree;
    for (let i = 0; i < topo.nodesPerTree; i++) {
      const g = base + i;
      if (reconSign[g] !== 0) {
        dstPlane[planeIndices[g]] = reconSign[g] * reconMag[g];
      }
    }
  }

  return packer.bytes;
}

function runEzbcEncode(
  packer: BitPacker,
  topo: TreeTopology,
  totalRealNodes: number,
  forest: VirtualSuperForest,
  vals: Float32Array,
  maxSubAbs: Float32Array,
  maxDescAbs: Float32Array,
  reconMag: Float32Array,
  reconSign: Int8Array,
): void {
  let maxAbs = 0;
  for (let i = 0; i < vals.length; i++) {
    const a = Math.abs(vals[i]);
    if (a > maxAbs) maxAbs = a;
  }
  const scaleCode = quantizeTileMaxScale(maxAbs);
  packer.writeUint(scaleCode, 8);
  if (scaleCode === 0) return;

  const quantMax = dequantizeTileMaxScale(scaleCode);
  let queue: QueueEntry[] = [...forest.initialRoots];
  const lsp: number[] = [];

  let thresh = quantMax * 0.5;
  for (let pass = 0; pass < 11 && !packer.full && thresh >= 0.25; pass++) {
    const prevLspLen = lsp.length;
    const nextQueue: QueueEntry[] = [];

    for (let q = 0; q < queue.length; q++) {
      if (packer.full) break;
      const item = queue[q];
      const g = item.gNode;

      if (item.kind === 3) {
        // Virtual super-node: 1 bit prunes or splits into 2 child branches!
        const subSig = maxSubAbs[g] >= thresh ? 1 : 0;
        if (!packer.writeBit(subSig)) break;
        if (subSig) {
          const v = g - totalRealNodes;
          queue.push(
            { gNode: forest.leftChild[v], kind: forest.leftKind[v] as 0 | 3 },
            { gNode: forest.rightChild[v], kind: forest.rightKind[v] as 0 | 3 },
          );
        } else {
          nextQueue.push(item);
        }
      } else if (item.kind === 1) {
        const sig = Math.abs(vals[g]) >= thresh ? 1 : 0;
        if (!packer.writeBit(sig)) break;
        if (sig) {
          const sgn = vals[g] >= 0 ? 1 : 0;
          if (!packer.writeBit(sgn)) break;
          reconSign[g] = sgn ? 1 : -1;
          reconMag[g] = 1.38 * thresh;
          lsp.push(g);
        } else {
          nextQueue.push(item);
        }
      } else if (item.kind === 0) {
        const subSig = maxSubAbs[g] >= thresh ? 1 : 0;
        if (!packer.writeBit(subSig)) break;
        if (!subSig) {
          nextQueue.push(item);
          continue;
        }
        const selfSig = Math.abs(vals[g]) >= thresh ? 1 : 0;
        if (!packer.writeBit(selfSig)) break;
        if (selfSig) {
          const sgn = vals[g] >= 0 ? 1 : 0;
          if (!packer.writeBit(sgn)) break;
          reconSign[g] = sgn ? 1 : -1;
          reconMag[g] = 1.38 * thresh;
          lsp.push(g);
        } else {
          nextQueue.push({ gNode: g, kind: 1 });
        }
        const localIdx = g % topo.nodesPerTree;
        const fc = topo.firstChild[localIdx];
        if (fc >= 0) {
          const descSig = maxDescAbs[g] >= thresh ? 1 : 0;
          if (!packer.writeBit(descSig)) break;
          if (descSig) {
            const base = g - localIdx;
            queue.push(
              { gNode: base + fc, kind: 0 },
              { gNode: base + fc + 1, kind: 0 },
              { gNode: base + fc + 2, kind: 0 },
              { gNode: base + fc + 3, kind: 0 },
            );
          } else {
            nextQueue.push({ gNode: g, kind: 2 });
          }
        }
      } else {
        const descSig = maxDescAbs[g] >= thresh ? 1 : 0;
        if (!packer.writeBit(descSig)) break;
        if (descSig) {
          const localIdx = g % topo.nodesPerTree;
          const fc = topo.firstChild[localIdx];
          const base = g - localIdx;
          queue.push(
            { gNode: base + fc, kind: 0 },
            { gNode: base + fc + 1, kind: 0 },
            { gNode: base + fc + 2, kind: 0 },
            { gNode: base + fc + 3, kind: 0 },
          );
        } else {
          nextQueue.push(item);
        }
      }
    }

    for (let k = 0; k < prevLspLen; k++) {
      if (packer.full) break;
      const g = lsp[k];
      const hi = Math.abs(vals[g]) >= reconMag[g] ? 1 : 0;
      if (!packer.writeBit(hi)) break;
      reconMag[g] += (hi ? 0.45 : -0.32) * thresh;
    }

    queue = nextQueue;
    thresh *= 0.5;
  }
}

/**
 * Decodes a received CRC-verified L1 tile packet directly into `outWaveL / outWaveA / outWaveB`
 * and marks its Macro-Trees valid in `validMacroTrees`.
 */
export function decodeL1TilePacket(
  spec: MacroTreeSliceSpec,
  tileIndex: number,
  packetBytes: Uint8Array,
  outWaveL: Float32Array,
  outWaveA: Float32Array | null,
  outWaveB: Float32Array | null,
  validMacroTrees: Uint8Array,
): void {
  const { totalMacroTrees } = getMacroTreeGrid(spec);
  const [mtStart, mtEnd] = getTileMacroTreeRange(tileIndex, spec.totalL1Tiles, totalMacroTrees);
  for (let mt = mtStart; mt < mtEnd; mt++) {
    validMacroTrees[mt] = 1;
  }

  const unpacker = new BitUnpacker(packetBytes);
  const { topo, numTrees, planeIdPerTree, planeIndices } = buildTileNodeMapping(spec, tileIndex);
  if (numTrees === 0) return;

  const scaleCode = unpacker.readUint(8);
  if (scaleCode === null || scaleCode === 0) return;
  const quantMax = dequantizeTileMaxScale(scaleCode);

  const totalRealNodes = numTrees * topo.nodesPerTree;
  const forest = buildVirtualSuperForest(topo, numTrees, spec.color);
  const reconMag = new Float32Array(totalRealNodes);
  const reconSign = new Int8Array(totalRealNodes);

  let queue: QueueEntry[] = [...forest.initialRoots];
  const lsp: number[] = [];

  let thresh = quantMax * 0.5;
  for (let pass = 0; pass < 11 && !unpacker.exhausted && thresh >= 0.25; pass++) {
    const prevLspLen = lsp.length;
    const nextQueue: QueueEntry[] = [];

    for (let q = 0; q < queue.length; q++) {
      if (unpacker.exhausted) break;
      const item = queue[q];
      const g = item.gNode;

      if (item.kind === 3) {
        const subSig = unpacker.readBit();
        if (subSig === null) break;
        if (subSig) {
          const v = g - totalRealNodes;
          queue.push(
            { gNode: forest.leftChild[v], kind: forest.leftKind[v] as 0 | 3 },
            { gNode: forest.rightChild[v], kind: forest.rightKind[v] as 0 | 3 },
          );
        } else {
          nextQueue.push(item);
        }
      } else if (item.kind === 1) {
        const sig = unpacker.readBit();
        if (sig === null) break;
        if (sig) {
          const sgn = unpacker.readBit();
          if (sgn === null) break;
          reconSign[g] = sgn ? 1 : -1;
          reconMag[g] = 1.38 * thresh;
          lsp.push(g);
        } else {
          nextQueue.push(item);
        }
      } else if (item.kind === 0) {
        const subSig = unpacker.readBit();
        if (subSig === null) break;
        if (!subSig) {
          nextQueue.push(item);
          continue;
        }
        const selfSig = unpacker.readBit();
        if (selfSig === null) break;
        if (selfSig) {
          const sgn = unpacker.readBit();
          if (sgn === null) break;
          reconSign[g] = sgn ? 1 : -1;
          reconMag[g] = 1.38 * thresh;
          lsp.push(g);
        } else {
          nextQueue.push({ gNode: g, kind: 1 });
        }
        const localIdx = g % topo.nodesPerTree;
        const fc = topo.firstChild[localIdx];
        if (fc >= 0) {
          const descSig = unpacker.readBit();
          if (descSig === null) break;
          if (descSig) {
            const base = g - localIdx;
            queue.push(
              { gNode: base + fc, kind: 0 },
              { gNode: base + fc + 1, kind: 0 },
              { gNode: base + fc + 2, kind: 0 },
              { gNode: base + fc + 3, kind: 0 },
            );
          } else {
            nextQueue.push({ gNode: g, kind: 2 });
          }
        }
      } else {
        const descSig = unpacker.readBit();
        if (descSig === null) break;
        if (descSig) {
          const localIdx = g % topo.nodesPerTree;
          const fc = topo.firstChild[localIdx];
          const base = g - localIdx;
          queue.push(
            { gNode: base + fc, kind: 0 },
            { gNode: base + fc + 1, kind: 0 },
            { gNode: base + fc + 2, kind: 0 },
            { gNode: base + fc + 3, kind: 0 },
          );
        } else {
          nextQueue.push(item);
        }
      }
    }

    for (let k = 0; k < prevLspLen; k++) {
      if (unpacker.exhausted) break;
      const g = lsp[k];
      const hi = unpacker.readBit();
      if (hi === null) break;
      reconMag[g] += (hi ? 0.45 : -0.32) * thresh;
    }

    queue = nextQueue;
    thresh *= 0.5;
  }

  const dstPlanes = [outWaveL, outWaveA ?? outWaveL, outWaveB ?? outWaveL];
  for (let t = 0; t < numTrees; t++) {
    const dstPlane = dstPlanes[planeIdPerTree[t]];
    const base = t * topo.nodesPerTree;
    for (let i = 0; i < topo.nodesPerTree; i++) {
      const g = base + i;
      if (reconSign[g] !== 0) {
        dstPlane[planeIndices[g]] = reconSign[g] * reconMag[g];
      }
    }
  }
}
