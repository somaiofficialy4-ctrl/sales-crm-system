import type { DatabaseSync } from 'node:sqlite';
import { reportMetrics, signedMajor } from '../shared/cash';
import type { CashReport, ReportMetric, ReportTotals } from '../shared/cash';

type Amounts = Record<ReportMetric, bigint>;
type Category = { id: string; category: string; expenses: bigint; reversals: bigint };
type Group = { totals: Amounts; trends: Map<string, Amounts>; categories: Map<string, Category> };

const metrics = Object.keys(reportMetrics) as ReportMetric[];

function emptyAmounts(): Amounts {
  return { sales: 0n, invoices: 0n, received: 0n, payment_reversals: 0n,
    outstanding: 0n, expenses: 0n, expense_reversals: 0n, cash_flow: 0n };
}

function serialize(amounts: Amounts): ReportTotals {
  amounts.cash_flow = amounts.received - amounts.payment_reversals - amounts.expenses + amounts.expense_reversals;
  return {
    sales: String(amounts.sales), invoices: String(amounts.invoices),
    received: String(amounts.received), payment_reversals: String(amounts.payment_reversals),
    outstanding: String(amounts.outstanding), expenses: String(amounts.expenses),
    expense_reversals: String(amounts.expense_reversals), cash_flow: String(amounts.cash_flow)
  };
}

export function cashReport(db: DatabaseSync, business: string, start: string, end: string): CashReport {
  const monthly = Date.parse(end) - Date.parse(start) > 62 * 86_400_000;
  const groups = new Map<string, Group>();
  function add(metric: ReportMetric, sql: string) {
    for (const row of db.prepare(sql).iterate(business, start, end)) {
      const currency = String(row.currency);
      const amount = BigInt(String(row.amount));
      let group = groups.get(currency);
      if (!group) {
        group = { totals: emptyAmounts(), trends: new Map(), categories: new Map() };
        groups.set(currency, group);
      }
      group.totals[metric] += amount;
      if (metric !== 'outstanding') {
        const period = String(row.day).slice(0, monthly ? 7 : 10);
        const current = group.trends.get(period) ?? emptyAmounts();
        current[metric] += amount;
        group.trends.set(period, current);
      }
      if (metric === 'expenses' || metric === 'expense_reversals') {
        const identity = JSON.stringify([row.category_id, row.category_name]);
        const category = group.categories.get(identity) ?? {
          id: String(row.category_id), category: String(row.category_name), expenses: 0n, reversals: 0n
        };
        if (metric === 'expenses') category.expenses += amount;
        else category.reversals += amount;
        group.categories.set(identity, category);
      }
    }
  }

  add('sales', `SELECT currency, CAST(total_minor AS TEXT) AS amount, substr(activated_at, 1, 10) AS day
    FROM sales WHERE business_id = ? AND status = 'finalized' AND substr(activated_at, 1, 10) BETWEEN ? AND ?`);
  add('invoices', `SELECT currency, CAST(total_minor AS TEXT) AS amount, issue_date AS day
    FROM invoices WHERE business_id = ? AND status = 'issued' AND issue_date BETWEEN ? AND ?`);
  add('outstanding', `SELECT currency, CAST(outstanding_minor AS TEXT) AS amount
    FROM invoice_balances WHERE business_id = ? AND issue_date BETWEEN ? AND ?`);

  for (const table of ['payments', 'expenses'] as const) {
    const expense = table === 'expenses';
    const snapshot = expense ? ', category_id, category_name' : '';
    add(expense ? 'expenses' : 'received', `
      SELECT currency, CAST(amount_minor AS TEXT) AS amount, entry_date AS day ${snapshot}
      FROM ${table} WHERE business_id = ? AND entry_date BETWEEN ? AND ?
    `);
    add(expense ? 'expense_reversals' : 'payment_reversals', `
      SELECT currency, CAST(amount_minor AS TEXT) AS amount, substr(reversed_at, 1, 10) AS day ${snapshot}
      FROM ${table} WHERE business_id = ? AND reversed_at IS NOT NULL AND substr(reversed_at, 1, 10) BETWEEN ? AND ?
    `);
  }

  const periods: string[] = [];
  const cursor = new Date(monthly ? start.slice(0, 7) + '-01' : start);
  const endTime = Date.parse(end);
  while (cursor.getTime() <= endTime) {
    periods.push(cursor.toISOString().slice(0, monthly ? 7 : 10));
    if (monthly) cursor.setUTCMonth(cursor.getUTCMonth() + 1);
    else cursor.setUTCDate(cursor.getUTCDate() + 1);
  }

  return {
    start, end,
    currencies: [...groups].sort(([a], [b]) => a.localeCompare(b)).map(([currency, group]) => ({
      currency,
      totals: serialize(group.totals),
      trends: periods.map(date => ({
        date, ...serialize(group.trends.get(date) ?? emptyAmounts())
      })),
      categories: [...group.categories.values()].sort((a, b) => a.category.localeCompare(b.category)).map(values => ({
        id: values.id, category: values.category, expenses: String(values.expenses), reversals: String(values.reversals),
        net: String(values.expenses - values.reversals)
      }))
    }))
  };
}

