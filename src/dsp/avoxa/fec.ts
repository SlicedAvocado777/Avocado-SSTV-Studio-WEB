/**
 * Pure TypeScript Forward Error Correction, Constellations, Interleaving, and
 * Soft-Analog Companding for Avoxa:
 * - CRC-8 (`0x07`) for 32-bit Preamble/Beacon micro-headers
 * - CRC-16-CCITT (`0x1021`) for independent L1 wavelet spatial tile frames
 * - Unified 64-state NASA K=7 (`0o171, 0o133`) Soft-Decision Viterbi engine over pi/4-QPSK:
 *   1. Micro-Header (`20 info + 8 CRC-8 -> Rate-1/5 Beacon / Rate-1/12 Super-Header`)
 *   2. DX Profile Rate-1/2 (`24 Bytes -> 440 coded bits -> 220 pi/4-QPSK symbols`)
 *   3. Std Profile Rate-3/4 IEEE `[11,10,01]` puncture (`38 Bytes -> 440 coded bits -> 220 pi/4-QPSK symbols`)
 * - Bounded hyperbolic radial compander for low-PAPR Soft-Analog symbols
 */

// ---- CRC-8 (poly 0x07) & CRC-16-CCITT (poly 0x1021) ----

export function computeCrc8(bits: Uint8Array, bitCount: number): number {
  let crc = 0xff;
  for (let i = 0; i < bitCount; i++) {
    const bit = bits[i] & 1;
    const msb = (crc >>> 7) & 1;
    crc = ((crc << 1) & 0xff) ^ (msb ^ bit ? 0x07 : 0);
  }
  return crc & 0xff;
}

export function computeCrc16Bits(bits: Uint8Array, bitCount: number): number {
  let crc = 0xffff;
  for (let i = 0; i < bitCount; i++) {
    const bit = bits[i] & 1;
    const msb = (crc >>> 15) & 1;
    crc = ((crc << 1) & 0xffff) ^ (msb ^ bit ? 0x1021 : 0);
  }
  return crc & 0xffff;
}

export function bytesToBits(bytes: Uint8Array, outBits: Uint8Array, bitOffset = 0): void {
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    for (let k = 7; k >= 0; k--) {
      outBits[bitOffset++] = (b >>> k) & 1;
    }
  }
}

export function bitsToBytes(bits: Uint8Array, byteCount: number, bitOffset = 0): Uint8Array {
  const out = new Uint8Array(byteCount);
  for (let i = 0; i < byteCount; i++) {
    let val = 0;
    for (let k = 0; k < 8; k++) {
      val = (val << 1) | (bits[bitOffset++] & 1);
    }
    out[i] = val;
  }
  return out;
}

// ---- K=7 (64-state) Convolutional Trellis Tables (G0 = 0o171 = 121, G1 = 0o133 = 91) ----

const NUM_STATES = 64;
const NEXT_STATE = new Uint8Array(NUM_STATES * 2);
const PARITY_C0 = new Int8Array(NUM_STATES * 2); // bipolar {-1, +1}
const PARITY_C1 = new Int8Array(NUM_STATES * 2); // bipolar {-1, +1}
const RAW_P0 = new Uint8Array(NUM_STATES * 2);   // {0, 1}
const RAW_P1 = new Uint8Array(NUM_STATES * 2);   // {0, 1}

function popcount7(x: number): number {
  let v = x & 0x7f;
  let c = 0;
  while (v) {
    v &= v - 1;
    c++;
  }
  return c;
}

for (let s = 0; s < NUM_STATES; s++) {
  for (let b = 0; b <= 1; b++) {
    const reg7 = ((s << 1) | b) & 0x7f;
    const ns = reg7 & 0x3f;
    const p0 = popcount7(reg7 & 0b1111001) & 1; // 0o171
    const p1 = popcount7(reg7 & 0b1011011) & 1; // 0o133
    const idx = (s << 1) | b;
    NEXT_STATE[idx] = ns;
    RAW_P0[idx] = p0;
    RAW_P1[idx] = p1;
    PARITY_C0[idx] = p0 ? 1 : -1;
    PARITY_C1[idx] = p1 ? 1 : -1;
  }
}

