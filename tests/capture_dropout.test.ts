import { describe, expect, it } from 'vitest';
import { CaptureDropoutMonitor, chooseLatencyHint } from '../src/audio/captureTiming';
import { decodeSstvOffline, encodeSstv, getModeById } from '../src/dsp';
import { simulateImpairedChannel } from '../src/dsp/avoxa/channelSim';
import { compareImages, generateTestPattern } from './helpers';

const RATE = 48000;

/** Cuts `ms` of audio out at every time in `atSec` (times of the original audio). */
function loseAudio(audio: Float32Array, atSec: readonly number[], ms: number): Float32Array {
  const lost = Math.round((ms / 1000) * RATE);
  const out = new Float32Array(audio.length - lost * atSec.length);
  let from = 0;
  let to = 0;
  for (const t of [...atSec, Infinity]) {
    const part = audio.subarray(from, Math.min(audio.length, Math.round(t * RATE)));
    out.set(part, to);
    to += part.length;
    from += part.length + lost;
  }
  return out;
}

describe('SSTV pictures with lost capture audio', () => {
  for (const id of ['pd50', 'robot36', 'martin1', 'scottie1']) {
    const mode = getModeById(id)!;
    const reference = generateTestPattern(mode.width, mode.height);
    const audio = encodeSstv(reference, mode, { sampleRate: RATE, includeVis: true }).samples;
    const nearEnd = audio.length / RATE - 9 * (mode.frameMs / 1000);
    const cuts = [13.05, nearEnd];

    const damagedRows = (snrDb3kHz: number | null, ms: number, limit: number): number => {
      const received =
        snrDb3kHz === null
          ? audio
          : simulateImpairedChannel(audio, RATE, { seed: 5, snrDb3kHz, clockDriftPpm: -400 });
      const whole = decodeSstvOffline(received, RATE)!;
      const cut = decodeSstvOffline(loseAudio(received, cuts, ms), RATE)!;
      let rows = 0;
      for (let y = 0; y < mode.height; y++) {
        if (compareImages(whole.image, cut.image, { startRow: y, endRow: y + 1 }).mae > limit) rows++;
      }
      return rows;
    };

    it(`${mode.name}: only the lines with the lost audio stay damaged`, () => {
      // Before: about 16 lines per loss, and the end of the picture was never repaired
      expect(damagedRows(null, 40, 12)).toBeLessThanOrEqual(8);
    });

    it(`${mode.name}: finds sync again in noise`, () => {
      // Before: everything after the first loss stayed displaced
      expect(damagedRows(12, 40, 40)).toBeLessThanOrEqual(14);
    });
  }
});

describe('Capture buffering and dropout detection', () => {
  it('asks for a larger buffer on Chromium for Android only', () => {
    const android = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 Chrome/143.0.0.0 Mobile Safari/537.36';
    expect(chooseLatencyHint(android)).toBe(0.1);
    expect(chooseLatencyHint('Mozilla/5.0 (Android 15; Mobile; rv:146.0) Gecko/146.0 Firefox/146.0')).toBe('interactive');
    expect(chooseLatencyHint('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/604.1')).toBe('interactive');
    expect(chooseLatencyHint('Mozilla/5.0 (X11; Linux x86_64) Chrome/143.0.0.0 Safari/537.36')).toBe('interactive');
  });

  /** Chunks of 2048 samples that arrive in bursts of four, `delay(ms)` late; returns reported losses. */
  const listen = (delay: (ms: number) => number, seconds = 20): number[] => {
    const monitor = new CaptureDropoutMonitor();
    const reports: number[] = [];
    const chunkMs = (2048 / RATE) * 1000;
    for (let i = 1; i * chunkMs < seconds * 1000; i++) {
      const due = Math.ceil(i / 4) * 4 * chunkMs;
      const lost = monitor.push(due + delay(due), i * 2048, RATE);
      if (lost !== null) reports.push(lost);
    }
    return reports;
  };

  it('ignores bursts, short stalls and clock drift', () => {
    expect(listen(() => 0)).toEqual([]);
    expect(listen((ms) => ms * 0.001)).toEqual([]);
    expect(listen((ms) => (ms > 5000 && ms < 5300 ? 300 : 0))).toEqual([]);
  });

  it('reports lost audio once, with its length', () => {
    const reports = listen((ms) => (ms > 8000 ? 40 : 0));
    expect(reports).toHaveLength(1);
    expect(reports[0]).toBeCloseTo(40, 0);
  });
});
