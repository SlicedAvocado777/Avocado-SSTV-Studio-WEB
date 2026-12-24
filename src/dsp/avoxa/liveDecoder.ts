/**
 * Live Avoxa receiver: audio goes in as it arrives, a gradually sharper picture comes out.
 *
 * While idle it searches the last few seconds for a preamble or beacon. Once locked, it keeps the whole
 * transmission as `4800 Hz` baseband (~38 kB/s) and simply re-runs the two-pass receiver on everything
 * received so far. Every update therefore uses the best channel and timing estimate available, and the
 * last one is the same result that decoding the finished recording gives.
 */

import { decodeReceivedAvoxa, getAvoxaStreamMeta } from './codec';
import { acquireAvoxaSignal, AvoxaDownconverter, receiveLockedAvoxa } from './modem';
import type { AvoxaSignalLock } from './modem';
import {
  AVOXA_BASEBAND_RATE,
  AVOXA_FRAME_MS,
  getAvoxaDimensions,
  getAvoxaModeByWireIndex,
} from './modes';
import type { AvoxaAspectCode, AvoxaDecodedFrame, AvoxaDecoderStatus, AvoxaModeSpec } from './types';

const FRAME_SAMPLES = (AVOXA_FRAME_MS * AVOXA_BASEBAND_RATE) / 1000;
/** Preamble + Super-Header before block 0, plus a little silence for the filters. */
const LEAD_SAMPLES = Math.round(0.75 * AVOXA_BASEBAND_RATE);
/** Audio searched while idle: long enough for a beacon and the blocks needed to confirm it. */
const SEARCH_SAMPLES = 5 * AVOXA_BASEBAND_RATE;
/** While receiving, only this much is searched for the preamble of a new transmission. */
const RESTART_SEARCH_SAMPLES = Math.round(2.4 * AVOXA_BASEBAND_RATE);
const SEARCH_INTERVAL = Math.round(0.8 * AVOXA_BASEBAND_RATE);
/** Chirp metrics: noise, speech-like audio and SSTV stay below 4.0, usable preambles start at 6. */
const MIN_PREAMBLE_METRIC = 5;
/** Wait after the nominal end: 1500 ppm clock error over 72 s, plus filter tails and echoes. */
const END_GUARD_SAMPLES = Math.round(0.16 * AVOXA_BASEBAND_RATE);
/** A Late-Join has this long to deliver a valid base layer before it counts as a false alarm. */
const CONFIRM_SAMPLES = 5 * AVOXA_BASEBAND_RATE;
/** Fewest received frames worth keeping when a transmission is cut off. */
const MIN_KEPT_FRAMES = 10;

export interface AvoxaLiveDecoderCallbacks {
  /** A transmission was locked; its picture size is known. */
  onLock?: (status: AvoxaDecoderStatus) => void;
  /** A sharper version of the current picture. */
  onUpdate?: (frame: AvoxaDecodedFrame, status: AvoxaDecoderStatus) => void;
  onFrameComplete?: (frame: AvoxaDecodedFrame) => void;
  /** A preamble announced a format this version does not know: the app needs an update. */
  onUnsupported?: () => void;
}

export interface AvoxaLiveDecoderOptions {
  readonly sampleRate: number;
  readonly callbacks?: AvoxaLiveDecoderCallbacks;
  /** `false` decodes every transmission only once, when it is complete (fast file decoding). */
  readonly liveUpdates?: boolean;
  /** Fewest seconds of new audio per update; slow devices update less often on their own. */
  readonly updateIntervalSec?: number;
}

interface Reception {
  readonly lock: AvoxaSignalLock;
  readonly mode: AvoxaModeSpec;
  readonly aspectCode: AvoxaAspectCode;
  /** Absolute baseband sample of block 0 (may lie before the first received sample). */
  readonly block0: number;
  readonly lockedAt: number;
  /**
   * A preamble proves itself by its chirps. A Late-Join rests on one 8-bit CRC, so it stays unannounced
   * until the separately protected base-layer statistics decode as well.
   */
  announced: boolean;
  nextUpdate: number;
}

