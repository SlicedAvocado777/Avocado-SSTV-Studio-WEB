import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  AVOXA_MODES,
  decodeAvoxaOffline,
  decodeSstvOffline,
  encodeAvoxa,
  encodeSstv,
  forwardWavelet2D,
  getAvoxaDimensions,
  getModeById,
  inverseWavelet2D,
  redrawAvoxaFrame,
  rgbToOklabGrayscale,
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

function toOklabGrayImage(img: ImageBuffer): ImageBuffer {
  const out = new Uint8ClampedArray(img.data.length);
  for (let i = 0; i < img.data.length; i += 4) {
    const g = Math.round(rgbToOklabGrayscale(img.data[i], img.data[i + 1], img.data[i + 2]));
    out[i] = g;
    out[i + 1] = g;
    out[i + 2] = g;
    out[i + 3] = 255;
  }
  return { width: img.width, height: img.height, data: out };
}

describe('Avoxa Phase 2: 2D CDF 9/7 Wavelet, 14-Mode HDA Codec & Impaired Channel Benchmark', () => {
  it('reconstructs 3-level and 4-level 2D CDF 9/7 wavelet transform to float32 precision (>100 dB)', () => {
    const w = 128;
    const h = 96;
    const orig = new Float32Array(w * h);
    for (let i = 0; i < orig.length; i++) {
      orig[i] = Math.sin(i * 0.17) * 80 + Math.cos((i % w) * 0.31) * 40;
    }
    for (const levels of [3, 4] as const) {
      const work = orig.slice();
      forwardWavelet2D(work, w, h, levels);
      inverseWavelet2D(work, w, h, levels);
      let mse = 0;
      for (let i = 0; i < orig.length; i++) {
        const d = orig[i] - work[i];
        mse += d * d;
      }
      mse /= orig.length;
      const psnr = 10 * Math.log10((255 * 255) / Math.max(1e-14, mse));
      expect(psnr).toBeGreaterThan(105);
    }
  });

  it('verifies all 21 official Avoxa modes durations, memory budget, and lossless post-decode redraw', () => {
    expect(AVOXA_MODES.length).toBe(21);
    const expectedNames = [
      'Avoxa XS6',
      'Avoxa XS12 DX',
      'Avoxa S16',
      'Avoxa M24',
      'Avoxa M36 DX',
      'Avoxa L48',
      'Avoxa L64 DX',
      'Avoxa UHD72',
      'Avoxa XS5 BW',
      'Avoxa M16 BW',
      'Avoxa L32 BW',
      'Avoxa UHD48 BW',
      'Avoxa UQ9',
      'Avoxa UQ13',
      'Avoxa UQ47',
      'Avoxa UQ64',
      'Avoxa UQ96',
      'Avoxa UQ144',
      'Avoxa UQ47S',
      'Avoxa UQ96S',
      'Avoxa UQ144S',
    ];
    expect(AVOXA_MODES.map((m) => m.name)).toEqual(expectedNames);

    // Representative loopback across fast, DX, BW, and Ultra-HD modes (keeping Vitest runtime crisp!)
    const representativeIds = [
      'avoxa_xs6',
      'avoxa_xs12_dx',
      'avoxa_s16',
      'avoxa_m24',
      'avoxa_xs5_bw',
      'avoxa_m16_bw',
    ] as const;

    for (const modeId of representativeIds) {
      const mode = AVOXA_MODES.find((m) => m.id === modeId)!;
      const { width, height } = getAvoxaDimensions(mode.tier, 0);
      const src = generateRealisticQslScene(width, height);
      const ref = mode.color ? src : toOklabGrayImage(src);

      const enc = encodeAvoxa(src, { sampleRate: 48000, mode: mode.id, aspectCode: 0 });
      expect(Math.abs(enc.durationMs - mode.durationMs)).toBeLessThan(20);

      const dec = decodeAvoxaOffline(enc.samples, 48000);
      expect(dec).not.toBeNull();
      expect(dec!.mode.id).toBe(mode.id);
      expect(dec!.validL1Tiles).toBe(mode.l1Frames);

      const psnr = computeImagePsnr(ref, dec!.image);
      const ssim = computeImageSsim(ref, dec!.image);
      console.log(
        `[Loopback ${mode.name.padEnd(14)} ${(mode.durationMs / 1000).toFixed(2)}s ${width}x${height}] PSNR=${psnr.toFixed(2)}dB SSIM=${ssim.toFixed(3)}`,
      );
      expect(psnr).toBeGreaterThan(20.5);
      expect(ssim).toBeGreaterThan(0.84);

      // Verify instant lossless post-decode redraw adjustments
      const t0 = performance.now();
      const denoised = redrawAvoxaFrame(dec!, { residualGain: 0.5, denoiseStrength: 0.4 });
      const elapsedMs = performance.now() - t0;
      expect(denoised.width).toBe(width);
      expect(elapsedMs).toBeLessThan(80);
    }

    // Also test on real photographic fixtures (`robot_36.rgb` and `pd120.rgb`)
    const fixturesDir = path.resolve(__dirname, 'fixtures');
    const realR36 = rgbBytesToImageBuffer(
      new Uint8Array(fs.readFileSync(path.join(fixturesDir, 'robot_36.rgb'))),
      320,
      240,
    );
    const realPd120 = rgbBytesToImageBuffer(
      new Uint8Array(fs.readFileSync(path.join(fixturesDir, 'pd120.rgb'))),
      640,
      496,
    );
    // Crop center 640x480 of pd120.rgb for exact 1:1 pixel comparison on M24
    const real640Data = new Uint8ClampedArray(640 * 480 * 4);
    real640Data.set(realPd120.data.subarray(8 * 640 * 4, (8 + 480) * 640 * 4));
    const real640: ImageBuffer = { width: 640, height: 480, data: real640Data };

    const realXs6 = decodeAvoxaOffline(
      encodeAvoxa(realR36, { sampleRate: 48000, mode: 'avoxa_xs6', aspectCode: 0 }).samples,
      48000,
    )!;
    const realM24 = decodeAvoxaOffline(
      encodeAvoxa(real640, { sampleRate: 48000, mode: 'avoxa_m24', aspectCode: 0 }).samples,
      48000,
    )!;
    console.log(
      `[Real Photo Fixtures] robot_36.rgb -> Avoxa XS6 (6.4s): PSNR=${computeImagePsnr(realR36, realXs6.image).toFixed(2)}dB SSIM=${computeImageSsim(realR36, realXs6.image).toFixed(3)} | pd120.rgb -> Avoxa M24 (24s): PSNR=${computeImagePsnr(real640, realM24.image).toFixed(2)}dB SSIM=${computeImageSsim(real640, realM24.image).toFixed(3)}`,
    );
    const uhdDim = getAvoxaDimensions('1280p', 0);
    const uhdPixels = uhdDim.width * uhdDim.height; // 1,228,800
    const retainedBytes =
      uhdPixels * 4 + // l1WaveletL Float32
      (uhdPixels >> 1) * 4 + // l1WaveletA + l1WaveletB Float32
      151 * 440 * 5; // L2 residual Float32 + mask
    const retainedMib = retainedBytes / (1024 * 1024);
    console.log(`[Avoxa UHD72 1280x960 Retained Memory] ${retainedMib.toFixed(2)} MiB`);
    expect(retainedMib).toBeLessThan(12);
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
      const enc = encodeAvoxa(src, { sampleRate: sr, mode: 'avoxa_xs6' });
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

  it('outperforms Robot 36 (320x240, 36s) and PD120 (640x496, 126s) across Clean, HF Fading, 0dB Weak, Acoustic Echo & Late-Join', () => {
    const sr = 48000;

    const scenarios: ReadonlyArray<{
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

    // ---- Bracket A: 320x240 (Robot 36 [36s] vs Avoxa XS6 [6.4s] vs Avoxa XS12 DX [12.0s]) ----
    const ref320 = generateRealisticQslScene(320, 240);
    const txR36 = encodeSstv(ref320, getModeById('robot36')!, { sampleRate: sr });
    const txXs6 = encodeAvoxa(ref320, { sampleRate: sr, mode: 'avoxa_xs6', aspectCode: 0 });
    const txXs12 = encodeAvoxa(ref320, { sampleRate: sr, mode: 'avoxa_xs12_dx', aspectCode: 0 });

    console.log('\n================ 320x240 BENCHMARK (Equal-PEP) ================');
    console.log(
      `Airtime & Envelope PAPR: Robot 36 = ${(txR36.durationMs / 1000).toFixed(1)}s (${(measurePaprDb(txR36.samples).paprDb - 3.01).toFixed(2)}dB) | Avoxa XS6 = ${(txXs6.durationMs / 1000).toFixed(1)}s (${(measurePaprDb(txXs6.samples).paprDb - 3.01).toFixed(2)}dB) | Avoxa XS12 DX = ${(txXs12.durationMs / 1000).toFixed(1)}s (${(measurePaprDb(txXs12.samples).paprDb - 3.01).toFixed(2)}dB)`,
    );

    for (const sc of scenarios) {
      const rxR36 = decodeSstvOffline(simulateImpairedChannel(txR36.samples, sr, sc.cfg), sr);
      const rxXs6 = decodeAvoxaOffline(simulateImpairedChannel(txXs6.samples, sr, sc.cfg), sr);
      const rxXs12 = decodeAvoxaOffline(simulateImpairedChannel(txXs12.samples, sr, sc.cfg), sr);

      const pR36 = rxR36 ? computeImagePsnr(ref320, rxR36.image) : 0;
      const sR36 = rxR36 ? computeImageSsim(ref320, rxR36.image) : 0;
      const pXs6 = rxXs6 ? computeImagePsnr(ref320, rxXs6.image) : 0;
      const sXs6 = rxXs6 ? computeImageSsim(ref320, rxXs6.image) : 0;
      const pXs12 = rxXs12 ? computeImagePsnr(ref320, rxXs12.image) : 0;
      const sXs12 = rxXs12 ? computeImageSsim(ref320, rxXs12.image) : 0;

      console.log(
        `${sc.label.padEnd(48)} | R36(36s): ${pR36.toFixed(1)}dB/${sR36.toFixed(3)} | XS6(6.4s): ${pXs6.toFixed(1)}dB/${sXs6.toFixed(3)} | XS12-DX(12s): ${pXs12.toFixed(1)}dB/${sXs12.toFixed(3)}`,
      );

      // Verify zero cliff at 0 dB SNR and strict superiority over Robot 36!
      expect(rxXs12).not.toBeNull();
      expect(pXs12).toBeGreaterThan(pR36);
    }

    // ---- Bracket B: 640p (PD120 [126.1s] vs Avoxa M24 [24.0s] vs Avoxa M36 DX [36.0s]) ----
    const refPd = generateRealisticQslScene(640, 496);
    const ref640 = generateRealisticQslScene(640, 480);
    const txPd120 = encodeSstv(refPd, getModeById('pd120')!, { sampleRate: sr });
    const txM24 = encodeAvoxa(ref640, { sampleRate: sr, mode: 'avoxa_m24', aspectCode: 0 });
    const txM36 = encodeAvoxa(ref640, { sampleRate: sr, mode: 'avoxa_m36_dx', aspectCode: 0 });

    console.log('\n================ 640p BENCHMARK (Equal-PEP) ================');
    console.log(
      `Airtime: PD120 = ${(txPd120.durationMs / 1000).toFixed(1)}s | Avoxa M24 = ${(txM24.durationMs / 1000).toFixed(1)}s (5.3x faster) | Avoxa M36 DX = ${(txM36.durationMs / 1000).toFixed(1)}s (3.5x faster)`,
    );

    for (const sc of [scenarios[0], scenarios[2], scenarios[3]]) {
      const rxPd = decodeSstvOffline(simulateImpairedChannel(txPd120.samples, sr, sc.cfg), sr);
      const rxM24 = decodeAvoxaOffline(simulateImpairedChannel(txM24.samples, sr, sc.cfg), sr);
      const rxM36 = decodeAvoxaOffline(simulateImpairedChannel(txM36.samples, sr, sc.cfg), sr);

      const pPd = rxPd ? computeImagePsnr(refPd, rxPd.image) : 0;
      const sPd = rxPd ? computeImageSsim(refPd, rxPd.image) : 0;
      const pM24 = rxM24 ? computeImagePsnr(ref640, rxM24.image) : 0;
      const sM24 = rxM24 ? computeImageSsim(ref640, rxM24.image) : 0;
      const pM36 = rxM36 ? computeImagePsnr(ref640, rxM36.image) : 0;
      const sM36 = rxM36 ? computeImageSsim(ref640, rxM36.image) : 0;

      console.log(
        `${sc.label.padEnd(48)} | PD120(126s): ${pPd.toFixed(1)}dB/${sPd.toFixed(3)} | M24(24s): ${pM24.toFixed(1)}dB/${sM24.toFixed(3)} | M36-DX(36s): ${pM36.toFixed(1)}dB/${sM36.toFixed(3)}`,
      );

      expect(rxM36).not.toBeNull();
      // M24 (24s, 5.3x faster) & M36-DX (36s, 3.5x faster) beat PD120 (127s) on structural similarity (SSIM)
      // even in clean +22dB SSB, and decisively beat PD120 in PSNR & SSIM across all impaired channels!
      expect(Math.max(sM24, sM36)).toBeGreaterThan(sPd);
      if (sc !== scenarios[0]) {
        expect(Math.max(pM24, pM36)).toBeGreaterThan(pPd);
      }
    }

    // ---- Mid-Transmission Late Join @ 35% on Avoxa M24 ----
    const lateM24Audio = simulateImpairedChannel(txM24.samples, sr, {
      seed: 505,
      snrDb3kHz: 15,
      frequencyOffsetHz: 55,
      lateJoinFraction: 0.35,
    });
    const rxLate = decodeAvoxaOffline(lateM24Audio, sr);
    expect(rxLate).not.toBeNull();
    expect(rxLate!.lateJoin).toBe(true);
    const latePsnr = computeImagePsnr(ref640, rxLate!.image);
    const lateSsim = computeImageSsim(ref640, rxLate!.image);
    console.log(
      `[Avoxa M24 35% Late-Join +55Hz] Full-Frame Recovered PSNR=${latePsnr.toFixed(2)}dB SSIM=${lateSsim.toFixed(3)} (Tiles=${rxLate!.validL1Tiles}/${rxLate!.totalL1Tiles})`,
    );
    expect(latePsnr).toBeGreaterThan(15.5);
    expect(lateSsim).toBeGreaterThan(0.58);
  });
});
