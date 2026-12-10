import { Suspense, lazy, useEffect, useRef, useState } from 'react';

import { Link } from 'react-router-dom';

const DashboardCharts = lazy(() => import('./DashboardCharts'));

type NamedCount = Record<string, number>;
type MoneyBucket = {
  currency: string;
  count: number;
  total_minor: number | null;
  total_major: string;
  overflow: boolean;
};
type ActivityRow = {
  id: string;
  type: string;
  status: string;
  title: string;
  due_at: string | null;
  completed_at?: string | null;
  created_at?: string;
  customer_id: string | null;
  lead_id: string | null;
  deal_id: string | null;
  assigned_user_id: string | null;
};
type InventoryAlert = {
  id: string;
  name: string;
  sku: string;
  unit: string;
  stock_quantity: number;
  low_stock_threshold: number;
};

type DashboardData = {
  inventory: {
    activeProducts: number;
    lowStock: number;
    outOfStock: number;
    lowStockProducts: InventoryAlert[];
  };
  customers: { active: number; activeContacts: number };
  leads: { total: number; byStatus: NamedCount };
  deals: { total: number; byStatus: NamedCount };
  financial: { sales: MoneyBucket[]; invoices: MoneyBucket[];
    cash: { currency: string; receipts: string; expenses: string; outstanding: string }[] | null
  };
  pipeline: { byCurrency: MoneyBucket[]; wonByCurrency: MoneyBucket[] };
  activities: { total: number; byStatus: NamedCount; overdue: number };
  upcomingFollowUps: ActivityRow[];
  recentActivities: ActivityRow[];
  generatedAt: string;
};

const cardClass = 'rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900';

function formatTimestamp(value: string | null | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(date);
}

function MoneyBucketView({ label, bucket }: { label: string; bucket: MoneyBucket }) {
  return (
    <li className="rounded-lg border border-slate-200 p-3 dark:border-slate-800" data-currency={bucket.currency}>
      <p className="text-xs uppercase tracking-wide text-slate-500">{bucket.currency}</p>
      {bucket.overflow ? (
        <>
          <p className="mt-1 text-xl font-semibold tabular-nums break-all">{bucket.total_major} {bucket.currency}</p>
          <p className="text-xs text-amber-700 dark:text-amber-300">Aggregate exceeds safe-integer range; shown as exact major-unit decimal.</p>
        </>
      ) : (
        <p className="mt-1 text-xl font-semibold tabular-nums">{bucket.total_major} {bucket.currency}</p>
      )}
      <p className="text-xs text-slate-500">{bucket.count} {label}{bucket.count === 1 ? '' : 's'}</p>
    </li>
  );
}