export const AVOXA_IDLE_STATUS: AvoxaDecoderStatus = {
  stage: 'idle',
  mode: null,
  aspectCode: 0,
  width: 0,
  height: 0,
  currentFrame: 0,
  totalFrames: 0,
  remainingMs: 0,
  validL1Tiles: 0,
  totalL1Tiles: 0,
  l0Progress: 0,
  l2Progress: 0,
  estimatedSnrDb: 0,
  frequencyOffsetHz: 0,
  clockDriftPpm: 0,
  lateJoin: false,
};

export class AvoxaLiveDecoder {
  readonly sampleRate: number;
  private readonly callbacks: AvoxaLiveDecoderCallbacks;
  private readonly liveUpdates: boolean;
  private readonly updateInterval: number;
  private converter: AvoxaDownconverter;

  /** Baseband history; `re[0]` is absolute sample `base`, `length` samples are valid. */
  private re: Float32Array = new Float32Array(2 * SEARCH_SAMPLES);
  private im: Float32Array = new Float32Array(2 * SEARCH_SAMPLES);
  private length = 0;
  private base = 0;

  private nextSearch = SEARCH_INTERVAL;
  /** Late-Join only looks at audio after the last transmission, even if that was cancelled early. */
  private joinableFrom = 0;
  /** The unknown transmission before this absolute sample has been reported. */
  private unsupportedUntil = 0;
  private reception: Reception | null = null;
  private status = AVOXA_IDLE_STATUS;

  constructor(options: AvoxaLiveDecoderOptions) {
    this.sampleRate = options.sampleRate;
    this.callbacks = options.callbacks ?? {};
    this.liveUpdates = options.liveUpdates ?? true;
    this.updateInterval = Math.round((options.updateIntervalSec ?? 0.8) * AVOXA_BASEBAND_RATE);
    this.converter = new AvoxaDownconverter(options.sampleRate);
  }

  getStatus(): AvoxaDecoderStatus {
    return this.status;
  }

  processSamples(samples: Float32Array): void {
    // Short steps, so a file fed in one piece is handled like live audio
    const step = Math.round(this.sampleRate * 0.4);
    for (let i = 0; i < samples.length; i += step) {
      const { re, im } = this.converter.push(samples.subarray(i, i + step));
      this.append(re, im);
      this.advance();
    }
  }

  /** The audio ended (file finished, microphone switched off): keeps what was received so far. */
  flush(): void {
    const { re, im } = this.converter.flush();
    this.append(re, im);
    if (!this.reception) this.search();
    // A recording can hold several transmissions behind the current one
    while (this.reception) {
      this.finish(this.reception, Math.min(this.end, this.receptionEnd(this.reception)));
      this.search();
    }
    this.restart();
  }

  /** Ends the current reception early and keeps its picture. */
  stopAndCapture(): void {
    const rx = this.reception;
    if (!rx) return;
    this.finish(rx, this.end, true);
  }

  /** Drops the current reception without a picture. */
  cancelCurrentFrame(): void {
    const rx = this.reception;
    if (!rx) return;
    this.joinableFrom = this.receptionEnd(rx);
    this.reception = null;
    this.status = AVOXA_IDLE_STATUS;
    this.dropBefore(this.end);
  }

  reset(): void {
    this.reception = null;
    this.status = AVOXA_IDLE_STATUS;
    this.restart();
  }

  // ---- Baseband history ----

  private get end(): number {
    return this.base + this.length;
  }

  private restart(): void {
    this.converter = new AvoxaDownconverter(this.sampleRate);
    this.length = 0;
    this.base = 0;
    this.nextSearch = SEARCH_INTERVAL;
    this.joinableFrom = 0;
    this.unsupportedUntil = 0;
  }

  private append(re: Float32Array, im: Float32Array): void {
    const needed = this.length + re.length;
    if (needed > this.re.length) {
      const grow = (old: Float32Array): Float32Array => {
        const next = new Float32Array(Math.max(needed, 2 * old.length));
        next.set(old.subarray(0, this.length));
        return next;
      };
      this.re = grow(this.re);
      this.im = grow(this.im);
    }
    this.re.set(re, this.length);
    this.im.set(im, this.length);
    this.length = needed;
  }

