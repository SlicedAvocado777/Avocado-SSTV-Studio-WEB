/**
 * Dedicated worker for the final restoration of all-analog AVOXA pictures. It computes for seconds, so it
 * neither blocks the receiver nor the interface; a restoration is cancelled by terminating the worker.
 */

import { restoreAvoxaImage } from '../dsp';
import type { AvoxaRedrawAdjustments, BaseLayerState, ImageBuffer } from '../dsp';

export interface AvoxaRestoreRequest {
  readonly base: BaseLayerState;
  readonly adjustments?: AvoxaRedrawAdjustments;
}

export type AvoxaRestoreResponse = { readonly image: ImageBuffer } | { readonly error: string };

const workerScope = self as unknown as DedicatedWorkerGlobalScope;

workerScope.onmessage = ({ data }: MessageEvent<AvoxaRestoreRequest>) => {
  try {
    const image = restoreAvoxaImage(data.base, data.adjustments);
    workerScope.postMessage({ image } satisfies AvoxaRestoreResponse, [image.data.buffer]);
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    workerScope.postMessage({ error } satisfies AvoxaRestoreResponse);
  }
};
