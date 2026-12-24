/**
 * Pure TypeScript radix-2 Complex FFT / IFFT and Intra-Frame Dyadic Fast Walsh-Hadamard
 * Transform (`256 + 128 + 32 + 16 + 8 = 440` and `256 + 32 = 288`) for Avoxa UW-SC-FDE
 * frequency-domain equalization, chirp correlation, and SoftCast analog symbol scrambling.
 */

const TWO_PI = 2 * Math.PI;

export function isPowerOfTwo(n: number): boolean {
  return n > 0 && (n & (n - 1)) === 0;
}

/**
 * In-place radix-2 Cooley-Tukey Complex FFT / IFFT.
 * @param re Real array of power-of-2 length N
 * @param im Imaginary array of power-of-2 length N
 * @param inverse If true, computes normalized IFFT (`1/N` scaled)
 */
export function fftInPlace(re: Float32Array | Float64Array, im: Float32Array | Float64Array, inverse = false): void {
  const n = re.length;
  if (!isPowerOfTwo(n)) {
    throw new Error(`FFT length must be power of two, got ${n}`);
  }

  // Bit-reversal permutation
  let j = 0;
  for (let i = 1; i < n; i++) {
    let bit = n >> 1;
    while (j & bit) {
      j ^= bit;
      bit >>= 1;
    }
    j ^= bit;
    if (i < j) {
      const tr = re[i];
      re[i] = re[j];
      re[j] = tr;
      const ti = im[i];
      im[i] = im[j];
      im[j] = ti;
    }
  }

  const sign = inverse ? 1 : -1;
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    const ang = (sign * TWO_PI) / len;
    const wLenR = Math.cos(ang);
    const wLenI = Math.sin(ang);

    for (let i = 0; i < n; i += len) {
      let wR = 1;
      let wI = 0;
      for (let k = 0; k < half; k++) {
        const uIdx = i + k;
        const vIdx = uIdx + half;
        const vr = re[vIdx] * wR - im[vIdx] * wI;
        const vi = re[vIdx] * wI + im[vIdx] * wR;
        const ur = re[uIdx];
        const ui = im[uIdx];
        re[uIdx] = ur + vr;
        im[uIdx] = ui + vi;
        re[vIdx] = ur - vr;
        im[vIdx] = ui - vi;

        const nextWR = wR * wLenR - wI * wLenI;
        wI = wR * wLenI + wI * wLenR;
        wR = nextWR;
      }
    }
  }

  if (inverse) {
    const invN = 1 / n;
    for (let i = 0; i < n; i++) {
      re[i] *= invN;
      im[i] *= invN;
    }
  }
}

/**
 * Unitary (self-inverse, energy-preserving `1 / sqrt(len)`) Fast Walsh-Hadamard Transform
 * on a power-of-2 sub-slice `buf[offset .. offset + len - 1]`.
 */
export function fwhtUnitarySlice(buf: Float32Array, offset: number, len: number): void {
  if (!isPowerOfTwo(len)) {
    throw new Error(`FWHT slice length must be power of two, got ${len}`);
  }
  for (let h = 1; h < len; h <<= 1) {
    const step = h << 1;
    for (let i = offset; i < offset + len; i += step) {
      for (let j = i; j < i + h; j++) {
        const x = buf[j];
        const y = buf[j + h];
        buf[j] = x + y;
        buf[j + h] = x - y;
      }
    }
  }
  const scale = 1 / Math.sqrt(len);
  for (let i = offset; i < offset + len; i++) {
    buf[i] *= scale;
  }
}

/** Deterministic bipolar (`+1 / -1`) pseudo-random sequence for phase/sign decorrelation. */
function bipolarSign(seed: number, index: number): number {
  let h = (seed ^ Math.imul(index + 1, 0x9e3779b1)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  return (h & 0x80000000) !== 0 ? -1 : 1;
}

/**
 * decomposes any even frame capacity (e.g. `440 = 256 + 128 + 32 + 16 + 8` or `288 = 256 + 32`)
 * into power-of-2 blocks and applies a deterministic intra-frame permutation + bipolar sign mask
 * + unitary FWHT.
 *
 * Because this transform is strictly unitary and self-contained per frame, any subset of arriving
 * frames (during deep QSB fades or mid-transmission Late Join) inverts with 100% exact gain and
 * zero cross-frame interference leakage.
 */
export function scrambleFrameHadamard(input: Float32Array, seed: number): Float32Array {
  const n = input.length;
  const step = findIntraCoprime(n, seed);
  const work = new Float32Array(n);

  // 1. Intra-frame permutation + bipolar pre-sign
  for (let i = 0; i < n; i++) {
    const srcIdx = ((i * step + (seed & 0xff)) % n + n) % n;
    work[i] = input[srcIdx] * bipolarSign(seed, i);
  }

  // 2. Dyadic power-of-2 unitary FWHT blocks (e.g. 440 -> 256, 128, 32, 16, 8)
  let offset = 0;
  let rem = n;
  while (rem > 0) {
    let blk = 1;
    while ((blk << 1) <= rem) blk <<= 1;
    fwhtUnitarySlice(work, offset, blk);
    offset += blk;
    rem -= blk;
  }

  // 3. Post-sign decorrelation so complex I/Q pairs have isotropic phase distribution
  for (let i = 0; i < n; i++) {
    work[i] *= bipolarSign(seed ^ 0x5a5a5a5a, i);
  }
  return work;
}

export function unscrambleFrameHadamard(received: Float32Array, seed: number): Float32Array {
  const n = received.length;
  const step = findIntraCoprime(n, seed);
  const work = new Float32Array(n);

  // 1. Undo post-sign
  for (let i = 0; i < n; i++) {
    work[i] = received[i] * bipolarSign(seed ^ 0x5a5a5a5a, i);
  }

  // 2. Self-inverse unitary FWHT on each dyadic block
  let offset = 0;
  let rem = n;
  while (rem > 0) {
    let blk = 1;
    while ((blk << 1) <= rem) blk <<= 1;
    fwhtUnitarySlice(work, offset, blk);
    offset += blk;
    rem -= blk;
  }

  // 3. Undo bipolar pre-sign & scatter back to original intra-frame positions
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const srcIdx = ((i * step + (seed & 0xff)) % n + n) % n;
    out[srcIdx] = work[i] * bipolarSign(seed, i);
  }
  return out;
}

