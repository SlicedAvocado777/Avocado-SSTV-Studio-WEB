import { describe, expect, it } from 'vitest';
import {
  decodeBaseLayer,
  encodeBaseLayer,
  estimateBasePlane,
  getBaseLayerSpec,
  packBaseSideInfo,
  unpackBaseSideInfo,
} from '../src/dsp/avoxa/baseLayer';
import type { SoftFrame } from '../src/dsp/avoxa/baseLayer';
import {
  accumulateSideInfo,
  AVOXA_SIDE_INFO_SYMS,
  decodeSideInfo,
  encodeSideInfoSymbols,
} from '../src/dsp/avoxa/fec';
import { AVOXA_DATA_SYMBOLS, getAvoxaDimensions, getAvoxaModeById } from '../src/dsp/avoxa/modes';

let state = 1;
const rand = (): number => {
  state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
  return (state + 0.5) / 2 ** 32;
};
const gauss = (): number => Math.sqrt(-2 * Math.log(rand())) * Math.cos(2 * Math.PI * rand());

/** Smooth sky + hard horizon, with a strong blue cast (large plane means). */
function makePlanes(spec: ReturnType<typeof getBaseLayerSpec>): Float32Array[] {
  return spec.planes.map(({ width, height }, p) =>
    Float32Array.from({ length: width * height }, (_, i) => {
      const x = (i % width) / width;
      const y = Math.floor(i / width) / height;
      const base = p === 0 ? 40 * y - 20 + (y > 0.7 ? -60 : 0) : p === 1 ? 6 * x : -34 + 10 * y;
      return base;
    }),
  );
}

function transmit(
  spec: ReturnType<typeof getBaseLayerSpec>,
  planes: Float32Array[],
  frames: number,
  snrDb: number,
  lost: (f: number) => boolean = () => false,
) {
  const enc = encodeBaseLayer(spec, planes, frames);
  const n0 = 10 ** (-snrDb / 10);
  const rx = Array.from({ length: frames }, (_, f): SoftFrame | undefined => {
    const dataRe = new Float32Array(AVOXA_DATA_SYMBOLS);
    const dataIm = new Float32Array(AVOXA_DATA_SYMBOLS);
    enc.mapFrame(f, dataRe, dataIm);
    for (let s = 0; s < AVOXA_DATA_SYMBOLS; s++) {
      dataRe[s] += Math.sqrt(n0 / 2) * gauss();
      dataIm[s] += Math.sqrt(n0 / 2) * gauss();
    }
    return lost(f) ? undefined : { dataRe, dataIm, symbolSnr: new Float32Array(AVOXA_DATA_SYMBOLS).fill(1 / n0) };
  });
  const side = unpackBaseSideInfo(spec, packBaseSideInfo(spec, enc.side));
  expect(side).toEqual(enc.side);
  const dec = decodeBaseLayer(spec, side, rx);
  return planes.map((plane, p) => {
    const est = estimateBasePlane(dec, p);
    let e = 0;
    for (let i = 0; i < plane.length; i++) e += (est[i] - plane[i]) ** 2;
    return Math.sqrt(e / plane.length);
  });
}

describe('Avoxa picture layer', () => {
  it('fits the side info and reconstructs the picture at high SNR', () => {
    for (const mode of [getAvoxaModeById('avoxa_uq9'), getAvoxaModeById('avoxa_uq13'), getAvoxaModeById('avoxa_uq47s')]) {
      const { width, height } = getAvoxaDimensions(mode.tier, 3);
      const spec = getBaseLayerSpec(width, height, mode);
      const [luma, a, b] = transmit(spec, makePlanes(spec), mode.pictureFrames, 30);
      expect(luma).toBeLessThan(4);
      expect(Math.max(a, b)).toBeLessThan(0.6);
    }
  });

  it('keeps flat colour clean at low SNR and degrades gracefully when most frames are lost', () => {
    const mode = getAvoxaModeById('avoxa_uq47s');
    const spec = getBaseLayerSpec(640, 480, mode);
    const planes = makePlanes(spec);
    const [luma, a, b] = transmit(spec, planes, mode.pictureFrames, 4);
    expect(luma).toBeLessThan(5);
    expect(Math.max(a, b)).toBeLessThan(1.2);
    // 35% late join: the opening pass over the low frequencies is gone
    const late = transmit(spec, planes, mode.pictureFrames, 10, (f) => f < 0.35 * mode.pictureFrames);
    expect(late[0]).toBeLessThan(6);
    expect(Math.max(late[1], late[2])).toBeLessThan(1.2);
  });

  it('falls back to a neutral picture without side info', () => {
    const spec = getBaseLayerSpec(320, 240, getAvoxaModeById('avoxa_uq9'));
    const est = estimateBasePlane(decodeBaseLayer(spec, null, new Array(8).fill(undefined)), 0);
    expect(est.every((v) => v === 0)).toBe(true);
  });

  it('combines weak beacon copies of the side info and rejects noise', () => {
    const info = Uint8Array.from({ length: 94 }, () => (rand() < 0.5 ? 0 : 1));
    const re = new Float32Array(AVOXA_SIDE_INFO_SYMS);
    const im = new Float32Array(AVOXA_SIDE_INFO_SYMS);
    encodeSideInfoSymbols(info, re, im, 0);
    const receive = (copies: number, n0: number, gain = 1): Uint8Array | null => {
      const acc = new Float32Array(2 * AVOXA_SIDE_INFO_SYMS);
      const snr = new Float32Array(AVOXA_SIDE_INFO_SYMS).fill(1 / n0);
      for (let c = 0; c < copies; c++) {
        const noisy = (v: number): number => gain * v + Math.sqrt(n0 / 2) * gauss();
        accumulateSideInfo(acc, re.map(noisy), im.map(noisy), 0, snr);
      }
      return decodeSideInfo(acc);
    };
    expect(receive(1, 0.3)).toEqual(info);
    expect(receive(6, 1.6)).toEqual(info); // each copy at -2 dB
    let falseAccepts = 0;
    for (let k = 0; k < 40; k++) if (receive(3, 1, 0)) falseAccepts++;
    expect(falseAccepts).toBe(0);
  });
});
