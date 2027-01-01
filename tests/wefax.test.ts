import { describe, expect, it } from 'vitest';
import {
  ContinuousPhaseSynthesizer,
  WEFAX_APT_START_COLOR_HZ,
  WEFAX_FREQ_BLACK,
  WEFAX_FREQ_WHITE,
  WEFAX_MAX_LINES,
  WEFAX_MODE_PRESETS,
  WEFAX_TIMING_PRESETS,
  WefaxDecoder,
  decodeWefaxOffline,
  encodeWefax,
  estimateWefaxAutoSlant,
  estimateWefaxDurationMs,
  estimateWefaxMemoryBytes,
  getWefaxLineMs,
  getWefaxModeId,
  getWefaxWidth,
  grayscaleToImageBuffer,
  parseWefaxModeId,
  preprocessWefaxLuminance,
  redrawWefaxFrame,
  wefaxFrameToImageBuffer,
  wefaxPixelXToPhaseMs,
} from '../src/dsp';
import type { ImageBuffer, WefaxIoc, WefaxLpm } from '../src/dsp';
import { addAwgn, compareImages, resampleLinear } from './helpers';
import { mapClientPointToImageCoords } from '../src/ui/decoder/canvasCoords';
import { CoalescedRedrawScheduler } from '../src/ui/decoder/redrawScheduler';

/**
 * Generates a deterministic meteorological-style grayscale test chart:
 * - High-contrast left margin alignment marker (x = 0..2% black, 2..6% white, 6..10% black)
 * - Wide vertical grayscale step bars (top 55%) + smooth horizontal gradient & bold isobar grid (bottom 45%)
 * - Easily verifies both horizontal left-edge phase accuracy and slant straightness
 */
function generateWefaxChart(width: number, height: number): ImageBuffer {
  const data = new Uint8ClampedArray(width * height * 4);
  const splitY = Math.floor(height * 0.55);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const fx = x / width;
      let lum: number;

      // Crisp left-margin fiducial bar to expose any horizontal offset or slant drift
      if (fx < 0.025) {
        lum = 20;
      } else if (fx < 0.065) {
        lum = 240;
      } else if (fx < 0.095) {
        lum = 20;
      } else if (fx > 0.96) {
        lum = 235;
      } else if (y < splitY) {
        // 8 wide grayscale step bars
        const step = Math.min(7, Math.floor(((fx - 0.095) / 0.865) * 8));
        lum = Math.round(24 + (step * 210) / 7);
      } else {
        // Smooth gradient + bold vertical reference lines at 35%, 55%, 75%
        const nearGrid =
          Math.abs(fx - 0.35) < 0.012 ||
          Math.abs(fx - 0.55) < 0.012 ||
          Math.abs(fx - 0.75) < 0.012;
        if (nearGrid) {
          lum = 20;
        } else {
          lum = Math.round(32 + ((fx - 0.095) / 0.865) * 200);
        }
      }

      const o = (y * width + x) * 4;
      data[o] = lum;
      data[o + 1] = lum;
      data[o + 2] = lum;
      data[o + 3] = 255;
    }
  }
  return { width, height, data };
}

/** Compares decoded WEFAX grayscale frame against reference chart over overlapping rows. */
function compareWefaxToRef(
  ref: ImageBuffer,
  actual: ImageBuffer,
  options?: { startRow?: number; endRow?: number },
): { mae: number; psnr: number; rowsCompared: number } {
  const overlapH = Math.min(ref.height, actual.height);
  const startRow = options?.startRow ?? 1;
  const endRow = Math.min(overlapH, options?.endRow ?? overlapH - 1);
  const cropRef: ImageBuffer = {
    width: ref.width,
    height: overlapH,
    data: ref.data.subarray(0, ref.width * overlapH * 4),
  };
  const cropAct: ImageBuffer = {
    width: actual.width,
    height: overlapH,
    data: actual.data.subarray(0, actual.width * overlapH * 4),
  };
  const metrics = compareImages(cropRef, cropAct, {
    startRow,
    endRow,
    grayscaleOnly: true,
  });
  return { mae: metrics.mae, psnr: metrics.psnr, rowsCompared: Math.max(0, endRow - startRow) };
}

