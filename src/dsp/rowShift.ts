import type { SstvModeSpec } from './types';

/** Rows drawn from a later (positive) or earlier (negative) point of the received signal. */
export interface RowShift {
  /** First shifted row (0-based). */
  readonly startRow: number;
  /** Last shifted row, included. Lower than `startRow`: the range runs over the bottom edge to the top. */
  readonly endRow: number;
  readonly offsetMs: number;
}

export function isRowInShift(shift: RowShift, row: number): boolean {
  return shift.startRow <= shift.endRow
    ? row >= shift.startRow && row <= shift.endRow
    : row >= shift.startRow || row <= shift.endRow;
}

/** Overlapping ranges add up. */
export function getRowShiftMs(shifts: readonly RowShift[] | undefined, row: number): number {
  let ms = 0;
  for (const shift of shifts ?? []) {
    if (isRowInShift(shift, row)) ms += shift.offsetMs;
  }
  return ms;
}

/** Number of neighbouring rows that are sent together and cannot be shifted on their own. */
export function getRowShiftStep(mode: SstvModeSpec): number {
  return mode.colorEncoding === 'yuv-420' ? 2 : Math.max(1, mode.linesPerFrame);
}