  private dropBefore(sample: number): void {
    const n = Math.max(0, Math.min(this.length, sample - this.base));
    if (n === 0) return;
    this.re.copyWithin(0, n, this.length);
    this.im.copyWithin(0, n, this.length);
    this.length -= n;
    this.base += n;
  }

  private window(from: number, to = this.end): readonly [Float32Array, Float32Array] {
    const a = Math.max(0, from - this.base);
    const b = Math.max(a, Math.min(this.length, to - this.base));
    return [this.re.subarray(a, b), this.im.subarray(a, b)];
  }

  // ---- State machine ----

  private advance(): void {
    if (this.end >= this.nextSearch) {
      this.nextSearch = this.end + SEARCH_INTERVAL;
      this.search();
    }
    const rx = this.reception;
    if (!rx) {
      this.dropBefore(this.end - SEARCH_SAMPLES);
    } else if (this.end >= this.receptionEnd(rx)) {
      this.finish(rx, this.receptionEnd(rx));
    } else if (!rx.announced && this.end >= rx.lockedAt + CONFIRM_SAMPLES) {
      this.reception = null;
    } else if ((this.liveUpdates || !rx.announced) && this.end >= rx.nextUpdate) {
      const startedAt = Date.now();
      this.update(rx);
      // Never spend more than a quarter of the time on updates
      const cost = ((Date.now() - startedAt) / 1000) * AVOXA_BASEBAND_RATE;
      rx.nextUpdate = this.end + Math.max(this.updateInterval, 4 * cost);
    } else if (rx.announced) {
      this.status = { ...this.status, ...this.airTime(rx) };
    }
  }

  private receptionEnd(rx: Reception): number {
    return rx.block0 + rx.mode.totalFrames * FRAME_SAMPLES + END_GUARD_SAMPLES;
  }

  private airTime(rx: Reception): Pick<AvoxaDecoderStatus, 'currentFrame' | 'remainingMs'> {
    const currentFrame = Math.max(0, Math.min(rx.mode.totalFrames, Math.floor((this.end - rx.block0) / FRAME_SAMPLES)));
    return { currentFrame, remainingMs: (rx.mode.totalFrames - currentFrame) * AVOXA_FRAME_MS };
  }

  private search(): void {
    const current = this.reception;
    let from = Math.max(this.base, this.end - (current ? RESTART_SEARCH_SAMPLES : SEARCH_SAMPLES));
    const [re, im] = this.window(from);
    if (re.length < FRAME_SAMPLES * 4) return;

    let lock = acquireAvoxaSignal(re, im, true);
    if (lock && lock.preambleMetric < MIN_PREAMBLE_METRIC) lock = null;
    if (lock && current && from + lock.anchorSample < current.block0 + 2 * FRAME_SAMPLES) lock = null; // its own preamble
    if (!lock && !current) {
      from = Math.max(from, this.joinableFrom);
      const [lateRe, lateIm] = this.window(from);
      if (lateRe.length >= FRAME_SAMPLES * 4) lock = acquireAvoxaSignal(lateRe, lateIm);
      if (lock && !lock.lateJoin && lock.preambleMetric < MIN_PREAMBLE_METRIC) lock = null;
    }
    const mode = lock && getAvoxaModeByWireIndex(lock.header.modeWireIndex);
    if (!lock) return;
    if (!mode) {
      // A Late-Join header rests on 8 CRC bits, too little to claim a newer format
      if (!lock.lateJoin && from + lock.anchorSample > this.unsupportedUntil) {
        this.unsupportedUntil = this.end;
        this.callbacks.onUnsupported?.();
      }
      return;
    }

    const anchor = from + lock.anchorSample;
    // The sender started over: close the interrupted picture right before the new preamble
    if (current) this.finish(current, anchor - LEAD_SAMPLES);

    this.dropBefore(anchor - LEAD_SAMPLES);
    const aspectCode = (lock.header.aspectCode & 0x3) as AvoxaAspectCode;
    const rx: Reception = {
      lock: { ...lock, anchorSample: anchor - this.base },
      mode,
      aspectCode,
      block0: anchor - lock.startFrameIdx * FRAME_SAMPLES,
      lockedAt: this.end,
      announced: false,
      nextUpdate: this.end,
    };
    this.reception = rx;
    if (!lock.lateJoin) this.announce(rx);
  }

