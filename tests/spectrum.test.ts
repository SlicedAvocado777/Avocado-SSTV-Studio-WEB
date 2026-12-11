import { describe, expect, it } from 'vitest';
import { SstvSpectrumAnalyzer } from '../src/audio/spectrum';

describe('SstvSpectrumAnalyzer (800 Hz - 2600 Hz FFT + VU Meter)', () => {
  for (const sampleRate of [44100, 48000] as const) {
    it(`accurately resolves 1200 / 1500 / 1900 / 2300 Hz reference tones at ${sampleRate} Hz`, () => {
      const analyzer = new SstvSpectrumAnalyzer(sampleRate, {
        fftSize: 2048,
        minFreqHz: 800,
        maxFreqHz: 2600,
      });

      for (const targetHz of [1200, 1500, 1900, 2300]) {
        analyzer.reset();
        const buf = new Float32Array(2048);
        for (let i = 0; i < buf.length; i++) {
          buf[i] = 0.5 * Math.sin((2 * Math.PI * targetHz * i) / sampleRate);
        }
        const frame = analyzer.pushSamples(buf);
        expect(Math.abs(frame.peakFreqHz - targetHz)).toBeLessThan(12);
        expect(frame.clipping).toBe(false);
        expect(frame.rmsDb).toBeGreaterThan(-12);
        expect(frame.rmsDb).toBeLessThan(-6);
        expect(frame.bins.length).toBe(analyzer.binCount);
      }
    });
  }

  it('flags clipping when input peak reaches >= 0.985', () => {
    const analyzer = new SstvSpectrumAnalyzer(48000);
    const hot = new Float32Array(2048);
    for (let i = 0; i < hot.length; i++) {
      hot[i] = Math.sin((2 * Math.PI * 1900 * i) / 48000) * 0.995;
    }
    const frame = analyzer.pushSamples(hot);
    expect(frame.clipping).toBe(true);
    expect(frame.peakDb).toBeGreaterThan(-0.2);
  });
});
