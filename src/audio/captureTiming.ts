/**
 * Capture buffering and dropout detection for live microphone reception.
 */

/** Output latency requested on Chromium for Android, in seconds. */
const ANDROID_LATENCY_SEC = 0.1;

/**
 * Chromium sizes the buffer between microphone and Web Audio from the output buffer and throws away new
 * microphone audio when it is full. With the smallest output buffer that is only about 60 ms, which a short
 * stall of a phone exceeds. Receiving pictures does not need low latency, so Android gets a larger one.
 */
export function chooseLatencyHint(userAgent: string): AudioContextLatencyCategory | number {
  return /Android/i.test(userAgent) && !/Firefox/i.test(userAgent) ? ANDROID_LATENCY_SEC : 'interactive';
}

const WINDOW_MS = 800;
const MIN_LOSS_MS = 22;
const ALERT_INTERVAL_MS = 5000;

/**
 * Detects lost capture audio from the arrival times of the audio chunks.
 *
 * Chunks may arrive late and in bursts, but the earliest arrivals within a window keep a constant distance to
 * the audio clock. Only lost audio moves that distance for good. Clock drift is far too slow to matter.
 */
export class CaptureDropoutMonitor {
  private history: Array<{ readonly wallMs: number; readonly lagMs: number }> = [];
  private lastAlertMs = -Infinity;

  /** Returns the length of newly lost audio in ms, or `null`. */
  push(wallMs: number, sampleCount: number, sampleRate: number): number | null {
    if (!(sampleRate > 0)) return null;
    this.history.push({ wallMs, lagMs: wallMs - (sampleCount / sampleRate) * 1000 });
    while (this.history[0].wallMs < wallMs - 2 * WINDOW_MS) this.history.shift();
    if (wallMs - this.history[0].wallMs < 1.8 * WINDOW_MS) return null;

    let before = Infinity;
    let after = Infinity;
    for (const { wallMs: at, lagMs } of this.history) {
      if (at < wallMs - WINDOW_MS) before = Math.min(before, lagMs);
      else after = Math.min(after, lagMs);
    }
    const lostMs = after - before;
    if (!Number.isFinite(lostMs) || lostMs < MIN_LOSS_MS) return null;
    this.history = [];
    if (wallMs - this.lastAlertMs < ALERT_INTERVAL_MS) return null;
    this.lastAlertMs = wallMs;
    return lostMs;
  }
}
