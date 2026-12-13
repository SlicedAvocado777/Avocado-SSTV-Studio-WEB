import { describe, expect, it } from 'vitest';
import {
  applyOklabGrayscaleRgba,
  decodeWav,
  decodeWefaxOffline,
  encodeWav,
  encodeWefax,
  rgbToBt601Luminance,
  rgbToLuminance,
  rgbToOklabGrayscale,
  rgbToOklabL,
  sharpenImage,
} from '../src/dsp';
import type { ImageBuffer } from '../src/dsp';

function createEdgeImage(width: number, height: number): ImageBuffer {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      // Soft vertical transition around x = width / 2
      const t = Math.max(0, Math.min(1, (x - (width / 2 - 2)) / 4));
      const v = Math.round(40 + t * 175);
      const o = (y * width + x) * 4;
      data[o] = v;
      data[o + 1] = Math.min(255, v + 10);
      data[o + 2] = Math.max(0, v - 10);
      data[o + 3] = 240;
    }
  }
  return { width, height, data };
}

function measureEdgeGradient(img: ImageBuffer): number {
  const midY = Math.floor(img.height / 2);
  const midX = Math.floor(img.width / 2);
  let maxGrad = 0;
  for (let x = midX - 4; x <= midX + 4; x++) {
    const o0 = (midY * img.width + x) * 4;
    const o1 = (midY * img.width + x + 1) * 4;
    const l0 = 0.299 * img.data[o0] + 0.587 * img.data[o0 + 1] + 0.114 * img.data[o0 + 2];
    const l1 = 0.299 * img.data[o1] + 0.587 * img.data[o1 + 1] + 0.114 * img.data[o1 + 2];
    maxGrad = Math.max(maxGrad, Math.abs(l1 - l0));
  }
  return maxGrad;
}

describe('Image Sharpening Filter', () => {
  it('is 100% bit-exact pass-through at strength 0%', () => {
    const src = createEdgeImage(64, 48);
    const out = sharpenImage(src, 0);
    expect(out.width).toBe(src.width);
    expect(out.height).toBe(src.height);
    expect(out.data).not.toBe(src.data); // returns fresh buffer
    expect(Buffer.compare(Buffer.from(src.data), Buffer.from(out.data))).toBe(0);
  });

  it('increases edge contrast monotonically for 30% / 60% / 90% and clamps RGB to [0, 255]', () => {
    const src = createEdgeImage(64, 48);
    const g0 = measureEdgeGradient(src);
    const s30 = sharpenImage(src, 30);
    const s60 = sharpenImage(src, 60);
    const s90 = sharpenImage(src, 90);

    const g30 = measureEdgeGradient(s30);
    const g60 = measureEdgeGradient(s60);
    const g90 = measureEdgeGradient(s90);

    expect(g30).toBeGreaterThan(g0);
    expect(g60).toBeGreaterThan(g30);
    expect(g90).toBeGreaterThan(g60);

    // Extreme high-contrast pixel clamping & alpha preservation
    const extreme: ImageBuffer = {
      width: 4,
      height: 4,
      data: new Uint8ClampedArray(4 * 4 * 4),
    };
    for (let i = 0; i < 16; i++) {
      const v = i % 2 === 0 ? 0 : 255;
      extreme.data[i * 4] = v;
      extreme.data[i * 4 + 1] = v;
      extreme.data[i * 4 + 2] = v;
      extreme.data[i * 4 + 3] = 199;
    }
    const sharpExtreme = sharpenImage(extreme, 100);
    for (let i = 0; i < 16; i++) {
      for (let c = 0; c < 3; c++) {
        const px = sharpExtreme.data[i * 4 + c];
        expect(Number.isInteger(px)).toBe(true);
        expect(px).toBeGreaterThanOrEqual(0);
        expect(px).toBeLessThanOrEqual(255);
      }
      expect(sharpExtreme.data[i * 4 + 3]).toBe(199);
    }
  });
});

describe('WAV Encoder & Decoder Round-Trip', () => {
  it('encodes and decodes mono 16-bit PCM accurately at 44100 Hz and 48000 Hz', () => {
    for (const sr of [44100, 48000]) {
      const pcm = new Float32Array(4096);
      for (let i = 0; i < pcm.length; i++) {
        pcm[i] = Math.sin((2 * Math.PI * 1900 * i) / sr) * 0.8;
      }
      const bytes = encodeWav(pcm, sr);
      const decoded = decodeWav(bytes);

      expect(decoded.sampleRate).toBe(sr);
      expect(decoded.channels).toBe(1);
      expect(decoded.bitDepth).toBe(16);
      expect(decoded.samples.length).toBe(pcm.length);

      let maxErr = 0;
      for (let i = 0; i < pcm.length; i++) {
        maxErr = Math.max(maxErr, Math.abs(pcm[i] - decoded.samples[i]));
      }
      expect(maxErr).toBeLessThan(1e-4);
    }
  });
});

