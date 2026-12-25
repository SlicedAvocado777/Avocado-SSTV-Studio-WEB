export interface CoalescedRedrawSchedulerOptions<TParams, TResult> {
  /**
   * Executes the asynchronous redraw RPC (e.g. Web Worker call).
   * `isPreview === true` requests a fast interactive LOD (e.g. 2x downsampled),
   * while `isPreview === false` requests the 1:1 native lossless resolution.
   */
  readonly runJob: (params: TParams, isPreview: boolean) => Promise<TResult>;
  /**
   * Invoked when a fast interactive preview job finishes and has not been
   * superseded by a newer completed job. Used to paint directly onto the
   * preview `<canvas>` without touching gallery state or full-res `item.image`.
   */
  readonly onPreviewResult?: (result: TResult, params: TParams) => void;
  /**
   * Invoked when a 1:1 native full-resolution job finishes. Commits the
   * lossless `ImageBuffer` to state and paints the crisp final pixels.
   */
  readonly onFullResult: (result: TResult, params: TParams) => void;
  /**
   * Optional error handler when a non-disposed job rejects.
   */
  readonly onError?: (err: unknown) => void;
  /**
   * Idle pause duration (ms) after an interactive preview drag tick before
   * automatically settling to 1:1 full resolution. Defaults to `80` ms.
   */
  readonly settleDelayMs?: number;
}

interface QueuedRedrawJob<TParams> {
  readonly params: TParams;
  readonly isPreview: boolean;
  readonly version: number;
}

/**
 * Single-slot in-flight coalescing scheduler for high-resolution post-decode
 * Slant / Horizontal Phase / Tear Split interactive sliders.
 *
 * Guarantees:
 * - At most **1** Worker RPC is ever in flight at any moment.
 * - Rapid 60-120 Hz slider ticks overwrite a single pending slot instead of
 *   queuing dozens of stale Worker messages ("zero rubber-banding").
 * - Interactive drag frames (`interactivePreview: true`) render immediately at
 *   reduced LOD and automatically settle to 1:1 full resolution after
 *   `settleDelayMs` of pause, or immediately upon `flushFullRes()` (pointer
 *   release / export).
 */
export class CoalescedRedrawScheduler<TParams, TResult> {
  private readonly runJob: (params: TParams, isPreview: boolean) => Promise<TResult>;
  private readonly onPreviewResult?: (result: TResult, params: TParams) => void;
  private readonly onFullResult: (result: TResult, params: TParams) => void;
  private readonly onError?: (err: unknown) => void;
  private readonly settleDelayMs: number;

  private paramVersion = 0;
  private committedFullVersion = 0;
  private displayedVersion = 0;
  private latestParams: TParams | null = null;
  private latestFullResult: TResult | null = null;

  private pendingJob: QueuedRedrawJob<TParams> | null = null;
  private inFlightJob: QueuedRedrawJob<TParams> | null = null;
  private inFlightPromise: Promise<void> | null = null;
  private settleTimer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;

  constructor(options: CoalescedRedrawSchedulerOptions<TParams, TResult>) {
    this.runJob = options.runJob;
    this.onPreviewResult = options.onPreviewResult;
    this.onFullResult = options.onFullResult;
    this.onError = options.onError;
    this.settleDelayMs = options.settleDelayMs ?? 80;
  }

  /**
   * Enqueues a redraw request into the single pending slot.
   * When `interactivePreview` is true, renders a fast preview immediately and
   * arms a trailing timer to settle at 1:1 full resolution once dragging pauses.
   */
  schedule(params: TParams, options?: { interactivePreview?: boolean }): void {
    if (this.disposed) return;
    this.clearSettleTimer();

    const version = ++this.paramVersion;
    this.latestParams = params;
    const isPreview = Boolean(options?.interactivePreview);
    this.pendingJob = { params, isPreview, version };

    if (isPreview) this.armSettleTimer();

    this.pump();
  }

