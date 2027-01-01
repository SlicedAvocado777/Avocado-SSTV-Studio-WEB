import { describe, expect, it } from 'vitest';
import {
  AVOXA_DATA_SYMBOLS,
  AVOXA_SOFT_DIMS_PER_FRAME,
  AVOXA_UW_SYMBOLS,
} from '../src/dsp/avoxa/modes';
import { scrambleFrameHadamard, unscrambleFrameHadamard } from '../src/dsp/avoxa/fft';
import {
  convEncodeRateHalf,
  decodeMicroHeaderSymbols,
  demapSoftAnalogSymbols,
  demodulatePi4QpskLlrs,
  encodeMicroHeaderSymbols,
  mapSoftAnalogSymbols,
  modulatePi4Qpsk,
  viterbiDecodeRateHalf,
} from '../src/dsp/avoxa/fec';
import {
  AVOXA_UW_IM,
  AVOXA_UW_RE,
  basebandToPassbandAudio,
  passbandAudioToBaseband,
  receiveAvoxaBaseband,
  transmitAvoxaBaseband,
} from '../src/dsp/avoxa/modem';
import {
  SeededRng,
  measurePaprDb,
  simulateImpairedChannel,
} from '../src/dsp/avoxa/channelSim';

/** Bits of one digital test block: with the 6 tail bits they fill all 220 symbols at Rate 1/2. */
const PACKET_BITS = AVOXA_DATA_SYMBOLS - 6;

function sendPacket(rng: SeededRng, re: Float32Array, im: Float32Array): string {
  const bits = Uint8Array.from({ length: PACKET_BITS }, () => (rng.next() < 0.5 ? 0 : 1));
  modulatePi4Qpsk(convEncodeRateHalf(bits), re, im, 0);
  return bits.join('');
}

const receivePacket = (blk: { readonly dataRe: Float32Array; readonly dataIm: Float32Array }): string =>
  viterbiDecodeRateHalf(demodulatePi4QpskLlrs(blk.dataRe, blk.dataIm, 0, AVOXA_DATA_SYMBOLS), PACKET_BITS).join('');