  private announce(rx: Reception): void {
    const { mode, aspectCode, lock } = rx;
    rx.announced = true;
    this.status = {
      ...AVOXA_IDLE_STATUS,
      ...getAvoxaDimensions(mode.tier, aspectCode),
      ...this.airTime(rx),
      stage: 'preamble',
      mode,
      aspectCode,
      totalFrames: mode.totalFrames,
      totalL1Tiles: mode.l1Frames,
      frequencyOffsetHz: lock.cfoHz,
      lateJoin: lock.lateJoin,
    };
    this.callbacks.onLock?.(this.status);
  }

  private decode(rx: Reception, to: number): AvoxaDecodedFrame | null {
    const meta = getAvoxaStreamMeta(rx.lock.header);
    const [re, im] = this.window(this.base, to);
    return meta && decodeReceivedAvoxa(receiveLockedAvoxa(re, im, rx.lock, meta));
  }

  private update(rx: Reception): void {
    const frame = this.decode(rx, this.end);
    if (!frame) return;
    if (!rx.announced) {
      if (!frame.baseReady) return;
      this.announce(rx);
      if (!this.liveUpdates) return;
    }
    const { mode } = rx;
    this.status = {
      ...this.status,
      ...this.airTime(rx),
      stage: !frame.baseReady
        ? 'preamble'
        : frame.receivedL2Frames > 0
          ? 'l2-texture'
          : frame.validL1Tiles > 0
            ? 'l1-edges'
            : 'l0-base',
      validL1Tiles: frame.validL1Tiles,
      l0Progress: frame.receivedL0Frames / mode.l0Frames,
      l2Progress: mode.l2Frames > 0 ? frame.receivedL2Frames / mode.l2Frames : 1,
      estimatedSnrDb: frame.estimatedSnrDb,
      frequencyOffsetHz: frame.frequencyOffsetHz,
      clockDriftPpm: frame.clockDriftPpm,
    };
    if (frame.baseReady) this.callbacks.onUpdate?.(frame, this.status);
  }

  private finish(rx: Reception, to: number, manual = false): void {
    const frame = this.decode(rx, to);
    this.reception = null;
    this.joinableFrom = this.receptionEnd(rx);
    // Audio after this transmission may already hold the next preamble
    this.dropBefore(manual ? this.end : to - END_GUARD_SAMPLES);
    this.nextSearch = this.end + SEARCH_INTERVAL;
    if (!frame || !frame.baseReady || frame.receivedFrames < MIN_KEPT_FRAMES) {
      if (rx.announced) this.status = AVOXA_IDLE_STATUS;
      return;
    }
    if (!rx.announced) this.announce(rx);
    const { mode } = rx;
    this.status = {
      ...this.status,
      stage: 'complete',
      remainingMs: 0,
      validL1Tiles: frame.validL1Tiles,
      l0Progress: frame.receivedL0Frames / mode.l0Frames,
      l2Progress: mode.l2Frames > 0 ? frame.receivedL2Frames / mode.l2Frames : 1,
      estimatedSnrDb: frame.estimatedSnrDb,
      frequencyOffsetHz: frame.frequencyOffsetHz,
      clockDriftPpm: frame.clockDriftPpm,
    };
    this.callbacks.onFrameComplete?.(frame);
  }
}

/** Decodes every transmission in a complete recording, in order. */
export function decodeAvoxaRecording(
  samples: Float32Array,
  sampleRate: number,
  onProgress?: (progress: number, status: AvoxaDecoderStatus) => void,
  onUnsupported?: () => void,
): AvoxaDecodedFrame[] {
  const frames: AvoxaDecodedFrame[] = [];
  const decoder = new AvoxaLiveDecoder({
    sampleRate,
    liveUpdates: false,
    callbacks: { onFrameComplete: (frame) => frames.push(frame), onUnsupported },
  });
  const step = sampleRate * 2;
  for (let i = 0; i < samples.length; i += step) {
    decoder.processSamples(samples.subarray(i, i + step));
    onProgress?.(Math.min(1, (i + step) / samples.length), decoder.getStatus());
  }
  decoder.flush();
  return frames;
}