describe('OKLab Color -> B&W Perceptual Conversion', () => {
  it('preserves exact grayscale identity (v, v, v) -> v for all 0..255', () => {
    for (let v = 0; v <= 255; v++) {
      expect(rgbToOklabGrayscale(v, v, v)).toBe(v);
      expect(rgbToLuminance(v, v, v)).toBe(v);
      // Verify the continuous OKLab formula itself agrees with identity on neutral grays
      const L = rgbToOklabL(v, v, v);
      const lin = L * L * L;
      const srgb = (lin <= 0.0031308 ? 12.92 * lin : 1.055 * Math.pow(lin, 1 / 2.4) - 0.055) * 255;
      expect(Math.abs(srgb - v)).toBeLessThan(0.05);
    }
  });

  it('matches Björn Ottosson OKLab perceptual lightness on primary and secondary sRGB colors', () => {
    // Exact analytical sRGB values for Björn Ottosson oklab(L, 0, 0) -> linear (L^3) -> sRGB
    const expected: ReadonlyArray<readonly [string, number, number, number, number]> = [
      ['Red', 255, 0, 0, 136.36],
      ['Green', 0, 255, 0, 210.86],
      ['Blue', 0, 0, 255, 85.68],
      ['Yellow', 255, 255, 0, 244.28],
      ['Cyan', 0, 255, 255, 223.57],
      ['Magenta', 255, 0, 255, 158.74],
    ];
    for (const [name, r, g, b, target] of expected) {
      const actual = rgbToOklabGrayscale(r, g, b);
      expect(Math.abs(actual - target), `${name}: got ${actual.toFixed(2)}`).toBeLessThan(0.1);
    }

    // Saturated blue & red must stay substantially brighter than legacy gamma BT.601
    expect(rgbToLuminance(0, 0, 255) - rgbToBt601Luminance(0, 0, 255)).toBeGreaterThan(55);
    expect(rgbToLuminance(255, 0, 0) - rgbToBt601Luminance(255, 0, 0)).toBeGreaterThan(55);
  });

  it('converts RGBA buffers in-place with alpha preserved', () => {
    const rgba = new Uint8ClampedArray([
      255, 0, 0, 200,
      0, 0, 255, 128,
      128, 128, 128, 255,
    ]);
    applyOklabGrayscaleRgba(rgba);

    expect(rgba[0]).toBe(rgba[1]);
    expect(rgba[1]).toBe(rgba[2]);
    expect(rgba[0]).toBe(136);
    expect(rgba[3]).toBe(200);

    expect(rgba[4]).toBe(rgba[5]);
    expect(rgba[5]).toBe(rgba[6]);
    expect(rgba[4]).toBe(86);
    expect(rgba[7]).toBe(128);

    expect(rgba[8]).toBe(128);
    expect(rgba[9]).toBe(128);
    expect(rgba[10]).toBe(128);
    expect(rgba[11]).toBe(255);
  });

  it('encodes color input into OKLab perceptual grayscale in Monochrome WEFAX', () => {
    const width = 905; // IOC 288
    const height = 24;
    const data = new Uint8ClampedArray(width * height * 4);
    const stripes: ReadonlyArray<readonly [number, number, number]> = [
      [255, 0, 0],
      [0, 255, 0],
      [0, 0, 255],
    ];
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const stripe = stripes[Math.min(2, Math.floor((x * 3) / width))];
        const o = (y * width + x) * 4;
        data[o] = stripe[0];
        data[o + 1] = stripe[1];
        data[o + 2] = stripe[2];
        data[o + 3] = 255;
      }
    }

    const encoded = encodeWefax(
      { width, height, data },
      { ioc: 288, lpm: 120, color: false, timingPreset: 'fast', sampleRate: 48000 },
    );
    const frame = decodeWefaxOffline(encoded.samples, 48000, { lpm: 120 });
    expect(frame).not.toBeNull();

    // Sample interior of each stripe (middle row) and compare to OKLab vs BT.601
    const midY = Math.floor(frame!.height / 2);
    const sampleXs = [Math.floor(width / 6), Math.floor(width / 2), Math.floor((width * 5) / 6)];
    for (let i = 0; i < 3; i++) {
      const [r, g, b] = stripes[i];
      const decodedGray = frame!.grayscale[midY * width + sampleXs[i]];
      const oklabExpected = rgbToOklabGrayscale(r, g, b);
      expect(Math.abs(decodedGray - oklabExpected)).toBeLessThanOrEqual(5);
    }
  });
});
