import { describe, expect, it } from 'vitest';
import {
  decodeL1TilePacket,
  encodeL1Layer,
  getMacroTreeGrid,
  MACRO_TREE_COMPLETE,
  MAX_RUN_LENGTH,
} from '../src/dsp/avoxa/tileCoder';
import { decodeAvoxaOffline, encodeAvoxa } from '../src/dsp/avoxa/codec';
import { AVOXA_MODES, getAvoxaDimensions, getAvoxaModeByHeader } from '../src/dsp/avoxa/modes';
import type { AvoxaAspectCode } from '../src/dsp/avoxa/types';

/** Deterministic Laplacian-ish coefficients whose energy is concentrated in one busy corner. */
function makePlanes(width: number, height: number, color: boolean, seed: number): Float32Array[] {
  let state = seed;
  const rand = (): number => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
  const plane = (w: number, h: number): Float32Array =>
    Float32Array.from({ length: w * h }, (_, i) => {
      const busy = i % w < w * 0.3 && i / w < h * 0.3 ? 40 : 1.5;
      return (rand() < 0.5 ? -1 : 1) * -Math.log(1 - rand()) * busy;
    });
  return color
    ? [plane(width, height), plane(width >> 1, height >> 1), plane(width >> 1, height >> 1)]
    : [plane(width, height)];
}

describe('Avoxa content-adaptive L1 packets', () => {
  const digitalModes = AVOXA_MODES.filter((m) => m.l1Frames > 0);
  for (const mode of digitalModes.filter((m) => m.tier === '320p' || m.tier === '640p' || m.id === 'avoxa_l48')) {
    it(`decodes ${mode.id} packets bit-exactly, independently and with full coverage`, () => {
      const aspects: AvoxaAspectCode[] = mode.tier === '320p' ? [0, 1, 2, 3] : [0];
      for (const aspect of aspects) {
        const { width, height } = getAvoxaDimensions(mode.tier, aspect);
        const spec = { width, height, color: mode.color, levels: mode.waveletLevels };
        const planes = makePlanes(width, height, mode.color, 77 + aspect);
        const bytes = mode.profile === 'dx' ? 24 : 38;
        const layer = encodeL1Layer(spec, mode.l1Frames, bytes, planes);
        expect(layer.packets.length).toBe(mode.l1Frames);

        const out = planes.map((p) => new Float32Array(p.length));
        const valid = new Uint8Array(getMacroTreeGrid(spec).totalMacroTrees);
        // Reverse order: no packet may depend on another one
        for (const packet of [...layer.packets].reverse()) {
          expect(packet.length).toBe(bytes);
          const run = decodeL1TilePacket(spec, packet, out, valid);
          expect(run).not.toBeNull();
          expect(run!.count).toBeLessThanOrEqual(MAX_RUN_LENGTH);
        }
        expect(valid.every((v) => v === MACRO_TREE_COMPLETE)).toBe(true);
        out.forEach((p, i) => {
          let mismatches = 0;
          for (let k = 0; k < p.length; k++) if (p[k] !== layer.recon[i][k]) mismatches++;
          expect(mismatches).toBe(0);
        });
      }
    });
  }

  it('spreads a Macro-Tree over several packets when one cannot hold its detail', () => {
    const spec = { width: 320, height: 240, color: true, levels: 3 as const };
    const planes = [new Float32Array(320 * 240), new Float32Array(160 * 120), new Float32Array(160 * 120)];
    // Dense detail inside a single 16x16 block, finest level
    for (let y = 40; y < 48; y++) for (let x = 200; x < 208; x++) planes[0][y * 320 + x] = (x * 7 + y * 13) % 5 < 2 ? 90 : -70;
    const layer = encodeL1Layer(spec, 48, 24, planes);
    const out = planes.map((p) => new Float32Array(p.length));
    const valid = new Uint8Array(getMacroTreeGrid(spec).totalMacroTrees);
    const runs = layer.packets.map((p) => decodeL1TilePacket(spec, p, out, valid)!);
    expect(runs.some((r) => r.part > 0)).toBe(true);
    expect(valid.every((v) => v === MACRO_TREE_COMPLETE)).toBe(true);
  });

  it('gives busy regions shorter runs than flat ones', () => {
    const spec = { width: 640, height: 480, color: true, levels: 3 as const };
    const planes = makePlanes(640, 480, true, 5);
    const layer = encodeL1Layer(spec, 82, 38, planes);
    const out = planes.map((p) => new Float32Array(p.length));
    const valid = new Uint8Array(getMacroTreeGrid(spec).totalMacroTrees);
    const { gridW, totalMacroTrees } = getMacroTreeGrid(spec);
    const runs = layer.packets.map((p) => decodeL1TilePacket(spec, p, out, valid)!);
    const top = runs.filter((r) => r.start < gridW * 6);
    const bottom = runs.filter((r) => r.start >= totalMacroTrees - gridW * 6);
    expect(top.length).toBeGreaterThan(bottom.length * 1.5);
  });

  it('survives arbitrary packet contents and rejects out-of-range runs', () => {
    const spec = { width: 320, height: 240, color: true, levels: 3 as const };
    const { totalMacroTrees } = getMacroTreeGrid(spec);
    const out = makePlanes(320, 240, true, 1).map((p) => new Float32Array(p.length));
    let state = 9;
    for (let n = 0; n < 200; n++) {
      const packet = Uint8Array.from({ length: 24 }, () => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        return state >>> 24;
      });
      const run = decodeL1TilePacket(spec, packet, out, new Uint8Array(totalMacroTrees));
      if (run) expect(run.start + run.count).toBeLessThanOrEqual(totalMacroTrees);
    }
    expect(decodeL1TilePacket(spec, new Uint8Array(24).fill(0xff), out, new Uint8Array(totalMacroTrees))).toBeNull();
    expect(out.every((p) => p.every(Number.isFinite))).toBe(true);
  });

  it('keeps completing packets at a steady rate while a transmission arrives', () => {
    const sampleRate = 12000;
    const data = Uint8ClampedArray.from({ length: 640 * 480 * 4 }, (_, i) => (i % 4 === 3 ? 255 : (i * 7) % 251));
    const { samples } = encodeAvoxa({ width: 640, height: 480, data }, { sampleRate, mode: 'avoxa_m36_dx', aspectCode: 0 });
    let previous = 0;
    for (const seconds of [11.5, 14.5, 17.5, 20.5, 23.5, 26.5]) {
      const { validL1Tiles } = decodeAvoxaOffline(samples.subarray(0, seconds * sampleRate), sampleRate)!;
      expect(validL1Tiles).toBeGreaterThan(previous);
      previous = validL1Tiles;
    }
    expect(decodeAvoxaOffline(samples, sampleRate)!.validL1Tiles).toBe(149);
  });

  it('keeps wire index 15 and unknown variants of index 14 reserved for future formats', () => {
    expect(AVOXA_MODES.map((m) => m.wireIndex)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 14, 14, 12, 13, 14, 14, 14, 14, 14]);
    for (const mode of AVOXA_MODES) {
      // Only the modes on index 14 read the scale as a variant
      const scaleCode = mode.wireVariant ?? 77;
      expect(getAvoxaModeByHeader({ modeWireIndex: mode.wireIndex, scaleCode })).toBe(mode);
    }
    expect(getAvoxaModeByHeader({ modeWireIndex: 14, scaleCode: 9 })).toBeNull();
    expect(getAvoxaModeByHeader({ modeWireIndex: 15, scaleCode: 0 })).toBeNull();
  });
});
