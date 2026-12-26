import { describe, expect, it } from 'vitest';
import {
  applyOklabGrayscaleRgba,
  AvoxaLiveDecoder,
  dct2D,
  decodeAvoxaOffline,
  decodeSstvOffline,
  encodeAvoxa,
  encodeSstv,
  getAvoxaDimensions,
  getAvoxaStreamMeta,
  getModeById,
  passbandAudioToBaseband,
  receiveAvoxaBaseband,
  restoreAvoxaImage,
} from '../src/dsp';
import type { AvoxaAspectCode, AvoxaDecodedFrame, AvoxaModeId, ImageBuffer } from '../src/dsp';
import { computeImagePsnr, computeImageSsim, simulateImpairedChannel } from '../src/dsp/avoxa/channelSim';

const RATE = 12000;
/** Flat colours, a white frame and a dark caption bar: long straight edges are the hard case for these modes. */
function testPicture(width: number, height: number): ImageBuffer {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i += 4) {
      const disc = Math.hypot(x - width * 0.75, y - height * 0.5) < Math.min(width, height) * 0.22;
      const edge = Math.min(x, y, width - 1 - x, height - 1 - y);
      const frame = edge >= 8 && edge < 14;
      const rgb = frame ? [255, 255, 255] : y > height * 0.83 ? [20, 60, 140] : disc ? [235, 120, 60] : x < width / 2 ? [90, 170, 220] : [200 - (90 * y) / height, 190, 120];
      data.set([...rgb, 255], i);
    }
  }
  return { width, height, data };
}

const send = (picture: ImageBuffer, mode: AvoxaModeId, aspectCode: AvoxaAspectCode = 0): Float32Array =>
  encodeAvoxa(picture, { sampleRate: RATE, mode, aspectCode }).samples;
const basebandOf = (audio: Float32Array): [Float32Array, Float32Array] => {
  const { re, im } = passbandAudioToBaseband(audio, RATE);
  return [re, im];
};
const restore = (frame: AvoxaDecodedFrame): ImageBuffer => restoreAvoxaImage(frame.retainedState);

/** Standard deviation of green in the flat area next to the frame, where ripples and grain would show. */
function flatNoise({ width, height, data }: ImageBuffer): number {
  let n = 0;
  let sum = 0;
  let squares = 0;
  for (let y = 24; y < height * 0.8; y++) {
    for (let x = 24; x < width * 0.45; x++) {
      const v = data[(y * width + x) * 4 + 1];
      n++;
      sum += v;
      squares += v * v;
    }
  }
  return Math.sqrt(squares / n - (sum / n) ** 2);
}

