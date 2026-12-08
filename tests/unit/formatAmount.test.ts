import { describe, expect, it } from 'vitest';
import { formatAmount } from '../../src/client/pages/Deals';

describe('formatAmount', () => {
  it.each([
    [12_550, 'USD', '$125.50'],
    [12_550, 'UGX', 'UGX 12,550'],
    [12_550, 'KWD', 'KWD 12.550']
  ])('formats %s minor units as %s', (minor, currency, expected) => {
    expect(formatAmount(minor, currency)).toBe(expected);
  });

  it.each([
    [-1, 'USD'],
    [1.25, 'USD'],
    [Number.MAX_SAFE_INTEGER + 1, 'USD'],
    [100, 'usd']
  ])('returns safe fallback for invalid amount %s / %s', (minor, currency) => {
    expect(formatAmount(minor, currency)).toBe(`${String(minor)} ${currency}`);
  });

  it('preserves MAX_SAFE_INTEGER precisely', () => {
    expect(formatAmount(Number.MAX_SAFE_INTEGER, 'USD')).toBe('$90,071,992,547,409.91');
  });
});
