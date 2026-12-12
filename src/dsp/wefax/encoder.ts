import { rgbToLuminance } from '../color';
import { ContinuousPhaseSynthesizer } from '../encoder';
import { DEFAULT_RESAMPLE_METHOD, resampleImage } from '../resample';
import type { ImageBuffer } from '../types';
import {
  WEFAX_APT_START_IOC288_HZ,
  WEFAX_APT_START_IOC576_HZ,
  WEFAX_APT_STOP_HZ,
  WEFAX_FREQ_BLACK,
  WEFAX_FREQ_WHITE,
  WEFAX_MAX_LINES,
  WEFAX_PHASING_PULSE_RATIO,
  getWefaxLineMs,
  getWefaxWidth,
  resolveWefaxTiming,
} from './types';
import type { WefaxEncodeOptions, WefaxEncodeResult } from './types';

function clampByte(v: number): number {
  return v <= 0 ? 0 : v >= 255 ? 255 : Math.round(v);
}

/** Maps 8-bit grayscale luminance [0..255] linearly to WEFAX FM frequency [1500..2300 Hz]. */
export function wefaxLevelToFreq(level: number): number {
  const clamped = level < 0 ? 0 : level > 255 ? 255 : level;
  return WEFAX_FREQ_BLACK + (clamped / 255) * (WEFAX_FREQ_WHITE - WEFAX_FREQ_BLACK);
}

/**
 * Applies optional meteorological chart contrast enhancement (crisp S-curve pushing
 * paper backgrounds toward pure white and isobars/text toward crisp black) and/or
 * black/white polarity inversion to an 8-bit luminance value.
 */
export function preprocessWefaxLuminance(
  lum: number,
  options?: { readonly highContrast?: boolean; readonly invertImage?: boolean },
): number {
  let v = lum / 255;
  if (options?.highContrast) {
    // Smooth meteorological S-curve with gentle black/white toe & shoulder stretching
    const stretched = Math.max(0, Math.min(1, (v - 0.1) / 0.8));
    // Logistic-like contrast boost around 0.5
    const centered = stretched - 0.5;
    v = 0.5 + Math.tanh(centered * 3.4) / (2 * Math.tanh(1.7));
  }
  if (options?.invertImage) {
    v = 1 - v;
  }
  return clampByte(v * 255);
}

/**
 * Emits a square-wave APT modulation tone (alternating 1500 Hz and 2300 Hz at `aptFreqHz`)
 * using floating-point sub-sample timing on the shared ContinuousPhaseSynthesizer.
 */
function emitAptTone(
  synth: ContinuousPhaseSynthesizer,
  aptFreqHz: number,
  durationSec: number,
): void {
  if (durationSec <= 0) return;
  const halfPeriodMs = 500 / aptFreqHz;
  const totalHalfPeriods = Math.round((durationSec * 1000) / halfPeriodMs);
  for (let i = 0; i < totalHalfPeriods; i++) {
    synth.emitTone((i & 1) === 0 ? WEFAX_FREQ_WHITE : WEFAX_FREQ_BLACK, halfPeriodMs);
  }
}

/**
 * Emits WMO-No. 386 Phasing lines: each line has a 5% white pulse centered directly on
 * the line start/end boundary (`x = 0`), i.e. 2.5% White -> 95% Black -> 2.5% White
 * (or inverted: 2.5% Black -> 95% White -> 2.5% Black when `invertPhasing` is true).
 */
function emitPhasingLines(
  synth: ContinuousPhaseSynthesizer,
  lineCount: number,
  lineMs: number,
  invertPhasing: boolean,
): void {
  if (lineCount <= 0) return;
  const pulseFreq = invertPhasing ? WEFAX_FREQ_BLACK : WEFAX_FREQ_WHITE;
  const bodyFreq = invertPhasing ? WEFAX_FREQ_WHITE : WEFAX_FREQ_BLACK;
  const halfPulseMs = lineMs * (WEFAX_PHASING_PULSE_RATIO * 0.5);
  const bodyMs = lineMs * (1 - WEFAX_PHASING_PULSE_RATIO);

  for (let line = 0; line < lineCount; line++) {
    synth.emitTone(pulseFreq, halfPulseMs);
    synth.emitTone(bodyFreq, bodyMs);
    synth.emitTone(pulseFreq, halfPulseMs);
  }
}