/**
 * Zero-terminated Rate-1/2 K=7 convolutional encoder.
 * Input: `infoBits` of length `N`. Appends 6 zero tail bits -> outputs `2 * (N + 6)` coded bits.
 */
export function convEncodeRateHalf(infoBits: Uint8Array): Uint8Array {
  const steps = infoBits.length + 6;
  const out = new Uint8Array(steps * 2);
  let state = 0;
  for (let t = 0; t < steps; t++) {
    const b = t < infoBits.length ? infoBits[t] & 1 : 0;
    const idx = (state << 1) | b;
    out[t * 2] = RAW_P0[idx];
    out[t * 2 + 1] = RAW_P1[idx];
    state = NEXT_STATE[idx];
  }
  return out;
}

/**
 * Soft-decision 64-state zero-terminated Viterbi decoder.
 * Convention: `llr[k] > 0` favors bit `1`, `llr[k] < 0` favors bit `0`, `llr[k] == 0` is punctured.
 * @param rateHalfLlrs Length `2 * (infoBitLen + 6)` soft LLRs
 * @param infoBitLen Exact count of original information bits (excluding 6 tail bits)
 */
export function viterbiDecodeRateHalf(rateHalfLlrs: Float32Array, infoBitLen: number): Uint8Array {
  const steps = infoBitLen + 6;
  const prevMetrics = new Float32Array(NUM_STATES);
  const nextMetrics = new Float32Array(NUM_STATES);
  prevMetrics.fill(-1e12);
  prevMetrics[0] = 0;

  // Traceback table: packed predecessor state (bits 0..5) and input bit (bit 6)
  const trace = new Uint8Array(steps * NUM_STATES);

  for (let t = 0; t < steps; t++) {
    nextMetrics.fill(-1e12);
    const llr0 = rateHalfLlrs[t * 2];
    const llr1 = rateHalfLlrs[t * 2 + 1];
    const tBase = t * NUM_STATES;
    const isTail = t >= infoBitLen;

    for (let s = 0; s < NUM_STATES; s++) {
      const pm = prevMetrics[s];
      if (pm < -1e11) continue;

      // Branch b = 0
      {
        const idx0 = s << 1;
        const ns0 = NEXT_STATE[idx0];
        const m0 = pm + PARITY_C0[idx0] * llr0 + PARITY_C1[idx0] * llr1;
        if (m0 > nextMetrics[ns0]) {
          nextMetrics[ns0] = m0;
          trace[tBase + ns0] = s; // bit 6 = 0
        }
      }

      // Branch b = 1 (disallowed during known zero-tail termination steps)
      if (!isTail) {
        const idx1 = (s << 1) | 1;
        const ns1 = NEXT_STATE[idx1];
        const m1 = pm + PARITY_C0[idx1] * llr0 + PARITY_C1[idx1] * llr1;
        if (m1 > nextMetrics[ns1]) {
          nextMetrics[ns1] = m1;
          trace[tBase + ns1] = s | 0x40; // bit 6 = 1
        }
      }
    }

    prevMetrics.set(nextMetrics);
  }

  // Zero-terminated trellis ends deterministically at state 0
  const decoded = new Uint8Array(infoBitLen);
  let state = 0;
  for (let t = steps - 1; t >= 0; t--) {
    const entry = trace[t * NUM_STATES + state];
    const bit = (entry >>> 6) & 1;
    state = entry & 0x3f;
    if (t < infoBitLen) {
      decoded[t] = bit;
    }
  }
  return decoded;
}

// ---- Deterministic Coprime Bit Interleaver ----

const INTERLEAVER_CACHE = new Map<number, Uint16Array>();

function getBitInterleaver(len: number): Uint16Array {
  const cached = INTERLEAVER_CACHE.get(len);
  if (cached) return cached;

  // Find stride roughly sqrt(len) * golden ratio coprime to len
  let stride = Math.max(3, Math.round(Math.sqrt(len) * 1.618));
  while (stride < len) {
    let a = stride;
    let b = len;
    while (b !== 0) {
      const t = a % b;
      a = b;
      b = t;
    }
    if (a === 1) break;
    stride++;
  }

  const map = new Uint16Array(len);
  for (let i = 0; i < len; i++) {
    map[i] = (i * stride + 7) % len;
  }
  INTERLEAVER_CACHE.set(len, map);
  return map;
}

