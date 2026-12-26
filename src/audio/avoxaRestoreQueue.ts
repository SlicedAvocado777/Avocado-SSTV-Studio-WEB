import type { AvoxaRedrawAdjustments, BaseLayerState, ImageBuffer } from '../dsp';
import type { AvoxaRestoreRequest, AvoxaRestoreResponse } from './avoxaRestoreWorker';

interface RestoreJob {
  readonly frameId: string;
  /** Requested by the user on the Adjust page: runs before pictures that were just received. */
  readonly interactive: boolean;
  readonly adjustments?: AvoxaRedrawAdjustments;
  /** Fetches the received data when it is this job's turn. */
  readonly load: () => Promise<BaseLayerState>;
  /** Called with `0` when it is this job's turn, then with the finished share. */
  readonly onProgress?: (progress: number) => void;
  readonly settle: (image: ImageBuffer | null) => void;
  readonly fail: (err: Error) => void;
}

/** The part of `Worker` the queue needs (replaced by a stand-in in tests). */
export type RestoreWorker = Pick<Worker, 'postMessage' | 'terminate' | 'onmessage' | 'onerror'>;

/** Restores AVOXA pictures one after the other in their own worker, which starts on first use. */
export class AvoxaRestoreQueue {
  private worker: RestoreWorker | null = null;
  private running: RestoreJob | null = null;
  private waiting: RestoreJob[] = [];

  constructor(private readonly createWorker: () => RestoreWorker) {}

  /** Resolves with the restored picture, or `null` if the job was cancelled. */
  restore(
    frameId: string,
    load: () => Promise<BaseLayerState>,
    options: Partial<Pick<RestoreJob, 'adjustments' | 'interactive' | 'onProgress'>> = {},
  ): Promise<ImageBuffer | null> {
    const { adjustments, interactive = false, onProgress } = options;
    return new Promise((settle, fail) => {
      const job: RestoreJob = { frameId, interactive, adjustments, load, onProgress, settle, fail };
      if (interactive) this.waiting.unshift(job);
      else this.waiting.push(job);
      this.next();
    });
  }

  cancel(matches: (job: { readonly frameId: string; readonly interactive: boolean }) => boolean): void {
    const dropped = this.waiting.filter(matches);
    this.waiting = this.waiting.filter((job) => !dropped.includes(job));
    if (this.running && matches(this.running)) {
      dropped.push(this.running);
      this.running = null;
      this.stopWorker();
    }
    for (const job of dropped) job.settle(null);
    this.next();
  }

  terminate(): void {
    this.cancel(() => true);
    this.stopWorker();
  }

  private stopWorker(): void {
    if (!this.worker) return;
    // Messages sent before the termination must not reach the next job
    this.worker.onmessage = null;
    this.worker.onerror = null;
    this.worker.terminate();
    this.worker = null;
  }

  private next(): void {
    if (this.running) return;
    const job = this.waiting.shift();
    if (!job) return;
    this.running = job;
    job.onProgress?.(0);
    job.load().then(
      (base) => {
        if (this.running === job) this.start({ base, adjustments: job.adjustments });
      },
      (err: Error) => {
        if (this.running === job) this.finish((failed) => failed.fail(err));
      },
    );
  }

  private start(request: AvoxaRestoreRequest): void {
    if (!this.worker) {
      this.worker = this.createWorker();
      this.worker.onmessage = ({ data }: MessageEvent<AvoxaRestoreResponse>) => {
        if ('progress' in data) this.running?.onProgress?.(data.progress);
        else this.finish((job) => ('image' in data ? job.settle(data.image) : job.fail(new Error(data.error))));
      };
      this.worker.onerror = (ev: ErrorEvent) => {
        this.stopWorker();
        this.finish((job) => job.fail(new Error(ev.message || 'AVOXA restoration failed')));
      };
    }
    const { observed, precision, variance } = request.base;
    this.worker.postMessage(request, [observed.buffer, precision.buffer, variance.buffer] as Transferable[]);
  }

  private finish(report: (job: RestoreJob) => void): void {
    const job = this.running;
    this.running = null;
    if (job) report(job);
    this.next();
  }
}
