import { signedMajor } from '../../shared/cash';

/** Display exact ledger values with an explicit ISO code for multi-currency views. */
export function formatLedgerAmount(minor: number | string, currency: string) {
  return formatMajorAmount(signedMajor(String(minor), currency), currency);
}

/** The API already provides an exact decimal string for aggregate values. */
export function formatMajorAmount(major: string, currency: string) {
  return `${major} ${currency}`;
}