export function cashDashboard(db: DatabaseSync, business: string) {
  const totals = new Map<string, { receipts: bigint; expenses: bigint; outstanding: bigint }>();
  for (const [metric, sql] of [
    ['receipts', 'SELECT currency, CAST(amount_minor AS TEXT) AS amount FROM payments WHERE business_id = ? AND reversed_at IS NULL'],
    ['expenses', 'SELECT currency, CAST(amount_minor AS TEXT) AS amount FROM expenses WHERE business_id = ? AND reversed_at IS NULL'],
    ['outstanding', 'SELECT currency, CAST(outstanding_minor AS TEXT) AS amount FROM invoice_balances WHERE business_id = ?']
  ] as const) {
    for (const row of db.prepare(sql).iterate(business)) {
      const currency = String(row.currency);
      const total = totals.get(currency) ?? { receipts: 0n, expenses: 0n, outstanding: 0n };
      total[metric] += BigInt(String(row.amount));
      totals.set(currency, total);
    }
  }
  return [...totals].sort(([a], [b]) => a.localeCompare(b)).map(([currency, total]) => ({
    currency, receipts: signedMajor(String(total.receipts), currency), expenses: signedMajor(String(total.expenses), currency),
    outstanding: signedMajor(String(total.outstanding), currency)
  }));
}

function csvCell(value: string) {
  let index = 0;

  while (index < value.length) {
    const code = value.charCodeAt(index);
    if (code <= 31 || code === 127 || /\s/u.test(value.charAt(index))) {
      index++;
    } else {
      break;
    }
  }

  const first = value.charCodeAt(0);
  const leadingControl = first === 9 || first === 10 || first === 13;
  const formula = /^[=+\-@＝＋－＠]/u.test(value.slice(index));
  const neutral = leadingControl || formula ? "'" + value : value;
  return '"' + neutral.replaceAll('"', '""') + '"';
}

export function reportCsv(report: CashReport) {
  const rows = [['Section', 'Start', 'End', 'Period or category', 'Currency', 'Metric', 'Amount', 'Category ID']];
  for (const group of report.currencies) {
    const add = (section: string, label: string, metric: string, minor: string, id = '') =>
      rows.push([section, report.start, report.end, label, group.currency, metric, signedMajor(minor, group.currency), id]);
    for (const metric of metrics) add('Summary', '', reportMetrics[metric], group.totals[metric]);
    for (const day of group.trends) {
      for (const metric of metrics) {
        if (metric !== 'outstanding') add('Trend', day.date, reportMetrics[metric], day[metric]);
      }
    }
    for (const category of group.categories) {
      add('Category', category.category, 'Expenses recorded', category.expenses, category.id);
      add('Category', category.category, 'Expense reversals', category.reversals, category.id);
      add('Category', category.category, 'Net expenses', category.net, category.id);
    }
  }
  // Amounts are generated exact decimals, so signed amounts remain numeric.
  return rows.map((row, index) => row.map((value, column) =>
    index && column === 6 ? value : csvCell(value)
  ).join(',')).join('\r\n') + '\r\n';
}
