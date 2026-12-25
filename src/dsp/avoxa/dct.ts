/**
 * Fast 2D DCT for the soft-analog base layer (Lee's recursive split; any size `2^k * odd`). Works on narrow
 * strips that stay in the processor cache, so a full-size picture takes milliseconds.
 */

const halfInverseCosines = new Map<number, Float64Array>();
function halfInverseCosine(n: number): Float64Array {
  let table = halfInverseCosines.get(n);
  if (!table) {
    table = Float64Array.from({ length: n >> 1 }, (_, i) => 0.5 / Math.cos(((2 * i + 1) * Math.PI) / (2 * n)));
    halfInverseCosines.set(n, table);
  }
  return table;
}

const oddBases = new Map<number, Float64Array>();
/** Plain cosine matrix (`k * n + i`) for the odd factor that is left after all splits. */
function oddBasis(n: number): Float64Array {
  let basis = oddBases.get(n);
  if (!basis) {
    basis = Float64Array.from({ length: n * n }, (_, i) =>
      Math.cos((Math.PI * Math.floor(i / n) * (2 * (i % n) + 1)) / (2 * n)),
    );
    oddBases.set(n, basis);
  }
  return basis;
}

/** Adds `rows` rows, `step` apart, to the row at `dst`, each times its weight `basis[at + k * stride]`. */
function addWeighted(
  out: Float32Array, dst: number, a: Float32Array, src: number, step: number, rows: number, m: number,
  basis: Float64Array, at: number, stride: number,
): void {
  let k = 0;
  for (; k + 3 < rows; k += 4) {
    const s0 = src + k * step;
    const s1 = s0 + step;
    const s2 = s1 + step;
    const s3 = s2 + step;
    const w0 = basis[at + k * stride];
    const w1 = basis[at + (k + 1) * stride];
    const w2 = basis[at + (k + 2) * stride];
    const w3 = basis[at + (k + 3) * stride];
    for (let x = 0; x < m; x++) {
      out[dst + x] += w0 * a[s0 + x] + w1 * a[s1 + x] + w2 * a[s2 + x] + w3 * a[s3 + x];
    }
  }
  for (; k < rows; k++) {
    const s0 = src + k * step;
    const w0 = basis[at + k * stride];
    for (let x = 0; x < m; x++) out[dst + x] += w0 * a[s0 + x];
  }
}

/** DCT of an odd number of rows: even frequencies only see the sum of mirrored rows, odd ones the difference. */
function oddRows(a: Float32Array, scratch: Float32Array, off: number, n: number, m: number): void {
  if (n === 1) return;
  const basis = oddBasis(n);
  const half = n >> 1;
  for (let i = 0; i < half; i++) {
    const front = off + i * m;
    const back = off + (n - 1 - i) * m;
    for (let x = 0; x < m; x++) {
      const u = a[front + x];
      const v = a[back + x];
      a[front + x] = u + v;
      a[back + x] = u - v;
    }
  }
  scratch.fill(0, off, off + n * m);
  for (let k = 0; k < n; k++) {
    // The differences lie in reverse order at the end
    if (k & 1) addWeighted(scratch, off + k * m, a, off + (n - 1) * m, -m, half, m, basis, k * n, 1);
    else addWeighted(scratch, off + k * m, a, off, m, half + 1, m, basis, k * n, 1);
  }
  a.set(scratch.subarray(off, off + n * m), off);
}

/** Transpose of `oddRows`. */
function inverseOddRows(a: Float32Array, scratch: Float32Array, off: number, n: number, m: number): void {
  if (n === 1) return;
  const basis = oddBasis(n);
  const half = n >> 1;
  scratch.fill(0, off, off + n * m);
  for (let i = 0; i <= half; i++) {
    const front = off + i * m;
    const back = off + (n - 1 - i) * m;
    addWeighted(scratch, front, a, off, 2 * m, half + 1, m, basis, i, 2 * n);
    if (i === half) break;
    addWeighted(scratch, back, a, off + m, 2 * m, half, m, basis, n + i, 2 * n);
    for (let x = 0; x < m; x++) {
      const u = scratch[front + x];
      const v = scratch[back + x];
      scratch[front + x] = u + v;
      scratch[back + x] = u - v;
    }
  }
  a.set(scratch.subarray(off, off + n * m), off);
}