function interleaveBits(bits: Uint8Array): Uint8Array {
  const n = bits.length;
  const map = getBitInterleaver(n);
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    out[map[i]] = bits[i];
  }
  return out;
}

function deinterleaveLlrs(llrs: Float32Array): Float32Array {
  const n = llrs.length;
  const map = getBitInterleaver(n);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    out[i] = llrs[map[i]];
  }
  return out;
}

// ---- Constellation: pi/4-QPSK (PAPR ~2.6 dB) ----

const INV_SQRT2 = Math.SQRT1_2;

/**
 * Modulates `2 * numSymbols` bits using pi/4-rotated QPSK:
 * Odd symbols are rotated by `pi/4` relative to even symbols, eliminating zero-crossings
 * through the complex origin and cutting RRC envelope PAPR by ~1.2 dB vs standard QPSK.
 */
export function modulatePi4Qpsk(
  bits: Uint8Array,
  outRe: Float32Array,
  outIm: Float32Array,
  symOffset = 0,
): void {
  const numSyms = bits.length >> 1;
  for (let k = 0; k < numSyms; k++) {
    const b0 = bits[k * 2] ? 1 : -1;
    const b1 = bits[k * 2 + 1] ? 1 : -1;
    // Base QPSK point: (b0 + j*b1) / sqrt(2)
    const i0 = b0 * INV_SQRT2;
    const q0 = b1 * INV_SQRT2;
    if ((k & 1) === 0) {
      outRe[symOffset + k] = i0;
      outIm[symOffset + k] = q0;
    } else {
      // Rotate by +pi/4: (i0 - q0, i0 + q0) / sqrt(2)
      outRe[symOffset + k] = (i0 - q0) * INV_SQRT2;
      outIm[symOffset + k] = (i0 + q0) * INV_SQRT2;
    }
  }
}

export function demodulatePi4QpskLlrs(
  inRe: Float32Array,
  inIm: Float32Array,
  symOffset: number,
  numSyms: number,
): Float32Array {
  const llrs = new Float32Array(numSyms * 2);
  for (let k = 0; k < numSyms; k++) {
    let r = inRe[symOffset + k];
    let im = inIm[symOffset + k];
    if ((k & 1) === 1) {
      // Undo +pi/4 rotation -> rotate by -pi/4
      const nr = (r + im) * INV_SQRT2;
      const ni = (im - r) * INV_SQRT2;
      r = nr;
      im = ni;
    }
    llrs[k * 2] = r * 2 * INV_SQRT2;
    llrs[k * 2 + 1] = im * 2 * INV_SQRT2;
  }
  return llrs;
}

// ---- High-Level Frame Codecs ----

export interface AvoxaMicroHeader {
  readonly modeWireIndex: number; // 4 bits (0..14)
  readonly aspectCode: number;    // 2 bits (0..3)
  readonly beaconSlot: number;    // 6 bits (0..62 = beacon slot -> frameIndex = slot*10 + 9; 63 = preamble super-header)
  readonly scaleCode: number;     // 8 bits (log-quantized L2 RMS; mode variant for wire index 14)
}

export const AVOXA_MICRO_HEADER_SYMS = 34; // (28 info bits + 6 tail) * 2 = 68 coded bits = 34 pi/4-QPSK symbols per copy

/**
 * Encodes the 20-bit micro-header + 8-bit CRC-8 into `numCopies * 34` pi/4-QPSK symbols:
 * - Beacon frames use `numCopies = 2` (`68` symbols, Rate ~1/4.9)
 * - Preamble Super-Header uses `numCopies = 5` (`170` symbols, Rate ~1/12.1, decoding down to -6 dB PEP SNR!)
 */