describe('Avoxa UQ modes', () => {
  it('uses an exact DCT for every plane size', () => {
    for (const [w, h] of [[80, 60], [17, 8], [46, 26], [1, 3], [90, 69]]) {
      const input = Float32Array.from({ length: w * h }, (_, i) => ((i * 37) % 101) - 50);
      const spectrum = dct2D(input, w, h, false);
      const [u, v] = [Math.min(5, w - 1), Math.min(3, h - 1)];
      let expected = 0;
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          expected +=
            input[y * w + x] * Math.cos((Math.PI * u * (2 * x + 1)) / (2 * w)) * Math.cos((Math.PI * v * (2 * y + 1)) / (2 * h));
        }
      }
      expected *= Math.sqrt((u ? 2 : 1) / w) * Math.sqrt((v ? 2 : 1) / h);
      expect(spectrum[v * w + u]).toBeCloseTo(expected, 1);
      dct2D(spectrum, w, h, true).forEach((value, i) => expect(Math.abs(value - input[i])).toBeLessThan(0.01));
    }
  });

  it('delivers every aspect ratio, and restoration cleans flat areas without losing accuracy', () => {
    for (const aspect of [0, 1, 2, 3] as AvoxaAspectCode[]) {
      const { width, height } = getAvoxaDimensions('640p', aspect);
      const picture = testPicture(width, height);
      const audio = simulateImpairedChannel(send(picture, 'avoxa_uq47', aspect), RATE, { seed: 7 + aspect, snrDb3kHz: 23 });
      const frame = decodeAvoxaOffline(audio, RATE)!;
      expect([frame.mode.id, frame.width, frame.height]).toEqual(['avoxa_uq47', width, height]);
      const restored = restore(frame);
      expect(computeImageSsim(picture, restored)).toBeGreaterThan(0.97);
      expect(computeImagePsnr(picture, restored)).toBeGreaterThan(computeImagePsnr(picture, frame.image));
      expect(flatNoise(restored)).toBeLessThan(0.85 * flatNoise(frame.image));
    }
  });

  it('starts live with a complete blurred picture and sharpens from there', () => {
    const picture = testPicture(640, 480);
    const psnr: number[] = [];
    const progress: number[] = [];
    let final: AvoxaDecodedFrame | null = null;
    const decoder = new AvoxaLiveDecoder({
      sampleRate: RATE,
      updateIntervalSec: 6,
      callbacks: {
        onUpdate: (frame, status) => {
          psnr.push(computeImagePsnr(picture, frame.image));
          progress.push(status.pictureProgress);
        },
        onFrameComplete: (frame) => (final = frame),
      },
    });
    decoder.processSamples(send(picture, 'avoxa_uq47'));
    decoder.flush();
    expect(final).not.toBeNull();
    expect(psnr.length).toBeGreaterThan(4);
    expect(progress[0]).toBeLessThan(0.2);
    expect(psnr[0]).toBeGreaterThan(24);
    psnr.slice(1).forEach((v, i) => expect(v).toBeGreaterThan(psnr[i] - 0.3));
    expect(computeImagePsnr(picture, final!.image)).toBeGreaterThan(psnr[0] + 2);
  });

  it('keeps clean colours when the opening is lost or joined late', () => {
    const picture = testPicture(640, 480);
    const audio = send(picture, 'avoxa_uq64');
    // 4 s of dead air right after the preamble: exactly where the low frequencies are sent first
    const faded = audio.slice().fill(0, Math.round(1.2 * RATE), Math.round(5.2 * RATE));
    expect(computeImageSsim(picture, restore(decodeAvoxaOffline(faded, RATE)!))).toBeGreaterThan(0.89);
    const late = decodeAvoxaOffline(audio.subarray(Math.round(0.3 * audio.length)), RATE)!;
    expect(late.lateJoin).toBe(true);
    expect(computeImagePsnr(picture, restore(late))).toBeGreaterThan(22);
  });

  it('delivers the quick 320x240 modes in every aspect ratio, whole or joined late', () => {
    for (const mode of ['avoxa_uq9', 'avoxa_uq13'] as const) {
      for (const aspect of [0, 1, 2, 3] as AvoxaAspectCode[]) {
        const { width, height } = getAvoxaDimensions('320p', aspect);
        const picture = testPicture(width, height);
        const audio = send(picture, mode, aspect);
        const channel = { seed: 20 + aspect, snrDb3kHz: 22, clockDriftPpm: 120, frequencyOffsetHz: 15 };
        const frame = decodeAvoxaOffline(simulateImpairedChannel(audio, RATE, channel), RATE)!;
        expect([frame.mode.id, frame.width, frame.height]).toEqual([mode, width, height]);
        expect(frame.receivedFrames).toBe(frame.totalFrames);
        expect(computeImageSsim(picture, restore(frame))).toBeGreaterThan(0.93);
        const late = decodeAvoxaOffline(audio.subarray(Math.round(0.4 * audio.length)), RATE)!;
        expect([late.mode.id, late.lateJoin]).toEqual([mode, true]);
      }
    }
  });

  it('delivers HD pictures in every aspect ratio', () => {
    for (const aspect of [0, 1, 2, 3] as AvoxaAspectCode[]) {
      const { width, height } = getAvoxaDimensions('960p', aspect);
      const picture = testPicture(width, height);
      const channel = { seed: 40 + aspect, snrDb3kHz: 22, clockDriftPpm: 120, frequencyOffsetHz: 15 };
      const frame = decodeAvoxaOffline(simulateImpairedChannel(send(picture, 'avoxa_uq96', aspect), RATE, channel), RATE)!;
      expect([frame.mode.id, frame.width, frame.height]).toEqual(['avoxa_uq96', width, height]);
      expect(frame.receivedFrames).toBe(frame.totalFrames);
      expect(computeImageSsim(picture, restore(frame))).toBeGreaterThan(0.95);
    }
  }, 120_000);

  it('delivers 1280x960 pictures and finds its place in every part of the long transmission', () => {
    const picture = testPicture(1280, 960);
    const signal = send(picture, 'avoxa_uq144');
    const audio = new Float32Array(signal.length + RATE); // a recording goes on for a moment
    audio.set(signal);
    const channel = { seed: 50, snrDb3kHz: 22, clockDriftPpm: 900, frequencyOffsetHz: 15 };
    const frame = decodeAvoxaOffline(simulateImpairedChannel(audio, RATE, channel), RATE)!;
    expect([frame.mode.id, frame.width, frame.height]).toEqual(['avoxa_uq144', 1280, 960]);
    expect(frame.receivedFrames).toBe(frame.totalFrames);
    expect(computeImageSsim(picture, restore(frame))).toBeGreaterThan(0.95);
    // Beacons before, around and after the slot number that marks a preamble (102.9 s)
    for (const from of [60, 101.5, 102.5, 104, 120]) {
      const received = receiveAvoxaBaseband(
        ...basebandOf(audio.subarray(Math.round(from * RATE), Math.round((from + 9) * RATE))),
        getAvoxaStreamMeta,
      )!;
      expect(received.lateJoin).toBe(true);
      const first = received.frames[0].frameIndex;
      expect(Math.abs(0.64 + first * 0.16 - from)).toBeLessThan(0.33);
    }
  }, 120_000);

  it('smooths plain areas strongly but keeps the texture next to them', () => {
    const picture = testPicture(640, 480);
    const texture = (x: number, y: number): number => ((x >> 2) + (y >> 2)) % 2;
    const inTexture = (x: number, y: number): boolean => x >= 340 && x < 600 && y >= 40 && y < 120;
    for (let y = 0, i = 0; y < 480; y++) {
      for (let x = 0; x < 640; x++, i += 4) if (inTexture(x, y)) picture.data.fill(90 + 90 * texture(x, y), i, i + 3);
    }
    const audio = simulateImpairedChannel(send(picture, 'avoxa_uq47'), RATE, { seed: 3, snrDb3kHz: 10 });
    const frame = decodeAvoxaOffline(audio, RATE)!;
    const restored = restore(frame);
    /** Contrast between the bright and dark squares. */
    const contrast = ({ data }: ImageBuffer): number => {
      let sum = 0;
      for (let y = 44; y < 116; y++) {
        for (let x = 344; x < 596; x++) sum += data[(y * 640 + x) * 4 + 1] * (texture(x, y) ? 2 : -2);
      }
      return sum / (72 * 252);
    };
    expect(flatNoise(restored)).toBeLessThan(0.85 * flatNoise(frame.image));
    // Smoothing the whole picture alike leaves 0.41 of it; judging by coarse structure alone 0.24
    expect(contrast(restored)).toBeGreaterThan(0.44 * contrast(picture));
  });

  it('keeps plain areas free of colour blotches in UQ96S', () => {
    const picture = testPicture(960, 720);
    const [normal, clean] = (['avoxa_uq96', 'avoxa_uq96s'] as const).map((mode) => {
      const channel = { seed: 60, snrDb3kHz: 8, frequencyOffsetHz: 15 };
      const frame = decodeAvoxaOffline(simulateImpairedChannel(send(picture, mode), RATE, channel), RATE)!;
      expect([frame.mode.id, frame.width, frame.receivedFrames]).toEqual([mode, 960, frame.totalFrames]);
      return restore(frame);
    });
    const redMinusGreen = ({ width, height, data }: ImageBuffer): ImageBuffer => ({
      width,
      height,
      data: data.map((_, i) => (i % 4 === 1 ? 128 + data[i - 1] - data[i] : 0)),
    });
    expect(flatNoise(redMinusGreen(clean))).toBeLessThan(0.75 * flatNoise(redMinusGreen(normal)));
    expect(flatNoise(clean)).toBeLessThan(flatNoise(normal));
  }, 120_000);

  it('delivers UQ47S in every aspect ratio, whole or joined late', () => {
    for (const aspect of [0, 1, 2, 3] as AvoxaAspectCode[]) {
      const { width, height } = getAvoxaDimensions('640p', aspect);
      const picture = testPicture(width, height);
      const audio = send(picture, 'avoxa_uq47s', aspect);
      const channel = { seed: 70 + aspect, snrDb3kHz: 22, clockDriftPpm: 120, frequencyOffsetHz: 15 };
      const frame = decodeAvoxaOffline(simulateImpairedChannel(audio, RATE, channel), RATE)!;
      expect([frame.mode.id, frame.width, frame.height]).toEqual(['avoxa_uq47s', width, height]);
      expect(frame.receivedFrames).toBe(frame.totalFrames);
      expect(computeImageSsim(picture, restore(frame))).toBeGreaterThan(0.95);
      const late = decodeAvoxaOffline(audio.subarray(Math.round(0.4 * audio.length)), RATE)!;
      expect([late.mode.id, late.lateJoin]).toEqual(['avoxa_uq47s', true]);
    }
  }, 120_000);

  it('delivers UQ144S, also when joined after the slot number has wrapped', () => {
    const picture = testPicture(1280, 960);
    const audio = send(picture, 'avoxa_uq144s');
    const frame = decodeAvoxaOffline(simulateImpairedChannel(audio, RATE, { seed: 61, snrDb3kHz: 22 }), RATE)!;
    expect([frame.mode.id, frame.width, frame.receivedFrames]).toEqual(['avoxa_uq144s', 1280, frame.totalFrames]);
    expect(computeImageSsim(picture, restore(frame))).toBeGreaterThan(0.95);
    const late = decodeAvoxaOffline(audio.subarray(-30 * RATE), RATE)!;
    expect([late.mode.id, late.lateJoin]).toEqual(['avoxa_uq144s', true]);
  }, 120_000);

  it.each([
    ['avoxa_bw7', '320p', 0.9],
    ['avoxa_bw28', '640p', 0.95],
    ['avoxa_bw60', '960p', 0.95],
    ['avoxa_bw90', '1280p', 0.95],
  ] as const)('delivers grey pictures with %s, whole or joined late', (mode, tier, minSsim) => {
    // The larger pictures take long, so they are tested in one aspect ratio
    for (const aspect of (tier === '320p' || tier === '640p' ? [0, 1, 2, 3] : [0]) as AvoxaAspectCode[]) {
      const { width, height } = getAvoxaDimensions(tier, aspect);
      const picture = testPicture(width, height);
      const grey = { width, height, data: picture.data.slice() };
      applyOklabGrayscaleRgba(grey.data);
      const audio = send(picture, mode, aspect);
      const channel = { seed: 90 + aspect, snrDb3kHz: 22, clockDriftPpm: 120, frequencyOffsetHz: 15 };
      const frame = decodeAvoxaOffline(simulateImpairedChannel(audio, RATE, channel), RATE)!;
      expect([frame.mode.id, frame.width, frame.height]).toEqual([mode, width, height]);
      expect(frame.receivedFrames).toBe(frame.totalFrames);
      const restored = restore(frame);
      expect(computeImageSsim(grey, restored)).toBeGreaterThan(minSsim);
      for (const { data } of [frame.image, restored]) {
        let colored = 0;
        for (let i = 0; i < data.length; i += 4) if (data[i] !== data[i + 1] || data[i] !== data[i + 2]) colored++;
        expect(colored).toBe(0);
      }
      const late = decodeAvoxaOffline(audio.subarray(Math.round(0.4 * audio.length)), RATE)!;
      expect([late.mode.id, late.lateJoin]).toEqual([mode, true]);
    }
  }, 120_000);

  it('keeps the contrast of large areas when it restores a noisy picture', () => {
    const picture = testPicture(320, 240);
    const audio = simulateImpairedChannel(send(picture, 'avoxa_uq13'), RATE, { seed: 5, snrDb3kHz: 2 });
    const { retainedState } = decodeAvoxaOffline(audio, RATE)!;
    const restored = restoreAvoxaImage(retainedState, { denoiseStrength: 0.3 });
    const meanRed = ({ width, data }: ImageBuffer, x0: number, y0: number): number => {
      let sum = 0;
      for (let y = y0; y < y0 + 30; y++) for (let x = x0; x < x0 + 30; x++) sum += data[(y * width + x) * 4];
      return sum / 900;
    };
    // The disc against the dark caption bar
    const contrast = (image: ImageBuffer): number => meanRed(image, 225, 105) - meanRed(image, 225, 203);
    expect(contrast(restored)).toBeGreaterThan(0.88 * contrast(picture));
  });

  it('reports the progress of a restoration evenly up to the end', () => {
    for (const mode of ['avoxa_uq9', 'avoxa_bw7'] as const) {
      const { retainedState } = decodeAvoxaOffline(send(testPicture(320, 240), mode), RATE)!;
      const progress: number[] = [];
      restoreAvoxaImage(retainedState, undefined, (p) => progress.push(p));
      expect(progress[0]).toBeGreaterThan(0);
      progress.slice(1).forEach((p, i) => {
        expect(p).toBeGreaterThan(progress[i]);
        expect(p - progress[i]).toBeLessThan(0.15);
      });
      expect(progress[progress.length - 1]).toBeCloseTo(1, 6);
    }
  });

  it('beats Robot 36 in a quarter of its airtime', () => {
    const picture = testPicture(320, 240);
    const channel = { seed: 11, snrDb3kHz: 15, ssbPassbandFilter: true };
    const robot = encodeSstv(picture, getModeById('robot36')!, { sampleRate: RATE });
    const received = decodeSstvOffline(simulateImpairedChannel(robot.samples, RATE, channel), RATE)!;
    const audio = send(picture, 'avoxa_uq9');
    expect(audio.length).toBeLessThan(0.27 * robot.samples.length);
    const frame = decodeAvoxaOffline(simulateImpairedChannel(audio, RATE, channel), RATE)!;
    expect(computeImageSsim(picture, frame.image)).toBeGreaterThan(computeImageSsim(picture, received.image) + 0.1);
  });
});
