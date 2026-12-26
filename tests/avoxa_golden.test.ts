import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  AVOXA_MODES,
  decodeAvoxaOffline,
  decodeWav,
  encodeAvoxa,
  getAvoxaDimensions,
  getAvoxaFrameSchedule,
} from '../src/dsp';
import type { AvoxaAspectCode, AvoxaModeSpec, ImageBuffer } from '../src/dsp';
import { computeImagePsnr } from '../src/dsp/avoxa/channelSim';

/**
 * The on-air format is frozen: released apps must keep understanding each other. If a test here fails, the
 * change breaks reception between versions. Give the new format an unused variant of wire index 14 (or
 * index 15) instead of updating these values.
 */

/** Test picture of `fixtures/avoxa_xs6.wav` (XS6, 4:3, 12 kHz). */
function goldenPicture(): ImageBuffer {
  const [width, height] = [320, 240];
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i += 4) {
      const box = (x >> 5) % 2 === (y >> 5) % 2;
      data[i] = box ? 220 : x >> 1;
      data[i + 1] = box ? 40 + (y >> 1) : 170;
      data[i + 2] = box ? 60 : 200 - (y >> 1);
      data[i + 3] = 255;
    }
  }
  return { width, height, data };
}

describe('Avoxa frozen on-air format', () => {
  const golden = decodeWav(readFileSync(resolve('tests/fixtures/avoxa_xs6.wav')));

  it('still decodes the reference transmission', () => {
    const frame = decodeAvoxaOffline(golden.samples, golden.sampleRate)!;
    expect(frame.mode.id).toBe('avoxa_xs6');
    expect(frame.aspectCode).toBe(0);
    expect(frame.validL1Tiles).toBe(23);
    expect(computeImagePsnr(goldenPicture(), frame.image)).toBeGreaterThan(20.5);
  });

  it('still transmits the reference waveform', () => {
    const { samples } = encodeAvoxa(goldenPicture(), { sampleRate: 12000, mode: 'avoxa_xs6', aspectCode: 0 });
    expect(samples.length).toBe(golden.samples.length);
    let error = 0;
    let power = 0;
    samples.forEach((v, i) => {
      error += (v - golden.samples[i]) ** 2;
      power += v * v;
    });
    expect(error / power).toBeLessThan(1e-6);
  });

  it('keeps the frame layout and picture sizes of all modes', () => {
    const layoutOf = (modes: readonly AvoxaModeSpec[]) => modes.map((mode) => [
      mode.wireIndex,
      ...(mode.wireVariant === undefined ? [] : [mode.wireVariant]),
      mode.id,
      mode.profile,
      mode.color,
      mode.waveletLevels,
      ([0, 1, 2, 3] as AvoxaAspectCode[]).map((a) => Object.values(getAvoxaDimensions(mode.tier, a))),
      getAvoxaFrameSchedule(mode).map((e) => [e.role, e.targetIndex]),
      ...(mode.analogCutoff ?? []),
      ...(mode.coarsePriority ? ['coarse'] : []),
    ]);
    const hash = (modes: readonly AvoxaModeSpec[]) =>
      createHash('sha256').update(JSON.stringify(layoutOf(modes))).digest('hex').slice(0, 16);
    expect(hash(AVOXA_MODES.slice(0, 12))).toBe('ec8bc15aa2b38cc9');
    expect(hash(AVOXA_MODES.slice(12, 14))).toBe('3b31c23def94fdaf');
    expect(hash(AVOXA_MODES.slice(14, 16))).toBe('1adcaa27ee945590');
    expect(hash(AVOXA_MODES.slice(16, 17))).toBe('d51e886cbebcabe9');
    expect(hash(AVOXA_MODES.slice(17, 18))).toBe('418e45903c6ecb39');
    expect(hash(AVOXA_MODES.slice(18, 19))).toBe('b06249f0b1590c74');
    expect(hash(AVOXA_MODES.slice(19))).toBe('6d69b74e22eb1958');
  });
});
