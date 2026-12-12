import type { EncodeOptions, EncodeResult, ImageBuffer, ResampleMethod, SstvModeSpec } from './types';
import {
  FREQ_BLACK,
  FREQ_LEADER,
  FREQ_SYNC,
  FREQ_VIS_BIT_0,
  FREQ_VIS_BIT_1,
  FREQ_WHITE,
  HEADER_BREAK_MS,
  HEADER_LEADER_MS,
  VIS_BIT_MS,
  VOX_TONES_HZ,
  VOX_TONE_MS,
  computeVisEvenParity,
  estimateTransmissionMs,
  levelToFreq,
} from './modes';
import { rgbToLuminance, rgbToYCbCr } from './color';
import { DEFAULT_RESAMPLE_METHOD, resampleImage } from './resample';

const TWO_PI = 2 * Math.PI;

/**
 * Continuous-phase DDS tone emitter with floating-point sub-sample timing.
 * Eliminates cumulative sample rounding drift across long modes (e.g. PD290)
 * and guarantees phase continuity across frequency transitions.
 */
export class ContinuousPhaseSynthesizer {
  private readonly samplesPerMs: number;
  private readonly phasePerHz: number;
  private readonly amplitude: number;
  private readonly output: Float32Array;
  private phase = 0;
  private residualSamples = 0;
  private cursor = 0;

  constructor(totalEstimatedSamples: number, sampleRate: number, amplitude = 0.85) {
    this.samplesPerMs = sampleRate / 1000;
    this.phasePerHz = TWO_PI / sampleRate;
    this.amplitude = amplitude;
    this.output = new Float32Array(totalEstimatedSamples + 64);
  }

  emitTone(freqHz: number, durationMs: number): void {
    this.residualSamples += durationMs * this.samplesPerMs;
    const count = Math.floor(this.residualSamples);
    this.residualSamples -= count;

    if (count <= 0) return;

    const dPhase = freqHz * this.phasePerHz;
    const amp = this.amplitude;
    const out = this.output;
    let ph = this.phase;
    let idx = this.cursor;

    for (let i = 0; i < count; i++) {
      out[idx++] = Math.sin(ph) * amp;
      ph += dPhase;
      if (ph >= TWO_PI) ph -= TWO_PI;
    }

    this.phase = ph;
    this.cursor = idx;
  }

  finish(): Float32Array {
    // Emit final fractional sample if >= 0.5 to stay within +/- 0.5 sample of exact duration
    if (this.residualSamples >= 0.5 && this.cursor < this.output.length) {
      this.output[this.cursor++] = Math.sin(this.phase) * this.amplitude;
    }
    return this.output.subarray(0, this.cursor);
  }
}

/**
 * Resizes an ImageBuffer to (mode.width x mode.height) using the selected high-quality
 * anti-aliased resampler (defaults to LoHalo Clamped EWA Robidoux).
 */
export function fitImageToMode(
  image: ImageBuffer,
  mode: SstvModeSpec,
  method: ResampleMethod = DEFAULT_RESAMPLE_METHOD,
): ImageBuffer {
  if (image.width === mode.width && image.height === mode.height) {
    return image;
  }
  return resampleImage(image, mode.width, mode.height, method);
}

/**
 * Encodes an ImageBuffer into an SSTV mono Float32 PCM signal at `options.sampleRate`.
 */
