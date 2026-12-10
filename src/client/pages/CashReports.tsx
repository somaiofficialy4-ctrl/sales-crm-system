import { useState } from 'react';
import { CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import type { AuthUser } from '../lib/auth';
import { cashBox, cashButton, cashInput, cashPrimary, cashToday, useCashRead } from '../lib/cash';
import { reportMetrics, signedMajor } from '../../shared/cash';
import type { CashReport, ReportMetric } from '../../shared/cash';
import { formatLedgerAmount } from '../lib/displayMoney';

const metrics = Object.keys(reportMetrics) as ReportMetric[];
const series = [
  { key: 'sales', color: 'var(--chart-blue)', dash: undefined },
  { key: 'received', color: 'var(--chart-green)', dash: '5 3' },
  { key: 'expenses', color: 'var(--chart-amber)', dash: '2 3' }
] as const;

export default function CashReports({ user }: { user: AuthUser }) {
  const allowed = user.role === 'admin' || user.role === 'manager';
  const [start, setStart] = useState(() => cashToday().slice(0, 8) + '01');
  const [end, setEnd] = useState(cashToday);
  const [query, setQuery] = useState(() => new URLSearchParams({ start, end }).toString());
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState('');
  const result = useCashRead<CashReport>(allowed ? `/api/reports?${query}` : '', revision);

  return <div className="min-w-0 space-y-4">
    <h2 className="text-3xl font-bold">Reports</h2>
    {!allowed && <p role="alert">Only administrators and managers can access financial reports.</p>}
    {allowed && <>
      <form className={`${cashBox} flex flex-wrap items-end gap-3`} onSubmit={event => {
        event.preventDefault();
        if (Date.parse(end) - Date.parse(start) >= 366 * 86_400_000) {
          setError('Choose a date range of at most 366 days.');
          return;
        }
        setError('');
        setQuery(new URLSearchParams({ start, end }).toString());
        setRevision(value => value + 1);
      }}>
        <label className="min-w-0">Report start <input required className={cashInput} type="date" value={start} max={end} onChange={event => setStart(event.target.value)} /></label>
        <label className="min-w-0">Report end <input required className={cashInput} type="date" value={end} min={start} onChange={event => setEnd(event.target.value)} /></label>
        <button className={cashPrimary} type="submit">Apply date range</button>
        {result?.data && <a className={cashButton} href={`/api/reports/export?${query}`}>Export CSV</a>}
      </form>
      {error && <p role="alert">{error}</p>}
      {!result && <p role="status">Loading financial report…</p>}
      {result?.error && <p role="alert">{result.error} <button className={cashButton} onClick={() => setRevision(value => value + 1)}>Retry report</button></p>}
      {result?.data && <>
        <p className="text-sm">UTC dates {result.data.start} through {result.data.end}. Outstanding shows current balances for invoices issued in the range. Net recorded cash flow uses payments, expenses and their reversals. Accounting profit is outside this report.</p>
        {result.data.currencies.length === 0 && <p className={cashBox}>No financial activity in this range.</p>}
        {result.data.currencies.map(group => <section key={group.currency} aria-label={`${group.currency} report`} className={`${cashBox} space-y-4`}>
          <h3 className="text-xl font-semibold">{group.currency}</h3>
          <dl className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
            {metrics.map(metric => <div className="metric-card" key={metric}>
              <dt className="metric-label">{reportMetrics[metric]}</dt>
              <dd className="metric-value">{formatLedgerAmount(group.totals[metric], group.currency)}</dd>
            </div>)}
          </dl>
          <TrendChart group={group} />
          {group.categories.length > 0 && <div className="space-y-2">
            <h4 className="font-semibold">Expenses by category at recording</h4>
            <ul className="divide-y divide-slate-200 dark:divide-slate-700">
              {group.categories.map(category => <li key={JSON.stringify([category.id, category.category])} className="flex flex-wrap justify-between gap-2 py-2">
                <span className="min-w-0 break-words">{category.category}</span>
                <span className="min-w-0 break-words">{formatLedgerAmount(category.net, group.currency)} net</span>
              </li>)}
            </ul>
          </div>}
        </section>)}
      </>}
    </>}
  </div>;
}

function TrendChart({ group }: { group: CashReport['currencies'][number] }) {
  if (!group.trends.length) return null;
  const maximum = BigInt(Number.MAX_SAFE_INTEGER);
  const overflow = group.trends.some(point => series.some(({ key }) => BigInt(point[key]) > maximum));
  if (overflow) return <p>Trend values exceed the chart’s exact integer limit. Exact values are available in the CSV.</p>;
  const data = group.trends.map(point => ({
    date: point.date,
    sales: Number(point.sales),
    received: Number(point.received),
    expenses: Number(point.expenses)
  }));
  const majorPerMinor = Number(signedMajor('1', group.currency));
  const axisFormat = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 });
  const tick = { fill: 'var(--chart-text)', fontSize: 11 };
  return <div className="min-w-0">
    <h4 className="font-semibold">Sales, payment and expense trends</h4>
    <div className="workspace-chart mt-2 h-64 min-w-0 sm:h-72" aria-label={`Financial trends in ${group.currency}`}>
      <ResponsiveContainer width="100%" height="100%" minWidth={0}>
        <LineChart data={data} margin={{ top: 12, right: 14, bottom: 4, left: 8 }}>
          <CartesianGrid stroke="var(--chart-grid)" vertical={false} />
          <XAxis dataKey="date" tick={tick} tickMargin={7} minTickGap={24} axisLine={{ stroke: 'var(--chart-grid)' }} tickLine={false} />
          <YAxis width="auto" tick={tick} tickMargin={8} tickLine={false} axisLine={false}
            tickFormatter={value => axisFormat.format(Number(value) * majorPerMinor)} />
          <Tooltip contentStyle={{ color: 'var(--chart-text)', backgroundColor: 'var(--chart-surface)', borderColor: 'var(--chart-grid)' }}
            formatter={value => typeof value === 'number' ? formatLedgerAmount(value, group.currency) : String(value)} />
          <Legend wrapperStyle={{ fontSize: 12, paddingTop: 8 }} />
          {series.map(({ key, color, dash }) =>
            <Line key={key} type="linear" dataKey={key} name={reportMetrics[key]} stroke={color} strokeWidth={2.5} strokeDasharray={dash} dot={data.length === 1} isAnimationActive={false} />
          )}
        </LineChart>
      </ResponsiveContainer>
    </div>
  </div>;
}
