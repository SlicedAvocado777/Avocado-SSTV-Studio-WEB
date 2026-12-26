import { describe, expect, it } from 'vitest';
import { AvoxaRestoreQueue } from '../src/audio/avoxaRestoreQueue';
import type { RestoreWorker } from '../src/audio/avoxaRestoreQueue';
import type { AvoxaRestoreRequest, AvoxaRestoreResponse } from '../src/audio/avoxaRestoreWorker';
import type { BaseLayerState, ImageBuffer } from '../src/dsp';

const base = (tag: number): BaseLayerState => ({
  spec: { planes: [], cutoff: [0.5, 0.5], coarsePriority: false },
  means: [tag],
  variance: new Float32Array(1),
  observed: new Float32Array(1),
  precision: new Float32Array(1),
});
const image = (tag: number): ImageBuffer => ({ width: tag, height: 1, data: new Uint8ClampedArray(4) });
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

/** Stand-in for the restoration worker: `reply` answers the job it got last. */
function setup() {
  const started: number[] = [];
  let created = 0;
  let terminated = 0;
  let current: RestoreWorker | null = null;
  const queue = new AvoxaRestoreQueue(() => {
    created++;
    current = {
      onmessage: null,
      onerror: null,
      postMessage: (request: AvoxaRestoreRequest) => started.push(request.base.means[0]),
      terminate: () => terminated++,
    } as RestoreWorker;
    return current;
  });
  const reply = (data: AvoxaRestoreResponse) =>
    (current!.onmessage as ((ev: MessageEvent) => void) | null)?.({ data } as MessageEvent);
  return { queue, started, reply, counts: () => ({ created, terminated }) };
}

describe('Avoxa restoration queue', () => {
  it('runs one job at a time and lets the user go first', async () => {
    const { queue, started, reply, counts } = setup();
    const first = queue.restore('a', async () => base(1));
    const second = queue.restore('b', async () => base(2));
    const user = queue.restore('c', async () => base(3), { interactive: true });
    await settled();
    expect(started).toEqual([1]);
    reply({ image: image(1) });
    await settled();
    expect(started).toEqual([1, 3]);
    reply({ error: 'broken' });
    await expect(user).rejects.toThrow('broken');
    await settled();
    reply({ image: image(2) });
    expect((await first)?.width).toBe(1);
    expect((await second)?.width).toBe(2);
    expect(counts()).toEqual({ created: 1, terminated: 0 });
  });

  it('stops a running job at once and continues with the others', async () => {
    const { queue, started, reply, counts } = setup();
    const slow = queue.restore('a', async () => base(1));
    const other = queue.restore('b', async () => base(2));
    await settled();
    queue.cancel((job) => job.frameId === 'a');
    expect(await slow).toBeNull();
    await settled();
    expect(started).toEqual([1, 2]);
    reply({ image: image(2) });
    expect((await other)?.width).toBe(2);
    expect(counts()).toEqual({ created: 2, terminated: 1 });
  });

  it('reports the progress of the running job only', async () => {
    const { queue, reply } = setup();
    const seen: Array<[string, number]> = [];
    const watch = (id: string) => ({ onProgress: (progress: number) => seen.push([id, progress]) });
    void queue.restore('a', async () => base(1), watch('a'));
    void queue.restore('b', async () => base(2), watch('b'));
    await settled();
    reply({ progress: 0.4 });
    reply({ image: image(1) });
    await settled();
    reply({ progress: 0.7 });
    queue.cancel((job) => job.frameId === 'b');
    reply({ progress: 0.8 }); // was still on its way when the job was cancelled
    expect(seen).toEqual([['a', 0], ['a', 0.4], ['b', 0], ['b', 0.7]]);
  });

  it('never starts a job that was cancelled while its data was loading', async () => {
    const { queue, started } = setup();
    let deliver = (_: BaseLayerState): void => {};
    const job = queue.restore('a', () => new Promise((resolve) => (deliver = resolve)));
    queue.cancel((j) => j.frameId === 'a');
    deliver(base(1));
    expect(await job).toBeNull();
    await settled();
    expect(started).toEqual([]);
  });

  it('reports data that is no longer available', async () => {
    const { queue } = setup();
    await expect(queue.restore('a', () => Promise.reject(new Error('gone')))).rejects.toThrow('gone');
  });
});