export function encodeMicroHeaderSymbols(
  hdr: AvoxaMicroHeader,
  outRe: Float32Array,
  outIm: Float32Array,
  symOffset: number,
  numCopies = 2,
): void {
  const bits = new Uint8Array(28);
  let p = 0;
  for (let k = 3; k >= 0; k--) bits[p++] = (hdr.modeWireIndex >>> k) & 1;
  for (let k = 1; k >= 0; k--) bits[p++] = (hdr.aspectCode >>> k) & 1;
  for (let k = 5; k >= 0; k--) bits[p++] = (hdr.beaconSlot >>> k) & 1;
  for (let k = 7; k >= 0; k--) bits[p++] = (hdr.scaleCode >>> k) & 1;
  const crc = computeCrc8(bits, 20);
  for (let k = 7; k >= 0; k--) bits[p++] = (crc >>> k) & 1;

  const coded68 = convEncodeRateHalf(bits);
  const totalBits = 68 * numCopies;
  const rep = new Uint8Array(totalBits);
  for (let c = 0; c < numCopies; c++) {
    rep.set(coded68, c * 68);
  }
  const interleaved = interleaveBits(rep);
  modulatePi4Qpsk(interleaved, outRe, outIm, symOffset);
}

/**
 * Decodes an `numCopies * 34`-symbol pi/4-QPSK micro-header with maximal-ratio LLR combining.
 * Returns `null` if CRC-8 fails. The mode index may belong to a newer format.
 */
export function decodeMicroHeaderSymbols(
  inRe: Float32Array,
  inIm: Float32Array,
  symOffset: number,
  numCopies = 2,
): AvoxaMicroHeader | null {
  const totalSyms = AVOXA_MICRO_HEADER_SYMS * numCopies;
  if (symOffset + totalSyms > inRe.length) return null;
  const deint = deinterleaveLlrs(demodulatePi4QpskLlrs(inRe, inIm, symOffset, totalSyms));
  const combined68 = new Float32Array(68);
  for (let c = 0; c < numCopies; c++) {
    const base = c * 68;
    for (let i = 0; i < 68; i++) {
      combined68[i] += deint[base + i];
    }
  }

  const bits = viterbiDecodeRateHalf(combined68, 28);
  const expectedCrc = computeCrc8(bits, 20);
  let rxCrc = 0;
  for (let k = 20; k < 28; k++) rxCrc = (rxCrc << 1) | bits[k];
  if (rxCrc !== expectedCrc) return null;

  let p = 0;
  let modeWireIndex = 0;
  for (let k = 0; k < 4; k++) modeWireIndex = (modeWireIndex << 1) | bits[p++];

  let aspectCode = 0;
  for (let k = 0; k < 2; k++) aspectCode = (aspectCode << 1) | bits[p++];
  let beaconSlot = 0;
  for (let k = 0; k < 6; k++) beaconSlot = (beaconSlot << 1) | bits[p++];
  let scaleCode = 0;
  for (let k = 0; k < 8; k++) scaleCode = (scaleCode << 1) | bits[p++];

  return { modeWireIndex, aspectCode, beaconSlot, scaleCode };
}

/**
 * Encodes an L1 spatial tile byte packet (`24 Bytes` in DX Rate-1/2 mode, `38 Bytes` in Std Rate-3/4 mode)
 * + `6` or `4` metadata tag bits + `16-bit` CRC-16 into `220` pi/4-QPSK complex symbols (`PAPR ~2.6 dB`).
 */
