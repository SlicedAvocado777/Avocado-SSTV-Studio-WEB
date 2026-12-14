import { describe, expect, it } from 'vitest';
import {
  formatSignedDecimal,
  parseClampedDecimal,
  roundToDecimals,
} from '../src/ui/decoder/NumericAdjustInput';

describe('Post-Decode Numeric Adjust Input Helpers', () => {
  it('rounds finite decimals and normalizes -0 to 0', () => {
    expect(roundToDecimals(-0.001, 2)).toBe(0);
    expect(Object.is(roundToDecimals(-0, 2), -0)).toBe(false);
    expect(roundToDecimals(12.346, 2)).toBe(12.35);
    expect(roundToDecimals(-237.64, 1)).toBe(-237.6);
  });

  it('formats signed decimals cleanly without trailing zeros beyond minDecimals', () => {
    expect(formatSignedDecimal(0, 0, 2)).toBe('0');
    expect(formatSignedDecimal(12, 0, 2)).toBe('+12');
    expect(formatSignedDecimal(12.5, 0, 2)).toBe('+12.5');
    expect(formatSignedDecimal(-0.25, 0, 2)).toBe('-0.25');
    expect(formatSignedDecimal(0, 1, 2)).toBe('0.0');
    expect(formatSignedDecimal(2.7, 1, 2)).toBe('+2.7');
    expect(formatSignedDecimal(-2.75, 1, 2)).toBe('-2.75');
  });

  it('parses signed, decimal, and CJK full-width numeric input with range clamping', () => {
    expect(parseClampedDecimal('+12.35', -5000, 5000, 2)).toBe(12.35);
    expect(parseClampedDecimal('-0.15', -5000, 5000, 2)).toBe(-0.15);
    expect(parseClampedDecimal(' .5 ', -5000, 5000, 2)).toBe(0.5);
    // Full-width CJK IME digits, minus sign, and decimal point
    expect(parseClampedDecimal('－１２．３５', -5000, 5000, 2)).toBe(-12.35);
    expect(parseClampedDecimal('＋２，７５', -250, 250, 2)).toBe(2.75);
    // Out-of-bounds clamping
    expect(parseClampedDecimal('9999.99', -5000, 5000, 2)).toBe(5000);
    expect(parseClampedDecimal('-9999', -5000, 5000, 2)).toBe(-5000);
    // Invalid / incomplete typing states return null
    expect(parseClampedDecimal('', -5000, 5000, 2)).toBeNull();
    expect(parseClampedDecimal('-', -5000, 5000, 2)).toBeNull();
    expect(parseClampedDecimal('.', -5000, 5000, 2)).toBeNull();
    expect(parseClampedDecimal('12.3.4', -5000, 5000, 2)).toBeNull();
    expect(parseClampedDecimal('abc', -5000, 5000, 2)).toBeNull();
  });
});
