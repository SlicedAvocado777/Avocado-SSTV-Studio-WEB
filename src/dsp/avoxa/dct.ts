/**
 * Fast 2D DCT for the soft-analog base layer (Lee's recursive split; any size `2^k * odd`). Works on whole
 * rows at a time, so a full-size 640x480 picture takes milliseconds instead of the seconds of a matrix DCT.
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

/** Multiplies `n` rows of `m` values with the odd basis (or its transpose). */
function oddRows(a: Float32Array, scratch: Float32Array, off: number, n: number, m: number, inverse: boolean): void {
  const basis = oddBasis(n);
  scratch.fill(0, off, off + n * m);
  for (let to = 0; to < n; to++) {
    for (let from = 0; from < n; from++) {
      const c = inverse ? basis[from * n + to] : basis[to * n + from];
      const src = off + from * m;
      const dst = off + to * m;
      for (let x = 0; x < m; x++) scratch[dst + x] += c * a[src + x];
    }
  }
  a.set(scratch.subarray(off, off + n * m), off);
}

/** Unnormalized DCT-II over `n` rows of `m` values, in place. */
function dctRows(a: Float32Array, scratch: Float32Array, off: number, n: number, m: number): void {
  if (n & 1) {
    oddRows(a, scratch, off, n, m, false);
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
    oddRows(a, scratch, off, n, m, true);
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

const TILE = 16;
/** Raster `w x h` to raster `h x w`, in small tiles that fit the cache. */
export function transpose(a: Float32Array, out: Float32Array, w: number, h: number): void {
  for (let y0 = 0; y0 < h; y0 += TILE) {
    const y1 = Math.min(h, y0 + TILE);
    for (let x0 = 0; x0 < w; x0 += TILE) {
      const x1 = Math.min(w, x0 + TILE);
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) out[x * h + y] = a[y * w + x];
    }
  }
}

/**
 * Reusable orthonormal 2D DCT-II, in place. The spectrum is stored transposed (`fx * height + fy`), which
 * saves half of the transposes when transforms are repeated.
 */
export class FastDct2D {
  private readonly scratch: Float32Array;
  private readonly turned: Float32Array;
  private readonly weights: Float32Array;

  constructor(
    readonly width: number,
    readonly height: number,
  ) {
    const n = width * height;
    this.scratch = new Float32Array(n);
    this.turned = new Float32Array(n);
    this.weights = new Float32Array(n).fill(2 / Math.sqrt(n));
    for (let fy = 0; fy < height; fy++) this.weights[fy] *= Math.SQRT1_2;
    for (let fx = 0; fx < width; fx++) this.weights[fx * height] *= Math.SQRT1_2;
  }

  forward(a: Float32Array): void {
    const { width, height, scratch, turned, weights } = this;
    dctRows(a, scratch, 0, height, width);
    transpose(a, turned, width, height);
    dctRows(turned, scratch, 0, width, height);
    for (let i = 0; i < a.length; i++) a[i] = turned[i] * weights[i];
  }

  inverse(a: Float32Array): void {
    const { width, height, scratch, turned, weights } = this;
    for (let i = 0; i < a.length; i++) turned[i] = a[i] * weights[i];
    idctRows(turned, scratch, 0, width, height);
    transpose(turned, a, height, width);
    idctRows(a, scratch, 0, height, width);
  }
}

/** Orthonormal 2D DCT-II (or its inverse) of a raster; the spectrum is a raster too (`fy * width + fx`). */
export function dct2D(input: Float32Array, width: number, height: number, inverse: boolean): Float32Array {
  const dct = new FastDct2D(width, height);
  const out = new Float32Array(input.length);
  if (inverse) {
    transpose(input, out, width, height);
    dct.inverse(out);
    return out;
  }
  const spectrum = input.slice();
  dct.forward(spectrum);
  transpose(spectrum, out, height, width);
  return out;
}
