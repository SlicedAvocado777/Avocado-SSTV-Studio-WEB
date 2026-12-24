/**
 * Avoxa read-only diagnostic harness (does NOT modify src/dsp/avoxa/*).
 *
 * Produces PNG comparison sheets + console metrics:
 *   fig1_layers.png   — M24 layer anatomy (L0 / L0+L1 / L0+L1+L2 + L1 CRC map) under Scenario A & B
 *   fig2_dx.png       — PD120 vs M24 vs M36 DX, Robot36 vs XS6 vs XS12 DX under Scenario A & B
 *   fig3_photo.png    — real photo fixtures (pd120.rgb / robot_36.rgb) under Clean / A / B
 *   fig4_whatif.png   — retained-state counterfactuals (no core change) to validate candidate fixes
 *   5 (console only)  — multi-seed regression table: a single fading seed is NOT representative, so judge PHY / DX changes here
 *
 * Run:
 *   npx esbuild scripts/avoxa_diag.ts --bundle --platform=node --format=esm \
 *     --outfile=.diag/avoxa/diag.mjs --log-level=warning && node .diag/avoxa/diag.mjs
 * Options: --out <dir> (default .diag/avoxa)   --only 1,2,3,4,5   --seeds <n> (fig 5, default 6)   --modes <id,id> (fig 5)
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  AVOXA_DATA_SYMBOLS,
  AVOXA_SOFT_DIMS_PER_FRAME,
  computeImagePsnr,
  computeImageSsim,
  decodeAvoxaOffline,
  decodeSstvOffline,
  demapSoftAnalogSymbols,
  encodeAvoxa,
  encodeSstv,
  forwardWavelet2D,
  getAvoxaFrameSchedule,
  getAvoxaModeById,
  getAvoxaModeByWireIndex,
  getMacroTreeGrid,
  getModeById,
  imageToOklabPlanes,
  passbandAudioToBaseband,
  receiveAvoxaBaseband,
  reconstructAvoxaImage,
  simulateImpairedChannel,
} from '../src/dsp';
import type {
  AvoxaDecodedFrame,
  AvoxaModeId,
  AvoxaWaveletRetainedState,
  ChannelImpairmentConfig,
  ImageBuffer,
} from '../src/dsp';

const SR = 48000;
const argv = process.argv.slice(2);
const argVal = (k: string): string | undefined => {
  const i = argv.indexOf(k);
  return i >= 0 ? argv[i + 1] : undefined;
};
const OUT_DIR = path.resolve(argVal('--out') ?? '.diag/avoxa');
const ONLY = new Set((argVal('--only') ?? '1,2,3,4,5').split(',').map((s) => Number(s.trim())));
fs.mkdirSync(OUT_DIR, { recursive: true });

// ============================================================================
// Scenarios (mirrors tests/avoxa_benchmark.test.ts; B uses +14 dB per review request)
// ============================================================================
const SCEN: Record<'clean' | 'A' | 'B', { label: string; cfg: ChannelImpairmentConfig }> = {
  clean: { label: 'CLEAN +22DB SSB', cfg: { seed: 100, snrDb3kHz: 22, ssbPassbandFilter: true } },
  A: {
    label: 'SCEN A +9DB QSB/QRN',
    cfg: {
      seed: 202,
      snrDb3kHz: 9,
      frequencyOffsetHz: 60,
      clockDriftPpm: 120,
      ssbPassbandFilter: true,
      fading: { secondPathGainLinear: 0.42, delayMs: 1.0, dopplerHz: 0.35 },
      qrn: { ratePerSec: 0.35, durationMs: 12, impulseRmsMultiplier: 4.5 },
    },
  },
  B: {
    label: 'SCEN B +14DB ACOUSTIC',
    cfg: {
      seed: 404,
      snrDb3kHz: 14,
      frequencyOffsetHz: 80,
      clockDriftPpm: -150,
      ssbPassbandFilter: true,
      acoustic: { echoes: [[4.5, 0.35], [14.0, 0.22]], speakerThd: 0.04, bassRollOffHz: 450, phoneAgc: true },
    },
  },
};
type ScenKey = keyof typeof SCEN;

// ============================================================================
// Minimal PNG encoder + 5x7 bitmap font canvas
// ============================================================================
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type: string, data: Uint8Array): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), Buffer.from(data)]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function writePng(file: string, w: number, h: number, rgb: Uint8Array): void {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    Buffer.from(rgb.buffer, rgb.byteOffset + y * w * 3, w * 3).copy(raw, y * (w * 3 + 1) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw, { level: 6 })),
    pngChunk('IEND', new Uint8Array(0)),
  ]);
  fs.writeFileSync(file, png);
}

const FONT: Record<string, number[]> = {
  A: [14, 17, 17, 31, 17, 17, 17], B: [30, 17, 17, 30, 17, 17, 30], C: [14, 17, 16, 16, 16, 17, 14],
  D: [30, 17, 17, 17, 17, 17, 30], E: [31, 16, 16, 30, 16, 16, 31], F: [31, 16, 16, 30, 16, 16, 16],
  G: [14, 17, 16, 23, 17, 17, 15], H: [17, 17, 17, 31, 17, 17, 17], I: [14, 4, 4, 4, 4, 4, 14],
  J: [7, 2, 2, 2, 2, 18, 12], K: [17, 18, 20, 24, 20, 18, 17], L: [16, 16, 16, 16, 16, 16, 31],
  M: [17, 27, 21, 21, 17, 17, 17], N: [17, 17, 25, 21, 19, 17, 17], O: [14, 17, 17, 17, 17, 17, 14],
  P: [30, 17, 17, 30, 16, 16, 16], Q: [14, 17, 17, 17, 21, 18, 13], R: [30, 17, 17, 30, 20, 18, 17],
  S: [15, 16, 16, 14, 1, 1, 30], T: [31, 4, 4, 4, 4, 4, 4], U: [17, 17, 17, 17, 17, 17, 14],
  V: [17, 17, 17, 17, 17, 10, 4], W: [17, 17, 17, 21, 21, 21, 10], X: [17, 17, 10, 4, 10, 17, 17],
  Y: [17, 17, 17, 10, 4, 4, 4], Z: [31, 1, 2, 4, 8, 16, 31],
  '0': [14, 17, 19, 21, 25, 17, 14], '1': [4, 12, 4, 4, 4, 4, 14], '2': [14, 17, 1, 2, 4, 8, 31],
  '3': [31, 2, 4, 2, 1, 17, 14], '4': [2, 6, 10, 18, 31, 2, 2], '5': [31, 16, 30, 1, 1, 17, 14],
  '6': [6, 8, 16, 30, 17, 17, 14], '7': [31, 1, 2, 4, 8, 8, 8], '8': [14, 17, 17, 14, 17, 17, 14],
  '9': [14, 17, 17, 15, 1, 2, 12],
  ' ': [0, 0, 0, 0, 0, 0, 0], '.': [0, 0, 0, 0, 0, 12, 12], ',': [0, 0, 0, 0, 12, 4, 8],
  ':': [0, 12, 12, 0, 12, 12, 0], '-': [0, 0, 0, 31, 0, 0, 0], '+': [0, 4, 4, 31, 4, 4, 0],
  '/': [1, 1, 2, 4, 8, 16, 16], '(': [2, 4, 8, 8, 8, 4, 2], ')': [8, 4, 2, 2, 2, 4, 8],
  '=': [0, 0, 31, 0, 31, 0, 0], '%': [24, 25, 2, 4, 8, 19, 3], '#': [10, 10, 31, 10, 31, 10, 10],
  '[': [14, 8, 8, 8, 8, 8, 14], ']': [14, 2, 2, 2, 2, 2, 14], '>': [8, 4, 2, 1, 2, 4, 8],
  '<': [2, 4, 8, 16, 8, 4, 2], '_': [0, 0, 0, 0, 0, 0, 31], '|': [4, 4, 4, 4, 4, 4, 4],
};

class Canvas {
  readonly data: Uint8Array;
  constructor(readonly w: number, readonly h: number, bg = 22) {
    this.data = new Uint8Array(w * h * 3).fill(bg);
  }
  px(x: number, y: number, c: readonly number[]): void {
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return;
    const i = (y * this.w + x) * 3;
    this.data[i] = c[0];
    this.data[i + 1] = c[1];
    this.data[i + 2] = c[2];
  }
  text(s: string, x: number, y: number, scale = 2, c: readonly number[] = [235, 235, 235]): void {
    let cx = x;
    for (const ch of s.toUpperCase()) {
      const g = FONT[ch] ?? FONT[' '];
      for (let ry = 0; ry < 7; ry++)
        for (let rx = 0; rx < 5; rx++)
          if ((g[ry] >> (4 - rx)) & 1)
            for (let sy = 0; sy < scale; sy++) for (let sx = 0; sx < scale; sx++) this.px(cx + rx * scale + sx, y + ry * scale + sy, c);
      cx += 6 * scale;
    }
  }
  blit(img: ImageBuffer, x0: number, y0: number, tw: number, th: number): void {
    for (let y = 0; y < th; y++) {
      const sy = Math.min(img.height - 1, Math.floor((y * img.height) / th));
      for (let x = 0; x < tw; x++) {
        const sx = Math.min(img.width - 1, Math.floor((x * img.width) / tw));
        const s = (sy * img.width + sx) * 4;
        this.px(x0 + x, y0 + y, [img.data[s], img.data[s + 1], img.data[s + 2]]);
      }
    }
  }
}

interface Cell {
  readonly img: ImageBuffer | null;
  readonly lines: readonly string[];
}
interface GridRow {
  readonly label: string;
  readonly cells: readonly Cell[];
}
function renderGrid(file: string, title: string, rows: readonly GridRow[], cellW: number, cellH: number, notes: string[] = []): void {
  const pad = 10;
  const lineH = 18;
  const maxLines = Math.max(1, ...rows.flatMap((r) => r.cells.map((c) => c.lines.length)));
  const cols = Math.max(...rows.map((r) => r.cells.length));
  const labelH = maxLines * lineH + 6;
  const rowHdr = 30;
  const titleH = 44 + notes.length * lineH;
  const W = pad + cols * (cellW + pad);
  const H = titleH + rows.length * (rowHdr + labelH + cellH + pad) + pad;
  const cv = new Canvas(W, H);
  cv.text(title, pad, 10, 3, [255, 220, 120]);
  notes.forEach((n, i) => cv.text(n, pad, 44 + i * lineH, 2, [170, 200, 230]));
  let y = titleH;
  for (const row of rows) {
    cv.text(row.label, pad, y + 6, 3, [140, 230, 160]);
    y += rowHdr;
    row.cells.forEach((cell, ci) => {
      const x = pad + ci * (cellW + pad);
      cell.lines.forEach((ln, li) => cv.text(ln, x, y + li * lineH, 2, li === 0 ? [255, 255, 255] : [200, 200, 200]));
      if (cell.img) {
        const s = Math.min(cellW / cell.img.width, cellH / cell.img.height);
        cv.blit(cell.img, x, y + labelH, Math.round(cell.img.width * s), Math.round(cell.img.height * s));
      } else {
        cv.text('DECODE FAILED', x + 20, y + labelH + cellH / 2, 3, [255, 80, 80]);
      }
    });
    y += labelH + cellH + pad;
  }
  writePng(file, W, H, cv.data);
  console.log(`  -> wrote ${path.relative(process.cwd(), file)} (${W}x${H})`);
}

// ============================================================================
// Test images
// ============================================================================
const GLYPHS: Record<string, readonly number[]> = {
  A: [14, 17, 17, 31, 17, 17, 17], B: [30, 17, 17, 30, 17, 17, 30], D: [30, 17, 17, 17, 17, 17, 30],
  E: [31, 16, 16, 30, 16, 16, 31], L: [16, 16, 16, 16, 16, 16, 31], O: [14, 17, 17, 17, 17, 17, 14],
  Q: [14, 17, 17, 17, 21, 18, 13], S: [15, 16, 16, 14, 1, 1, 30], V: [17, 17, 17, 17, 17, 10, 4],
  X: [17, 17, 10, 4, 10, 17, 17], '2': [14, 17, 1, 6, 8, 16, 31], '3': [31, 2, 4, 6, 1, 17, 14],
  '7': [31, 1, 2, 4, 8, 8, 8], ' ': [0, 0, 0, 0, 0, 0, 0],
};
interface Box { x0: number; y0: number; x1: number; y1: number }
const CALLSIGN = 'AVOXA DE BV2AVO 73';
function callsignBox(w: number, h: number): Box {
  const s = Math.max(2, Math.round(w / 150));
  const x0 = Math.round(w * 0.04);
  const y0 = Math.round(h * 0.06);
  return { x0: x0 - 1, y0: y0 - 1, x1: Math.min(w, x0 + CALLSIGN.length * 6 * s + 1), y1: Math.min(h, y0 + 7 * s + 1) };
}
function drawText(data: Uint8ClampedArray, w: number, h: number, text: string, x0: number, y0: number, scale: number): void {
  let cx = x0;
  for (const ch of text) {
    const rows = GLYPHS[ch] ?? GLYPHS[' '];
    for (let ry = 0; ry < 7; ry++)
      for (let rx = 0; rx < 5; rx++)
        if ((rows[ry] >>> (4 - rx)) & 1)
          for (let sy = -1; sy <= scale; sy++)
            for (let sx = -1; sx <= scale; sx++) {
              const px = cx + rx * scale + sx;
              const py = y0 + ry * scale + sy;
              if (px < 0 || px >= w || py < 0 || py >= h) continue;
              const core = sx >= 0 && sx < scale && sy >= 0 && sy < scale;
              const i = (py * w + px) * 4;
              if (core) { data[i] = 250; data[i + 1] = 248; data[i + 2] = 235; }
              else if (data[i] > 40) { data[i] = 22; data[i + 1] = 24; data[i + 2] = 28; }
            }
    cx += 6 * scale;
  }
}
/** Verbatim copy of generateRealisticQslScene() from tests/avoxa_benchmark.test.ts (cannot import: file runs vitest describe()). */
function qslScene(width: number, height: number): ImageBuffer {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    const ny = y / Math.max(1, height - 1);
    for (let x = 0; x < width; x++) {
      const nx = x / Math.max(1, width - 1);
      let r = 28 + 195 * Math.pow(ny, 1.35) + 25 * Math.sin(nx * Math.PI);
      let g = 48 + 120 * Math.pow(ny, 1.1) + 20 * (1 - nx);
      let b = 125 + 65 * (1 - ny) - 55 * Math.pow(ny, 1.6);
      const dx = (nx - 0.72) * (width / height);
      const dy = ny - 0.34;
      const dist = Math.hypot(dx, dy);
      if (dist < 0.13) {
        const glow = Math.cos((dist / 0.13) * Math.PI * 0.5);
        r = r * (1 - glow) + 252 * glow; g = g * (1 - glow) + 225 * glow; b = b * (1 - glow) + 120 * glow;
      } else if (dist > 0.16 && dist < 0.21) {
        const ring = Math.sin(((dist - 0.16) / 0.05) * Math.PI);
        const wv = 0.55 * ring * ring;
        r = r * (1 - wv) + 242 * wv; g = g * (1 - wv) + 236 * wv; b = b * (1 - wv) + 215 * wv;
      }
      const ridge1 = 0.62 + 0.08 * Math.sin(nx * 7.2 + 0.5) + 0.04 * Math.cos(nx * 15.0);
      const ridge2 = 0.74 + 0.05 * Math.cos(nx * 9.5 - 1.1) + 0.025 * Math.sin(nx * 21.0);
      if (ny > ridge1) { r = 52 + 35 * (ny - ridge1); g = 76 + 38 * (1 - nx); b = 68 + 30 * nx; }
      if (ny > ridge2) { r = 32 + 24 * nx; g = 46 + 28 * ny; b = 42; }
      if (ny > 0.86) {
        if (nx < 0.55) {
          const sw = Math.floor((nx / 0.55) * 6);
          const pal = [[225, 55, 55], [230, 185, 45], [60, 185, 85], [55, 175, 215], [75, 95, 215], [235, 235, 235]];
          [r, g, b] = pal[Math.min(5, sw)];
        } else {
          const u = (nx - 0.55) / 0.45;
          const v = 25 + 215 * (0.5 + 0.5 * Math.cos(2 * Math.PI * (4 * u + 8 * u * u)));
          r = v; g = v; b = v;
        }
      }
      const i = (y * width + x) * 4;
      data[i] = Math.max(0, Math.min(255, Math.round(r)));
      data[i + 1] = Math.max(0, Math.min(255, Math.round(g)));
      data[i + 2] = Math.max(0, Math.min(255, Math.round(b)));
      data[i + 3] = 255;
    }
  }
  const fs2 = Math.max(2, Math.round(width / 150));
  drawText(data, width, height, CALLSIGN, Math.round(width * 0.04), Math.round(height * 0.06), fs2);
  drawText(data, width, height, 'QSL SSB 73', Math.round(width * 0.04), Math.round(height * 0.16) + fs2 * 5, fs2);
  return { width, height, data };
}
function loadRgb(file: string, w: number, h: number): ImageBuffer {
  const rgb = fs.readFileSync(path.resolve('tests/fixtures', file));
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0, j = 0; j < w * h * 4; i += 3, j += 4) {
    data[j] = rgb[i]; data[j + 1] = rgb[i + 1]; data[j + 2] = rgb[i + 2]; data[j + 3] = 255;
  }
  return { width: w, height: h, data };
}
function cropRows(img: ImageBuffer, y0: number, h: number): ImageBuffer {
  const data = new Uint8ClampedArray(img.width * h * 4);
  data.set(img.data.subarray(y0 * img.width * 4, (y0 + h) * img.width * 4));
  return { width: img.width, height: h, data };
}

