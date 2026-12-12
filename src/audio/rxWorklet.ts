/**
 * AudioWorkletProcessor for low-latency cross-platform SSTV microphone capture.
 * Self-contained with zero runtime imports for seamless Vite production bundling
 * and PWA Service Worker precaching.
 *
 * Replaces deprecated ScriptProcessorNode.
 */

declare abstract class AudioWorkletProcessor {
  readonly port: MessagePort;
  constructor(options?: unknown);
  abstract process(
    inputs: Float32Array[][],
    outputs: Float32Array[][],
    parameters: Record<string, Float32Array>,
  ): boolean;
}

declare function registerProcessor(
  name: string,
  processorCtor: new (options?: unknown) => AudioWorkletProcessor,
): void;

interface WorkletConfigMessage {
  type: 'config';
  gain?: number;
  muted?: boolean;
}

class SstvRxCaptureProcessor extends AudioWorkletProcessor {
  private readonly chunkSize = 2048;
  private buffer = new Float32Array(this.chunkSize);
  private writePos = 0;
  private gain = 1.0;
  private muted = false;
  private sumSq = 0;
  private peak = 0;
  private totalSamples = 0;

  constructor() {
    super();
    this.port.onmessage = (event: MessageEvent<WorkletConfigMessage>) => {
      const msg = event.data;
      if (msg && msg.type === 'config') {
        if (typeof msg.gain === 'number' && Number.isFinite(msg.gain)) {
          this.gain = Math.max(0, Math.min(8, msg.gain));
        }
        if (typeof msg.muted === 'boolean') {
          this.muted = msg.muted;
        }
      }
    };
  }

  override process(inputs: Float32Array[][]): boolean {
    const input = inputs[0];
    if (!input || input.length === 0) {
      return true;
    }

    const ch0 = input[0];
    if (!ch0 || ch0.length === 0) {
      return true;
    }

    const ch1 = input.length > 1 ? input[1] : null;
    const gain = this.muted ? 0 : this.gain;

    for (let i = 0; i < ch0.length; i++) {
      const raw = ch1 ? 0.5 * (ch0[i] + ch1[i]) : ch0[i];
      const scaled = raw * gain;
      const abs = scaled < 0 ? -scaled : scaled;
      if (abs > this.peak) this.peak = abs;
      this.sumSq += scaled * scaled;

      // Soft clamp PCM to [-1, 1] after tracking peak so clipping indicator stays accurate
      this.buffer[this.writePos++] = scaled > 1 ? 1 : scaled < -1 ? -1 : scaled;

      if (this.writePos >= this.chunkSize) {
        const out = this.buffer;
        const rms = Math.sqrt(this.sumSq / this.chunkSize);
        const peak = this.peak;
        const clipping = peak >= 0.985;
        this.totalSamples += this.chunkSize;

        this.port.postMessage(
          {
            type: 'audio',
            samples: out,
            rms,
            peak,
            clipping,
            sampleCount: this.totalSamples,
          },
          [out.buffer],
        );

        this.buffer = new Float32Array(this.chunkSize);
        this.writePos = 0;
        this.sumSq = 0;
        this.peak = 0;
      }
    }

    return true;
  }
}

registerProcessor('sstv-rx-capture', SstvRxCaptureProcessor);