/** Unnormalized DCT-II over `n` rows of `m` values, in place. */
function dctRows(a: Float32Array, scratch: Float32Array, off: number, n: number, m: number): void {
  if (n & 1) {
    oddRows(a, scratch, off, n, m);
    return;
  }
  const half = n >> 1;
  const weights = halfInverseCosine(n);
  for (let i = 0; i < half; i++) {
    const front = off + i * m;
    const back = off + (n - 1 - i) * m;
    const odd = front + half * m;
    const w = weights[i];
    for (let x = 0; x < m; x++) {
      const u = a[front + x];
      const v = a[back + x];
      scratch[front + x] = u + v;
      scratch[odd + x] = (u - v) * w;
    }
  }
  dctRows(scratch, a, off, half, m);
  dctRows(scratch, a, off + half * m, half, m);
  for (let k = 0; k < half; k++) {
    const even = off + k * m;
    const odd = even + half * m;
    const out = off + 2 * k * m;
    const last = k === half - 1;
    for (let x = 0; x < m; x++) {
      a[out + x] = scratch[even + x];
      a[out + m + x] = last ? scratch[odd + x] : scratch[odd + x] + scratch[odd + m + x];
    }
  }
}

/** Transpose of `dctRows`: every step in reverse. */
function idctRows(a: Float32Array, scratch: Float32Array, off: number, n: number, m: number): void {
  if (n & 1) {
    inverseOddRows(a, scratch, off, n, m);
    return;
  }
  const half = n >> 1;
  for (let k = 0; k < half; k++) {
    const even = off + k * m;
    const odd = even + half * m;
    const src = off + 2 * k * m;
    for (let x = 0; x < m; x++) {
      scratch[even + x] = a[src + x];
      scratch[odd + x] = k === 0 ? a[src + m + x] : a[src + m + x] + a[src - m + x];
    }
  }
  idctRows(scratch, a, off, half, m);
  idctRows(scratch, a, off + half * m, half, m);
  const weights = halfInverseCosine(n);
  for (let i = 0; i < half; i++) {
    const front = off + i * m;
    const back = off + (n - 1 - i) * m;
    const odd = front + half * m;
    const w = weights[i];
    for (let x = 0; x < m; x++) {
      const u = scratch[front + x];
      const v = scratch[odd + x] * w;
      a[front + x] = u + v;
      a[back + x] = u - v;
    }
  }
}

/** Columns transformed together. */
const STRIP = 32;

/** Reusable orthonormal 2D DCT-II, in place. The spectrum is a raster like the picture (`fy * width + fx`). */
export class FastDct2D {
  private readonly turned: Float32Array;
  private readonly strip: Float32Array;
  private readonly scratch: Float32Array;

  constructor(
    readonly width: number,
    readonly height: number,
  ) {
    this.turned = new Float32Array(width * height);
    this.strip = new Float32Array(STRIP * Math.max(width, height));
    this.scratch = new Float32Array(this.strip.length);
  }

  forward(a: Float32Array): void {
    this.transformColumns(a, this.turned, this.width, this.height, false);
    this.transformColumns(this.turned, a, this.height, this.width, false);
  }

  inverse(a: Float32Array): void {
    this.transformColumns(a, this.turned, this.width, this.height, true);
    this.transformColumns(this.turned, a, this.height, this.width, true);
  }

  /** Transforms the columns of the `w x h` raster `a` and writes them as the rows of `out`. */
  private transformColumns(a: Float32Array, out: Float32Array, w: number, h: number, inverse: boolean): void {
    const { strip, scratch } = this;
    const norm = Math.sqrt(2 / h);
    for (let x0 = 0; x0 < w; x0 += STRIP) {
      const m = Math.min(STRIP, w - x0);
      for (let y = 0; y < h; y++) {
        const scale = !inverse ? 1 : y === 0 ? norm * Math.SQRT1_2 : norm;
        for (let x = 0; x < m; x++) strip[y * m + x] = a[y * w + x0 + x] * scale;
      }
      if (inverse) idctRows(strip, scratch, 0, h, m);
      else dctRows(strip, scratch, 0, h, m);
      for (let y = 0; y < h; y++) {
        const scale = inverse ? 1 : y === 0 ? norm * Math.SQRT1_2 : norm;
        for (let x = 0; x < m; x++) out[(x0 + x) * h + y] = strip[y * m + x] * scale;
      }
    }
  }
}

/** Orthonormal 2D DCT-II (or its inverse) of a raster. */
export function dct2D(input: Float32Array, width: number, height: number, inverse: boolean): Float32Array {
  const dct = new FastDct2D(width, height);
  const out = input.slice();
  if (inverse) dct.inverse(out);
  else dct.forward(out);
  return out;
}