// ============================================================================
// Metrics
// ============================================================================
function oklab(r: number, g: number, b: number): [number, number, number] {
  const lin = (v: number) => { const s = v / 255; return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4); };
  const lr = lin(r), lg = lin(g), lb = lin(b);
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}
/** Flat-region mask: reference luma range inside 9x9 window < 5 (sky / smooth backgrounds). */
const FLAT_CACHE = new WeakMap<ImageBuffer, Uint8Array>();
function flatMask(ref: ImageBuffer): Uint8Array {
  const hit = FLAT_CACHE.get(ref);
  if (hit) return hit;
  const { width: w, height: h, data } = ref;
  const Y = new Float32Array(w * h);
  for (let p = 0; p < w * h; p++) Y[p] = 0.299 * data[p * 4] + 0.587 * data[p * 4 + 1] + 0.114 * data[p * 4 + 2];
  const m = new Uint8Array(w * h);
  for (let y = 4; y < h - 4; y++)
    for (let x = 4; x < w - 4; x++) {
      let lo = 1e9, hi = -1e9;
      for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) { const v = Y[(y + dy) * w + x + dx]; if (v < lo) lo = v; if (v > hi) hi = v; }
      m[y * w + x] = hi - lo < 5 ? 1 : 0;
    }
  FLAT_CACHE.set(ref, m);
  return m;
}
/** RMS chroma error (OKLab a/b, x100) in flat regions = "purple/green blotch" score. */
function flatChromaErr(ref: ImageBuffer, test: ImageBuffer): number {
  if (ref.width !== test.width || ref.height !== test.height) return NaN;
  const m = flatMask(ref);
  let s = 0, n = 0;
  for (let p = 0; p < m.length; p++) {
    if (!m[p]) continue;
    const a = oklab(ref.data[p * 4], ref.data[p * 4 + 1], ref.data[p * 4 + 2]);
    const b = oklab(test.data[p * 4], test.data[p * 4 + 1], test.data[p * 4 + 2]);
    s += (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
    n++;
  }
  return n ? 100 * Math.sqrt(s / n) : NaN;
}
/** Luma PSNR inside the callsign bounding box (text legibility proxy). */
function boxPsnr(ref: ImageBuffer, test: ImageBuffer, box: Box): number {
  if (ref.width !== test.width || ref.height !== test.height) return NaN;
  let s = 0, n = 0;
  for (let y = box.y0; y < box.y1; y++)
    for (let x = box.x0; x < box.x1; x++) {
      const i = (y * ref.width + x) * 4;
      const a = 0.299 * ref.data[i] + 0.587 * ref.data[i + 1] + 0.114 * ref.data[i + 2];
      const b = 0.299 * test.data[i] + 0.587 * test.data[i + 1] + 0.114 * test.data[i + 2];
      s += (a - b) ** 2; n++;
    }
  return 10 * Math.log10((255 * 255) / Math.max(1e-9, s / n));
}
const f1 = (v: number) => (Number.isFinite(v) ? v.toFixed(1) : '--');

// ============================================================================
// Avoxa helpers on retained state (read-only reconstruction variants)
// ============================================================================
function variantL0Only(st: AvoxaWaveletRetainedState): AvoxaWaveletRetainedState {
  return {
    ...st,
    l1WaveletL: new Float32Array(st.l1WaveletL.length),
    l1WaveletA: st.l1WaveletA ? new Float32Array(st.l1WaveletA.length) : null,
    l1WaveletB: st.l1WaveletB ? new Float32Array(st.l1WaveletB.length) : null,
    validMacroTrees: new Uint8Array(st.validMacroTrees.length),
  };
}
function variantL0L1(st: AvoxaWaveletRetainedState): AvoxaWaveletRetainedState {
  return { ...st, l2ReceivedMask: new Uint8Array(st.l2ReceivedMask.length) };
}
/** Red-tints macro-trees whose L1 tile failed CRC. */
function tileMapOverlay(img: ImageBuffer, st: AvoxaWaveletRetainedState, levels: number): ImageBuffer {
  const mp = 1 << (levels + 1);
  const gw = img.width / mp;
  const out = new Uint8ClampedArray(img.data);
  for (let y = 0; y < img.height; y++)
    for (let x = 0; x < img.width; x++) {
      const mt = Math.floor(y / mp) * gw + Math.floor(x / mp);
      const i = (y * img.width + x) * 4;
      const g = 0.3 * out[i] + 0.59 * out[i + 1] + 0.11 * out[i + 2];
      const edge = x % mp === 0 || y % mp === 0;
      if (st.validMacroTrees[mt]) {
        out[i] = g * 0.55; out[i + 1] = Math.min(255, g * 0.55 + 70); out[i + 2] = g * 0.55;
      } else {
        out[i] = edge ? 255 : Math.min(255, g * 0.4 + 150); out[i + 1] = g * 0.25; out[i + 2] = g * 0.25;
      }
    }
  return { width: img.width, height: img.height, data: out };
}
function callsignTileLoss(st: AvoxaWaveletRetainedState, w: number, h: number, levels: number): string {
  const mp = 1 << (levels + 1);
  const gw = w / mp;
  const b = callsignBox(w, h);
  let tot = 0, lost = 0;
  for (let gy = Math.floor(b.y0 / mp); gy <= Math.floor((b.y1 - 1) / mp); gy++)
    for (let gx = Math.floor(b.x0 / mp); gx <= Math.floor((b.x1 - 1) / mp); gx++) {
      tot++;
      if (!st.validMacroTrees[gy * gw + gx]) lost++;
    }
  return `${lost}/${tot}`;
}

// ============================================================================
// Per-frame Post-Eq SNR: estimator vs ground truth (reference = clean loopback demod)
// ============================================================================
interface FrameStat { f: number; role: string; est: number; trueSym: number; trueAnalog: number }
interface RxDiag {
  frames: FrameStat[];
  estMeanDb: number; // what decoder reports (arithmetic mean of dB)
  estEffDb: number; // harmonic (noise-power) mean of estimator values
  trueEffDb: number; // harmonic mean of true symbol SNR
  trueAnalogEffDb: { l0: number; l2: number };
  estByFrame: Map<number, number>;
}
function rxRaw(audio: Float32Array) {
  const bb = passbandAudioToBaseband(audio, SR);
  return receiveAvoxaBaseband(bb.re, bb.im, (hdr) => {
    const m = getAvoxaModeByWireIndex(hdr.modeWireIndex);
    if (!m) return null;
    const s = getAvoxaFrameSchedule(m);
    return { totalFrames: m.totalFrames, isBeaconFrame: (f: number) => s[f]?.role === 'beacon' };
  });
}
const effDb = (v: number[]) => (v.length ? -10 * Math.log10(v.reduce((a, d) => a + Math.pow(10, -d / 10), 0) / v.length) : NaN);
function rxDiagnose(modeId: AvoxaModeId, txAudio: Float32Array, rxAudio: Float32Array): RxDiag | null {
  const ref = rxRaw(txAudio);
  const rx = rxRaw(rxAudio);
  if (!ref || !rx) return null;
  const sched = getAvoxaFrameSchedule(getAvoxaModeById(modeId));
  const refMap = new Map(ref.frames.map((b) => [b.frameIndex, b]));
  const frames: FrameStat[] = [];
  const estByFrame = new Map<number, number>();
  for (const b of rx.frames) {
    estByFrame.set(b.frameIndex, b.frameSnrDb);
    const r = refMap.get(b.frameIndex);
    if (!r) continue;
    let e = 0, p = 0;
    for (let s = 0; s < AVOXA_DATA_SYMBOLS; s++) {
      e += (b.dataRe[s] - r.dataRe[s]) ** 2 + (b.dataIm[s] - r.dataIm[s]) ** 2;
      p += r.dataRe[s] ** 2 + r.dataIm[s] ** 2;
    }
    const role = sched[b.frameIndex]?.role ?? '?';
    let trueAnalog = NaN;
    if (role === 'l0' || role === 'l2') {
      const dr = demapSoftAnalogSymbols(b.dataRe, b.dataIm, 0, AVOXA_DATA_SYMBOLS);
      const dref = demapSoftAnalogSymbols(r.dataRe, r.dataIm, 0, AVOXA_DATA_SYMBOLS);
      let ea = 0;
      for (let i = 0; i < AVOXA_SOFT_DIMS_PER_FRAME; i++) ea += (dr[i] - dref[i]) ** 2;
      // Hadamard-scrambled chunk has unit variance per real dim -> analog SNR = 1 / noiseVarPerDim
      trueAnalog = 10 * Math.log10(AVOXA_SOFT_DIMS_PER_FRAME / Math.max(1e-9, ea));
    }
    void p;
    frames.push({ f: b.frameIndex, role, est: b.frameSnrDb, trueSym: 10 * Math.log10(AVOXA_DATA_SYMBOLS / Math.max(1e-9, e)), trueAnalog });
  }
  return {
    frames,
    estMeanDb: rx.estimatedSnrDb,
    estEffDb: effDb(frames.map((x) => x.est)),
    trueEffDb: effDb(frames.map((x) => x.trueSym)),
    trueAnalogEffDb: {
      l0: effDb(frames.filter((x) => x.role === 'l0').map((x) => x.trueAnalog)),
      l2: effDb(frames.filter((x) => x.role === 'l2').map((x) => x.trueAnalog)),
    },
    estByFrame,
  };
}

/** Measured L0 coefficient error vs TX truth, per plane, vs the noise std assumed by the RX denoiser. */
function l0ErrorReport(st: AvoxaWaveletRetainedState, ref: ImageBuffer): string {
  const { width: w, height: h, levels } = st;
  const pl = imageToOklabPlanes(ref, st.color);
  forwardWavelet2D(pl.planeL, w, h, levels);
  if (pl.planeA && pl.planeB) {
    forwardWavelet2D(pl.planeA, w >> 1, h >> 1, levels);
    forwardWavelet2D(pl.planeB, w >> 1, h >> 1, levels);
  }
  const tw = w >> levels, th = h >> levels, cw = w >> (levels + 1), ch = h >> (levels + 1);
  const lumaN = tw * th, chromaN = cw * ch;
  const stat = (off: number, n: number, rowW: number, plane: Float32Array, stride: number) => {
    const errs: number[] = [];
    let wsum = 0, seen = 0;
    for (let i = 0; i < n; i++) {
      const wt = st.l0Weights[off + i];
      if (wt <= 0) continue;
      const x = i % rowW, y = Math.floor(i / rowW);
      errs.push(Math.abs(st.l0Coeffs[off + i] / wt - plane[y * stride + x]));
      wsum += wt; seen++;
    }
    errs.sort((a, b) => a - b);
    const rms = Math.sqrt(errs.reduce((a, e) => a + e * e, 0) / Math.max(1, errs.length));
    return { rms, p50: errs[Math.floor(errs.length * 0.5)] ?? 0, p99: errs[Math.floor(errs.length * 0.99)] ?? 0, avgW: wsum / Math.max(1, seen), miss: n - seen };
  };
  const L = stat(0, lumaN, tw, pl.planeL, w);
  const assumedL = st.l0Scale / Math.sqrt(Math.max(0.25, L.avgW));
  let s = `L0 luma  err rms=${L.rms.toFixed(1)} p50=${L.p50.toFixed(1)} p99=${L.p99.toFixed(1)} | denoiser assumes sigma=${assumedL.toFixed(1)} (l0Scale=${st.l0Scale.toFixed(0)}, avgW=${L.avgW.toFixed(1)}, missing=${L.miss})`;
  if (pl.planeA && pl.planeB) {
    const A = stat(lumaN, chromaN, cw, pl.planeA, w >> 1);
    const B = stat(lumaN + chromaN, chromaN, cw, pl.planeB, w >> 1);
    const assumedC = st.l0Scale / 2.2 / Math.sqrt(Math.max(0.25, A.avgW));
    s += `\n      L0 chroma a rms=${A.rms.toFixed(1)} p99=${A.p99.toFixed(1)} | b rms=${B.rms.toFixed(1)} p99=${B.p99.toFixed(1)} | denoiser assumes sigma=${assumedC.toFixed(1)}`;
    // How much of the transmitted L0 power (which sets l0Scale) is just the per-plane DC (mean)?
    const gather = (plane: Float32Array, rw: number, rh: number, stride: number, gain: number) => {
      const v: number[] = [];
      for (let y = 0; y < rh; y++) for (let x = 0; x < rw; x++) v.push(plane[y * stride + x] * gain);
      return v;
    };
    const parts = [gather(pl.planeL, tw, th, w, 1), gather(pl.planeA, cw, ch, w >> 1, 2.2), gather(pl.planeB, cw, ch, w >> 1, 2.2)];
    let tot = 0, ac = 0, n = 0;
    for (const p of parts) {
      const mean = p.reduce((a, b) => a + b, 0) / p.length;
      for (const x of p) { tot += x * x; ac += (x - mean) ** 2; n++; }
    }
    s += `\n      L0 TX power: rms(all)=${Math.sqrt(tot / n).toFixed(0)} rms(after removing 3 plane means)=${Math.sqrt(ac / n).toFixed(0)} -> DC removal would cut every L0 noise sigma by ${(20 * Math.log10(Math.sqrt(tot / ac))).toFixed(1)} dB`;
  }
  return s;
}

// ============================================================================
// Run cache
// ============================================================================
type Sys = 'pd120' | 'robot36' | AvoxaModeId;
interface RunResult {
  sys: Sys;
  scen: ScenKey;
  img: ImageBuffer | null;
  ref: ImageBuffer;
  airS: number;
  avoxa: AvoxaDecodedFrame | null;
  diag: RxDiag | null;
  ms: number;
}
const txCache = new Map<string, { samples: Float32Array; durationMs: number }>();
const runCache = new Map<string, RunResult>();
function run(sys: Sys, scen: ScenKey, ref: ImageBuffer, refTag: string, wantDiag = false): RunResult {
  const key = `${sys}|${scen}|${refTag}`;
  const hit = runCache.get(key);
  if (hit && (!wantDiag || hit.diag)) return hit;
  const t0 = performance.now();
  const txKey = `${sys}|${refTag}`;
  let tx = txCache.get(txKey);
  if (!tx) {
    tx = sys === 'pd120' || sys === 'robot36'
      ? encodeSstv(ref, getModeById(sys)!, { sampleRate: SR })
      : encodeAvoxa(ref, { sampleRate: SR, mode: sys, aspectCode: 0 });
    txCache.set(txKey, tx);
  }
  const audio = simulateImpairedChannel(tx.samples, SR, SCEN[scen].cfg);
  let img: ImageBuffer | null = null;
  let avoxa: AvoxaDecodedFrame | null = null;
  let diag: RxDiag | null = null;
  if (sys === 'pd120' || sys === 'robot36') {
    img = decodeSstvOffline(audio, SR)?.image ?? null;
  } else {
    avoxa = decodeAvoxaOffline(audio, SR);
    img = avoxa?.image ?? null;
    if (wantDiag) diag = rxDiagnose(sys, tx.samples, audio);
  }
  const r: RunResult = { sys, scen, img, ref, airS: tx.durationMs / 1000, avoxa, diag, ms: performance.now() - t0 };
  runCache.set(key, r);
  return r;
}
const NAMES: Record<string, string> = {
  pd120: 'PD120', robot36: 'ROBOT 36', avoxa_m24: 'AVOXA M24', avoxa_m36_dx: 'AVOXA M36 DX', avoxa_xs6: 'AVOXA XS6', avoxa_xs12_dx: 'AVOXA XS12 DX',
};
function summarize(r: RunResult): string[] {
  const name = `${NAMES[r.sys]} (${r.airS.toFixed(1)}S)`;
  if (!r.img) return [name, 'NO DECODE'];
  const same = r.img.width === r.ref.width && r.img.height === r.ref.height;
  const psnr = same ? computeImagePsnr(r.ref, r.img) : NaN;
  const ssim = same ? computeImageSsim(r.ref, r.img) : NaN;
  const lines = [name, `PSNR ${f1(psnr)} SSIM ${same ? ssim.toFixed(3) : '--'} SKYDC ${f1(flatChromaErr(r.ref, r.img))}`];
  if (r.avoxa) {
    const a = r.avoxa;
    lines.push(`L1 CRC ${a.validL1Tiles}/${a.totalL1Tiles} (${((100 * a.validL1Tiles) / a.totalL1Tiles).toFixed(0)}%) SNR ${a.estimatedSnrDb.toFixed(1)}DB`);
  } else {
    lines.push(' ');
  }
  return lines;
}
function logRun(tag: string, r: RunResult): void {
  const s = summarize(r);
  const box = callsignBox(r.ref.width, r.ref.height);
  const tb = r.img && r.img.width === r.ref.width && r.img.height === r.ref.height ? boxPsnr(r.ref, r.img, box) : NaN;
  let extra = '';
  if (r.avoxa) {
    const st = r.avoxa.retainedState;
    extra = ` | callsignMT lost ${callsignTileLoss(st, st.width, st.height, st.levels)} | rx ${r.avoxa.receivedFrames}/${r.avoxa.totalFrames} frames`;
  }
  console.log(`  [${tag}] ${s.join(' | ')} | textBoxPSNR ${f1(tb)}${extra} (${(r.ms / 1000).toFixed(1)}s)`);
  if (r.diag) {
    const d = r.diag;
    const by = (role: string) => {
      const xs = d.frames.filter((x) => x.role === role);
      return `${role}: est ${effDb(xs.map((x) => x.est)).toFixed(1)} / true ${effDb(xs.map((x) => x.trueSym)).toFixed(1)}`;
    };
    const ests = d.frames.map((x) => x.est);
    console.log(
      `      Post-Eq SNR: decoder-reported(mean dB)=${d.estMeanDb.toFixed(2)}  est-effective(power mean)=${d.estEffDb.toFixed(2)}  TRUE-effective=${d.trueEffDb.toFixed(2)}  range est [${Math.min(...ests).toFixed(1)}, ${Math.max(...ests).toFixed(1)}]`,
    );
    console.log(`      per-role eff dB: ${['l0', 'beacon', 'l1', 'l2'].map(by).join(' | ')}`);
    console.log(`      soft-analog domain TRUE eff SNR: L0 ${d.trueAnalogEffDb.l0.toFixed(2)} dB, L2 ${d.trueAnalogEffDb.l2.toFixed(2)} dB`);
    const worst = [...d.frames].sort((a, b) => a.trueSym - b.trueSym).slice(0, 6);
    console.log(`      worst frames (f:role est/true): ${worst.map((x) => `${x.f}:${x.role} ${x.est.toFixed(1)}/${x.trueSym.toFixed(1)}`).join(', ')}`);
    const l1f = d.frames.filter((x) => x.role === 'l1');
    const pct = (thr: number) => ((100 * l1f.filter((x) => x.trueSym >= thr).length) / Math.max(1, l1f.length)).toFixed(0);
    console.log(`      L1 frames individually above true SNR 3/5/7 dB: ${pct(3)}% / ${pct(5)}% / ${pct(7)}% of ${l1f.length}`);
    const bias = d.frames.map((x) => x.est - x.trueSym);
    console.log(`      estimator bias est-true: mean ${(bias.reduce((a, b) => a + b, 0) / bias.length).toFixed(2)} dB, max over-estimate ${Math.max(...bias).toFixed(1)} dB`);
  }
  if (r.avoxa) console.log(`      ${l0ErrorReport(r.avoxa.retainedState, r.ref)}`);
}

// ============================================================================
// Figures
// ============================================================================
const q640 = qslScene(640, 480);
const q640pd = qslScene(640, 496);
const q320 = qslScene(320, 240);

function fig1(): void {
  console.log('\n=== FIG 1: M24 layer anatomy (Scenario A / B) ===');
  const rows: GridRow[] = [];
  for (const sc of ['A', 'B'] as const) {
    const r = run('avoxa_m24', sc, q640, 'qsl', true);
    logRun(`M24 ${sc}`, r);
    if (!r.avoxa) { rows.push({ label: SCEN[sc].label, cells: [{ img: null, lines: ['FAIL'] }] }); continue; }
    const st = r.avoxa.retainedState;
    const imgs = [reconstructAvoxaImage(variantL0Only(st)), reconstructAvoxaImage(variantL0L1(st)), r.avoxa.image];
    const names = ['L0 ONLY', 'L0 + L1', 'L0 + L1 + L2 (FINAL)'];
    const cells: Cell[] = imgs.map((im, i) => {
      const m = [computeImagePsnr(q640, im), flatChromaErr(q640, im), boxPsnr(q640, im, callsignBox(640, 480))];
      console.log(`    ${sc} ${names[i].padEnd(22)} PSNR=${m[0].toFixed(2)}  skyChromaErr=${m[1].toFixed(2)}  textBoxPSNR=${m[2].toFixed(2)}`);
      return { img: im, lines: [names[i], `PSNR ${f1(m[0])} SKYDC ${f1(m[1])} TXT ${f1(m[2])}`] };
    });
    cells.push({
      img: tileMapOverlay(r.avoxa.image, st, st.levels),
      lines: ['L1 CRC MAP (RED = FAILED)', `TILES ${r.avoxa.validL1Tiles}/${r.avoxa.totalL1Tiles} SNR ${r.avoxa.estimatedSnrDb.toFixed(1)}DB CALL ${callsignTileLoss(st, 640, 480, st.levels)}`],
    });
    rows.push({ label: `${SCEN[sc].label}  -  AVOXA M24`, cells });
  }
  renderGrid(path.join(OUT_DIR, 'fig1_layers.png'), 'FIG 1  AVOXA M24 LAYER ANATOMY', rows, 640, 480, [
    'SKYDC = RMS OKLAB A/B ERROR X100 IN FLAT REGIONS (PURPLE/GREEN BLOTCH SCORE).  TXT = LUMA PSNR IN CALLSIGN BOX.',
  ]);
}

function fig2(): void {
  console.log('\n=== FIG 2: DX profiles vs legacy SSTV (Scenario A / B) ===');
  const rows: GridRow[] = [];
  for (const sc of ['A', 'B'] as const) {
    const g640 = [run('pd120', sc, q640pd, 'qsl'), run('avoxa_m24', sc, q640, 'qsl', true), run('avoxa_m36_dx', sc, q640, 'qsl', true)];
    const g320 = [run('robot36', sc, q320, 'qsl'), run('avoxa_xs6', sc, q320, 'qsl', true), run('avoxa_xs12_dx', sc, q320, 'qsl', true)];
    for (const r of [...g640, ...g320]) if (!(r.sys === 'avoxa_m24')) logRun(`${NAMES[r.sys]} ${sc}`, r);
    const mk = (r: RunResult): Cell => ({
      img: r.img && r.avoxa ? r.img : r.img,
      lines: summarize(r),
    });
    rows.push({ label: `${SCEN[sc].label}  -  640 CLASS`, cells: g640.map(mk) });
    rows.push({ label: `${SCEN[sc].label}  -  320 CLASS (2X UPSCALE)`, cells: g320.map(mk) });
  }
  renderGrid(path.join(OUT_DIR, 'fig2_dx.png'), 'FIG 2  STD VS DX PROFILES VS LEGACY SSTV', rows, 640, 496);
  // Companion: L1 CRC maps for the Avoxa entries
  const mapRows: GridRow[] = [];
  for (const sc of ['A', 'B'] as const) {
    const cells: Cell[] = [];
    for (const [sys, ref] of [['avoxa_m24', q640], ['avoxa_m36_dx', q640], ['avoxa_xs6', q320], ['avoxa_xs12_dx', q320]] as const) {
      const r = run(sys, sc, ref, 'qsl');
      const st = r.avoxa?.retainedState;
      cells.push(st && r.img
        ? { img: tileMapOverlay(r.img, st, st.levels), lines: [NAMES[sys], `TILES ${r.avoxa!.validL1Tiles}/${r.avoxa!.totalL1Tiles} CALL ${callsignTileLoss(st, st.width, st.height, st.levels)}`] }
        : { img: null, lines: [NAMES[sys]] });
    }
    mapRows.push({ label: `${SCEN[sc].label}  -  L1 CRC MAPS`, cells });
  }
  renderGrid(path.join(OUT_DIR, 'fig2b_tilemaps.png'), 'FIG 2B  L1 TILE CRC MAPS (RED = FAILED, MT GRID)', mapRows, 480, 360);
}

function fig3(): void {
  console.log('\n=== FIG 3: real photo fixtures (Clean / A / B) ===');
  const pd = loadRgb('pd120.rgb', 640, 496);
  const pd480 = cropRows(pd, 8, 480);
  const r36 = loadRgb('robot_36.rgb', 320, 240);
  const rows: GridRow[] = [];
  const systems: Array<[Sys, ImageBuffer, string]> = [
    ['pd120', pd, 'photo640pd'], ['avoxa_m24', pd480, 'photo640'], ['avoxa_m36_dx', pd480, 'photo640'],
    ['robot36', r36, 'photo320'], ['avoxa_xs6', r36, 'photo320'], ['avoxa_xs12_dx', r36, 'photo320'],
  ];
  for (const [sys, ref, tag] of systems) {
    const cells: Cell[] = [{ img: ref, lines: ['ORIGINAL', `${ref.width}X${ref.height}`] }];
    for (const sc of ['clean', 'A', 'B'] as const) {
      const r = run(sys, sc, ref, tag, sc !== 'clean' && sys === 'avoxa_m24');
      logRun(`photo ${NAMES[sys]} ${sc}`, r);
      const s = summarize(r);
      cells.push({ img: r.img, lines: [`${SCEN[sc].label}`, ...s.slice(1)] });
    }
    rows.push({ label: `${NAMES[sys]} (${run(sys, 'clean', ref, tag).airS.toFixed(1)}S)`, cells });
  }
  renderGrid(path.join(OUT_DIR, 'fig3_photo.png'), 'FIG 3  REAL PHOTO FIXTURES (PD120.RGB / ROBOT_36.RGB)', rows, 640, 496);
}

/** Counterfactuals applied to the retained wavelet state only (no TX change, no src change). */
function fig4(): void {
  console.log('\n=== FIG 4: retained-state counterfactuals (candidate RX-side fixes) ===');
  const rows: GridRow[] = [];
  const cases: Array<[AvoxaModeId, ScenKey, ImageBuffer]> = [
    ['avoxa_m24', 'A', q640], ['avoxa_m24', 'B', q640], ['avoxa_xs6', 'A', q320],
  ];
  for (const [sys, sc, ref] of cases) {
    const r = run(sys, sc, ref, 'qsl', true);
    if (!r.avoxa || !r.diag) continue;
    const st = r.avoxa.retainedState;
    const mode = getAvoxaModeById(sys);
    const sched = getAvoxaFrameSchedule(mode);
    const est = r.diag.estByFrame;
    const effSnr = r.diag.estEffDb;

    // V2: L0 confidence gating — coefficients only seen in faded frames (total MRC weight < 2.5 ~ 4 dB) treated as missing -> Laplace inpaint
    const gateL0 = (s: AvoxaWaveletRetainedState, thr: number): AvoxaWaveletRetainedState => {
      const c = s.l0Coeffs.slice();
      const w = s.l0Weights.slice();
      let n = 0;
      for (let i = 0; i < w.length; i++) if (w[i] > 0 && w[i] < thr) { w[i] = 0; c[i] = 0; n++; }
      console.log(`      [${sys} ${sc}] L0 gating thr=${thr}: ${n}/${w.length} coefficients re-inpainted`);
      return { ...s, l0Coeffs: c, l0Weights: w };
    };
    // V3: per-frame L2 LLSE — scale each L2 frame by w_f / w_global, where w = snr/(snr+1) with snr from that frame
    const perFrameL2 = (s: AvoxaWaveletRetainedState, snrForGlobal: number): AvoxaWaveletRetainedState => {
      const res = s.l2Residual.slice();
      const g = Math.pow(10, snrForGlobal / 10);
      const wGlobal = g / (g + 1);
      for (const e of sched) {
        if (e.role !== 'l2') continue;
        const snr = est.get(e.frameIndex);
        if (snr === undefined) continue;
        const lin = Math.pow(10, (snr - 3) / 10); // -3 dB: analog-domain penalty measured in fig1 log
        const k = lin / (lin + 1) / wGlobal;
        for (let i = 0; i < AVOXA_SOFT_DIMS_PER_FRAME; i++) {
          const idx = e.targetIndex * AVOXA_SOFT_DIMS_PER_FRAME + i;
          if (idx < res.length) res[idx] *= snr < 4 ? 0 : k;
        }
      }
      return { ...s, l2Residual: res };
    };
    const variants: Array<[string, ImageBuffer]> = [
      ['CURRENT', r.avoxa.image],
      ['L2 OFF (GAIN 0)', reconstructAvoxaImage(st, { residualGain: 0 })],
      [`EFF SNR ${effSnr.toFixed(1)}DB (NOT MEAN ${st.estimatedSnrDb.toFixed(1)})`, reconstructAvoxaImage({ ...st, estimatedSnrDb: effSnr })],
      ['L0 GATE W<2.5 -> INPAINT', reconstructAvoxaImage(gateL0(st, 2.5))],
      ['COMBINED: EFF+GATE+L2 PER-FRAME', reconstructAvoxaImage(perFrameL2(gateL0({ ...st, estimatedSnrDb: effSnr }, 2.5), effSnr))],
    ];
    const box = callsignBox(ref.width, ref.height);
    const cells: Cell[] = variants.map(([name, im]) => {
      const p = computeImagePsnr(ref, im), c = flatChromaErr(ref, im), t = boxPsnr(ref, im, box);
      console.log(`    ${NAMES[sys]} ${sc} ${name.padEnd(44)} PSNR=${p.toFixed(2)} SSIM=${computeImageSsim(ref, im).toFixed(3)} skyChromaErr=${c.toFixed(2)} textBoxPSNR=${t.toFixed(2)}`);
      return { img: im, lines: [name, `PSNR ${f1(p)} SKYDC ${f1(c)} TXT ${f1(t)}`] };
    });
    rows.push({ label: `${NAMES[sys]}  ${SCEN[sc].label}`, cells });
  }
  renderGrid(path.join(OUT_DIR, 'fig4_whatif.png'), 'FIG 4  RX-ONLY COUNTERFACTUALS ON RETAINED STATE (NO CORE CHANGE)', rows, 640, 480, [
    'SAME RECEIVED AUDIO. ONLY THE RECONSTRUCTION INPUTS ARE ALTERED IN THIS SCRIPT TO TEST CANDIDATE FIXES.',
  ]);
}

/** Multi-seed averages. `LOW` = clean channel at -30 dB input level (microphone gain independence check). */
function fig5(): void {
  const nSeeds = Number(argVal('--seeds') ?? 6);
  const modes = (argVal('--modes') ?? 'avoxa_xs6,avoxa_xs12_dx,avoxa_m24,avoxa_m36_dx').split(',') as AvoxaModeId[];
  console.log(`\n=== FIG 5: multi-seed regression (${nSeeds} seeds for A, ${Math.min(4, nSeeds)} for B) ===`);
  const avg = (v: number[]) => v.reduce((a, b) => a + b, 0) / Math.max(1, v.length);
  for (const id of modes) {
    const m = getAvoxaModeById(id);
    const ref = m.tier === '320p' ? q320 : q640;
    const box = callsignBox(ref.width, ref.height);
    const tx = encodeAvoxa(ref, { sampleRate: SR, mode: id, aspectCode: 0 });
    const cases: Array<[string, ScenKey, number, number]> = [['A', 'A', nSeeds, 1], ['B', 'B', Math.min(4, nSeeds), 1], ['CLEAN', 'clean', 1, 1], ['LOW', 'clean', 1, 0.03]];
    for (const [label, sc, n, gain] of cases) {
      const acc: Record<string, number[]> = { snr: [], crc: [], psnr: [], ssim: [], sky: [], txt: [] };
      let ok = 0;
      for (let i = 0; i < n; i++) {
        const seed = i === 0 ? SCEN[sc].cfg.seed : 1000 + i * 37;
        const audio = simulateImpairedChannel(tx.samples, SR, { ...SCEN[sc].cfg, seed });
        if (gain !== 1) for (let k = 0; k < audio.length; k++) audio[k] *= gain;
        const d = decodeAvoxaOffline(audio, SR);
        if (!d || d.mode.id !== id) { acc.crc.push(0); continue; }
        ok++;
        const diag = rxDiagnose(id, tx.samples, audio);
        if (diag) acc.snr.push(avg(diag.frames.map((x) => x.trueSym)));
        acc.crc.push((100 * d.validL1Tiles) / d.totalL1Tiles);
        acc.psnr.push(computeImagePsnr(ref, d.image));
        acc.ssim.push(computeImageSsim(ref, d.image));
        acc.sky.push(flatChromaErr(ref, d.image));
        acc.txt.push(boxPsnr(ref, d.image, box));
      }
      console.log(`  ${NAMES[id].padEnd(14)} ${label.padEnd(5)} ok ${ok}/${n} trueSNR ${f1(avg(acc.snr)).padStart(5)} CRC ${avg(acc.crc).toFixed(0).padStart(3)}% PSNR ${f1(avg(acc.psnr))} SSIM ${avg(acc.ssim).toFixed(3)} SKYDC ${avg(acc.sky).toFixed(2)} TXT ${f1(avg(acc.txt))}`);
    }
  }
}

const T0 = performance.now();
if (ONLY.has(1)) fig1();
if (ONLY.has(2)) fig2();
if (ONLY.has(3)) fig3();
if (ONLY.has(4)) fig4();
if (ONLY.has(5)) fig5();
console.log(`\nDone in ${((performance.now() - T0) / 1000).toFixed(1)} s -> ${OUT_DIR}`);
