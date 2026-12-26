/**
 * Avoxa read-only diagnostic harness (does NOT modify src/dsp/avoxa/*).
 *
 * Produces PNG comparison sheets + console metrics:
 *   fig1_qsl.png    — PD120 vs UQ47 / UQ47S, Robot36 vs UQ9 / UQ13 on a synthetic QSL card
 *   fig2_photo.png  — the same on real photo fixtures (pd120.rgb / robot_36.rgb)
 *   3 (console only) — multi-seed regression table: a single fading seed is NOT representative, so judge PHY changes here
 * Avoxa pictures are the final, restored versions.
 *
 * Run:
 *   npx esbuild scripts/avoxa_diag.ts --bundle --platform=node --format=esm \
 *     --outfile=.diag/avoxa/diag.mjs --log-level=warning && node .diag/avoxa/diag.mjs
 * Options: --out <dir> (default .diag/avoxa)   --only 1,2,3   --seeds <n> (3, default 6)   --modes <id,id> (3)
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  AVOXA_DATA_SYMBOLS,
  decodeAvoxaOffline,
  decodeSstvOffline,
  encodeAvoxa,
  encodeSstv,
  getAvoxaModeById,
  getAvoxaStreamMeta,
  getModeById,
  passbandAudioToBaseband,
  receiveAvoxaBaseband,
  restoreAvoxaImage,
} from '../src/dsp';
import type { AvoxaDecodedFrame, AvoxaModeId, ImageBuffer } from '../src/dsp';
import { computeImagePsnr, computeImageSsim, simulateImpairedChannel } from '../src/dsp/avoxa/channelSim';
import type { ChannelImpairmentConfig } from '../src/dsp/avoxa/channelSim';

const SR = 48000;
const argv = process.argv.slice(2);
const argVal = (k: string): string | undefined => {
  const i = argv.indexOf(k);
  return i >= 0 ? argv[i + 1] : undefined;
};
const OUT_DIR = path.resolve(argVal('--out') ?? '.diag/avoxa');
const ONLY = new Set((argVal('--only') ?? '1,2,3').split(',').map((s) => Number(s.trim())));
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

/** Mean SNR of the received symbols against the clean transmission. */
function trueSnrDb(tx: Float32Array, rx: Float32Array): number {
  const [ref, got] = [tx, rx].map((audio) => {
    const bb = passbandAudioToBaseband(audio, SR);
    return receiveAvoxaBaseband(bb.re, bb.im, getAvoxaStreamMeta);
  });
  const sent = new Map(ref?.frames.map((b) => [b.frameIndex, b]));
  const snrs = (got?.frames ?? []).flatMap((b) => {
    const r = sent.get(b.frameIndex);
    if (!r) return [];
    let e = 0;
    for (let s = 0; s < AVOXA_DATA_SYMBOLS; s++) e += (b.dataRe[s] - r.dataRe[s]) ** 2 + (b.dataIm[s] - r.dataIm[s]) ** 2;
    return [10 * Math.log10(AVOXA_DATA_SYMBOLS / Math.max(1e-9, e))];
  });
  return avg(snrs);
}
const avg = (v: number[]) => v.reduce((a, b) => a + b, 0) / Math.max(1, v.length);

// ============================================================================
// Runs
// ============================================================================
type Sys = 'pd120' | 'robot36' | AvoxaModeId;
const isSstv = (sys: Sys): sys is 'pd120' | 'robot36' => sys === 'pd120' || sys === 'robot36';
const nameOf = (sys: Sys): string => (isSstv(sys) ? sys : getAvoxaModeById(sys).name).toUpperCase();

function run(sys: Sys, scen: ScenKey, ref: ImageBuffer): Cell {
  const tx = isSstv(sys)
    ? encodeSstv(ref, getModeById(sys)!, { sampleRate: SR })
    : encodeAvoxa(ref, { sampleRate: SR, mode: sys, aspectCode: 0 });
  const audio = simulateImpairedChannel(tx.samples, SR, SCEN[scen].cfg);
  let img: ImageBuffer | null;
  let avoxa: AvoxaDecodedFrame | null = null;
  if (isSstv(sys)) {
    img = decodeSstvOffline(audio, SR)?.image ?? null;
  } else {
    avoxa = decodeAvoxaOffline(audio, SR);
    img = avoxa && restoreAvoxaImage(avoxa.retainedState);
  }
  const name = `${nameOf(sys)} (${(tx.durationMs / 1000).toFixed(1)}S) ${SCEN[scen].label}`;
  const lines = [name];
  if (!img || img.width !== ref.width || img.height !== ref.height) {
    lines.push('NO DECODE');
  } else {
    const text = boxPsnr(ref, img, callsignBox(ref.width, ref.height));
    lines.push(
      `PSNR ${f1(computeImagePsnr(ref, img))} SSIM ${computeImageSsim(ref, img).toFixed(3)} SKYDC ${f1(flatChromaErr(ref, img))} TXT ${f1(text)}`,
      avoxa ? `FRAMES ${avoxa.receivedFrames}/${avoxa.totalFrames} SNR ${avoxa.estimatedSnrDb.toFixed(1)}DB` : ' ',
    );
  }
  console.log(`  ${lines.join(' | ')}`);
  return { img, lines };
}

