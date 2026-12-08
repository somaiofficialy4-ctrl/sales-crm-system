import { describe, expect, it } from 'vitest';
import { parseAmountMajor } from '../../src/client/pages/Deals';

describe('parseAmountMajor', () => {
  it.each([
    ['125.50', 'USD', 12_550],
    ['125', 'USD', 12_500],
    ['125.5', 'USD', 12_550],
    ['125', 'UGX', 125],
    ['125.500', 'KWD', 125_500]
  ])('parses %s %s as %s minor units', (input, currency, expected) => {
    expect(parseAmountMajor(input, currency)).toBe(expected);
  });

  it.each([
    ['125.505', 'USD'],
    ['125.5', 'UGX'],
    ['-1', 'USD'],
    ['1e3', 'USD'],
    ['', 'USD']
  ])('rejects invalid amount %s %s', (input, currency) => {
    expect(parseAmountMajor(input, currency)).toBeNull();
  });

  it('accepts the exact MAX_SAFE_INTEGER boundary and rejects the next minor unit', () => {
    expect(parseAmountMajor('90071992547409.91', 'USD')).toBe(Number.MAX_SAFE_INTEGER);
    expect(parseAmountMajor('90071992547409.92', 'USD')).toBeNull();
  });
});
