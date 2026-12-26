import { describe, expect, it } from 'vitest';
import { AvoxaFrameCache } from '../src/audio/avoxaFrameCache';
import type { BaseLayerState } from '../src/dsp';

const state = (bytes: number): BaseLayerState =>
  ({ means: [0], observed: new Uint8Array(bytes / 2), precision: new Uint8Array(bytes / 2) }) as unknown as BaseLayerState;
const kept = (cache: AvoxaFrameCache): string => ['a', 'b', 'c', 'd'].filter((id) => cache.get(id)).join('');

describe('Avoxa frame cache', () => {
  it('drops the oldest pictures beyond the count or memory limit', () => {
    const cache = new AvoxaFrameCache(3, 100);
    for (const id of ['a', 'b', 'c', 'd']) cache.add(id, state(10));
    expect(kept(cache)).toBe('bcd');
    cache.add('a', state(80));
    expect(kept(cache)).toBe('acd');
    cache.delete('a');
    cache.add('b', state(60));
    expect(kept(cache)).toBe('bcd');
  });

  it('always keeps the newest picture', () => {
    const cache = new AvoxaFrameCache(3, 100);
    cache.add('a', state(10));
    cache.add('b', state(500));
    expect(kept(cache)).toBe('b');
  });
});
