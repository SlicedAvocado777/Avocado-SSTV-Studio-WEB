import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CoalescedRedrawScheduler } from '../src/ui/decoder/redrawScheduler';

describe('Redraw scheduler', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('previews every pause of a slider even when a preview takes longer than the settle delay', async () => {
    const shown: string[] = [];
    const show = (result: string): void => void shown.push(result);
    const scheduler = new CoalescedRedrawScheduler<number, string>({
      settleDelayMs: 80,
      runJob: (value, isPreview) =>
        new Promise((resolve) => setTimeout(() => resolve(`${isPreview ? 'preview' : 'full'} ${value}`), isPreview ? 100 : 1000)),
      onPreviewResult: show,
      onFullResult: show,
    });
    scheduler.schedule(1, { interactivePreview: true });
    await vi.advanceTimersByTimeAsync(10);
    // Waits for the first preview, longer than the settle delay
    scheduler.schedule(2, { interactivePreview: true });
    await vi.advanceTimersByTimeAsync(200);
    expect(shown).toEqual(['preview 1', 'preview 2']);
    await vi.advanceTimersByTimeAsync(1100);
    expect(shown).toEqual(['preview 1', 'preview 2', 'full 2']);
    expect(scheduler.isIdle()).toBe(true);
  });
});