export default function Dashboard() {
  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [refreshVersion, setRefreshVersion] = useState(0);
  const requestGate = useRef(0);

  useEffect(() => {
    const controller = new AbortController();
    const id = ++requestGate.current;
    const isCurrent = () => !controller.signal.aborted && id === requestGate.current;
    setLoading(true);
    setError('');
    async function load() {
      try {
        const response = await fetch('/api/dashboard', { credentials: 'same-origin', cache: 'no-store', signal: controller.signal });
        if (!isCurrent()) return;
        if (!response.ok) {
          if (response.status === 401) throw new Error('Your session has expired. Sign in again.');
          if (response.status === 400) {
            const body = await response.json() as { error?: string };
            if (!isCurrent()) return;
            if (body.error === 'Business not configured') throw new Error('Set up your business profile to see dashboard data.');
          }
          throw new Error('Unable to load dashboard data.');
        }
        const json = await response.json() as DashboardData;
        if (!isCurrent()) return;
        setData(json);
      } catch (e) {
        if (e instanceof DOMException && e.name === 'AbortError') return;
        if (!isCurrent()) return;
        setError(e instanceof Error ? e.message : 'Unable to load dashboard data.');
        setData(null);
      } finally {
        if (isCurrent()) setLoading(false);
      }
    }
    void load();
    return () => controller.abort();
  }, [refreshVersion]);

  const header = (
    <header>
      <h2 className="text-3xl font-bold">Dashboard</h2>
      <p className="mt-2 text-slate-500">Live CRM metrics. All numbers come directly from your data.</p>
    </header>
  );

  if (loading) {
    return (
      <div className="space-y-6">
        {header}
        <p role="status" className={`${cardClass} text-slate-500`}>Loading dashboard…</p>
      </div>
    );
  }

  if (error) {
    return (
      <div className="space-y-6">
        {header}
        <div className={`${cardClass} space-y-3`}>
          <p role="alert" className="text-red-700 dark:text-red-300">{error}</p>
          <button type="button" onClick={() => setRefreshVersion(v => v + 1)} className="rounded-lg bg-blue-600 px-4 py-2 text-white">Retry</button>
        </div>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="space-y-6">
        {header}
        <p className={cardClass}>No dashboard data available.</p>
      </div>
    );
  }

  const hasLeads = data.leads.total > 0;
  const hasDeals = data.deals.total > 0;
  const hasActivities = data.activities.total > 0;

  return (
    <div className="space-y-6">
      {header}

      <section aria-label="Sales and invoices overview" className={`${cardClass} space-y-3`}>
        <h3 className="text-lg font-semibold">Sales and invoices</h3>
        <div className="grid gap-4 sm:grid-cols-2">
          {([
            { name: 'Finalized sales', link: '/sales', buckets: data.financial.sales, label: 'sale' },
            { name: 'Issued invoices', link: '/invoices', buckets: data.financial.invoices, label: 'invoice' }
          ] as const).map(section => <div key={section.link} className="min-w-0 space-y-2">
            <Link to={section.link} className="font-medium text-blue-700 dark:text-blue-300">{section.name}</Link>
            {section.buckets.length
              ? <ul className="space-y-2">{section.buckets.map(bucket =>
                <MoneyBucketView key={bucket.currency} label={section.label} bucket={bucket} />
              )}</ul>
              : <p className="text-sm text-slate-500">No {section.name.toLowerCase()}.</p>}
          </div>)}
        </div>
        {data.financial.cash && <section aria-label="Payments and expenses overview" className="space-y-2">
          <h4 className="font-semibold">Payments and expenses</h4>
          {data.financial.cash.length === 0 && <p className="text-sm text-slate-500">No payments, expenses or issued invoice balances.</p>}
          <div className="grid gap-2 sm:grid-cols-2">
            {data.financial.cash.map(row => <dl className={cardClass + ' space-y-1 break-all'} key={row.currency}>
              <div><dt>Recorded payments after reversals</dt><dd className="font-semibold">{row.receipts} {row.currency}</dd></div>
              <div><dt>Recorded expenses after reversals</dt><dd className="font-semibold">{row.expenses} {row.currency}</dd></div>
              <div><dt>Outstanding invoice balances</dt><dd className="font-semibold">{row.outstanding} {row.currency}</dd></div>
            </dl>)}
          </div>
        </section>}
      </section>

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4" aria-label="Key indicators">
        <article className={cardClass} data-kpi="active-customers">
          <h3 className="text-sm font-medium text-slate-500">Active customers</h3>
          <p className="mt-2 text-3xl font-bold tabular-nums" data-value={data.customers.active}>{data.customers.active}</p>
          <p className="mt-1 text-xs text-slate-500" data-value={data.customers.activeContacts}>{data.customers.activeContacts} active contact{data.customers.activeContacts === 1 ? '' : 's'}</p>
        </article>
        <article className={cardClass} data-kpi="total-leads">
          <h3 className="text-sm font-medium text-slate-500">Total leads</h3>
          <p className="mt-2 text-3xl font-bold tabular-nums" data-value={data.leads.total}>{data.leads.total}</p>
          <p className="mt-1 text-xs text-slate-500">
            {Object.entries(data.leads.byStatus).filter(([, n]) => n > 0).map(([s, n]) => `${n} ${s}`).join(' · ') || 'No leads yet'}
          </p>
        </article>
        <article className={cardClass} data-kpi="total-deals">
          <h3 className="text-sm font-medium text-slate-500">Total deals</h3>
          <p className="mt-2 text-3xl font-bold tabular-nums" data-value={data.deals.total}>{data.deals.total}</p>
          <p className="mt-1 text-xs text-slate-500">
            {Object.entries(data.deals.byStatus).map(([s, n]) => `${n} ${s}`).join(' · ')}
          </p>
        </article>
        <article className={cardClass} data-kpi="overdue-activities">
          <h3 className="text-sm font-medium text-slate-500">Overdue activities</h3>
          <p className={`mt-2 text-3xl font-bold tabular-nums ${data.activities.overdue > 0 ? 'text-amber-700 dark:text-amber-300' : ''}`} data-value={data.activities.overdue}>{data.activities.overdue}</p>
          <p className="mt-1 text-xs text-slate-500" data-total-activities={data.activities.total}>{data.activities.total} total activities</p>
        </article>
      </div>

      <section className={cardClass} aria-label="Inventory alerts">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-lg font-semibold">Inventory Overview</h3>
          <Link
            to="/inventory"
            className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white"
          >
            View Inventory
          </Link>
        </div>

        <div className="mt-4 grid gap-3 sm:grid-cols-3">
          <article
            data-kpi="active-products"
            className="rounded-lg border border-slate-200 p-4 dark:border-slate-700"
          >
            <h4 className="text-sm text-slate-500">Active products</h4>
            <p className="mt-2 text-2xl font-bold tabular-nums break-all"
              data-value={data.inventory.activeProducts}>
              {data.inventory.activeProducts.toLocaleString()}
            </p>
          </article>

          <article
            data-kpi="low-stock-products"
            className="rounded-lg border border-slate-200 p-4 dark:border-slate-700"
          >
            <h4 className="text-sm text-slate-500">Low stock</h4>
            <p className="mt-2 text-2xl font-bold tabular-nums break-all text-amber-700 dark:text-amber-300"
              data-value={data.inventory.lowStock}>
              {data.inventory.lowStock.toLocaleString()}
            </p>
            <p className="mt-1 text-xs text-slate-500">Includes out-of-stock products</p>
          </article>

          <article
            data-kpi="out-of-stock-products"
            className="rounded-lg border border-slate-200 p-4 dark:border-slate-700"
          >
            <h4 className="text-sm text-slate-500">Out of stock</h4>
            <p className="mt-2 text-2xl font-bold tabular-nums break-all text-red-700 dark:text-red-300"
              data-value={data.inventory.outOfStock}>
              {data.inventory.outOfStock.toLocaleString()}
            </p>
          </article>
        </div>

        <h4 className="mt-6 font-semibold">Low-stock alerts</h4>

        {data.inventory.lowStockProducts.length === 0 ? (
          <p className="mt-2 text-sm text-slate-500">
            No low-stock alerts.
          </p>
        ) : (
          <>
            <ul className="mt-3 divide-y divide-slate-200 dark:divide-slate-800">
              {data.inventory.lowStockProducts.map(product => (
                <li
                  key={product.id}
                  className="flex flex-wrap items-center justify-between gap-3 py-3"
                >
                  <div className="min-w-0">
                    <p className="font-medium break-words">{product.name}</p>
                    <p className="text-xs text-slate-500 break-all">{product.sku}</p>
                  </div>

                  <div className="min-w-0 text-sm">
                    <p className={`font-semibold break-all ${product.stock_quantity === 0
                      ? 'text-red-700 dark:text-red-300'
                      : 'text-amber-700 dark:text-amber-300'}`}>
                      {product.stock_quantity === 0 ? 'Out of stock' : 'Low stock'}
                    </p>
                    <p className="break-all">
                      Stock: {product.stock_quantity.toLocaleString()} {product.unit}
                    </p>
                    <p className="text-xs text-slate-500 break-all">
                      Threshold: {product.low_stock_threshold.toLocaleString()}
                    </p>
                  </div>
                </li>
              ))}
            </ul>

            <p className="mt-3 text-xs text-slate-500">
              Showing {data.inventory.lowStockProducts.length} of {data.inventory.lowStock} alerts.
            </p>
          </>
        )}
      </section>

      <section className={cardClass} aria-label="Pipeline totals by currency">
        <h3 className="text-lg font-semibold">Open pipeline by currency</h3>
        {data.pipeline.byCurrency.length === 0 ? (
          <p className="mt-2 text-sm text-slate-500">No open deals yet.</p>
        ) : (
          <ul className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {data.pipeline.byCurrency.map(bucket => <MoneyBucketView key={bucket.currency} label="open deal" bucket={bucket} />)}
          </ul>
        )}
        {data.pipeline.wonByCurrency.length > 0 && (
          <>
            <h4 className="mt-5 text-sm font-semibold">Won deals by currency</h4>
            <ul className="mt-2 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {data.pipeline.wonByCurrency.map(bucket => <MoneyBucketView key={bucket.currency} label="won deal" bucket={bucket} />)}
            </ul>
          </>
        )}
      </section>

      <Suspense fallback={<p role="status" className={`${cardClass} text-slate-500`}>Loading charts…</p>}>
        <DashboardCharts
          leads={hasLeads ? data.leads.byStatus : null}
          deals={hasDeals ? data.deals.byStatus : null}
          activities={hasActivities ? data.activities.byStatus : null}
        />
      </Suspense>

      <div className="grid gap-4 lg:grid-cols-2">
        <section className={cardClass} aria-label="Upcoming follow-ups">
          <h3 className="text-lg font-semibold">Upcoming follow-ups</h3>
          {data.upcomingFollowUps.length === 0 ? <p className="mt-2 text-sm text-slate-500">No upcoming follow-ups.</p> : (
            <ul className="mt-3 divide-y divide-slate-100 dark:divide-slate-800">
              {data.upcomingFollowUps.map(a => (
                <li key={a.id} className="flex flex-wrap items-baseline justify-between gap-2 py-2">
                  <div className="min-w-0">
                    <p className="font-medium break-words">{a.title}</p>
                    <p className="text-xs text-slate-500 capitalize">{a.type}</p>
                  </div>
                  <p className="text-xs text-slate-500 whitespace-nowrap">{formatTimestamp(a.due_at)}</p>
                </li>
              ))}
            </ul>
          )}
        </section>
        <section className={cardClass} aria-label="Recent activity">
          <h3 className="text-lg font-semibold">Recent activity</h3>
          {data.recentActivities.length === 0 ? <p className="mt-2 text-sm text-slate-500">No recent activity.</p> : (
            <ul className="mt-3 divide-y divide-slate-100 dark:divide-slate-800">
              {data.recentActivities.map(a => (
                <li key={a.id} className="flex flex-wrap items-baseline justify-between gap-2 py-2">
                  <div className="min-w-0">
                    <p className="font-medium break-words">{a.title}</p>
                    <p className="text-xs text-slate-500 capitalize">{a.type} · {a.status}</p>
                  </div>
                  <p className="text-xs text-slate-500 whitespace-nowrap">{formatTimestamp(a.created_at)}</p>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <p className="text-xs text-slate-500">Generated at {formatTimestamp(data.generatedAt)}</p>
    </div>
  );
}
