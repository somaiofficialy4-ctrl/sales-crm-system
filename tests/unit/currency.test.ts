import { describe, expect, it } from 'vitest';
import { currencyCodes, currencyCodeSet } from '../../src/shared/currency';
import { amountMinorToMajorInput, parseAmountMajor } from '../../src/shared/money';

describe('shared currency utilities', () => {
  it('keeps unique uppercase currency codes', () => {
    expect(currencyCodeSet.size).toBe(currencyCodes.length);
    expect(currencyCodes.every(code => /^[A-Z]{3}$/.test(code))).toBe(true);
    expect(currencyCodeSet.has('ZZZ')).toBe(false);
  });
  it.each(['USD', 'UGX', 'KWD', 'CLF'])('round trips the safe integer boundary in %s', currency => {
    expect(parseAmountMajor(amountMinorToMajorInput(Number.MAX_SAFE_INTEGER, currency), currency)).toBe(Number.MAX_SAFE_INTEGER);
  });
});
