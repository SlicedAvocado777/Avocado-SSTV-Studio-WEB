import { describe, expect, it } from 'vitest';
import { AVOXA_MODES, getAvoxaDimensions } from '../src/dsp';
import type { AvoxaAspectCode, SstvModeSpec } from '../src/dsp';
import { getExportPixelRatio, getLogicalArtboardSize } from '../src/ui/composer/types';

describe('Composer export', () => {
  it('renders every AVOXA picture with at least its own pixels, and larger ones exactly', () => {
    for (const mode of AVOXA_MODES) {
      for (const aspect of [0, 1, 2, 3] as AvoxaAspectCode[]) {
        const { width, height } = getAvoxaDimensions(mode.tier, aspect);
        const logical = getLogicalArtboardSize({ width, height, aspectRatio: width / height } as SstvModeSpec);
        const ratio = getExportPixelRatio(logical.height, height);
        // A canvas drops fractions of its size
        const exported = [Math.floor(logical.width * ratio), Math.floor(logical.height * ratio)];
        expect(exported).toEqual(height > logical.height ? [width, height] : [logical.width, logical.height]);
      }
    }
  });
});
