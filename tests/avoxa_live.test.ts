import { describe, expect, it } from 'vitest';
import {
  AVOXA_DATA_SYMBOLS,
  AvoxaDownconverter,
  AvoxaLiveDecoder,
  basebandToPassbandAudio,
  decodeAvoxaOffline,
  decodeAvoxaRecording,
  encodeAvoxa,
  encodeSstv,
  getModeById,
  passbandAudioToBaseband,
  transmitAvoxaBaseband,
} from '../src/dsp';
import type { AvoxaDecodedFrame, AvoxaDecoderStatus, AvoxaModeId, ImageBuffer } from '../src/dsp';
import { SeededRng, simulateImpairedChannel } from '../src/dsp/avoxa/channelSim';

function picture(width: number, height: number, hue = 0): ImageBuffer {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i += 4) {
      const box = (x >> 4) % 3 === hue && (y >> 4) % 2 === 0;
      data[i] = box ? 230 : 40 + (150 * x) / width;
      data[i + 1] = 60 + (120 * y) / height;
      data[i + 2] = box ? 40 : 180 - 40 * hue;
      data[i + 3] = 255;
    }
  }
  return { width, height, data };
}

const send = (mode: AvoxaModeId, sampleRate = 16000, hue = 0): Float32Array =>
  encodeAvoxa(picture(320, 240, hue), { sampleRate, mode, aspectCode: 0 }).samples;

const join = (...parts: Float32Array[]): Float32Array => {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};

/** Quiet background noise of a room / receiver without a signal. */
const noise = (seconds: number, sampleRate = 16000, seed = 1, level = 0.01): Float32Array => {
  const rng = new SeededRng(seed);
  return Float32Array.from({ length: Math.round(seconds * sampleRate) }, () => rng.gaussian() * level);
};

function listen(audio: Float32Array, sampleRate = 16000, chunk = 2048) {
  const locks: AvoxaDecoderStatus[] = [];
  const updates: Array<{ status: AvoxaDecoderStatus; image: ImageBuffer }> = [];
  const frames: AvoxaDecodedFrame[] = [];
  const decoder = new AvoxaLiveDecoder({
    sampleRate,
    callbacks: {
      onLock: (status) => locks.push(status),
      onUpdate: (frame, status) => updates.push({ status, image: frame.image }),
      onFrameComplete: (frame) => frames.push(frame),
    },
  });
  const feed = (part: Float32Array): void => {
    for (let i = 0; i < part.length; i += chunk) decoder.processSamples(part.subarray(i, i + chunk));
  };
  feed(audio);
  return { decoder, locks, updates, frames, feed };
}

const maxDifference = (a: ArrayLike<number>, b: ArrayLike<number>): number => {
  let d = 0;
  for (let i = 0; i < a.length; i++) d = Math.max(d, Math.abs(a[i] - b[i]));
  return d;
};