/** Calls `visit(offset, length)` for every dyadic Hadamard block of an `n`-dimensional frame. */
function forEachDyadicBlock(n: number, visit: (offset: number, length: number) => void): void {
  let offset = 0;
  while (offset < n) {
    let blk = 1;
    while (blk << 1 <= n - offset) blk <<= 1;
    visit(offset, blk);
    offset += blk;
  }
}

/** Mean of `perInput` over the Hadamard block each scrambler *input* lands in (`1` for all-zero blocks). */
export function scrambleBlockPower(perInput: Float32Array, seed: number): Float32Array {
  const n = perInput.length;
  const step = findIntraCoprime(n, seed);
  const out = new Float32Array(n);
  forEachDyadicBlock(n, (offset, length) => {
    let sum = 0;
    for (let i = offset; i < offset + length; i++) sum += perInput[(i * step + (seed & 0xff)) % n];
    const mean = sum > 0 ? sum / length : 1;
    for (let i = offset; i < offset + length; i++) out[(i * step + (seed & 0xff)) % n] = mean;
  });
  return out;
}

/** Mean of `perOutput` (one value per *transmitted* dimension) over the block of each scrambler input. */
export function receivedBlockMean(perOutput: Float32Array, seed: number): Float32Array {
  const n = perOutput.length;
  const step = findIntraCoprime(n, seed);
  const out = new Float32Array(n);
  forEachDyadicBlock(n, (offset, length) => {
    let sum = 0;
    for (let i = offset; i < offset + length; i++) sum += perOutput[i];
    for (let i = offset; i < offset + length; i++) out[(i * step + (seed & 0xff)) % n] = sum / length;
  });
  return out;
}

const DCT_BASIS = new Map<number, Float64Array>();

function dctBasis(n: number): Float64Array {
  let basis = DCT_BASIS.get(n);
  if (!basis) {
    basis = new Float64Array(n * n);
    for (let k = 0; k < n; k++) {
      const scale = Math.sqrt((k === 0 ? 1 : 2) / n);
      for (let i = 0; i < n; i++) basis[k * n + i] = scale * Math.cos((Math.PI * (i + 0.5) * k) / n);
    }
    DCT_BASIS.set(n, basis);
  }
  return basis;
}

/** Orthonormal 2D DCT-II (or its inverse) of a small raster of any size. */
export function dct2D(input: Float32Array, width: number, height: number, inverse: boolean): Float32Array {
  const bw = dctBasis(width);
  const bh = dctBasis(height);
  const rows = new Float64Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let k = 0; k < width; k++) {
      let sum = 0;
      for (let i = 0; i < width; i++) sum += input[y * width + i] * (inverse ? bw[i * width + k] : bw[k * width + i]);
      rows[y * width + k] = sum;
    }
  }
  const out = new Float64Array(width * height);
  for (let k = 0; k < height; k++) {
    for (let i = 0; i < height; i++) {
      const c = inverse ? bh[i * height + k] : bh[k * height + i];
      for (let x = 0; x < width; x++) out[k * width + x] += c * rows[i * width + x];
    }
  }
  return Float32Array.from(out);
}

function findIntraCoprime(n: number, seed: number): number {
  if (n <= 1) return 1;
  let cand = ((seed >>> 3) % (n - 1)) + 1;
  if ((cand & 1) === 0) cand = (cand + 1) % n || 1;
  for (let k = 0; k < n; k++) {
    const s = ((cand + k) % (n - 1)) + 1;
    let a = s;
    let b = n;
    while (b !== 0) {
      const t = a % b;
      a = b;
      b = t;
    }
    if (a === 1) return s;
  }
  return 1;
}
