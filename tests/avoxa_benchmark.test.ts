import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  AVOXA_MODES,
  DEFAULT_AVOXA_MODE_ID,
  decodeAvoxaOffline,
  decodeSstvOffline,
  encodeAvoxa,
  encodeSstv,
  getAvoxaDimensions,
  getAvoxaModeById,
  getModeById,
  reconstructAvoxaImage,
  selectBestAvoxaAspect,
} from '../src/dsp';
import type { ImageBuffer } from '../src/dsp';
import { rgbBytesToImageBuffer } from './helpers';
import { computeImagePsnr, computeImageSsim, measurePaprDb, simulateImpairedChannel } from '../src/dsp/avoxa/channelSim';
import type { ChannelImpairmentConfig } from '../src/dsp/avoxa/channelSim';

// Compact 5x7 pixel font for crisp callsign & text sharpness benchmarking
const GLYPHS_5X7: Record<string, readonly number[]> = {
  A: [0x0e, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11],
  B: [0x1e, 0x11, 0x11, 0x1e, 0x11, 0x11, 0x1e],
  C: [0x0e, 0x11, 0x10, 0x10, 0x10, 0x11, 0x0e],
  D: [0x1e, 0x11, 0x11, 0x11, 0x11, 0x11, 0x1e],
  E: [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x1f],
  O: [0x0e, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e],
  Q: [0x0e, 0x11, 0x11, 0x11, 0x15, 0x12, 0x0d],
  S: [0x0f, 0x10, 0x10, 0x0e, 0x01, 0x01, 0x1e],
  V: [0x11, 0x11, 0x11, 0x11, 0x11, 0x0a, 0x04],
  X: [0x11, 0x11, 0x0a, 0x04, 0x0a, 0x11, 0x11],
  '2': [0x0e, 0x11, 0x01, 0x06, 0x08, 0x10, 0x1f],
  '3': [0x1f, 0x02, 0x04, 0x06, 0x01, 0x11, 0x0e],
  '7': [0x1f, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08],
  ' ': [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00],
};

function drawTextOverlay(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  text: string,
  x0: number,
  y0: number,
  scale: number,
): void {
  let curX = x0;
  for (const ch of text) {
    const rows = GLYPHS_5X7[ch] ?? GLYPHS_5X7[' '];
    for (let ry = 0; ry < 7; ry++) {
      const mask = rows[ry];
      for (let rx = 0; rx < 5; rx++) {
        if ((mask >>> (4 - rx)) & 1) {
          // Draw dark outline + bright white core
          for (let sy = -1; sy <= scale; sy++) {
            for (let sx = -1; sx <= scale; sx++) {
              const px = curX + rx * scale + sx;
              const py = y0 + ry * scale + sy;
              if (px < 0 || px >= width || py < 0 || py >= height) continue;
              const isCore = sx >= 0 && sx < scale && sy >= 0 && sy < scale;
              const idx = (py * width + px) * 4;
              if (isCore) {
                data[idx] = 250;
                data[idx + 1] = 248;
                data[idx + 2] = 235;
              } else if (data[idx] > 40) {
                data[idx] = 22;
                data[idx + 1] = 24;
                data[idx + 2] = 28;
              }
            }
          }
        }
      }
    }
    curX += 6 * scale;
  }
}

/**
 * Resolution-independent procedural QSL Card combining:
 * - Natural twilight sky & warm horizon gradient
 * - Mountain ridge silhouette + sun disc + concentric geometric rings
 * - Multi-frequency vertical/diagonal test bars & color swatches
 * - Sharp high-contrast amateur radio callsign overlay ("AVOXA DE BV2AVO 73")
 */
