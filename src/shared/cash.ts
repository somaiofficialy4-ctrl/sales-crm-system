export const paymentMethods = ['cash', 'bank_transfer', 'card', 'mobile_money', 'other'] as const;

export const reportMetrics = {
  sales: 'Finalized sales',
  invoices: 'Issued invoices',
  received: 'Payments received',
  payment_reversals: 'Payment reversals',
  outstanding: 'Outstanding invoices',
  expenses: 'Expenses recorded',
  expense_reversals: 'Expense reversals',
  cash_flow: 'Net recorded cash flow'
} as const;

export type ReportMetric = keyof typeof reportMetrics;
export type ReportTotals = Record<ReportMetric, string>;
export type CashReport = {
  start: string;
  end: string;
  currencies: {
    currency: string;
    totals: ReportTotals;
    trends: ({ date: string } & ReportTotals)[];
    categories: { id: string; category: string; expenses: string; reversals: string; net: string }[];
  }[];
};

export function signedMajor(minor: string, currency: string) {
  const value = BigInt(minor);
  const digits = new Intl.NumberFormat(undefined, { style: 'currency', currency })
    .resolvedOptions().maximumFractionDigits ?? 0;
  const absolute = (value < 0n ? -value : value).toString().padStart(digits + 1, '0');
  return (value < 0n ? '-' : '') + (digits ? `${absolute.slice(0, -digits)}.${absolute.slice(-digits)}` : absolute);
}