/**
 * Encodes an `ImageBuffer` into a WMO-compliant WEFAX (HF Radiofax) mono Float32 PCM signal.
 *
 * Sequence:
 * 1. APT Start tone (300 Hz for IOC 576, 675 Hz for IOC 288)
 * 2. Phasing lines (95% black + 5% white pulse centered at x = 0)
 * 3. Line-by-line grayscale image scan at target LPM
 * 4. APT Stop tone (450 Hz)
 * 5. Black carrier tail (1500 Hz)
 */
export function encodeWefax(
  image: ImageBuffer,
  options: WefaxEncodeOptions,
): WefaxEncodeResult {
  const sampleRate = options.sampleRate;
  const ioc = options.ioc ?? 576;
  const lpm = options.lpm ?? 120;
  const color = options.color ?? false;
  const amplitude = options.amplitude ?? 0.85;
  const resampleMethod = options.resampleMethod ?? DEFAULT_RESAMPLE_METHOD;
  const timing = resolveWefaxTiming(options.timingPreset ?? 'standard', options.timingOverride);
  const invertPhasing = options.invertPhasing ?? false;

  const targetWidth = getWefaxWidth(ioc);
  const targetHeight = Math.max(1, Math.min(WEFAX_MAX_LINES, image.height));
  const prepared =
    image.width === targetWidth && image.height === targetHeight
      ? image
      : resampleImage(image, targetWidth, targetHeight, resampleMethod);

  const lineMs = getWefaxLineMs(lpm);
  const phasingLines = Math.max(0, Math.round((timing.phasingSec * 1000) / lineMs));
  const physicalImageLines = targetHeight * (color ? 3 : 1);
  const totalDurationMs =
    (timing.startSec + timing.stopSec + timing.blackTailSec) * 1000 +
    (phasingLines + physicalImageLines) * lineMs;

  const estimatedSamples = Math.ceil((totalDurationMs / 1000) * sampleRate);
  const synth = new ContinuousPhaseSynthesizer(estimatedSamples, sampleRate, amplitude);

  // 1. APT Start Tone (HamFax / Fldigi compatible: 300 Hz for IOC 576, 675 Hz for IOC 288)
  const aptStartHz = ioc === 576 ? WEFAX_APT_START_IOC576_HZ : WEFAX_APT_START_IOC288_HZ;
  emitAptTone(synth, aptStartHz, timing.startSec);

  // 2. Phasing Lines (exact integer number of lines so image row 0 begins precisely at x = 0)
  emitPhasingLines(synth, phasingLines, lineMs, invertPhasing);

  // 3. Image Scanlines (Monochrome luminance or Line-Sequential R -> G -> B)
  const pixelMs = lineMs / targetWidth;
  const data = prepared.data;
  const preprocessOpts =
    options.highContrast || options.invertImage
      ? { highContrast: options.highContrast, invertImage: options.invertImage }
      : undefined;

  if (color) {
    // HamFax / Color Radiofax standard: 3 consecutive physical scanlines per row (R, G, B)
    for (let y = 0; y < targetHeight; y++) {
      const rowOff = y * targetWidth * 4;
      for (let ch = 0; ch < 3; ch++) {
        for (let x = 0; x < targetWidth; x++) {
          const val = data[rowOff + x * 4 + ch];
          const finalVal = preprocessOpts ? preprocessWefaxLuminance(val, preprocessOpts) : val;
          synth.emitTone(wefaxLevelToFreq(finalVal), pixelMs);
        }
      }
    }
  } else {
    for (let y = 0; y < targetHeight; y++) {
      const rowOff = y * targetWidth * 4;
      for (let x = 0; x < targetWidth; x++) {
        const o = rowOff + x * 4;
        const lum = rgbToLuminance(data[o], data[o + 1], data[o + 2]);
        const finalLum = preprocessOpts ? preprocessWefaxLuminance(lum, preprocessOpts) : lum;
        synth.emitTone(wefaxLevelToFreq(finalLum), pixelMs);
      }
    }
  }

  // 4. APT Stop Tone (450 Hz)
  emitAptTone(synth, WEFAX_APT_STOP_HZ, timing.stopSec);

  // 5. Black Carrier Tail (1500 Hz)
  if (timing.blackTailSec > 0) {
    synth.emitTone(WEFAX_FREQ_BLACK, timing.blackTailSec * 1000);
  }

  const samples = synth.finish();
  return {
    samples,
    sampleRate,
    durationMs: (samples.length / sampleRate) * 1000,
    ioc,
    lpm,
    color,
    width: targetWidth,
    height: targetHeight,
    timing,
  };
}