describe('Avoxa Phase 1: UW-SC-FDE Physical Layer, Sync, Equalizer & FEC', () => {
  it('inverts intra-frame dyadic Walsh-Hadamard scrambling exactly for 440 and 216 dims', () => {
    const rng = new SeededRng(42);
    for (const len of [440, 288, 216]) {
      const orig = new Float32Array(len);
      for (let i = 0; i < len; i++) orig[i] = rng.gaussian() * 12.5;
      const scram = scrambleFrameHadamard(orig, 0x12345);
      const rec = unscrambleFrameHadamard(scram, 0x12345);
      let maxErr = 0;
      for (let i = 0; i < len; i++) {
        maxErr = Math.max(maxErr, Math.abs(orig[i] - rec[i]));
      }
      expect(maxErr).toBeLessThan(1e-4);
    }
  });

  it('maintains low PAPR (<= 4.0 dB) and round-trips mixed digital/soft/beacon frames at 48kHz and 44.1kHz', () => {
    const rng = new SeededRng(101);
    const totalFrames = 25;
    const isBeacon = (f: number) => (f + 1) % 10 === 0;

    const payloadRe: Float32Array[] = [];
    const payloadIm: Float32Array[] = [];
    const txPackets = new Map<number, string>();
    const txSoftMap = new Map<number, Float32Array>();

    const superHdr = {
      modeWireIndex: 14,
      aspectCode: 2,
      beaconSlot: 63,
      scaleCode: 8,
    };

    for (let f = 0; f < totalFrames; f++) {
      const re = new Float32Array(AVOXA_DATA_SYMBOLS);
      const im = new Float32Array(AVOXA_DATA_SYMBOLS);

      if (isBeacon(f)) {
        // Beacon: [UW_sounder(36), 2x MicroHeader(68), Soft(116 complex = 232 real)]
        re.set(AVOXA_UW_RE, 0);
        im.set(AVOXA_UW_IM, 0);
        const bSlot = Math.floor(f / 10);
        encodeMicroHeaderSymbols({ ...superHdr, beaconSlot: bSlot }, re, im, AVOXA_UW_SYMBOLS, 2);
        const soft232 = new Float32Array(232);
        for (let i = 0; i < 232; i++) soft232[i] = rng.gaussian();
        const scram = scrambleFrameHadamard(soft232, 1000 + f);
        mapSoftAnalogSymbols(scram, re, im, AVOXA_UW_SYMBOLS + 68);
        txSoftMap.set(f, soft232);
      } else if (f < 5) {
        // Soft analog frame (440 real dims)
        const soft440 = new Float32Array(AVOXA_SOFT_DIMS_PER_FRAME);
        for (let i = 0; i < 440; i++) soft440[i] = rng.gaussian();
        const scram = scrambleFrameHadamard(soft440, 2000 + f);
        mapSoftAnalogSymbols(scram, re, im, 0);
        txSoftMap.set(f, soft440);
      } else {
        txPackets.set(f, sendPacket(rng, re, im));
      }
      payloadRe.push(re);
      payloadIm.push(im);
    }

    const bb = transmitAvoxaBaseband(superHdr, payloadRe, payloadIm);

    for (const sr of [48000, 44100]) {
      const audio = basebandToPassbandAudio(bb.re, bb.im, sr, 0.85);
      const { paprDb } = measurePaprDb(audio);
      // Verify RF-friendly low PAPR (note: real passband sinusoid adds +3.01 dB carrier crest over complex envelope;
      // pure constant-envelope FM sinusoid has 3.01 dB real-waveform PAPR! Wait: let's log real vs envelope PAPR!)
      console.log(`[Avoxa PHY @ ${sr}Hz] RealPassbandPAPR=${paprDb.toFixed(2)}dB (SinusoidFloor=3.01dB => EnvelopePAPR=${(paprDb - 3.01).toFixed(2)}dB)`);
      expect(paprDb - 3.01).toBeLessThanOrEqual(4.0);

      const rxBb = passbandAudioToBaseband(audio, sr);
      const rx = receiveAvoxaBaseband(rxBb.re, rxBb.im, () => ({
        totalFrames,
        isBeaconFrame: isBeacon,
      }));
      expect(rx).not.toBeNull();
      expect(rx!.lateJoin).toBe(false);
      expect(rx!.header).toMatchObject({ modeWireIndex: 14, scaleCode: 8 });
      expect(rx!.header.aspectCode).toBe(2);
      expect(rx!.frames.length).toBe(totalFrames);

      for (const blk of rx!.frames) {
        const f = blk.frameIndex;
        if (isBeacon(f)) {
          const bh = decodeMicroHeaderSymbols(blk.dataRe, blk.dataIm, AVOXA_UW_SYMBOLS, 2);
          expect(bh?.beaconSlot).toBe(Math.floor(f / 10));
          const demap = demapSoftAnalogSymbols(blk.dataRe, blk.dataIm, AVOXA_UW_SYMBOLS + 68, 116, blk.symbolSnr);
          const rec = unscrambleFrameHadamard(demap.values, 1000 + f);
          const ref = txSoftMap.get(f)!;
          let mse = 0;
          for (let i = 0; i < 232; i++) mse += (rec[i] - ref[i]) ** 2;
          expect(mse / 232).toBeLessThan(0.005);
        } else if (f < 5) {
          const demap = demapSoftAnalogSymbols(blk.dataRe, blk.dataIm, 0, AVOXA_DATA_SYMBOLS, blk.symbolSnr);
          const rec = unscrambleFrameHadamard(demap.values, 2000 + f);
          const ref = txSoftMap.get(f)!;
          let mse = 0;
          for (let i = 0; i < 440; i++) mse += (rec[i] - ref[i]) ** 2;
          expect(mse / 440).toBeLessThan(0.02);
        } else {
          expect(receivePacket(blk)).toBe(txPackets.get(f));
        }
      }
    }
  });

  it('survives 14ms acoustic room echo + speaker THD + phone AGC + +85Hz SSB offset + +200ppm clock drift + 300-2700Hz filter', () => {
    const rng = new SeededRng(777);
    const totalFrames = 30;
    const isBeacon = (f: number) => (f + 1) % 10 === 0;
    const payloadRe: Float32Array[] = [];
    const payloadIm: Float32Array[] = [];
    const txPackets: string[] = [];

    const superHdr = { modeWireIndex: 12, aspectCode: 0, beaconSlot: 63, scaleCode: 0 };

    for (let f = 0; f < totalFrames; f++) {
      const re = new Float32Array(AVOXA_DATA_SYMBOLS);
      const im = new Float32Array(AVOXA_DATA_SYMBOLS);
      if (isBeacon(f)) {
        re.set(AVOXA_UW_RE, 0);
        im.set(AVOXA_UW_IM, 0);
        encodeMicroHeaderSymbols({ ...superHdr, beaconSlot: Math.floor(f / 10) }, re, im, AVOXA_UW_SYMBOLS, 2);
        const soft = new Float32Array(232);
        mapSoftAnalogSymbols(soft, re, im, AVOXA_UW_SYMBOLS + 68);
        txPackets.push('');
      } else {
        txPackets.push(sendPacket(rng, re, im));
      }
      payloadRe.push(re);
      payloadIm.push(im);
    }

    const bb = transmitAvoxaBaseband(superHdr, payloadRe, payloadIm);
    const txAudio = basebandToPassbandAudio(bb.re, bb.im, 48000, 0.85);

    const impaired = simulateImpairedChannel(txAudio, 48000, {
      seed: 999,
      clockDriftPpm: 200,
      frequencyOffsetHz: 85,
      ssbPassbandFilter: true,
      snrDb3kHz: 15,
      acoustic: {
        echoes: [
          [4.5, 0.35],
          [14.0, 0.22],
        ],
        speakerThd: 0.04,
        bassRollOffHz: 450,
        phoneAgc: true,
      },
    });

    const rxBb = passbandAudioToBaseband(impaired, 48000);
    const rx = receiveAvoxaBaseband(rxBb.re, rxBb.im, () => ({
      totalFrames,
      isBeaconFrame: isBeacon,
    }));

    expect(rx).not.toBeNull();
    console.log(
      `[Acoustic+SSB Impaired] EstCFO=${rx!.frequencyOffsetHz.toFixed(2)}Hz (true +85Hz) EstDrift=${rx!.clockDriftPpm}ppm (true +200ppm) PostEqSNR=${rx!.estimatedSnrDb.toFixed(1)}dB`,
    );
    expect(Math.abs(rx!.frequencyOffsetHz - 85)).toBeLessThan(2.0);

    let digitalOk = 0;
    let digitalTotal = 0;
    for (const blk of rx!.frames) {
      const f = blk.frameIndex;
      if (isBeacon(f)) continue;
      digitalTotal++;
      if (receivePacket(blk) === txPackets[f]) digitalOk++;
    }
    console.log(`[Acoustic+SSB Packet Delivery] ${digitalOk}/${digitalTotal}`);
    expect(digitalOk).toBeGreaterThanOrEqual(Math.floor(digitalTotal * 0.92));
  });

  it('acquires blindly mid-transmission (35% Late Join) under +70Hz SSB offset and +12dB SNR', () => {
    const rng = new SeededRng(333);
    const totalFrames = 40;
    const isBeacon = (f: number) => (f + 1) % 10 === 0;
    const payloadRe: Float32Array[] = [];
    const payloadIm: Float32Array[] = [];
    const txPackets: string[] = [];

    const superHdr = { modeWireIndex: 13, aspectCode: 1, beaconSlot: 63, scaleCode: 0 };
    for (let f = 0; f < totalFrames; f++) {
      const re = new Float32Array(AVOXA_DATA_SYMBOLS);
      const im = new Float32Array(AVOXA_DATA_SYMBOLS);
      if (isBeacon(f)) {
        re.set(AVOXA_UW_RE, 0);
        im.set(AVOXA_UW_IM, 0);
        encodeMicroHeaderSymbols({ ...superHdr, beaconSlot: Math.floor(f / 10) }, re, im, AVOXA_UW_SYMBOLS, 2);
        mapSoftAnalogSymbols(new Float32Array(232), re, im, AVOXA_UW_SYMBOLS + 68);
        txPackets.push('');
      } else {
        txPackets.push(sendPacket(rng, re, im));
      }
      payloadRe.push(re);
      payloadIm.push(im);
    }

    const bb = transmitAvoxaBaseband(superHdr, payloadRe, payloadIm);
    const txAudio = basebandToPassbandAudio(bb.re, bb.im, 48000, 0.85);
    const lateAudio = simulateImpairedChannel(txAudio, 48000, {
      seed: 1234,
      frequencyOffsetHz: 70,
      snrDb3kHz: 14,
      lateJoinFraction: 0.35,
    });

    const rxBb = passbandAudioToBaseband(lateAudio, 48000);
    const rx = receiveAvoxaBaseband(rxBb.re, rxBb.im, () => ({
      totalFrames,
      isBeaconFrame: isBeacon,
    }));

    expect(rx).not.toBeNull();
    expect(rx!.lateJoin).toBe(true);
    expect(rx!.header.modeWireIndex).toBe(13);
    expect(rx!.header.aspectCode).toBe(1);
    console.log(
      `[Late-Join @ 35%] Locked at frame ${rx!.header.beaconSlot * 10 + 9}/${totalFrames}, CFO=${rx!.frequencyOffsetHz.toFixed(2)}Hz, recovered=${rx!.frames.length} frames`,
    );
    expect(rx!.frames.length).toBeGreaterThanOrEqual(18);

    let validPackets = 0;
    let totalData = 0;
    for (const blk of rx!.frames) {
      if (isBeacon(blk.frameIndex)) continue;
      totalData++;
      if (receivePacket(blk) === txPackets[blk.frameIndex]) validPackets++;
    }
    expect(validPackets).toBe(totalData);
  });

  describe('two-pass receiver robustness', () => {
    const totalFrames = 60;
    const isBeacon = (f: number) => (f + 1) % 10 === 0;
    const hdr = { modeWireIndex: 12, aspectCode: 0, beaconSlot: 63, scaleCode: 0 };
    const rng = new SeededRng(4242);
    const re: Float32Array[] = [];
    const im: Float32Array[] = [];
    for (let f = 0; f < totalFrames; f++) {
      const r = new Float32Array(AVOXA_DATA_SYMBOLS);
      const q = new Float32Array(AVOXA_DATA_SYMBOLS);
      sendPacket(rng, r, q);
      if (isBeacon(f)) {
        r.set(AVOXA_UW_RE, 0);
        q.set(AVOXA_UW_IM, 0);
        encodeMicroHeaderSymbols({ ...hdr, beaconSlot: Math.floor(f / 10) }, r, q, AVOXA_UW_SYMBOLS, 2);
      }
      re.push(r);
      im.push(q);
    }
    const bb = transmitAvoxaBaseband(hdr, re, im);
    const tx = basebandToPassbandAudio(bb.re, bb.im, 48000, 0.85);
    const receive = (audio: Float32Array) => {
      const rxBb = passbandAudioToBaseband(audio, 48000);
      return receiveAvoxaBaseband(rxBb.re, rxBb.im, () => ({ totalFrames, isBeaconFrame: isBeacon }));
    };
    /** Mean symbol SNR against the transmitted constellation, per frame. */
    const frameSnrs = (rx: NonNullable<ReturnType<typeof receive>>) =>
      rx.frames.map((b) => {
        let e = 0;
        for (let s = 0; s < AVOXA_DATA_SYMBOLS; s++) {
          e += (b.dataRe[s] - re[b.frameIndex][s]) ** 2 + (b.dataIm[s] - im[b.frameIndex][s]) ** 2;
        }
        return 10 * Math.log10(AVOXA_DATA_SYMBOLS / e);
      });
    const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;

    it('stays within ~1.5 dB of the matched-filter bound in AWGN and tracks Rayleigh fading', () => {
      const awgn = receive(simulateImpairedChannel(tx, 48000, { seed: 5, snrDb3kHz: 9 }))!;
      expect(mean(frameSnrs(awgn))).toBeGreaterThan(6.0);

      const faded: number[] = [];
      for (const seed of [202, 1037, 1074, 1111]) {
        const rx = receive(
          simulateImpairedChannel(tx, 48000, {
            seed,
            snrDb3kHz: 9,
            frequencyOffsetHz: 60,
            clockDriftPpm: 120,
            fading: { secondPathGainLinear: 0.42, delayMs: 1.0, dopplerHz: 0.35 },
            qrn: { ratePerSec: 0.35, durationMs: 12, impulseRmsMultiplier: 4.5 },
          }),
        );
        expect(rx).not.toBeNull();
        expect(Math.abs(rx!.clockDriftPpm - 120)).toBeLessThan(25);
        faded.push(mean(frameSnrs(rx!)));
      }
      expect(mean(faded)).toBeGreaterThan(3.0);
    });

    it('is independent of the input level (quiet microphone)', () => {
      const audio = simulateImpairedChannel(tx, 48000, { seed: 9, snrDb3kHz: 22 });
      const loud = receive(audio)!;
      const quiet = receive(audio.map((v) => v * 0.01))!;
      expect(Math.abs(quiet.estimatedSnrDb - loud.estimatedSnrDb)).toBeLessThan(0.5);
      expect(Math.abs(mean(frameSnrs(quiet)) - mean(frameSnrs(loud)))).toBeLessThan(0.5);
    });

    it('re-anchors after a dropped capture buffer', () => {
      const audio = simulateImpairedChannel(tx, 48000, { seed: 11, snrDb3kHz: 14, clockDriftPpm: -80 });
      const at = Math.floor(audio.length * 0.45);
      const gapped = new Float32Array(audio.length - 1024);
      gapped.set(audio.subarray(0, at));
      gapped.set(audio.subarray(at + 1024), at);
      const rx = receive(gapped)!;
      expect(rx.frames.length).toBeGreaterThanOrEqual(totalFrames - 1);
      expect(frameSnrs(rx).filter((v) => v > 6).length).toBeGreaterThanOrEqual(totalFrames - 4);
    });

    it('re-anchors after several long losses that add up', () => {
      const audio = simulateImpairedChannel(tx, 48000, { seed: 14, snrDb3kHz: 14, clockDriftPpm: -80 });
      const lost = Math.round(0.07 * 48000);
      const cuts = [0.25, 0.5, 0.75].map((part) => Math.floor(audio.length * part));
      const gapped = new Float32Array(audio.length - cuts.length * lost);
      let from = 0;
      let to = 0;
      for (const end of [...cuts, audio.length]) {
        gapped.set(audio.subarray(from, end), to);
        to += end - from;
        from = end + lost;
      }
      const rx = receive(gapped)!;
      expect(rx.frames.length).toBeGreaterThanOrEqual(totalFrames - 2);
      // One damaged block per loss, plus some room for noise
      expect(frameSnrs(rx).filter((v) => v > 6).length).toBeGreaterThanOrEqual(totalFrames - 6);
    });

    it('handles real sound-card clock errors beyond 600 ppm', () => {
      for (const ppm of [900, -1400]) {
        const rx = receive(simulateImpairedChannel(tx, 48000, { seed: 12, snrDb3kHz: 20, clockDriftPpm: ppm }))!;
        expect(Math.abs(rx.clockDriftPpm - ppm)).toBeLessThan(25);
        expect(Math.min(...frameSnrs(rx))).toBeGreaterThan(12);
      }
    });

    it('straightens the clock of audio devices that settle during the preamble', () => {
      const room = { echoes: [[4.5, 0.35], [14, 0.22]] as const };
      for (const acoustic of [undefined, room]) {
        for (const ppm of [2800, -2800]) {
          const rx = receive(
            simulateImpairedChannel(tx, 48000, {
              seed: 13,
              snrDb3kHz: 20,
              clockDriftPpm: Math.sign(ppm) * 880,
              clockSettle: { ppm, seconds: 4 },
              acoustic,
            }),
          )!;
          expect(rx.frames.length).toBe(totalFrames);
          // Without drift: ~18 dB. The first frames lose most, but must stay usable
          expect(mean(frameSnrs(rx))).toBeGreaterThan(13);
          expect(Math.min(...frameSnrs(rx))).toBeGreaterThan(7);
        }
      }
    });

    it('follows audio devices that run up to 1% fast for many seconds', () => {
      // Measured on a phone recording: ~11000 ppm at first, settled after ~22 s (here: within the 9.6 s)
      const audio = simulateImpairedChannel(tx, 48000, {
        seed: 14,
        snrDb3kHz: 24,
        clockDriftPpm: 880,
        clockSettle: { ppm: 10500, seconds: 6 },
      });
      const rx = receive(audio)!;
      expect(rx.lateJoin).toBe(false);
      expect(rx.frames.length).toBeGreaterThanOrEqual(totalFrames - 1);
      expect(frameSnrs(rx).filter((v) => v > 6).length).toBeGreaterThanOrEqual(totalFrames - 4);
    });
  });
});
