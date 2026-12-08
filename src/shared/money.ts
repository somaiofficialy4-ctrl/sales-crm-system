export function parseAmountMajor(value: string, currency: string): number | null {
  const trimmed = value.trim();
  if (!trimmed || !/^[0-9]+(?:\.[0-9]+)?$/.test(trimmed)) return null;
  const [wholeText, fractionText = ''] = trimmed.split('.');
  const digits = new Intl.NumberFormat(undefined, { style: 'currency', currency }).resolvedOptions().maximumFractionDigits;
  if (digits === undefined || fractionText.length > digits) return null;
  try {
    const factor = 10n ** BigInt(digits);
    const whole = BigInt(wholeText);
    const fraction = BigInt((fractionText + '0'.repeat(digits)).slice(0, digits) || '0');
    const minor = whole * factor + fraction;
    if (minor < 0n || minor > BigInt(Number.MAX_SAFE_INTEGER)) return null;
    return Number(minor);
  } catch {
    return null;
  }
}

export function amountMinorToMajorInput(amountMinor: number, currency: string): string {
  const digits = new Intl.NumberFormat(undefined, { style: 'currency', currency }).resolvedOptions().maximumFractionDigits;
  if (digits === undefined) return '';
  const factor = 10n ** BigInt(digits);
  const amount = BigInt(amountMinor);
  const whole = amount / factor;
  if (digits === 0) return whole.toString();
  return `${whole}.${(amount % factor).toString().padStart(digits, '0')}`;
}

export function formatAmount(amountMinor: number, currency: string): string {
  if (!Number.isSafeInteger(amountMinor) || amountMinor < 0 || !/^[A-Z]{3}$/.test(currency)) return `${String(amountMinor)} ${currency}`;
  try {
    const currencyFormat = new Intl.NumberFormat(undefined, { style: 'currency', currency, currencyDisplay: 'symbol' });
    const digits = currencyFormat.resolvedOptions().maximumFractionDigits;
    if (digits === undefined) return `${amountMinor} ${currency}`;
    const divisor = 10n ** BigInt(digits);
    const amount = BigInt(amountMinor);
    const whole = amount / divisor;
    const fractional = amount % divisor;
    const wholeParts = new Intl.NumberFormat(undefined, {
      style: 'currency', currency, minimumFractionDigits: 0, maximumFractionDigits: 0
    }).formatToParts(whole);
    if (digits === 0) return wholeParts.map(part => part.value).join('').replace(/[\u00a0\u202f]/g, ' ');

    const fractionalParts = new Intl.NumberFormat(undefined, {
      useGrouping: false, minimumFractionDigits: digits, maximumFractionDigits: digits
    }).formatToParts(Number(fractional) / Number(divisor));
    const decimal = fractionalParts.find(part => part.type === 'decimal')?.value;
    const fraction = fractionalParts.find(part => part.type === 'fraction')?.value;
    if (decimal === undefined || fraction === undefined) return `${amountMinor} ${currency}`;
    const lastWholeDigit = wholeParts.reduce((lastIndex, part, index) =>
      part.type === 'integer' || part.type === 'group' ? index : lastIndex, -1);
    return wholeParts.map((part, index) => `${part.value}${index === lastWholeDigit ? decimal + fraction : ''}`).join('').replace(/[\u00a0\u202f]/g, ' ');
  } catch {
    return `${amountMinor} ${currency}`;
  }
}

