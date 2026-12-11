import { describe, expect, it } from 'vitest';
import { decodeWav, encodeWav, sharpenImage } from '../src/dsp';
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