  /**
   * Cancels any pending settle timer, ensures a 1:1 full-resolution job for the
   * latest scheduled parameters is executed if not yet committed, and resolves
   * with the latest committed full-resolution result (or `null` if no redraw
   * was scheduled since initialization / `reset()`).
   */
  async flushFullRes(): Promise<TResult | null> {
    this.clearSettleTimer();
    if (this.disposed || this.latestParams === null || this.paramVersion === 0) {
      return null;
    }

    while (!this.disposed && this.committedFullVersion < this.paramVersion) {
      const targetVersion = this.paramVersion;
      const alreadyFullInFlight =
        this.inFlightJob !== null &&
        !this.inFlightJob.isPreview &&
        this.inFlightJob.version === targetVersion;
      const alreadyFullPending =
        this.pendingJob !== null &&
        !this.pendingJob.isPreview &&
        this.pendingJob.version === targetVersion;

      if (!alreadyFullInFlight && !alreadyFullPending) {
        this.pendingJob = {
          params: this.latestParams,
          isPreview: false,
          version: targetVersion,
        };
      }

      this.pump();
      if (this.inFlightPromise !== null) {
        await this.inFlightPromise;
      } else {
        break;
      }
    }

    return this.latestFullResult;
  }

  /**
   * Invalidates any pending or in-flight jobs without permanently disposing the
   * scheduler (e.g. when switching `frameId` or after One-Click Auto Slant
   * updates the image directly).
   */
  reset(): void {
    this.clearSettleTimer();
    this.pendingJob = null;
    const barrier = ++this.paramVersion;
    this.committedFullVersion = barrier;
    this.displayedVersion = barrier;
    this.latestParams = null;
    this.latestFullResult = null;
  }

  /**
   * Returns true when no job is in flight, queued, or waiting to settle.
   */
  isIdle(): boolean {
    return (
      this.inFlightPromise === null &&
      this.pendingJob === null &&
      this.settleTimer === null
    );
  }

  /**
   * Permanently stops timers and ignores any resolving in-flight jobs.
   */
  dispose(): void {
    this.disposed = true;
    this.clearSettleTimer();
    this.pendingJob = null;
  }

  private armSettleTimer(): void {
    this.settleTimer = setTimeout(() => {
      this.settleTimer = null;
      if (
        this.disposed ||
        this.latestParams === null ||
        this.committedFullVersion >= this.paramVersion
      ) {
        return;
      }
      if (this.pendingJob?.isPreview) {
        // The preview still waits for the job before it. Replacing it would leave the slider without any
        // visible response until the slow full-resolution job is done.
        this.armSettleTimer();
        return;
      }
      const alreadyFullInFlight =
        this.inFlightJob !== null &&
        !this.inFlightJob.isPreview &&
        this.inFlightJob.version === this.paramVersion;
      if (alreadyFullInFlight) return;

      this.pendingJob = {
        params: this.latestParams,
        isPreview: false,
        version: this.paramVersion,
      };
      this.pump();
    }, this.settleDelayMs);
  }

  private clearSettleTimer(): void {
    if (this.settleTimer !== null) {
      clearTimeout(this.settleTimer);
      this.settleTimer = null;
    }
  }

  private pump(): void {
    if (this.disposed || this.inFlightPromise !== null || this.pendingJob === null) {
      return;
    }

    const job = this.pendingJob;
    this.pendingJob = null;
    this.inFlightJob = job;

    this.inFlightPromise = (async () => {
      try {
        const result = await this.runJob(job.params, job.isPreview);
        if (this.disposed) return;

        if (!job.isPreview) {
          if (job.version >= this.committedFullVersion) {
            this.committedFullVersion = job.version;
            this.latestFullResult = result;
          }
          if (job.version === this.paramVersion) {
            this.displayedVersion = job.version;
            this.onFullResult(result, job.params);
          } else if (job.version >= this.displayedVersion) {
            this.displayedVersion = job.version;
            this.onPreviewResult?.(result, job.params);
          }
        } else if (job.version >= this.displayedVersion) {
          this.displayedVersion = job.version;
          this.onPreviewResult?.(result, job.params);
        }
      } catch (err) {
        if (!this.disposed) {
          this.onError?.(err);
        }
      } finally {
        this.inFlightJob = null;
        this.inFlightPromise = null;
        if (!this.disposed && this.pendingJob !== null) {
          this.pump();
        }
      }
    })();
  }
}