export function encodeL1DigitalFrame(
  payloadBytes: Uint8Array,
  tileTag: number,
  isDx: boolean,
  outRe: Float32Array,
  outIm: Float32Array,
  symOffset = 0,
): void {
  if (isDx) {
    // 24 bytes (192 bits) + 6-bit tag + 16-bit CRC = 214 info bits (+6 tail = 220) -> 440 coded bits -> 220 pi/4-QPSK
    if (payloadBytes.length !== 24) throw new Error(`DX L1 expects 24 bytes, got ${payloadBytes.length}`);
    const info = new Uint8Array(214);
    bytesToBits(payloadBytes, info, 0);
    for (let k = 5; k >= 0; k--) info[192 + (5 - k)] = (tileTag >>> k) & 1;
    const crc = computeCrc16Bits(info, 198);
    for (let k = 15; k >= 0; k--) info[198 + (15 - k)] = (crc >>> k) & 1;

    const coded440 = interleaveBits(convEncodeRateHalf(info));
    modulatePi4Qpsk(coded440, outRe, outIm, symOffset);
  } else {
    // 38 bytes (304 bits) + 4-bit tag + 16-bit CRC = 324 info bits (+6 tail = 330 steps -> 660 raw -> 440 IEEE Rate-3/4) -> 220 pi/4-QPSK
    if (payloadBytes.length !== 38) throw new Error(`Std L1 expects 38 bytes, got ${payloadBytes.length}`);
    const info = new Uint8Array(324);
    bytesToBits(payloadBytes, info, 0);
    for (let k = 3; k >= 0; k--) info[304 + (3 - k)] = (tileTag >>> k) & 1;
    const crc = computeCrc16Bits(info, 308);
    for (let k = 15; k >= 0; k--) info[308 + (15 - k)] = (crc >>> k) & 1;

    const raw660 = convEncodeRateHalf(info);
    // IEEE 802.11a optimal K=7 Rate-3/4 puncture `[1,1 ; 1,0 ; 0,1]`: keep 4 of every 6 parity bits -> 110 * 4 = 440 bits
    const punc440 = new Uint8Array(440);
    let dst = 0;
    for (let g = 0; g < 660; g += 6) {
      punc440[dst++] = raw660[g];
      punc440[dst++] = raw660[g + 1];
      punc440[dst++] = raw660[g + 2];
      punc440[dst++] = raw660[g + 5];
    }
    const interleaved = interleaveBits(punc440);
    modulatePi4Qpsk(interleaved, outRe, outIm, symOffset);
  }
}

export function decodeL1DigitalFrame(
  inRe: Float32Array,
  inIm: Float32Array,
  isDx: boolean,
  symOffset = 0,
  symbolWeights?: Float32Array,
): { readonly payload: Uint8Array; readonly tileTag: number } | null {
  const rawLlrs = demodulatePi4QpskLlrs(inRe, inIm, symOffset, 220);
  if (symbolWeights) {
    for (let s = 0; s < 220; s++) {
      const w = symbolWeights[s];
      rawLlrs[s * 2] *= w;
      rawLlrs[s * 2 + 1] *= w;
    }
  }
  const llrs440 = deinterleaveLlrs(rawLlrs);
  if (isDx) {
    const bits = viterbiDecodeRateHalf(llrs440, 214);
    const expectedCrc = computeCrc16Bits(bits, 198);
    let rxCrc = 0;
    for (let k = 198; k < 214; k++) rxCrc = (rxCrc << 1) | bits[k];
    if (rxCrc !== expectedCrc) return null;

    let tileTag = 0;
    for (let k = 192; k < 198; k++) tileTag = (tileTag << 1) | bits[k];
    return { payload: bitsToBytes(bits, 24, 0), tileTag };
  } else {
    const full660 = new Float32Array(660);
    let src = 0;
    for (let g = 0; g < 660; g += 6) {
      full660[g] = llrs440[src++];
      full660[g + 1] = llrs440[src++];
      full660[g + 2] = llrs440[src++];
      full660[g + 3] = 0; // punctured
      full660[g + 4] = 0; // punctured
      full660[g + 5] = llrs440[src++];
    }
    const bits = viterbiDecodeRateHalf(full660, 324);
    const expectedCrc = computeCrc16Bits(bits, 308);
    let rxCrc = 0;
    for (let k = 308; k < 324; k++) rxCrc = (rxCrc << 1) | bits[k];
    if (rxCrc !== expectedCrc) return null;

    let tileTag = 0;
    for (let k = 304; k < 308; k++) tileTag = (tileTag << 1) | bits[k];
    return { payload: bitsToBytes(bits, 38, 0), tileTag };
  }
}

// ---- Low-PAPR Soft-Analog Symbol Compander ----

const SOFT_RADIUS_CAP = 1.42;
const SOFT_GAIN = 0.68;

