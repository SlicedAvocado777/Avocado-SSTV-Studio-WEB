/**
 * Adaptive binary arithmetic coder for tiny fixed-size packets.
 *
 * Packets have no length field: encoder and decoder both track the exact information cost of the
 * symbols coded so far (integer table, identical on both sides) and stop at the same symbol when the
 * next one might no longer fit.
 */

const PROB_BITS = 12;
const PROB_ONE = 1 << PROB_BITS;
const PROB_MIN = 48; // cheapest symbol 0.017 bit, dearest 6.4 bit
const COST_SCALE = 1024;
/** Arithmetic-coder termination overhead. */
const TERMINATION_COST = 2 * COST_SCALE;

const COST = new Int32Array(PROB_ONE + 1);
for (let p = 1; p <= PROB_ONE; p++) COST[p] = Math.round(-Math.log2(p / PROB_ONE) * COST_SCALE);

/** Adaptive probability models, one per context, all starting at 1/2. */
export class BitModels {
  private readonly p1: Uint16Array;
  private readonly seen: Uint8Array;

  constructor(contexts: number) {
    this.p1 = new Uint16Array(contexts).fill(PROB_ONE >> 1);
    this.seen = new Uint8Array(contexts);
  }

  probOne(ctx: number): number {
    return this.p1[ctx];
  }

  update(ctx: number, bit: number): void {
    const n = this.seen[ctx];
    const p = this.p1[ctx];
    const target = bit ? PROB_ONE : 0;
    // Averaging window grows from 10 to 32 symbols: adapt fast first, then settle
    const next = p + Math.trunc((target - p) / (10 + n));
    this.p1[ctx] = Math.max(PROB_MIN, Math.min(PROB_ONE - PROB_MIN, next));
    if (n < 22) this.seen[ctx] = n + 1;
  }
}

abstract class BudgetedCoder {
  protected used = 0;
  protected constructor(
    protected readonly models: BitModels,
    private readonly budget: number,
  ) {}

  /** `true` when a symbol of context `ctx` is guaranteed to fit whatever its value. */
  fits(ctx: number): boolean {
    const p = this.models.probOne(ctx);
    return this.used + COST[Math.min(p, PROB_ONE - p)] <= this.budget;
  }

  protected charge(ctx: number, bit: number): void {
    const p = this.models.probOne(ctx);
    this.used += COST[bit ? p : PROB_ONE - p];
    this.models.update(ctx, bit);
  }
}

const TOP = 0xffffffff;
const HALF = 0x80000000;
const QUARTER = 0x40000000;

export class BitEncoder extends BudgetedCoder {
  private low = 0;
  private high = TOP;
  private pending = 0;
  private pos: number;

  constructor(
    private readonly bytes: Uint8Array,
    startBit: number,
    models: BitModels,
  ) {
    super(models, (bytes.length * 8 - startBit) * COST_SCALE - TERMINATION_COST);
    this.pos = startBit;
  }

  encode(ctx: number, bit: number): void {
    const span = this.high - this.low + 1;
    const split = this.low + Math.floor((span / PROB_ONE) * this.models.probOne(ctx)) - 1;
    if (bit) this.high = split;
    else this.low = split + 1;
    this.charge(ctx, bit);
    for (;;) {
      if (this.high < HALF) {
        this.emit(0);
      } else if (this.low >= HALF) {
        this.emit(1);
        this.low -= HALF;
        this.high -= HALF;
      } else if (this.low >= QUARTER && this.high < HALF + QUARTER) {
        this.pending++;
        this.low -= QUARTER;
        this.high -= QUARTER;
      } else {
        break;
      }
      this.low *= 2;
      this.high = this.high * 2 + 1;
    }
  }

  finish(): void {
    this.pending++;
    this.emit(this.low < QUARTER ? 0 : 1);
  }

  private emit(bit: number): void {
    this.put(bit);
    for (; this.pending > 0; this.pending--) this.put(bit ^ 1);
  }

  private put(bit: number): void {
    if (this.pos < this.bytes.length * 8 && bit) this.bytes[this.pos >>> 3] |= 0x80 >>> (this.pos & 7);
    this.pos++;
  }
}

export class BitDecoder extends BudgetedCoder {
  private low = 0;
  private high = TOP;
  private value = 0;
  private pos: number;

  constructor(
    private readonly bytes: Uint8Array,
    startBit: number,
    models: BitModels,
  ) {
    super(models, (bytes.length * 8 - startBit) * COST_SCALE - TERMINATION_COST);
    this.pos = startBit;
    for (let i = 0; i < 32; i++) this.value = this.value * 2 + this.next();
  }

  decode(ctx: number): number {
    const span = this.high - this.low + 1;
    const split = this.low + Math.floor((span / PROB_ONE) * this.models.probOne(ctx)) - 1;
    const bit = this.value <= split ? 1 : 0;
    if (bit) this.high = split;
    else this.low = split + 1;
    this.charge(ctx, bit);
    for (;;) {
      if (this.high < HALF) {
        // nothing to subtract
      } else if (this.low >= HALF) {
        this.low -= HALF;
        this.high -= HALF;
        this.value -= HALF;
      } else if (this.low >= QUARTER && this.high < HALF + QUARTER) {
        this.low -= QUARTER;
        this.high -= QUARTER;
        this.value -= QUARTER;
      } else {
        break;
      }
      this.low *= 2;
      this.high = this.high * 2 + 1;
      this.value = this.value * 2 + this.next();
    }
    return bit;
  }

  private next(): number {
    const p = this.pos++;
    return p < this.bytes.length * 8 ? (this.bytes[p >>> 3] >>> (7 - (p & 7))) & 1 : 0;
  }
}