export function generateRealisticQslScene(width: number, height: number): ImageBuffer {
  const data = new Uint8ClampedArray(width * height * 4);

  for (let y = 0; y < height; y++) {
    const ny = y / Math.max(1, height - 1);
    for (let x = 0; x < width; x++) {
      const nx = x / Math.max(1, width - 1);

      // Twilight sky to warm horizon gradient
      let r = 28 + 195 * Math.pow(ny, 1.35) + 25 * Math.sin(nx * Math.PI);
      let g = 48 + 120 * Math.pow(ny, 1.1) + 20 * (1 - nx);
      let b = 125 + 65 * (1 - ny) - 55 * Math.pow(ny, 1.6);

      // Sun disc & smooth anti-aliased halo ring around (0.72, 0.34)
      const dx = (nx - 0.72) * (width / height);
      const dy = ny - 0.34;
      const dist = Math.hypot(dx, dy);
      if (dist < 0.13) {
        const glow = Math.cos((dist / 0.13) * Math.PI * 0.5);
        r = r * (1 - glow) + 252 * glow;
        g = g * (1 - glow) + 225 * glow;
        b = b * (1 - glow) + 120 * glow;
      } else if (dist > 0.16 && dist < 0.21) {
        const ring = Math.sin(((dist - 0.16) / 0.05) * Math.PI);
        const w = 0.55 * ring * ring;
        r = r * (1 - w) + 242 * w;
        g = g * (1 - w) + 236 * w;
        b = b * (1 - w) + 215 * w;
      }

      // Layered mountain ridge silhouette
      const ridge1 = 0.62 + 0.08 * Math.sin(nx * 7.2 + 0.5) + 0.04 * Math.cos(nx * 15.0);
      const ridge2 = 0.74 + 0.05 * Math.cos(nx * 9.5 - 1.1) + 0.025 * Math.sin(nx * 21.0);
      if (ny > ridge1) {
        r = 52 + 35 * (ny - ridge1);
        g = 76 + 38 * (1 - nx);
        b = 68 + 30 * nx;
      }
      if (ny > ridge2) {
        r = 32 + 24 * nx;
        g = 46 + 28 * ny;
        b = 42;
      }

      // Bottom QSL color & resolution bar strip (bottom 14%)
      if (ny > 0.86) {
        if (nx < 0.55) {
          const swatch = Math.floor((nx / 0.55) * 6);
          const palette = [
            [225, 55, 55],
            [230, 185, 45],
            [60, 185, 85],
            [55, 175, 215],
            [75, 95, 215],
            [235, 235, 235],
          ];
          [r, g, b] = palette[Math.min(5, swatch)];
        } else {
          // Smooth medium-frequency resolution bars
          const u = (nx - 0.55) / 0.45;
          const stripe = 0.5 + 0.5 * Math.cos(2 * Math.PI * (4 * u + 8 * u * u));
          const v = 25 + 215 * stripe;
          r = v;
          g = v;
          b = v;
        }
      }

      const idx = (y * width + x) * 4;
      data[idx] = Math.max(0, Math.min(255, Math.round(r)));
      data[idx + 1] = Math.max(0, Math.min(255, Math.round(g)));
      data[idx + 2] = Math.max(0, Math.min(255, Math.round(b)));
      data[idx + 3] = 255;
    }
  }

  const fontScale = Math.max(2, Math.round(width / 150));
  drawTextOverlay(
    data,
    width,
    height,
    'AVOXA DE BV2AVO 73',
    Math.round(width * 0.04),
    Math.round(height * 0.06),
    fontScale,
  );
  drawTextOverlay(
    data,
    width,
    height,
    'QSL SSB 73',
    Math.round(width * 0.04),
    Math.round(height * 0.16) + fontScale * 5,
    fontScale,
  );

  return { width, height, data };
}