/**
 * Maps `2 * numComplex` unit-variance Hadamard-scrambled real floats into `numComplex`
 * complex symbols with hyperbolic radial bounding (`|z| <= 1.42`, keeping single-carrier
 * RRC Envelope PAPR at `~3.65 dB` for maximum Equal-PEP RF power!).
 */
export function mapSoftAnalogSymbols(
  realValues: Float32Array,
  outRe: Float32Array,
  outIm: Float32Array,
  symOffset = 0,
): void {
  const numSyms = realValues.length >> 1;
  for (let k = 0; k < numSyms; k++) {
    const u = realValues[k * 2] * SOFT_GAIN;
    const v = realValues[k * 2 + 1] * SOFT_GAIN;
    const r = Math.hypot(u, v);
    if (r < 1e-7) {
      outRe[symOffset + k] = 0;
      outIm[symOffset + k] = 0;
    } else {
      const rComp = SOFT_RADIUS_CAP * Math.tanh(r / SOFT_RADIUS_CAP);
      const scale = rComp / r;
      outRe[symOffset + k] = u * scale;
      outIm[symOffset + k] = v * scale;
    }
  }
}

// MMSE demapper table: `E[x | received radius]` for unit-variance Gaussian input over a grid of symbol SNRs
const DEMAP_SNR_MIN_DB = -10;
const DEMAP_SNR_STEPS = 46; // 1 dB apart
const DEMAP_RADIUS_STEP = 0.04;
const DEMAP_RADIUS_STEPS = 90;

interface DemapTable {
  /** Estimated input radius, `[snr][radius]`. */
  readonly radius: Float32Array;
  /** Reliability `E[|x_hat|^2] / E[|x|^2]` per SNR step. */
  readonly reliability: Float32Array;
}
let demapTable: DemapTable | null = null;

/** Exponentially scaled modified Bessel functions `[I0(x), I1(x)] * exp(-x)`. */
function scaledBessel(x: number): readonly [number, number] {
  if (x > 12) {
    const lead = 1 / Math.sqrt(2 * Math.PI * x);
    const u = 1 / (8 * x);
    return [lead * (1 + u + 4.5 * u * u), lead * (1 - 3 * u - 7.5 * u * u)];
  }
  const q = (x * x) / 4;
  let t0 = 1;
  let t1 = 1;
  let i0 = 1;
  let i1 = 1;
  for (let n = 1; n < 40; n++) {
    t0 *= q / (n * n);
    t1 *= q / (n * (n + 1));
    i0 += t0;
    i1 += t1;
  }
  const e = Math.exp(-x);
  return [i0 * e, (x / 2) * i1 * e];
}

function getDemapTable(): DemapTable {
  if (demapTable) return demapTable;
  const radius = new Float32Array(DEMAP_SNR_STEPS * DEMAP_RADIUS_STEPS);
  const reliability = new Float32Array(DEMAP_SNR_STEPS);
  const INPUT_STEPS = 240;
  const inputStep = 5.5 / INPUT_STEPS;
  for (let q = 0; q < DEMAP_SNR_STEPS; q++) {
    const n0 = Math.pow(10, -(DEMAP_SNR_MIN_DB + q) / 10);
    let mass = 0;
    let power = 0;
    for (let y = 0; y < DEMAP_RADIUS_STEPS; y++) {
      const rx = y * DEMAP_RADIUS_STEP;
      let w = 0;
      let wr = 0;
      for (let j = 0; j < INPUT_STEPS; j++) {
        const r = (j + 0.5) * inputStep;
        const sent = SOFT_RADIUS_CAP * Math.tanh((r * SOFT_GAIN) / SOFT_RADIUS_CAP);
        const [i0, i1] = scaledBessel((2 * rx * sent) / n0);
        const p = r * Math.exp(-0.5 * r * r - (rx - sent) ** 2 / n0);
        w += p * i0;
        wr += p * i1 * r;
      }
      const est = w > 1e-280 ? wr / w : radius[q * DEMAP_RADIUS_STEPS + Math.max(0, y - 1)];
      radius[q * DEMAP_RADIUS_STEPS + y] = est;
      mass += w * rx;
      power += w * rx * est * est;
    }
    reliability[q] = Math.max(1e-4, Math.min(0.9999, power / mass / 2));
  }
  demapTable = { radius, reliability };
  return demapTable;
}