describe('WEFAX (HF Radiofax) Pure-TS DSP Core', () => {
  it('validates WMO timing presets, pixel dimensions, and 15-minute mobile Int16 memory budget', () => {
    expect(getWefaxWidth(576)).toBe(1809);
    expect(getWefaxWidth(288)).toBe(905);
    expect(getWefaxLineMs(60)).toBe(1000);
    expect(getWefaxLineMs(90)).toBeCloseTo(666.6667, 3);
    expect(getWefaxLineMs(120)).toBe(500);
    expect(getWefaxLineMs(240)).toBe(250);

    // Standard WMO: 5s Start + 30s Phasing + 600s (1200 lines @ 120 LPM) + 5s Stop + 10s Black = 650s
    expect(WEFAX_TIMING_PRESETS.standard).toEqual({
      startSec: 5,
      phasingSec: 30,
      stopSec: 5,
      blackTailSec: 10,
    });
    expect(estimateWefaxDurationMs(1200, 120, 'standard')).toBe(650_000);
    expect(estimateWefaxDurationMs(120, 120, 'fast')).toBe(70_000);

    // 15-minute long chart @ IOC 576, 120 LPM (1800 lines) at 4000 Hz Int16 storage
    const mem15m = estimateWefaxMemoryBytes(1800, 576, 120, 4000);
    // Max ceiling 2400 lines (20 min @ 120 LPM)
    const memMax = estimateWefaxMemoryBytes(WEFAX_MAX_LINES, 576, 120, 4000);

    const mb15m = mem15m.totalBytes / (1024 * 1024);
    const mbMax = memMax.totalBytes / (1024 * 1024);
    console.info(
      `[WEFAX Memory] 15m (1809x1800): rawFreq=${(mem15m.rawFreqBytes / (1024 * 1024)).toFixed(2)}MiB + gray=${(mem15m.grayscaleBytes / (1024 * 1024)).toFixed(2)}MiB = ${mb15m.toFixed(2)}MiB | 20m cap (1809x2400): ${mbMax.toFixed(2)}MiB`,
    );

    expect(mem15m.durationSec).toBe(900);
    expect(mb15m).toBeLessThan(12); // Target: ~10-15 MB
    expect(mbMax).toBeLessThan(15); // Even 2400-line ceiling stays under 15 MiB

    // Contrast & invert preprocessing sanity
    expect(preprocessWefaxLuminance(255, { invertImage: true })).toBe(0);
    expect(preprocessWefaxLuminance(0, { invertImage: true })).toBe(255);
    expect(preprocessWefaxLuminance(220, { highContrast: true })).toBeGreaterThan(235);
    expect(preprocessWefaxLuminance(35, { highContrast: true })).toBeLessThan(20);
  });

  const loopbackMatrix: ReadonlyArray<{
    readonly ioc: WefaxIoc;
    readonly lpm: WefaxLpm;
    readonly sampleRate: number;
    readonly height: number;
    readonly initIoc: WefaxIoc;
  }> = [
    // IOC 576 @ 120 LPM at both 44100 Hz and 48000 Hz (initialized with wrong IOC 288 to prove Auto APT switch!)
    { ioc: 576, lpm: 120, sampleRate: 48000, height: 24, initIoc: 288 },
    { ioc: 576, lpm: 120, sampleRate: 44100, height: 24, initIoc: 288 },
    // IOC 288 @ 120 LPM at both 44100 Hz and 48000 Hz (initialized with IOC 576 to prove 675 Hz APT switch!)
    { ioc: 288, lpm: 120, sampleRate: 48000, height: 24, initIoc: 576 },
    { ioc: 288, lpm: 120, sampleRate: 44100, height: 24, initIoc: 576 },
    // 60 LPM, 90 LPM, 240 LPM coverage across both sample rates
    { ioc: 576, lpm: 60, sampleRate: 48000, height: 12, initIoc: 288 },
    { ioc: 288, lpm: 90, sampleRate: 44100, height: 16, initIoc: 576 },
    { ioc: 576, lpm: 240, sampleRate: 48000, height: 32, initIoc: 288 },
    { ioc: 288, lpm: 240, sampleRate: 44100, height: 32, initIoc: 576 },
  ];

  for (const cfg of loopbackMatrix) {
    it(`round-trips IOC ${cfg.ioc} @ ${cfg.lpm} LPM (${cfg.sampleRate} Hz) via Auto APT + Auto Phasing + Auto Stop`, () => {
      const width = getWefaxWidth(cfg.ioc);
      const refChart = generateWefaxChart(width, cfg.height);
      const tx = encodeWefax(refChart, {
        sampleRate: cfg.sampleRate,
        ioc: cfg.ioc,
        lpm: cfg.lpm,
        timingPreset: 'fast',
      });

      // Prepend 0.4s silence so Auto APT activates from idle
      const lead = new Float32Array(Math.round(0.4 * cfg.sampleRate));
      const fullStream = new Float32Array(lead.length + tx.samples.length);
      fullStream.set(tx.samples, lead.length);

      const frame = decodeWefaxOffline(fullStream, cfg.sampleRate, {
        ioc: cfg.initIoc,
        lpm: cfg.lpm,
        autoApt: true,
        chunkSize: 4096,
      });

      expect(frame).not.toBeNull();
      expect(frame!.aptStartDetected).toBe(true);
      expect(frame!.aptStopDetected).toBe(true);
      expect(frame!.phasingLocked).toBe(true);
      expect(frame!.phasingInverted).toBe(false);
      expect(frame!.ioc).toBe(cfg.ioc);
      expect(frame!.width).toBe(width);
      expect(Math.abs(frame!.height - cfg.height)).toBeLessThanOrEqual(2);
      expect(frame!.rawFreqDeciHz).toBeInstanceOf(Int16Array);
      expect(frame!.storeSampleRate).toBeGreaterThanOrEqual(3600);
      expect(frame!.storeSampleRate).toBeLessThanOrEqual(4500);

      const decodedImg = grayscaleToImageBuffer(frame!.grayscale, frame!.width, frame!.height);
      const metrics = compareWefaxToRef(refChart, decodedImg);

      // Verify lossless redraw at (slantPpm, 0) matches live decoded image
      const redrawnImg = redrawWefaxFrame(frame!, { slantPpm: frame!.slantPpm, phaseMs: 0 });
      const redrawMetrics = compareWefaxToRef(refChart, redrawnImg);

      console.info(
        `[WEFAX Loopback IOC${cfg.ioc} ${cfg.lpm}LPM @ ${cfg.sampleRate}Hz] H=${frame!.height}/${cfg.height} Slant=${frame!.slantPpm.toFixed(1)}ppm MAE=${metrics.mae.toFixed(2)} RedrawMAE=${redrawMetrics.mae.toFixed(2)} PSNR=${metrics.psnr.toFixed(2)}dB StoreRate=${frame!.storeSampleRate}Hz`,
      );

      expect(metrics.mae).toBeLessThanOrEqual(12);
      expect(redrawMetrics.mae).toBeLessThanOrEqual(12);
    });
  }

  it('auto-detects inverted phasing (5% black pulse on 95% white body) and locks x = 0 cleanly', () => {
    const sampleRate = 48000;
    const ioc: WefaxIoc = 576;
    const lpm: WefaxLpm = 120;
    const width = getWefaxWidth(ioc);
    const refChart = generateWefaxChart(width, 20);

    const tx = encodeWefax(refChart, {
      sampleRate,
      ioc,
      lpm,
      timingPreset: 'fast',
      invertPhasing: true,
    });

    const frame = decodeWefaxOffline(tx.samples, sampleRate, {
      ioc: 288,
      lpm,
      autoApt: true,
    });

    expect(frame).not.toBeNull();
    expect(frame!.aptStartDetected).toBe(true);
    expect(frame!.phasingLocked).toBe(true);
    expect(frame!.phasingInverted).toBe(true);
    expect(frame!.aptStopDetected).toBe(true);
    expect(frame!.ioc).toBe(576);

    const metrics = compareWefaxToRef(
      refChart,
      grayscaleToImageBuffer(frame!.grayscale, frame!.width, frame!.height),
    );
    console.info(`[WEFAX Inverted Phasing] H=${frame!.height}/20 MAE=${metrics.mae.toFixed(2)}`);
    expect(metrics.mae).toBeLessThanOrEqual(12);
  });

  it('supports mid-stream manual forceStart (no preamble) + Tap-to-Align Left Edge phase redraw + stopAndCapture', () => {
    const sampleRate = 48000;
    const ioc: WefaxIoc = 576;
    const lpm: WefaxLpm = 120;
    const width = getWefaxWidth(ioc);
    const height = 24;
    const refChart = generateWefaxChart(width, height);

    // Encode image ONLY (zero APT start, zero phasing, zero stop — pure mid-broadcast cut-in!)
    const tx = encodeWefax(refChart, {
      sampleRate,
      ioc,
      lpm,
      timingOverride: { startSec: 0, phasingSec: 0, stopSec: 0, blackTailSec: 0.5 },
    });

    // Cut in 1.285 seconds into the broadcast (line 2 + 285 ms horizontal shift -> true left edge appears at x ~= 43% across!)
    // Actually prepend 1.0s of earlier image rows so pre-roll has valid data, then call forceStart at an arbitrary offset
    const lineSamplesPcm = Math.round((60 / lpm) * sampleRate);
    const offsetMs = 140; // Started 140 ms early relative to row 2 -> true left edge appears at x = (140/500)*1809 ~= 506.5 px
    const forceStartSample = Math.round(2 * lineSamplesPcm - (offsetMs / 1000) * sampleRate);

    const decoder = new WefaxDecoder({ sampleRate, ioc, lpm, autoApt: false });
    // Feed initial pre-roll before user hits Force Start
    for (let i = 0; i < forceStartSample; i += 2048) {
      decoder.processSamples(tx.samples.subarray(i, Math.min(forceStartSample, i + 2048)));
    }

    decoder.forceStart({ ioc, lpm });
    expect(decoder.getStatus().state).toBe('receiving');

    // Feed remaining broadcast and manually stopAndCapture before EOF
    const stopSample = Math.min(tx.samples.length, forceStartSample + 18 * lineSamplesPcm);
    for (let i = forceStartSample; i < stopSample; i += 2048) {
      decoder.processSamples(tx.samples.subarray(i, Math.min(stopSample, i + 2048)));
    }

    const frame = decoder.stopAndCapture();
    expect(frame).not.toBeNull();
    expect(frame!.aptStartDetected).toBe(false);
    expect(frame!.phasingLocked).toBe(false);
    expect(frame!.height).toBeGreaterThanOrEqual(15);

    // Measure shifted left-margin fiducial (dark-white-dark bar at x=0..9.5%) on decoded row 3
    // Expected shifted position of x=0 is at x = (140 / 500) * 1809 ~= 506 px
    const row3Offset = 3 * width;
    // Find white stripe center (true center is at 4.5% of width = ~81 px from true x=0)
    const stripeW = Math.round(width * 0.04);
    let bestStripeStart = 0;
    let bestStripeAvg = -1;
    for (let x = 200; x < 900; x++) {
      let sum = 0;
      for (let k = 0; k < stripeW; k++) sum += frame!.grayscale[row3Offset + x + k];
      const avg = sum / stripeW;
      if (avg > bestStripeAvg) {
        bestStripeAvg = avg;
        bestStripeStart = x;
      }
    }
    const clickedLeftEdgeX = Math.max(0, bestStripeStart - Math.round(width * 0.025));

    // Convert user click X -> phaseMs and redraw losslessly
    const computedPhaseMs = wefaxPixelXToPhaseMs(clickedLeftEdgeX, width, lpm, 0);
    expect(Math.abs(computedPhaseMs - offsetMs)).toBeLessThan(6);

    const alignedImg = redrawWefaxFrame(frame!, { slantPpm: 0, phaseMs: computedPhaseMs });

    // Compare aligned rows against reference rows starting from row 2
    const refSlice: ImageBuffer = {
      width,
      height: frame!.height - 1,
      data: refChart.data.subarray(2 * width * 4, (2 + frame!.height - 1) * width * 4),
    };
    const alignedSlice: ImageBuffer = {
      width,
      height: frame!.height - 1,
      data: alignedImg.data.subarray(0, (frame!.height - 1) * width * 4),
    };
    const beforeMetrics = compareImages(
      refSlice,
      grayscaleToImageBuffer(frame!.grayscale.subarray(0, (frame!.height - 1) * width), width, frame!.height - 1),
      { startRow: 1, endRow: frame!.height - 2, grayscaleOnly: true },
    );
    const afterMetrics = compareImages(refSlice, alignedSlice, {
      startRow: 1,
      endRow: frame!.height - 2,
      grayscaleOnly: true,
    });

    console.info(
      `[WEFAX Tap-to-Align] ClickedX=${clickedLeftEdgeX}px -> Phase=${computedPhaseMs.toFixed(2)}ms (true ${offsetMs}ms) BeforeMAE=${beforeMetrics.mae.toFixed(2)} AfterMAE=${afterMetrics.mae.toFixed(2)}`,
    );

    expect(beforeMetrics.mae).toBeGreaterThan(30);
    expect(afterMetrics.mae).toBeLessThanOrEqual(12);
  });

  it('tracks and rescues +-300 ppm clock drift via Phasing Slant estimation and post-decode Slant redraw', () => {
    const sampleRate = 48000;
    const ioc: WefaxIoc = 576;
    const lpm: WefaxLpm = 120;
    const width = getWefaxWidth(ioc);
    const height = 40;
    const refChart = generateWefaxChart(width, height);

    // 1. Auto Phasing slant estimation (with 15s phasing = 30 lines for solid slope baseline)
    const txWithPhasing = encodeWefax(refChart, {
      sampleRate,
      ioc,
      lpm,
      timingOverride: { startSec: 2, phasingSec: 15, stopSec: 2, blackTailSec: 0.5 },
    });

    for (const driftPpm of [300, -300]) {
      const driftedPcm = resampleLinear(txWithPhasing.samples, 1 + driftPpm * 1e-6);
      const frame = decodeWefaxOffline(driftedPcm, sampleRate, {
        ioc: 288,
        lpm,
        autoApt: true,
      });

      expect(frame).not.toBeNull();
      expect(frame!.aptStartDetected).toBe(true);
      expect(frame!.phasingLocked).toBe(true);
      expect(frame!.aptStopDetected).toBe(true);

      const autoMetrics = compareWefaxToRef(
        refChart,
        grayscaleToImageBuffer(frame!.grayscale, frame!.width, frame!.height),
        { startRow: 2, endRow: height - 2 },
      );

      // Compare against uncompensated (slantPpm = 0) redraw at the bottom rows to prove slant straightened the image
      const uncompBottom = compareWefaxToRef(
        refChart,
        redrawWefaxFrame(frame!, { slantPpm: 0, phaseMs: 0 }),
        { startRow: height - 8, endRow: height - 2 },
      );
      const rescuedBottom = compareWefaxToRef(
        refChart,
        redrawWefaxFrame(frame!, { slantPpm: driftPpm, phaseMs: 0 }),
        { startRow: height - 8, endRow: height - 2 },
      );

      console.info(
        `[WEFAX Drift ${driftPpm > 0 ? '+' : ''}${driftPpm}ppm] PhasingEstSlant=${frame!.slantPpm.toFixed(1)}ppm AutoMAE=${autoMetrics.mae.toFixed(2)} UncompBottomMAE=${uncompBottom.mae.toFixed(2)} RescuedBottomMAE=${rescuedBottom.mae.toFixed(2)}`,
      );

      expect(Math.abs(frame!.slantPpm - driftPpm)).toBeLessThan(70);
      expect(autoMetrics.mae).toBeLessThanOrEqual(12);
      expect(rescuedBottom.mae).toBeLessThanOrEqual(12);
      expect(rescuedBottom.mae).toBeLessThan(uncompBottom.mae);
    }
  });

  it('resists false triggers on pure noise and decodes reliably at 15 dB SNR (APT Start, Phasing, Image, Stop)', () => {
    const sampleRate = 48000;
    const ioc: WefaxIoc = 576;
    const lpm: WefaxLpm = 120;
    const width = getWefaxWidth(ioc);
    const height = 24;
    const refChart = generateWefaxChart(width, height);

    // 1. Pure band-limited / white noise for 8 seconds must NEVER falsely trigger APT Start
    const pureNoise = addAwgn(new Float32Array(sampleRate * 8).fill(0.001), -40, 99123);
    const noiseDec = new WefaxDecoder({ sampleRate, ioc: 288, lpm, autoApt: true });
    for (let i = 0; i < pureNoise.length; i += 4096) {
      noiseDec.processSamples(pureNoise.subarray(i, Math.min(pureNoise.length, i + 4096)));
    }
    expect(noiseDec.getStatus().state).toBe('idle');
    expect(noiseDec.getLastCompletedFrame()).toBeNull();

    // 2. Real WEFAX broadcast at 15 dB SNR (for both IOC 576 and IOC 288)
    for (const testIoc of [576, 288] as const) {
      const testWidth = getWefaxWidth(testIoc);
      const chart = testIoc === 576 ? refChart : generateWefaxChart(testWidth, height);
      const tx = encodeWefax(chart, {
        sampleRate,
        ioc: testIoc,
        lpm,
        timingPreset: 'fast',
      });
      const noisy = addAwgn(tx.samples, 15, testIoc === 576 ? 4242 : 7373);
      const frame = decodeWefaxOffline(noisy, sampleRate, {
        ioc: testIoc === 576 ? 288 : 576,
        lpm,
        autoApt: true,
      });

      expect(frame).not.toBeNull();
      expect(frame!.aptStartDetected).toBe(true);
      expect(frame!.phasingLocked).toBe(true);
      expect(frame!.aptStopDetected).toBe(true);
      expect(frame!.ioc).toBe(testIoc);
      expect(Math.abs(frame!.height - height)).toBeLessThanOrEqual(2);

      const metrics = compareWefaxToRef(
        chart,
        grayscaleToImageBuffer(frame!.grayscale, frame!.width, frame!.height),
      );
      console.info(
        `[WEFAX 15dB SNR IOC${testIoc}] H=${frame!.height}/${height} Slant=${frame!.slantPpm.toFixed(1)}ppm MAE=${metrics.mae.toFixed(2)} PSNR=${metrics.psnr.toFixed(2)}dB`,
      );
      expect(metrics.mae).toBeLessThanOrEqual(22);
    }
  });

  it('guards Phasing initial Slant on noisy short preambles and supports live mid-reception phase alignment', () => {
    const sampleRate = 48000;
    const ioc: WefaxIoc = 576;
    const lpm: WefaxLpm = 120;
    const width = getWefaxWidth(ioc);
    const refChart = generateWefaxChart(width, 20);

    // Very short 3s phasing (only 6 lines) under heavy 8 dB noise: Slant safety valve must stay bounded
    const txShort = encodeWefax(refChart, {
      sampleRate,
      ioc,
      lpm,
      timingOverride: { startSec: 2, phasingSec: 3, stopSec: 2, blackTailSec: 0.5 },
    });
    const heavyNoise = addAwgn(txShort.samples, 8, 55511);
    const frame = decodeWefaxOffline(heavyNoise, sampleRate, { ioc, lpm, autoApt: true });
    expect(frame).not.toBeNull();
    expect(Math.abs(frame!.slantPpm)).toBeLessThanOrEqual(1000);

    // Live mid-reception adjustLivePhaseMs() immediately re-renders decoded rows without stopping reception
    const txNoPreamble = encodeWefax(refChart, {
      sampleRate,
      ioc,
      lpm,
      timingOverride: { startSec: 0, phasingSec: 0, stopSec: 0, blackTailSec: 0.5 },
    });
    const lineSamples = Math.round((60 / lpm) * sampleRate);
    const earlyMs = 120;
    const startSample = Math.round(2 * lineSamples - (earlyMs / 1000) * sampleRate);
    const dec = new WefaxDecoder({ sampleRate, ioc, lpm, autoApt: false });
    dec.processSamples(txNoPreamble.samples.subarray(0, startSample));
    dec.forceStart({ ioc, lpm });
    dec.processSamples(txNoPreamble.samples.subarray(startSample, startSample + 10 * lineSamples));
    expect(dec.getStatus().state).toBe('receiving');
    expect(dec.getStatus().currentLine).toBeGreaterThanOrEqual(8);

    const rerendered = dec.adjustLivePhaseMs(earlyMs);
    expect(rerendered).not.toBeNull();
    expect(dec.getStatus().state).toBe('receiving');
    const alignedRef: ImageBuffer = {
      width,
      height: rerendered!.height,
      data: refChart.data.subarray(2 * width * 4, (2 + rerendered!.height) * width * 4),
    };
    const liveMetrics = compareImages(
      alignedRef,
      grayscaleToImageBuffer(rerendered!.grayscale, rerendered!.width, rerendered!.height),
      { startRow: 1, endRow: rerendered!.height - 1, grayscaleOnly: true },
    );
    expect(liveMetrics.mae).toBeLessThanOrEqual(12);
  });

  it('maps pointer clicks accurately under object-fit: contain (pillarboxed & letterboxed)', () => {
    // 1. Pillarboxed: 600x400 element displaying 1809x1809 square image -> drawn 400x400 centered at offsetX = 100
    const pillarRect = { left: 20, top: 50, width: 600, height: 400 };
    // Click inside left empty margin (clientX = 20 + 50 = 70 < 120) -> outside
    const leftMargin = mapClientPointToImageCoords(70, 200, pillarRect, 1809, 1809);
    expect(leftMargin.inside).toBe(false);
    // Click at exact left edge of rendered image (clientX = 20 + 100 = 120) -> x = 0
    const leftEdge = mapClientPointToImageCoords(120, 200, pillarRect, 1809, 1809);
    expect(leftEdge.inside).toBe(true);
    expect(leftEdge.x).toBeCloseTo(0, 3);
    // Click at 25% across rendered image (clientX = 120 + 100 = 220) -> x = 1809 * 0.25 = 452.25
    const quarter = mapClientPointToImageCoords(220, 250, pillarRect, 1809, 1809);
    expect(quarter.inside).toBe(true);
    expect(quarter.x).toBeCloseTo(452.25, 2);

    // 2. Letterboxed: 400x600 element displaying 1809x904.5 (2:1) image -> drawn 400x200 centered at offsetY = 200
    const letterRect = { left: 10, top: 30, width: 400, height: 600 };
    const topMargin = mapClientPointToImageCoords(210, 100, letterRect, 1809, 905);
    expect(topMargin.inside).toBe(false);
    const midLetter = mapClientPointToImageCoords(210, 330, letterRect, 1809, 905);
    expect(midLetter.inside).toBe(true);
    expect(midLetter.x).toBeCloseTo(904.5, 2);
  });

  it('decodes full 200-line IOC 576 chart without premature Stop or over-trimming despite ~450 Hz repeating image stripes', () => {
    const sampleRate = 48000;
    const ioc: WefaxIoc = 576;
    const lpm: WefaxLpm = 120;
    const width = getWefaxWidth(ioc);
    const height = 200;
    const refChart = generateWefaxChart(width, height);

    // Inject worst-case intermittent ~450 Hz periodic stripes (8 px period -> 3618/8 ~= 452 Hz)
    // across lines 165..196 (spanning 15 seconds before the true 450 Hz Stop tone at line 200)
    // to verify neither premature Stop nor stale `stopFirstDemodAbs` over-trimming can drop lines!
    for (let y = 165; y < 196; y++) {
      // Alternate striped zones and normal chart zones so leaky counter would previously stay > 0
      const hasStripes = (y % 2) === 0;
      if (!hasStripes) continue;
      for (let x = 350; x < 900; x++) {
        const lum = ((x >> 2) & 1) === 0 ? 15 : 245;
        const o = (y * width + x) * 4;
        refChart.data[o] = lum;
        refChart.data[o + 1] = lum;
        refChart.data[o + 2] = lum;
      }
    }

    const tx = encodeWefax(refChart, {
      sampleRate,
      ioc,
      lpm,
      timingPreset: 'fast',
    });

    const frame = decodeWefaxOffline(tx.samples, sampleRate, {
      ioc: 576,
      lpm,
      autoApt: true,
    });

    expect(frame).not.toBeNull();
    expect(frame!.aptStartDetected).toBe(true);
    expect(frame!.aptStopDetected).toBe(true);
    expect(frame!.phasingLocked).toBe(true);
    // Must preserve the full 200 lines (within +-1 line), NEVER dropping 21 lines to 179!
    expect(Math.abs(frame!.height - height)).toBeLessThanOrEqual(1);

    const metrics = compareWefaxToRef(
      refChart,
      grayscaleToImageBuffer(frame!.grayscale, frame!.width, frame!.height),
      { startRow: 2, endRow: Math.min(height, frame!.height) - 2 },
    );
    console.info(
      `[WEFAX 200-Line 450Hz-Stripe Guard] H=${frame!.height}/${height} MAE=${metrics.mae.toFixed(2)}`,
    );
    expect(metrics.mae).toBeLessThanOrEqual(8);
  });

  it('rescues a mid-chart +25 ms audio tear cleanly via a row shift without disturbing the upper half', () => {
    const sampleRate = 48000;
    const ioc: WefaxIoc = 576;
    const lpm: WefaxLpm = 120;
    const width = getWefaxWidth(ioc);
    const height = 40;
    const refChart = generateWefaxChart(width, height);

    const tx = encodeWefax(refChart, {
      sampleRate,
      ioc,
      lpm,
      timingOverride: { startSec: 0, phasingSec: 0, stopSec: 0, blackTailSec: 1 },
    });

    // Inject a +25 ms TX underrun pause (silence/carrier) right at row 28 (70% down)
    const lineSamples = Math.round((60 / lpm) * sampleRate);
    const tearRow = 28;
    const tearSample = tearRow * lineSamples;
    const pauseSamples = Math.round(0.025 * sampleRate); // +25 ms
    const torn = new Float32Array(tx.samples.length + pauseSamples);
    torn.set(tx.samples.subarray(0, tearSample), 0);
    // Pause region stays 0 (silence/underrun) -> shifts lower half RIGHT by +25 ms
    torn.set(tx.samples.subarray(tearSample), tearSample + pauseSamples);

    const frame = decodeWefaxOffline(torn, sampleRate, {
      ioc,
      lpm,
      forceManual: true,
      maxLines: height,
    });
    expect(frame).not.toBeNull();
    expect(frame!.height).toBe(height);

    // Before the repair: upper half is crisp, lower half is heavily shifted
    const rawImg = grayscaleToImageBuffer(frame!.grayscale, width, height);
    const upperBefore = compareWefaxToRef(refChart, rawImg, { startRow: 2, endRow: tearRow - 2 });
    const lowerBefore = compareWefaxToRef(refChart, rawImg, { startRow: tearRow + 2, endRow: height - 2 });

    // Shift everything from tearRow on by +25 ms
    const rescuedImg = redrawWefaxFrame(frame!, {
      slantPpm: 0,
      phaseMs: 0,
      rowShifts: [{ startRow: tearRow, endRow: height - 1, offsetMs: 25 }],
    });
    const upperAfter = compareWefaxToRef(refChart, rescuedImg, { startRow: 2, endRow: tearRow - 2 });
    const lowerAfter = compareWefaxToRef(refChart, rescuedImg, { startRow: tearRow + 2, endRow: height - 2 });

    console.info(
      `[WEFAX Tear Split Rescue] UpperMAE=${upperBefore.mae.toFixed(2)}->${upperAfter.mae.toFixed(2)} LowerMAE=${lowerBefore.mae.toFixed(2)}->${lowerAfter.mae.toFixed(2)}`,
    );

    expect(upperBefore.mae).toBeLessThanOrEqual(8);
    expect(upperAfter.mae).toBeCloseTo(upperBefore.mae, 2);
    expect(lowerBefore.mae).toBeGreaterThan(25);
    expect(lowerAfter.mae).toBeLessThanOrEqual(8);
  });

  it('estimates WEFAX image-based Auto Slant accurately across +-260 ppm drift with a mid-chart tear and guards against regression', () => {
    const sampleRate = 48000;
    const ioc: WefaxIoc = 576;
    const lpm: WefaxLpm = 120;
    const width = getWefaxWidth(ioc);
    const height = 80;
    const refChart = generateWefaxChart(width, height);

    const tx = encodeWefax(refChart, {
      sampleRate,
      ioc,
      lpm,
      timingOverride: { startSec: 0, phasingSec: 0, stopSec: 0, blackTailSec: 1 },
    });

    // 1. Slanted (+260 ppm and -260 ppm) WITH a mid-chart +25 ms tear at row 52!
    for (const driftPpm of [260, -260]) {
      const drifted = resampleLinear(tx.samples, 1 + driftPpm * 1e-6);
      const lineSamples = Math.round((60 / lpm) * sampleRate);
      const tearSample = 52 * lineSamples;
      const pauseSamples = Math.round(0.025 * sampleRate);
      const tornDrifted = new Float32Array(drifted.length + pauseSamples);
      tornDrifted.set(drifted.subarray(0, tearSample), 0);
      tornDrifted.set(drifted.subarray(tearSample), tearSample + pauseSamples);

      const frame = decodeWefaxOffline(tornDrifted, sampleRate, {
        ioc,
        lpm,
        forceManual: true,
        maxLines: height,
      });
      expect(frame).not.toBeNull();

      const est = estimateWefaxAutoSlant(frame!);
      const beforeBottom = compareWefaxToRef(
        refChart,
        grayscaleToImageBuffer(frame!.grayscale, width, height),
        { startRow: 36, endRow: 50 },
      );
      const rescued = redrawWefaxFrame(frame!, {
        slantPpm: est.slantPpm,
        phaseMs: 0,
        rowShifts: [{ startRow: 52, endRow: height - 1, offsetMs: 25 }],
      });
      const afterUpper = compareWefaxToRef(refChart, rescued, { startRow: 36, endRow: 50 });
      const afterLower = compareWefaxToRef(refChart, rescued, { startRow: 56, endRow: height - 4 });

      console.info(
        `[WEFAX Image AutoSlant ${driftPpm > 0 ? '+' : ''}${driftPpm}ppm + Tear] Est=${est.slantPpm.toFixed(1)}ppm Applied=${est.applied} Pairs=${est.inlierPairs} UpperMAE=${beforeBottom.mae.toFixed(2)}->${afterUpper.mae.toFixed(2)} LowerMAE=${afterLower.mae.toFixed(2)}`,
      );

      expect(est.applied).toBe(true);
      expect(Math.abs(est.slantPpm - driftPpm)).toBeLessThan(45);
      expect(afterUpper.mae).toBeLessThan(beforeBottom.mae);
      expect(afterUpper.mae).toBeLessThanOrEqual(8);
      expect(afterLower.mae).toBeLessThanOrEqual(8);
    }

    // 2. Base slant composition check: frame already carries base slant +100 ppm + residual +200 ppm -> ~+300 ppm
    const drifted300 = resampleLinear(tx.samples, 1 + 300e-6);
    const rawFrame300 = decodeWefaxOffline(drifted300, sampleRate, {
      ioc,
      lpm,
      forceManual: true,
      maxLines: height,
    })!;
    const preRedrawn = redrawWefaxFrame(rawFrame300, { slantPpm: 100, phaseMs: 0 });
    const preGray = new Uint8Array(width * height);
    for (let i = 0; i < width * height; i++) preGray[i] = preRedrawn.data[i * 4];
    const base100Frame = { ...rawFrame300, slantPpm: 100, grayscale: preGray };
    const estComposed = estimateWefaxAutoSlant(base100Frame);
    expect(estComposed.applied).toBe(true);
    expect(Math.abs(estComposed.slantPpm - 300)).toBeLessThan(45);

    // 3. Anti-regression guardrails: already-aligned 0 ppm chart & blank/noisy chart must NOT degrade
    const cleanFrame = decodeWefaxOffline(tx.samples, sampleRate, {
      ioc,
      lpm,
      forceManual: true,
      maxLines: height,
    })!;
    const estClean = estimateWefaxAutoSlant(cleanFrame);
    expect(estClean.applied).toBe(false);
    expect(estClean.slantPpm).toBe(cleanFrame.slantPpm);

    const blankFrame = {
      ...cleanFrame,
      slantPpm: 42,
      grayscale: new Uint8Array(width * height).fill(240),
    };
    const estBlank = estimateWefaxAutoSlant(blankFrame);
    expect(estBlank.applied).toBe(false);
    expect(estBlank.slantPpm).toBe(42);
  });

  it('renders 2x interactive preview LOD (previewScale: 2) on 1809x1000 charts with exact Uint32 RGBA packing', () => {
    // 1. Verify endian-safe Uint32 RGBA packing byte-for-byte on odd pixel count (1809 x 3)
    const oddGray = new Uint8Array(1809 * 3);
    for (let i = 0; i < oddGray.length; i++) {
      oddGray[i] = (i * 37 + 13) & 0xff;
    }
    const packed = grayscaleToImageBuffer(oddGray, 1809, 3);
    expect(packed.width).toBe(1809);
    expect(packed.height).toBe(3);
    for (let i = 0; i < oddGray.length; i++) {
      const v = oddGray[i];
      const o = i * 4;
      expect(packed.data[o]).toBe(v);
      expect(packed.data[o + 1]).toBe(v);
      expect(packed.data[o + 2]).toBe(v);
      expect(packed.data[o + 3]).toBe(255);
    }

    // 2. Synthesize a 1809 x 1000 WEFAX raw frequency buffer (4 kHz @ 120 LPM -> 2000 samples/line)
    const width = 1809;
    const height = 1000;
    const rawRate = 4000;
    const lineSamples = 2000; // 0.5 s/line * 4000 Hz
    const rawFreqDeciHz = new Int16Array((height + 4) * lineSamples);
    for (let y = 0; y < height + 4; y++) {
      const rowBase = y * lineSamples;
      for (let s = 0; s < lineSamples; s++) {
        const fx = s / lineSamples;
        const level = fx < 0.08 ? 0.05 : fx < 0.14 ? 0.95 : 0.5 + 0.4 * Math.sin(fx * 18 + y * 0.02);
        const freqHz = 1500 + Math.max(0, Math.min(1, level)) * 800;
        rawFreqDeciHz[rowBase + s] = Math.round(freqHz * 10);
      }
    }

    const syntheticFrame = {
      ioc: 576 as const,
      lpm: 120 as const,
      color: false,
      width,
      height,
      grayscale: new Uint8Array(width * height),
      rawFreqDeciHz,
      storeSampleRate: rawRate,
      anchorSample: lineSamples,
      slantPpm: 0,
      phaseMs: 0,
      aptStartDetected: true,
      aptStopDetected: true,
      phasingLocked: true,
      phasingInverted: false,
    };

    const adjustments = {
      slantPpm: 180,
      phaseMs: -12.5,
      rowShifts: [{ startRow: 600, endRow: height - 1, offsetMs: 20 }],
    };

    const t0 = performance.now();
    const previewImg = redrawWefaxFrame(syntheticFrame, { ...adjustments, previewScale: 2 });
    const previewMs = performance.now() - t0;

    const t1 = performance.now();
    const fullImg = redrawWefaxFrame(syntheticFrame, { ...adjustments, previewScale: 1 });
    const fullMs = performance.now() - t1;

    console.info(
      `[WEFAX 1809x1000 Redraw Perf] Preview(904x500)=${previewMs.toFixed(2)}ms Full(1809x1000)=${fullMs.toFixed(2)}ms`,
    );

    expect(previewImg.width).toBe(904);
    expect(previewImg.height).toBe(500);
    expect(fullImg.width).toBe(1809);
    expect(fullImg.height).toBe(1000);

    // Compare half-res preview against corresponding 2x2 full-res coordinates
    let absDiffSum = 0;
    const count = previewImg.width * previewImg.height;
    for (let py = 0; py < previewImg.height; py++) {
      const fy = py * 2;
      for (let px = 0; px < previewImg.width; px++) {
        const fx = Math.min(fullImg.width - 1, Math.round((px + 0.5) * (fullImg.width / previewImg.width) - 0.5));
        const pVal = previewImg.data[(py * previewImg.width + px) * 4];
        const fVal = fullImg.data[(fy * fullImg.width + fx) * 4];
        absDiffSum += Math.abs(pVal - fVal);
      }
    }
    const mae = absDiffSum / count;
    expect(mae).toBeLessThan(3.0);
  });

  it('coalesces rapid slider bursts to at most 1 in-flight job and settles/flushes cleanly to 1:1 full resolution', async () => {
    let activeInFlight = 0;
    let maxObservedInFlight = 0;
    const executedCalls: Array<{ slant: number; isPreview: boolean }> = [];
    const previewOutputs: number[] = [];
    const fullOutputs: number[] = [];

    const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

    const scheduler = new CoalescedRedrawScheduler<number, string>({
      settleDelayMs: 25,
      runJob: async (slant, isPreview) => {
        activeInFlight++;
        maxObservedInFlight = Math.max(maxObservedInFlight, activeInFlight);
        executedCalls.push({ slant, isPreview });
        await delay(isPreview ? 8 : 12);
        activeInFlight--;
        return `${isPreview ? 'preview' : 'full'}:${slant}`;
      },
      onPreviewResult: (_res, slant) => {
        previewOutputs.push(slant);
      },
      onFullResult: (_res, slant) => {
        fullOutputs.push(slant);
      },
    });

    // 1. Burst 25 slider ticks synchronously while job #1 is in flight
    for (let tick = 1; tick <= 25; tick++) {
      scheduler.schedule(tick * 10, { interactivePreview: true });
    }

    // Wait for preview drain + 25ms settle timer + full-res settle completion
    await delay(90);

    expect(maxObservedInFlight).toBe(1);
    // Only tick #1 (started immediately) and tick #25 (coalesced single pending slot) run as preview,
    // followed by 1 automatic full-res settle for tick #25!
    expect(executedCalls).toEqual([
      { slant: 10, isPreview: true },
      { slant: 250, isPreview: true },
      { slant: 250, isPreview: false },
    ]);
    expect(previewOutputs).toEqual([10, 250]);
    expect(fullOutputs).toEqual([250]);
    expect(scheduler.isIdle()).toBe(true);

    // 2. flushFullRes() immediately promotes latest slider drag to 1:1 full-res without waiting for timer
    scheduler.schedule(320, { interactivePreview: true });
    scheduler.schedule(340, { interactivePreview: true });
    const flushed = await scheduler.flushFullRes();
    expect(flushed).toBe('full:340');
    expect(fullOutputs[fullOutputs.length - 1]).toBe(340);

    // 3. reset() invalidates any stale in-flight job
    const countBeforeReset = fullOutputs.length + previewOutputs.length;
    scheduler.schedule(999, { interactivePreview: true });
    scheduler.reset();
    await delay(30);
    expect(fullOutputs.length + previewOutputs.length).toBe(countBeforeReset);

    scheduler.dispose();
  });

  it('orders WEFAX mode presets as IOC 576 -> IOC 576 Color -> IOC 288 -> IOC 288 Color and scales color duration 3x', () => {
    expect(WEFAX_MODE_PRESETS.map((p) => p.id)).toEqual([
      'ioc576-bw',
      'ioc576-color',
      'ioc288-bw',
      'ioc288-color',
    ]);
    expect(getWefaxModeId(576, true)).toBe('ioc576-color');
    expect(parseWefaxModeId('ioc288-color')).toEqual({ ioc: 288, color: true });

    const bwMs = estimateWefaxDurationMs(100, 120, 'fast', undefined, false);
    const colorMs = estimateWefaxDurationMs(100, 120, 'fast', undefined, true);
    // 100 rows @ 120 LPM = 50s B/W vs 150s Color -> exact +100,000 ms difference
    expect(colorMs - bwMs).toBeCloseTo(100_000, 1);
  });

  it('round-trips Color WEFAX (IOC 576 @ 48 kHz & IOC 288 @ 44.1 kHz) via line-sequential R-G-B with low RGB MAE and 2x preview', () => {
    const generateColorChart = (width: number, height: number): ImageBuffer => {
      const data = new Uint8ClampedArray(width * height * 4);
      const bars: ReadonlyArray<[number, number, number]> = [
        [20, 20, 20],
        [235, 30, 30], // Red
        [30, 235, 30], // Green
        [30, 30, 235], // Blue
        [235, 235, 30], // Yellow
        [30, 235, 235], // Cyan
        [235, 30, 235], // Magenta
        [235, 235, 235], // White
      ];
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const barIdx = Math.min(bars.length - 1, Math.floor((x / width) * bars.length));
          const [r, g, b] = bars[barIdx];
          const o = (y * width + x) * 4;
          data[o] = r;
          data[o + 1] = g;
          data[o + 2] = b;
          data[o + 3] = 255;
        }
      }
      return { width, height, data };
    };

    const cases: ReadonlyArray<{ ioc: WefaxIoc; sampleRate: number; lpm: WefaxLpm; height: number }> = [
      { ioc: 576, sampleRate: 48000, lpm: 120, height: 18 },
      { ioc: 288, sampleRate: 44100, lpm: 120, height: 18 },
    ];

    for (const c of cases) {
      const width = getWefaxWidth(c.ioc);
      const ref = generateColorChart(width, c.height);
      const tx = encodeWefax(ref, {
        sampleRate: c.sampleRate,
        ioc: c.ioc,
        lpm: c.lpm,
        color: true,
        timingPreset: 'fast',
      });
      expect(tx.color).toBe(true);

      const frame = decodeWefaxOffline(tx.samples, c.sampleRate, {
        ioc: c.ioc,
        lpm: c.lpm,
        color: true,
        autoApt: true,
      });

      expect(frame).not.toBeNull();
      expect(frame!.color).toBe(true);
      expect(frame!.rgb).toBeDefined();
      expect(frame!.aptStartDetected).toBe(true);
      expect(frame!.aptStopDetected).toBe(true);
      expect(frame!.phasingLocked).toBe(true);
      expect(Math.abs(frame!.height - c.height)).toBeLessThanOrEqual(1);

      const directImg = wefaxFrameToImageBuffer(frame!);
      const redrawnImg = redrawWefaxFrame(frame!, {
        slantPpm: frame!.slantPpm,
        phaseMs: 0,
        colorLineShift: 0,
      });
      const previewImg = redrawWefaxFrame(frame!, {
        slantPpm: frame!.slantPpm,
        phaseMs: 0,
        colorLineShift: 0,
        previewScale: 2,
      });
      expect(previewImg.width).toBe(width >> 1);
      expect(previewImg.height).toBe(frame!.height >> 1);

      const directMetrics = compareImages(ref, directImg, {
        startRow: 1,
        endRow: Math.min(ref.height, directImg.height) - 1,
      });
      const redrawMetrics = compareImages(ref, redrawnImg, {
        startRow: 1,
        endRow: Math.min(ref.height, redrawnImg.height) - 1,
      });

      console.info(
        `[WEFAX Color IOC${c.ioc} @ ${c.sampleRate}Hz] H=${frame!.height}/${c.height} RGB_MAE=${directMetrics.mae.toFixed(2)} RedrawMAE=${redrawMetrics.mae.toFixed(2)} PSNR=${directMetrics.psnr.toFixed(2)}dB`,
      );
      expect(directMetrics.mae).toBeLessThanOrEqual(4.5);
      expect(redrawMetrics.mae).toBeLessThanOrEqual(4.5);
    }
  });

  it('auto-enables Color WEFAX on RX upon detecting a 200 Hz WMO Color APT Start tone', () => {
    const sampleRate = 48000;
    const ioc: WefaxIoc = 288;
    const lpm: WefaxLpm = 120;
    const width = getWefaxWidth(ioc);
    const height = 10;

    // Pure red left half, pure blue right half
    const refData = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const o = (y * width + x) * 4;
        const left = x < width / 2;
        refData[o] = left ? 240 : 15;
        refData[o + 1] = 20;
        refData[o + 2] = left ? 15 : 240;
        refData[o + 3] = 255;
      }
    }
    const ref: ImageBuffer = { width, height, data: refData };

    // Build 2.0s of 200 Hz Color Start tone + Phasing/Color Image/Stop from encodeWefax(startSec=0)
    const startSynth = new ContinuousPhaseSynthesizer(sampleRate * 2, sampleRate, 0.85);
    const halfPeriodMs = 500 / WEFAX_APT_START_COLOR_HZ;
    const totalHalves = Math.round(2000 / halfPeriodMs);
    for (let i = 0; i < totalHalves; i++) {
      startSynth.emitTone((i & 1) === 0 ? WEFAX_FREQ_WHITE : WEFAX_FREQ_BLACK, halfPeriodMs);
    }
    const start200Pcm = startSynth.finish();

    const bodyTx = encodeWefax(ref, {
      sampleRate,
      ioc,
      lpm,
      color: true,
      timingPreset: 'fast',
      timingOverride: { startSec: 0 },
    });

    const combined = new Float32Array(start200Pcm.length + bodyTx.samples.length);
    combined.set(start200Pcm, 0);
    combined.set(bodyTx.samples, start200Pcm.length);

    // Decoder starts in B/W mode (color: false), must auto-switch to Color on 200 Hz!
    const frame = decodeWefaxOffline(combined, sampleRate, {
      ioc,
      lpm,
      color: false,
      autoApt: true,
    });

    expect(frame).not.toBeNull();
    expect(frame!.aptStartDetected).toBe(true);
    expect(frame!.color).toBe(true);
    expect(frame!.phasingLocked).toBe(true);
    const img = wefaxFrameToImageBuffer(frame!);
    const metrics = compareImages(ref, img, {
      startRow: 1,
      endRow: Math.min(ref.height, img.height) - 1,
    });
    expect(metrics.mae).toBeLessThanOrEqual(5);
  });

  it('rescues off-by-1 manual Color WEFAX RGB phase via colorLineShift and estimates 3x-line Color Auto Slant accurately', () => {
    const sampleRate = 48000;
    const ioc: WefaxIoc = 288;
    const lpm: WefaxLpm = 120;
    const width = getWefaxWidth(ioc);
    const height = 40;

    // Distinct colored vertical bars (high horizontal edge contrast across R, G, B)
    const refData = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const fx = x / width;
        const o = (y * width + x) * 4;
        if (fx < 0.08) {
          refData[o] = 20; refData[o + 1] = 20; refData[o + 2] = 20;
        } else if (fx < 0.35) {
          refData[o] = 235; refData[o + 1] = 30; refData[o + 2] = 30;
        } else if (fx < 0.65) {
          refData[o] = 30; refData[o + 1] = 230; refData[o + 2] = 40;
        } else if (fx < 0.9) {
          refData[o] = 30; refData[o + 1] = 40; refData[o + 2] = 235;
        } else {
          refData[o] = 240; refData[o + 1] = 240; refData[o + 2] = 240;
        }
        refData[o + 3] = 255;
      }
    }
    const ref: ImageBuffer = { width, height, data: refData };

    const tx = encodeWefax(ref, {
      sampleRate,
      ioc,
      lpm,
      color: true,
      timingOverride: { startSec: 0, phasingSec: 0, stopSec: 0, blackTailSec: 1.5 },
    });

    // 1. Prepend 1 stray physical scanline (0.5s) -> manual decode lands on wrong RGB phase!
    const lineSamples = Math.round((60 / lpm) * sampleRate);
    const shiftedAudio = new Float32Array(lineSamples + tx.samples.length);
    shiftedAudio.set(tx.samples, lineSamples);

    const shiftedFrame = decodeWefaxOffline(shiftedAudio, sampleRate, {
      ioc,
      lpm,
      color: true,
      forceManual: true,
      maxLines: height,
    })!;
    const beforeShift = compareImages(ref, wefaxFrameToImageBuffer(shiftedFrame), {
      startRow: 2,
      endRow: height - 2,
    });
    const afterShift = compareImages(
      ref,
      redrawWefaxFrame(shiftedFrame, { slantPpm: 0, phaseMs: 0, colorLineShift: 1 }),
      { startRow: 2, endRow: height - 2 },
    );
    expect(beforeShift.mae).toBeGreaterThan(50);
    expect(afterShift.mae).toBeLessThanOrEqual(5);

    // 2. +240 ppm clock drift on Color WEFAX -> Auto Slant must account for 3 physical lines per row!
    const drifted = resampleLinear(tx.samples, 1 + 240e-6);
    const driftedFrame = decodeWefaxOffline(drifted, sampleRate, {
      ioc,
      lpm,
      color: true,
      forceManual: true,
      maxLines: height,
    })!;
    const est = estimateWefaxAutoSlant(driftedFrame);
    const rescued = redrawWefaxFrame(driftedFrame, { slantPpm: est.slantPpm, phaseMs: 0 });
    const rawMae = compareImages(ref, wefaxFrameToImageBuffer(driftedFrame), {
      startRow: 18,
      endRow: height - 3,
    }).mae;
    const rescuedMae = compareImages(ref, rescued, {
      startRow: 18,
      endRow: height - 3,
    }).mae;

    console.info(
      `[WEFAX Color AutoSlant +240ppm] Est=${est.slantPpm.toFixed(1)}ppm Applied=${est.applied} MAE=${rawMae.toFixed(2)}->${rescuedMae.toFixed(2)}`,
    );
    expect(est.applied).toBe(true);
    expect(Math.abs(est.slantPpm - 240)).toBeLessThan(40);
    expect(rescuedMae).toBeLessThan(rawMae);
    expect(rescuedMae).toBeLessThanOrEqual(6);
  });

  it('cancels an active WEFAX reception (manual or auto-APT) cleanly back to idle and detects the next APT Start immediately', () => {
    const sampleRate = 48000;
    const ioc: WefaxIoc = 288;
    const lpm: WefaxLpm = 120;
    const width = getWefaxWidth(ioc);
    const height = 14;
    const ref = generateWefaxChart(width, height);

    const tx = encodeWefax(ref, {
      sampleRate,
      ioc,
      lpm,
      timingPreset: 'fast',
    });

    const completed: Array<{ height: number; aptStart: boolean; aptStop: boolean }> = [];
    const decoder = new WefaxDecoder({
      sampleRate,
      ioc,
      lpm,
      autoApt: true,
      callbacks: {
        onFrameComplete: (f) => {
          completed.push({
            height: f.height,
            aptStart: f.aptStartDetected,
            aptStop: f.aptStopDetected,
          });
        },
      },
    });

    // 1. Manual Force Start -> feed partial audio -> Cancel Decode must NOT emit a frame and must return to idle
    decoder.forceStart({ ioc, lpm });
    expect(decoder.getStatus().state).toBe('receiving');
    decoder.processSamples(tx.samples.subarray(0, sampleRate * 4));
    expect(decoder.getStatus().currentLine).toBeGreaterThan(0);

    decoder.cancelCurrentFrame();
    expect(decoder.getStatus().state).toBe('idle');
    expect(decoder.getStatus().currentLine).toBe(0);
    expect(completed.length).toBe(0);

    // 2. Auto-APT triggers Phasing/Receiving -> Cancel mid-reception -> still 0 completed frames & idle
    const partialAutoLen = Math.floor(tx.samples.length * 0.6);
    for (let i = 0; i < partialAutoLen; i += 4096) {
      decoder.processSamples(tx.samples.subarray(i, Math.min(partialAutoLen, i + 4096)));
    }
    expect(['phasing', 'receiving']).toContain(decoder.getStatus().state);

    decoder.cancelCurrentFrame();
    expect(decoder.getStatus().state).toBe('idle');
    expect(decoder.getStatus().currentLine).toBe(0);
    expect(completed.length).toBe(0);

    // 3. Immediately feed a fresh full WEFAX transmission -> must auto-detect APT Start, Phasing, Image, and Stop cleanly!
    for (let i = 0; i < tx.samples.length; i += 4096) {
      decoder.processSamples(tx.samples.subarray(i, Math.min(tx.samples.length, i + 4096)));
    }
    expect(completed.length).toBe(1);
    expect(completed[0].aptStart).toBe(true);
    expect(completed[0].aptStop).toBe(true);
    expect(Math.abs(completed[0].height - height)).toBeLessThanOrEqual(1);
  });
});