const SCENARIOS: ReadonlyArray<{
  readonly label: string;
  readonly cfg: ChannelImpairmentConfig;
}> = [
  {
    label: '1. Clean SSB (+22 dB, 300-2700Hz)',
    cfg: { seed: 100, snrDb3kHz: 22, ssbPassbandFilter: true },
  },
  {
    label: '2. HF Fading (+9 dB, QSB+QRN+60Hz+120ppm)',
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
  {
    label: '3. Extreme Weak DX (0 dB SNR, +45Hz)',
    cfg: { seed: 303, snrDb3kHz: 0, frequencyOffsetHz: 45, ssbPassbandFilter: true },
  },
  {
    label: '4. Acoustic Echo (+15 dB, 14ms echo+80Hz-150ppm)',
    cfg: {
      seed: 404,
      snrDb3kHz: 15,
      frequencyOffsetHz: 80,
      clockDriftPpm: -150,
      ssbPassbandFilter: true,
      acoustic: {
        echoes: [
          [4.5, 0.35],
          [14.0, 0.22],
        ],
        speakerThd: 0.04,
        bassRollOffHz: 450,
        phoneAgc: true,
      },
    },
  },
];

const quality = (ref: ImageBuffer, image: ImageBuffer | undefined) => ({
  psnr: image ? computeImagePsnr(ref, image) : 0,
  ssim: image ? computeImageSsim(ref, image) : 0,
});

describe('Avoxa codec and impaired channel benchmark', () => {
  it('verifies the mode list, durations, and quick redraws', () => {
    expect(AVOXA_MODES.map((m) => [m.name, Math.round(m.durationMs / 10) / 100])).toEqual([
      ['Avoxa UQ47S', 47.2],
      ['Avoxa UQ96S', 96],
      ['Avoxa UQ144S', 143.84],
      ['Avoxa UQ9', 9.44],
      ['Avoxa UQ13', 13.28],
      ['Avoxa UQ47', 47.2],
      ['Avoxa UQ64', 63.84],
      ['Avoxa UQ96', 96],
      ['Avoxa UQ144', 143.84],
      ['Avoxa BW7', 7.36],
      ['Avoxa BW28', 28.64],
      ['Avoxa BW60', 60.64],
      ['Avoxa BW90', 90.24],
    ]);
    expect(DEFAULT_AVOXA_MODE_ID).toBe('avoxa_uq47s');
    expect(getAvoxaModeById('avoxa_m24').id).toBe(DEFAULT_AVOXA_MODE_ID); // removed mode

    for (const modeId of ['avoxa_uq9', 'avoxa_uq13', 'avoxa_uq47s', 'avoxa_uq64'] as const) {
      const mode = getAvoxaModeById(modeId);
      const { width, height } = getAvoxaDimensions(mode.tier, 0);
      const src = generateRealisticQslScene(width, height);

      const enc = encodeAvoxa(src, { sampleRate: 48000, mode: mode.id, aspectCode: 0 });
      expect(Math.abs(enc.durationMs - mode.durationMs)).toBeLessThan(20);

      const dec = decodeAvoxaOffline(enc.samples, 48000)!;
      expect([dec.mode.id, dec.receivedFrames]).toEqual([mode.id, mode.totalFrames]);
      const psnr = computeImagePsnr(src, dec.image);
      const ssim = computeImageSsim(src, dec.image);
      console.log(`[Loopback ${mode.name} ${width}x${height}] PSNR=${psnr.toFixed(2)}dB SSIM=${ssim.toFixed(3)}`);
      expect(psnr).toBeGreaterThan(20.5);
      expect(ssim).toBeGreaterThan(0.84);

      const redrawn = reconstructAvoxaImage(dec.retainedState, { denoiseStrength: 0.4 });
      expect([redrawn.width, redrawn.height]).toEqual([width, height]);
    }

    // Real photographs
    const fixture = (file: string, width: number, height: number): ImageBuffer =>
      rgbBytesToImageBuffer(new Uint8Array(fs.readFileSync(path.resolve(__dirname, 'fixtures', file))), width, height);
    const small = fixture('robot_36.rgb', 320, 240);
    const large: ImageBuffer = {
      width: 640,
      height: 480,
      data: fixture('pd120.rgb', 640, 496).data.slice(8 * 640 * 4, (8 + 480) * 640 * 4),
    };
    for (const [photo, mode] of [[small, 'avoxa_uq9'], [large, 'avoxa_uq47s']] as const) {
      const { samples } = encodeAvoxa(photo, { sampleRate: 48000, mode, aspectCode: 0 });
      const { image } = decodeAvoxaOffline(samples, 48000)!;
      console.log(`[Photo ${mode}] PSNR=${computeImagePsnr(photo, image).toFixed(2)}dB SSIM=${computeImageSsim(photo, image).toFixed(3)}`);
      expect(computeImageSsim(photo, image)).toBeGreaterThan(0.6);
    }
  });

  it('supports all 4 dynamic aspect ratios (4:3, 3:4 Portrait, 16:9 Wide, 1:1 Square) & 44.1kHz', () => {
    expect(selectBestAvoxaAspect(640, 480)).toBe(0);
    expect(selectBestAvoxaAspect(1080, 1440)).toBe(1);
    expect(selectBestAvoxaAspect(1920, 1080)).toBe(2);
    expect(selectBestAvoxaAspect(800, 800)).toBe(3);

    for (const aspect of [0, 1, 2, 3] as const) {
      const { width, height } = getAvoxaDimensions('320p', aspect);
      const src = generateRealisticQslScene(width, height);
      const sr = aspect % 2 === 0 ? 48000 : 44100;
      const enc = encodeAvoxa(src, { sampleRate: sr, mode: 'avoxa_uq9' });
      expect(enc.aspectCode).toBe(aspect);

      const dec = decodeAvoxaOffline(enc.samples, sr);
      expect(dec).not.toBeNull();
      expect(dec!.aspectCode).toBe(aspect);
      expect(dec!.width).toBe(width);
      expect(dec!.height).toBe(height);
      const psnr = computeImagePsnr(src, dec!.image);
      const ssim = computeImageSsim(src, dec!.image);
      expect(psnr).toBeGreaterThan(20.0);
      expect(ssim).toBeGreaterThan(0.82);
    }
  });

  it.each([
    { sstv: 'robot36', height: 240, modes: ['avoxa_uq9', 'avoxa_uq13'], used: SCENARIOS },
    { sstv: 'pd120', height: 496, modes: ['avoxa_uq47', 'avoxa_uq47s'], used: [SCENARIOS[0], SCENARIOS[2], SCENARIOS[3]] },
  ] as const)('outperforms $sstv in clean, weak, fading and acoustic channels', ({ sstv, height, modes, used }) => {
    const sr = 48000;
    const width = sstv === 'robot36' ? 320 : 640;
    const sstvRef = generateRealisticQslScene(width, height);
    const ref = generateRealisticQslScene(width, (width * 3) / 4);
    const sstvTx = encodeSstv(sstvRef, getModeById(sstv)!, { sampleRate: sr });
    const tx = modes.map((mode) => encodeAvoxa(ref, { sampleRate: sr, mode, aspectCode: 0 }));
    for (const { mode, samples } of tx) {
      expect(samples.length).toBeLessThan(0.4 * sstvTx.samples.length);
      console.log(`[Envelope PAPR ${mode.name}] ${(measurePaprDb(samples).paprDb - 3.01).toFixed(2)}dB`);
    }
    for (const { label, cfg } of used) {
      const old = quality(sstvRef, decodeSstvOffline(simulateImpairedChannel(sstvTx.samples, sr, cfg), sr)?.image);
      const results = tx.map(({ samples }) =>
        quality(ref, decodeAvoxaOffline(simulateImpairedChannel(samples, sr, cfg), sr)?.image),
      );
      const show = (q: typeof old): string => `${q.psnr.toFixed(1)}dB/${q.ssim.toFixed(3)}`;
      console.log(`${label.padEnd(48)} | ${sstv}: ${show(old)} | ${modes.map((m, i) => `${m}: ${show(results[i])}`).join(' | ')}`);
      for (const { psnr, ssim } of results) {
        expect(ssim).toBeGreaterThan(old.ssim);
        expect(psnr).toBeGreaterThan(old.psnr);
      }
    }
  }, 120_000);

  it('delivers a whole picture after a late join at 35%', () => {
    const sr = 48000;
    const ref = generateRealisticQslScene(640, 480);
    const { samples } = encodeAvoxa(ref, { sampleRate: sr, mode: 'avoxa_uq47s', aspectCode: 0 });
    const late = decodeAvoxaOffline(
      simulateImpairedChannel(samples, sr, { seed: 505, snrDb3kHz: 15, frequencyOffsetHz: 55, lateJoinFraction: 0.35 }),
      sr,
    )!;
    expect(late.lateJoin).toBe(true);
    const { psnr, ssim } = quality(ref, late.image);
    console.log(`[UQ47S 35% late join] PSNR=${psnr.toFixed(2)}dB SSIM=${ssim.toFixed(3)}`);
    expect(psnr).toBeGreaterThan(15.5);
    expect(ssim).toBeGreaterThan(0.58);
  });
});