/**
 * Bayesian inverse of `mapSoftAnalogSymbols` given the SNR of every symbol. Unlike a plain `atanh`
 * inversion it never expands noise. `values` has gain `reliability` towards the sent input.
 */
export function demapSoftAnalogSymbols(
  inRe: Float32Array,
  inIm: Float32Array,
  symOffset: number,
  numSyms: number,
  symbolSnr: Float32Array,
): { readonly values: Float32Array; readonly reliability: Float32Array } {
  const table = getDemapTable();
  const values = new Float32Array(numSyms * 2);
  const reliability = new Float32Array(numSyms);
  for (let k = 0; k < numSyms; k++) {
    const u = inRe[symOffset + k];
    const v = inIm[symOffset + k];
    const snrDb = 10 * Math.log10(Math.max(1e-3, symbolSnr[symOffset + k]));
    const q = Math.max(0, Math.min(DEMAP_SNR_STEPS - 1.001, snrDb - DEMAP_SNR_MIN_DB));
    const q0 = Math.floor(q);
    const fq = q - q0;
    const rx = Math.hypot(u, v);
    const y = Math.min(DEMAP_RADIUS_STEPS - 1.001, rx / DEMAP_RADIUS_STEP);
    const y0 = Math.floor(y);
    const fy = y - y0;
    const at = (row: number): number => {
      const o = row * DEMAP_RADIUS_STEPS + y0;
      return table.radius[o] * (1 - fy) + table.radius[o + 1] * fy;
    };
    const est = at(q0) * (1 - fq) + at(q0 + 1) * fq;
    reliability[k] = table.reliability[q0] * (1 - fq) + table.reliability[q0 + 1] * fq;
    const scale = rx > 1e-9 ? est / rx : 0;
    values[k * 2] = u * scale;
    values[k * 2 + 1] = v * scale;
  }
  return { values, reliability };
}

// ---- Beacon Side-Info Block (`94` bits + CRC-16 + tail at Rate 1/2 = `116` pi/4-QPSK symbols) ----

const SIDE_INFO_BITS = 94;
export const AVOXA_SIDE_INFO_SYMS = SIDE_INFO_BITS + 16 + 6;

export function encodeSideInfoSymbols(
  info: Uint8Array,
  outRe: Float32Array,
  outIm: Float32Array,
  symOffset: number,
): void {
  const bits = new Uint8Array(SIDE_INFO_BITS + 16);
  bits.set(info);
  const crc = computeCrc16Bits(bits, SIDE_INFO_BITS);
  for (let k = 0; k < 16; k++) bits[SIDE_INFO_BITS + k] = (crc >>> (15 - k)) & 1;
  modulatePi4Qpsk(interleaveBits(convEncodeRateHalf(bits)), outRe, outIm, symOffset);
}

/** Adds the reliability-weighted soft bits of one received copy to `acc` (`2 * AVOXA_SIDE_INFO_SYMS` long). */
export function accumulateSideInfo(
  acc: Float32Array,
  inRe: Float32Array,
  inIm: Float32Array,
  symOffset: number,
  symbolSnr: Float32Array,
): void {
  const llrs = demodulatePi4QpskLlrs(inRe, inIm, symOffset, AVOXA_SIDE_INFO_SYMS);
  for (let i = 0; i < llrs.length; i++) acc[i] += llrs[i] * Math.min(100, symbolSnr[symOffset + (i >> 1)]);
}

/** Decodes the combined copies; `null` when the CRC fails. */
export function decodeSideInfo(acc: Float32Array): Uint8Array | null {
  const bits = viterbiDecodeRateHalf(deinterleaveLlrs(acc), SIDE_INFO_BITS + 16);
  let crc = 0;
  for (let k = 0; k < 16; k++) crc = (crc << 1) | bits[SIDE_INFO_BITS + k];
  return crc === computeCrc16Bits(bits, SIDE_INFO_BITS) ? bits.slice(0, SIDE_INFO_BITS) : null;
}