export function encodeSstv(
  image: ImageBuffer,
  mode: SstvModeSpec,
  options: EncodeOptions,
): EncodeResult {
  const { sampleRate } = options;
  const includeVis = options.includeVis ?? true;
  const includeVox = options.includeVox ?? false;
  const amplitude = options.amplitude ?? 0.85;
  const resampleMethod = options.resampleMethod ?? DEFAULT_RESAMPLE_METHOD;

  const fitted = fitImageToMode(image, mode, resampleMethod);
  const durationMs = estimateTransmissionMs(mode, { includeVis, includeVox });
  const estimatedSamples = Math.ceil((durationMs / 1000) * sampleRate);
  const synth = new ContinuousPhaseSynthesizer(estimatedSamples, sampleRate, amplitude);

  // 1. Optional VOX pre-tones
  if (includeVox) {
    for (const hz of VOX_TONES_HZ) {
      synth.emitTone(hz, VOX_TONE_MS);
    }
  }

  // 2. Calibration Header + 10-bit VIS Code
  if (includeVis) {
    synth.emitTone(FREQ_LEADER, HEADER_LEADER_MS);
    synth.emitTone(FREQ_SYNC, HEADER_BREAK_MS);
    synth.emitTone(FREQ_LEADER, HEADER_LEADER_MS);

    // Start bit (1200 Hz)
    synth.emitTone(FREQ_SYNC, VIS_BIT_MS);

    // 7 data bits, LSB first (1100 Hz = 1, 1300 Hz = 0)
    const vis = mode.visCode & 0x7f;
    for (let bitIdx = 0; bitIdx < 7; bitIdx++) {
      const bit = (vis >> bitIdx) & 1;
      synth.emitTone(bit === 1 ? FREQ_VIS_BIT_1 : FREQ_VIS_BIT_0, VIS_BIT_MS);
    }

    // Even parity bit
    const parity = computeVisEvenParity(vis);
    synth.emitTone(parity === 1 ? FREQ_VIS_BIT_1 : FREQ_VIS_BIT_0, VIS_BIT_MS);

    // Stop bit (1200 Hz)
    synth.emitTone(FREQ_SYNC, VIS_BIT_MS);
  }

  // 3. Scanline Encoding
  const { width, height, colorEncoding } = mode;
  const data = fitted.data;

  if (colorEncoding === 'bw') {
    const pixelMs = mode.channelMs / width;
    for (let y = 0; y < height; y++) {
      synth.emitTone(FREQ_SYNC, mode.syncMs);
      if (mode.porchMs > 0) synth.emitTone(FREQ_BLACK, mode.porchMs);
      const rowOffset = y * width * 4;
      for (let x = 0; x < width; x++) {
        const o = rowOffset + x * 4;
        const lum = rgbToLuminance(data[o], data[o + 1], data[o + 2]);
        synth.emitTone(levelToFreq(lum), pixelMs);
      }
    }
  } else if (colorEncoding === 'gbr' && mode.isScottie) {
    // Scottie: 9 ms Starting Sync ONLY before line 0.
    // Every line: 1.5ms sep -> G -> 1.5ms sep -> B -> 9ms Sync -> 1.5ms sep -> R
    const pixelMs = mode.channelMs / width;
    synth.emitTone(FREQ_SYNC, mode.syncMs);
    for (let y = 0; y < height; y++) {
      const rowOffset = y * width * 4;
      // Green
      synth.emitTone(FREQ_BLACK, mode.separatorMs);
      for (let x = 0; x < width; x++) {
        synth.emitTone(levelToFreq(data[rowOffset + x * 4 + 1]), pixelMs);
      }
      // Blue
      synth.emitTone(FREQ_BLACK, mode.separatorMs);
      for (let x = 0; x < width; x++) {
        synth.emitTone(levelToFreq(data[rowOffset + x * 4 + 2]), pixelMs);
      }
      // Sync + Red
      synth.emitTone(FREQ_SYNC, mode.syncMs);
      synth.emitTone(FREQ_BLACK, mode.separatorMs);
      for (let x = 0; x < width; x++) {
        synth.emitTone(levelToFreq(data[rowOffset + x * 4]), pixelMs);
      }
    }
  } else if (colorEncoding === 'gbr') {
    // Martin: Sync -> sep -> G -> sep -> B -> sep -> R -> sep
    const pixelMs = mode.channelMs / width;
    for (let y = 0; y < height; y++) {
      const rowOffset = y * width * 4;
      synth.emitTone(FREQ_SYNC, mode.syncMs);
      synth.emitTone(FREQ_BLACK, mode.porchMs);
      // Green
      for (let x = 0; x < width; x++) {
        synth.emitTone(levelToFreq(data[rowOffset + x * 4 + 1]), pixelMs);
      }
      synth.emitTone(FREQ_BLACK, mode.separatorMs);
      // Blue
      for (let x = 0; x < width; x++) {
        synth.emitTone(levelToFreq(data[rowOffset + x * 4 + 2]), pixelMs);
      }
      synth.emitTone(FREQ_BLACK, mode.separatorMs);
      // Red
      for (let x = 0; x < width; x++) {
        synth.emitTone(levelToFreq(data[rowOffset + x * 4]), pixelMs);
      }
      synth.emitTone(FREQ_BLACK, mode.separatorMs);
    }
  } else if (colorEncoding === 'rgb') {
    // Wraase SC2: Sync -> porch -> R -> G -> B
    const pixelMs = mode.channelMs / width;
    for (let y = 0; y < height; y++) {
      const rowOffset = y * width * 4;
      synth.emitTone(FREQ_SYNC, mode.syncMs);
      if (mode.porchMs > 0) synth.emitTone(FREQ_BLACK, mode.porchMs);
      for (let x = 0; x < width; x++) {
        synth.emitTone(levelToFreq(data[rowOffset + x * 4]), pixelMs);
      }
      for (let x = 0; x < width; x++) {
        synth.emitTone(levelToFreq(data[rowOffset + x * 4 + 1]), pixelMs);
      }
      for (let x = 0; x < width; x++) {
        synth.emitTone(levelToFreq(data[rowOffset + x * 4 + 2]), pixelMs);
      }
    }
  } else if (colorEncoding === 'yuv-420') {
    // Robot 12 / Robot 36 Color (YCrCb 4:2:0):
    // Even line (y % 2 == 0): Sync -> 3ms 1500Hz -> Y -> 4.5ms 1500Hz -> 1.5ms 1900Hz -> Cr (avg of y, y+1)
    // Odd line  (y % 2 == 1): Sync -> 3ms 1500Hz -> Y -> 4.5ms 2300Hz -> 1.5ms 1900Hz -> Cb (avg of y-1, y)
    const yPixelMs = mode.channelMs / width;
    const cPixelMs = mode.chromaMs / width;
    const rowY = new Float32Array(width);
    const rowC = new Float32Array(width);

    for (let y = 0; y < height; y++) {
      const isEven = (y & 1) === 0;
      const pairY = isEven ? Math.min(height - 1, y + 1) : Math.max(0, y - 1);
      const rowOff0 = y * width * 4;
      const rowOff1 = pairY * width * 4;

      for (let x = 0; x < width; x++) {
        const o0 = rowOff0 + x * 4;
        const o1 = rowOff1 + x * 4;
        const [y0, cb0, cr0] = rgbToYCbCr(data[o0], data[o0 + 1], data[o0 + 2]);
        const [, cb1, cr1] = rgbToYCbCr(data[o1], data[o1 + 1], data[o1 + 2]);
        rowY[x] = y0;
        rowC[x] = isEven ? 0.5 * (cr0 + cr1) : 0.5 * (cb0 + cb1);
      }

      synth.emitTone(FREQ_SYNC, mode.syncMs);
      synth.emitTone(FREQ_BLACK, mode.porchMs);
      for (let x = 0; x < width; x++) {
        synth.emitTone(levelToFreq(rowY[x]), yPixelMs);
      }
      synth.emitTone(isEven ? FREQ_BLACK : FREQ_WHITE, mode.separatorMs);
      synth.emitTone(FREQ_LEADER, mode.separatorPorchMs);
      for (let x = 0; x < width; x++) {
        synth.emitTone(levelToFreq(rowC[x]), cPixelMs);
      }
    }
  } else if (colorEncoding === 'yuv-422') {
    // Robot 24 / Robot 72 Color (YCrCb 4:2:2):
    // Sync -> 3ms 1500Hz -> Y -> 4.5ms 1500Hz -> 1.5ms 1900Hz -> Cr -> 4.5ms 2300Hz -> 1.5ms 1900Hz -> Cb
    const yPixelMs = mode.channelMs / width;
    const cPixelMs = mode.chromaMs / width;
    const rowY = new Float32Array(width);
    const rowCr = new Float32Array(width);
    const rowCb = new Float32Array(width);

    for (let y = 0; y < height; y++) {
      const rowOff = y * width * 4;
      for (let x = 0; x < width; x++) {
        const o = rowOff + x * 4;
        const [yv, cb, cr] = rgbToYCbCr(data[o], data[o + 1], data[o + 2]);
        rowY[x] = yv;
        rowCr[x] = cr;
        rowCb[x] = cb;
      }

      synth.emitTone(FREQ_SYNC, mode.syncMs);
      synth.emitTone(FREQ_BLACK, mode.porchMs);
      for (let x = 0; x < width; x++) synth.emitTone(levelToFreq(rowY[x]), yPixelMs);

      synth.emitTone(FREQ_BLACK, mode.separatorMs);
      synth.emitTone(FREQ_LEADER, mode.separatorPorchMs);
      for (let x = 0; x < width; x++) synth.emitTone(levelToFreq(rowCr[x]), cPixelMs);

      synth.emitTone(FREQ_WHITE, mode.separatorMs);
      synth.emitTone(FREQ_LEADER, mode.separatorPorchMs);
      for (let x = 0; x < width; x++) synth.emitTone(levelToFreq(rowCb[x]), cPixelMs);
    }
  } else if (colorEncoding === 'pd-yuv') {
    // PD50..PD290: 2 lines per frame
    // 20ms Sync -> 2.08ms 1500Hz porch -> Y(even) -> Cr(avg) -> Cb(avg) -> Y(odd)
    const pixelMs = mode.channelMs / width;
    const yEven = new Float32Array(width);
    const yOdd = new Float32Array(width);
    const crAvg = new Float32Array(width);
    const cbAvg = new Float32Array(width);

    for (let y = 0; y < height; y += 2) {
      const rowOff0 = y * width * 4;
      const rowOff1 = Math.min(height - 1, y + 1) * width * 4;
      for (let x = 0; x < width; x++) {
        const o0 = rowOff0 + x * 4;
        const o1 = rowOff1 + x * 4;
        const [y0, cb0, cr0] = rgbToYCbCr(data[o0], data[o0 + 1], data[o0 + 2]);
        const [y1, cb1, cr1] = rgbToYCbCr(data[o1], data[o1 + 1], data[o1 + 2]);
        yEven[x] = y0;
        yOdd[x] = y1;
        crAvg[x] = 0.5 * (cr0 + cr1);
        cbAvg[x] = 0.5 * (cb0 + cb1);
      }

      synth.emitTone(FREQ_SYNC, mode.syncMs);
      synth.emitTone(FREQ_BLACK, mode.porchMs);
      for (let x = 0; x < width; x++) synth.emitTone(levelToFreq(yEven[x]), pixelMs);
      for (let x = 0; x < width; x++) synth.emitTone(levelToFreq(crAvg[x]), pixelMs);
      for (let x = 0; x < width; x++) synth.emitTone(levelToFreq(cbAvg[x]), pixelMs);
      for (let x = 0; x < width; x++) synth.emitTone(levelToFreq(yOdd[x]), pixelMs);
    }
  }

  return {
    samples: synth.finish(),
    sampleRate,
    durationMs,
    mode,
  };
}