// ============================================================================
// Figures
// ============================================================================
const NOTES = ['SKYDC = RMS OKLAB A/B ERROR X100 IN FLAT REGIONS (COLOUR BLOTCHES).  TXT = LUMA PSNR IN THE CALLSIGN BOX.'];

function compare(file: string, title: string, refs: { pd: ImageBuffer; large: ImageBuffer; small: ImageBuffer }): void {
  console.log(`\n=== ${title} ===`);
  const rows: GridRow[] = [];
  for (const sc of ['clean', 'A', 'B'] as const) {
    rows.push({
      label: `${SCEN[sc].label}  -  640 CLASS`,
      cells: [run('pd120', sc, refs.pd), run('avoxa_uq47', sc, refs.large), run('avoxa_uq47s', sc, refs.large)],
    });
    rows.push({
      label: `${SCEN[sc].label}  -  320 CLASS (2X UPSCALE)`,
      cells: [run('robot36', sc, refs.small), run('avoxa_uq9', sc, refs.small), run('avoxa_uq13', sc, refs.small)],
    });
  }
  renderGrid(path.join(OUT_DIR, file), title, rows, 640, 496, NOTES);
}

function regression(): void {
  const nSeeds = Number(argVal('--seeds') ?? 6);
  const modes = (argVal('--modes') ?? 'avoxa_uq9,avoxa_uq13,avoxa_uq47,avoxa_uq47s').split(',') as AvoxaModeId[];
  console.log(`\n=== 3: MULTI-SEED REGRESSION (${nSeeds} seeds for A, ${Math.min(4, nSeeds)} for B) ===`);
  for (const id of modes) {
    const ref = getAvoxaModeById(id).tier === '320p' ? qslScene(320, 240) : qslScene(640, 480);
    const box = callsignBox(ref.width, ref.height);
    const tx = encodeAvoxa(ref, { sampleRate: SR, mode: id, aspectCode: 0 });
    // `LOW` = clean channel at -30 dB input level (microphone gain independence check)
    const cases: Array<[string, ScenKey, number, number]> = [['A', 'A', nSeeds, 1], ['B', 'B', Math.min(4, nSeeds), 1], ['CLEAN', 'clean', 1, 1], ['LOW', 'clean', 1, 0.03]];
    for (const [label, sc, n, gain] of cases) {
      const acc = { snr: [] as number[], psnr: [] as number[], ssim: [] as number[], sky: [] as number[], txt: [] as number[] };
      for (let i = 0; i < n; i++) {
        const seed = i === 0 ? SCEN[sc].cfg.seed : 1000 + i * 37;
        const audio = simulateImpairedChannel(tx.samples, SR, { ...SCEN[sc].cfg, seed });
        if (gain !== 1) for (let k = 0; k < audio.length; k++) audio[k] *= gain;
        const d = decodeAvoxaOffline(audio, SR);
        if (!d || d.mode.id !== id) continue;
        const image = restoreAvoxaImage(d.retainedState);
        acc.snr.push(trueSnrDb(tx.samples, audio));
        acc.psnr.push(computeImagePsnr(ref, image));
        acc.ssim.push(computeImageSsim(ref, image));
        acc.sky.push(flatChromaErr(ref, image));
        acc.txt.push(boxPsnr(ref, image, box));
      }
      console.log(`  ${nameOf(id).padEnd(12)} ${label.padEnd(5)} ok ${acc.psnr.length}/${n} trueSNR ${f1(avg(acc.snr)).padStart(5)} PSNR ${f1(avg(acc.psnr))} SSIM ${avg(acc.ssim).toFixed(3)} SKYDC ${avg(acc.sky).toFixed(2)} TXT ${f1(avg(acc.txt))}`);
    }
  }
}

const T0 = performance.now();
if (ONLY.has(1)) compare('fig1_qsl.png', 'FIG 1  AVOXA VS SSTV, QSL CARD', { pd: qslScene(640, 496), large: qslScene(640, 480), small: qslScene(320, 240) });
if (ONLY.has(2)) {
  const pd = loadRgb('pd120.rgb', 640, 496);
  compare('fig2_photo.png', 'FIG 2  AVOXA VS SSTV, PHOTOS', { pd, large: cropRows(pd, 8, 480), small: loadRgb('robot_36.rgb', 320, 240) });
}
if (ONLY.has(3)) regression();
console.log(`\nDone in ${((performance.now() - T0) / 1000).toFixed(1)} s -> ${OUT_DIR}`);