describe('Avoxa live decoder', () => {
  it('downconverts identically however the audio is cut', () => {
    for (const sampleRate of [48000, 44100]) {
      const audio = noise(0.5, sampleRate, 4, 0.3);
      const whole = passbandAudioToBaseband(audio, sampleRate);
      const converter = new AvoxaDownconverter(sampleRate);
      const parts: Float32Array[] = [];
      for (let i = 0, n = 1; i < audio.length; i += n, n = ((n * 7) % 1999) + 1) {
        parts.push(converter.push(audio.subarray(i, i + n)).re);
      }
      parts.push(converter.flush().re);
      const cut = join(...parts);
      expect(cut.length).toBe(whole.re.length);
      expect(maxDifference(cut, whole.re)).toBeLessThan(1e-5);
    }
  });

  it('sharpens steadily and ends with the offline result', () => {
    const audio = simulateImpairedChannel(send('avoxa_uq47s'), 16000, {
      seed: 3,
      snrDb3kHz: 16,
      frequencyOffsetHz: 45,
      clockDriftPpm: 300,
      acoustic: { echoes: [[4.5, 0.35], [14, 0.22]] },
    });
    const { locks, updates, frames } = listen(join(noise(1.3), audio, noise(1)));
    expect(locks.length).toBe(1);
    expect(locks[0].mode?.id).toBe('avoxa_uq47s');
    expect(locks[0].lateJoin).toBe(false);
    expect(frames.length).toBe(1);

    expect([...new Set(updates.map((u) => u.status.stage))]).toEqual(['receiving']);
    for (let i = 1; i < updates.length; i++) {
      expect(updates[i].status.pictureProgress).toBeGreaterThan(updates[i - 1].status.pictureProgress);
      expect(updates[i].status.remainingMs).toBeLessThan(updates[i - 1].status.remainingMs);
    }
    const error = (img: ImageBuffer): number => {
      let e = 0;
      for (let i = 0; i < img.data.length; i++) e += (img.data[i] - frames[0].image.data[i]) ** 2;
      return e;
    };
    expect(error(updates[Math.floor(updates.length / 2)].image)).toBeLessThan(0.8 * error(updates[0].image));

    const offline = decodeAvoxaOffline(audio, 16000)!;
    expect(frames[0].receivedFrames).toBe(offline.receivedFrames);
    expect(Math.abs(frames[0].estimatedSnrDb - offline.estimatedSnrDb)).toBeLessThan(0.5);
  });

  it('counts packets that arrived, dropped out or were sent before joining', () => {
    const counts = ({ usableFrames, lostFrames }: AvoxaDecodedFrame | AvoxaDecoderStatus) => [usableFrames, lostFrames];
    const clean = listen(join(noise(1), send('avoxa_uq9'), noise(1)));
    expect(counts(clean.frames[0])).toEqual([55, 0]);
    expect(counts(clean.decoder.getStatus())).toEqual([55, 0]);

    // One second without a signal: 6.25 packets of 160 ms, up to 8 of them touched
    const gap = send('avoxa_uq13');
    gap.set(noise(1, 16000, 2), 16000 * 6);
    const { updates, frames } = listen(join(noise(1), gap, noise(1)));
    expect(counts(updates[0].status)[1]).toBe(0);
    for (const { status } of updates) {
      expect(status.usableFrames + status.lostFrames).toBeLessThanOrEqual(status.totalFrames);
    }
    expect(frames[0].lostFrames).toBeGreaterThanOrEqual(5);
    expect(frames[0].lostFrames).toBeLessThanOrEqual(9);
    expect(frames[0].usableFrames + frames[0].lostFrames).toBe(79);

    // Joined after 5 s: 0.64 s of preamble and at least 27 packets were missed
    const late = listen(join(send('avoxa_uq13').subarray(16000 * 5), noise(1)));
    expect(late.frames[0].lateJoin).toBe(true);
    expect(late.frames[0].lostFrames).toBeGreaterThanOrEqual(27);
    expect(late.frames[0].usableFrames + late.frames[0].lostFrames).toBe(79);
  });

  it('works at the native rates of phones and sound cards', () => {
    for (const sampleRate of [44100, 48000]) {
      const { frames } = listen(join(noise(0.7, sampleRate), send('avoxa_uq9', sampleRate), noise(0.6, sampleRate)), sampleRate);
      expect(frames.map((f) => f.receivedFrames)).toEqual([55]);
    }
  });

  it('receives transmissions back to back and joins one already on air', () => {
    const late = send('avoxa_uq47s').subarray(16000 * 30);
    const { locks, frames } = listen(join(late, send('avoxa_uq9'), send('avoxa_uq13', 16000, 1), noise(1)));
    expect(frames.map((f) => f.mode.id)).toEqual(['avoxa_uq47s', 'avoxa_uq9', 'avoxa_uq13']);
    expect(locks.map((s) => s.lateJoin)).toEqual([true, false, false]);
    expect(frames.slice(1).map((f) => f.receivedFrames)).toEqual([55, 79]);
  });

  it('switches over when the sender aborts and starts again', () => {
    const aborted = send('avoxa_uq47s').subarray(0, 16000 * 11);
    const { frames } = listen(join(noise(1), aborted, noise(0.8), send('avoxa_uq9', 16000, 1), noise(1)));
    expect(frames.map((f) => f.mode.id)).toEqual(['avoxa_uq47s', 'avoxa_uq9']);
    expect(frames[0].receivedFrames).toBeLessThan(80);
    expect(frames[1].receivedFrames).toBe(55);
  });

  it('keeps, drops or finishes a reception on request', () => {
    const tx = join(noise(0.5), send('avoxa_uq47s'), noise(1));
    const half = tx.subarray(0, 16000 * 12);
    const rest = tx.subarray(16000 * 12);

    const captured = listen(half);
    captured.decoder.stopAndCapture();
    captured.feed(rest);
    expect(captured.frames.length).toBe(1);
    expect(captured.locks.length).toBe(1); // not joined again

    const cancelled = listen(half);
    cancelled.decoder.cancelCurrentFrame();
    expect(cancelled.decoder.getStatus().stage).toBe('idle');
    cancelled.feed(join(rest, send('avoxa_uq9'), noise(1)));
    expect(cancelled.frames.map((f) => f.mode.id)).toEqual(['avoxa_uq9']);

    const flushed = listen(half);
    flushed.decoder.flush();
    expect(flushed.frames.length).toBe(1);
    expect(flushed.frames[0].receivedFrames).toBeGreaterThan(60);
  });

  it('stays silent on noise and SSTV signals', () => {
    const robot = encodeSstv(picture(320, 240), getModeById('robot36')!, { sampleRate: 16000 }).samples;
    const { locks, frames } = listen(join(noise(20, 16000, 8, 0.2), robot, noise(3)));
    expect(locks.length).toBe(0);
    expect(frames.length).toBe(0);
  });

  it('reports an unknown format instead of decoding garbage', () => {
    const frames = Array.from({ length: 12 }, () => new Float32Array(AVOXA_DATA_SYMBOLS).fill(0.7));
    // An unused variant, and the index of a mode that no longer exists
    for (const [modeWireIndex, scaleCode] of [[14, 128], [3, 90]]) {
      const bb = transmitAvoxaBaseband({ modeWireIndex, aspectCode: 0, beaconSlot: 63, scaleCode }, frames, frames);
      let unsupported = 0;
      let locks = 0;
      const decoder = new AvoxaLiveDecoder({
        sampleRate: 16000,
        callbacks: { onUnsupported: () => unsupported++, onLock: () => locks++ },
      });
      decoder.processSamples(join(noise(1), basebandToPassbandAudio(bb.re, bb.im, 16000, 0.8), noise(3)));
      expect([unsupported, locks]).toEqual([1, 0]);
    }
  });

  it('receives a transmission that opens a VOX with leading tones', () => {
    const options = { sampleRate: 16000, mode: 'avoxa_uq9', aspectCode: 0 } as const;
    const plain = encodeAvoxa(picture(320, 240), options);
    const vox = encodeAvoxa(picture(320, 240), { ...options, includeVox: true });
    expect(vox.durationMs - plain.durationMs).toBeCloseTo(800, 3);
    const { locks, frames } = listen(join(noise(0.5), vox.samples, noise(1)));
    expect(locks[0].lateJoin).toBe(false);
    expect(frames.map((f) => f.receivedFrames)).toEqual([55]);
  });

  it('finds every transmission in a recording', () => {
    const progress: number[] = [];
    const recording = join(noise(1), send('avoxa_uq9'), noise(4), send('avoxa_uq13'));
    const frames = decodeAvoxaRecording(recording, 16000, (p) => progress.push(p));
    expect(frames.map((f) => [f.mode.id, f.receivedFrames])).toEqual([['avoxa_uq9', 55], ['avoxa_uq13', 79]]);
    expect(progress[progress.length - 1]).toBe(1);
  });
});
