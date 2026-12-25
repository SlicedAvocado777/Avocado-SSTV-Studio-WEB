import type { AvoxaWaveletRetainedState } from '../dsp';

function byteSize(state: AvoxaWaveletRetainedState): number {
  let bytes = 0;
  for (const value of [...Object.values(state), ...Object.values(state.base)]) {
    if (ArrayBuffer.isView(value)) bytes += value.byteLength;
  }
  return bytes;
}

/** Received data kept for lossless redraws. The oldest pictures go first; the newest one always stays. */
export class AvoxaFrameCache {
  private readonly frames = new Map<string, { readonly state: AvoxaWaveletRetainedState; readonly bytes: number }>();
  private bytes = 0;

  constructor(
    private readonly maxFrames: number,
    private readonly maxBytes: number,
  ) {}

  get(frameId: string): AvoxaWaveletRetainedState | undefined {
    return this.frames.get(frameId)?.state;
  }

  add(frameId: string, state: AvoxaWaveletRetainedState): void {
    const bytes = byteSize(state);
    this.frames.set(frameId, { state, bytes });
    this.bytes += bytes;
    for (const oldest of this.frames.keys()) {
      if (oldest === frameId || (this.frames.size <= this.maxFrames && this.bytes <= this.maxBytes)) break;
      this.delete(oldest);
    }
  }

  delete(frameId: string): void {
    this.bytes -= this.frames.get(frameId)?.bytes ?? 0;
    this.frames.delete(frameId);
  }
}
