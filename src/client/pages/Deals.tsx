import { useEffect, useRef, useState } from 'react';
import { createLatestRequestGate } from '../lib/latestRequest';
import type { AuthUser } from '../lib/auth';

const pageSize = 20;
const inputClass = 'w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100';
const cardClass = 'rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900';
type DealStatus = 'open' | 'won' | 'lost';
type Deal = { id: string; title: string; amount_minor: number; currency: string; status: DealStatus; customer_id: string | null; lead_id: string | null; assigned_user_id: string | null; archived: number; created_at: string; updated_at: string };
type Customer = { id: string; name: string; archived: number };
type Lead = { id: string; title: string; archived: number };
type AssignableUser = { id: string; email: string; role: string };
type DealListResponse = { deals: Deal[]; page: number; pageCount: number; total: number };
type ArchiveView = 'active' | 'archived';

function formatTimestamp(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(date);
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

// eslint-disable-next-line @typescript-eslint/no-unused-vars
export default function Deals({ user }: { user: AuthUser }) {
  const [deals, setDeals] = useState<Deal[]>([]);
  const [customers, setCustomers] = useState<Map<string, Customer>>(new Map());
  const [leads, setLeads] = useState<Map<string, Lead>>(new Map());
  const [users, setUsers] = useState<Map<string, AssignableUser>>(new Map());
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<'all' | DealStatus>('all');
  const [view, setView] = useState<ArchiveView>('active');
  const [page, setPage] = useState(1);
  const [pageCount, setPageCount] = useState(1);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [refreshVersion, setRefreshVersion] = useState(0);
  const requestGate = useRef(createLatestRequestGate());
  // TODO(03C.3B): use user.csrfToken and user.role

  useEffect(() => {
    const controller = new AbortController();
    const requestId = requestGate.current.begin();
    const isCurrent = () => !controller.signal.aborted && requestGate.current.isCurrent(requestId);
    setLoading(true);
    setError('');
    async function load() {
      try {
        const params = new URLSearchParams({ archived: view === 'archived' ? '1' : '0', page: String(page), limit: String(pageSize) });
        if (search.trim()) params.set('search', search.trim());
        if (status !== 'all') params.set('status', status);
        const response = await fetch(`/api/deals?${params}`, { credentials: 'same-origin', cache: 'no-store', signal: controller.signal });
        if (!isCurrent()) return;
        if (!response.ok) {
          if (response.status === 401) throw new Error('Your session has expired. Sign in again.');
          if (response.status === 400) {
            const body = await response.json() as { error?: string };
            if (!isCurrent()) return;
            if (body.error === 'Business not configured') throw new Error('Set up your business profile before viewing deals.');
          }
          throw new Error('Unable to load deals. Please try again.');
        }
        const data = await response.json() as DealListResponse;
        if (!isCurrent()) return;
        const userRequest = fetch('/api/users/assignable', { credentials: 'same-origin', cache: 'no-store', signal: controller.signal })
          .then(async result => result.ok ? await result.json() as { users: AssignableUser[] } : null)
          .catch(() => null);
        const customerIds = [...new Set(data.deals.flatMap(deal => deal.customer_id ? [deal.customer_id] : []))];
        const leadIds = [...new Set(data.deals.flatMap(deal => deal.lead_id ? [deal.lead_id] : []))];
        const customerRequests = customerIds.map(async id => {
          const result = await fetch(`/api/customers/${encodeURIComponent(id)}`, { credentials: 'same-origin', cache: 'no-store', signal: controller.signal });
          if (!result.ok) return null;
          return await result.json() as Customer;
        });
        const leadRequests = leadIds.map(async id => {
          const result = await fetch(`/api/leads/${encodeURIComponent(id)}`, { credentials: 'same-origin', cache: 'no-store', signal: controller.signal });
          if (!result.ok) return null;
          return await result.json() as Lead;
        });
        const [userData, customerResults, leadResults] = await Promise.all([
          userRequest, Promise.allSettled(customerRequests), Promise.allSettled(leadRequests)
        ]);
        if (!isCurrent()) return;
        const customerMap = new Map<string, Customer>();
        customerResults.forEach(result => { if (result.status === 'fulfilled' && result.value) customerMap.set(result.value.id, result.value); });
        const leadMap = new Map<string, Lead>();
        leadResults.forEach(result => { if (result.status === 'fulfilled' && result.value) leadMap.set(result.value.id, result.value); });
        setDeals(data.deals);
        setCustomers(customerMap);
        setLeads(leadMap);
        if (userData) setUsers(new Map(userData.users.map(item => [item.id, item])));
        setPageCount(data.pageCount);
        setTotal(data.total);
        if (data.page !== page) setPage(data.page);
      } catch (loadError) {
        if (loadError instanceof DOMException && loadError.name === 'AbortError') return;
        if (!isCurrent()) return;
        setError(loadError instanceof Error ? loadError.message : 'Unable to load deals. Please try again.');
        setDeals([]);
      } finally {
        if (isCurrent()) setLoading(false);
      }
    }
    void load();
    return () => { controller.abort(); requestGate.current.invalidate(); };
  }, [page, refreshVersion, search, status, view]);

  function changeFilter(update: () => void) {
    update();
    setPage(1);
  }

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      <header>
        <p className="text-sm font-semibold uppercase tracking-wide text-blue-600">Relationships</p>
        <h2 className="mt-1 text-3xl font-bold">Deals</h2>
        <p className="mt-2 text-slate-500">Review deal value, status, and related records.</p>
      </header>
      <section aria-label="Deal directory" className={`${cardClass} space-y-5`}>
        <div className="flex flex-wrap gap-2" aria-label="Deal archive views">
          {(['active', 'archived'] as const).map(item => <button key={item} type="button" aria-pressed={view === item} onClick={() => changeFilter(() => setView(item))} className={`rounded-lg px-4 py-2 text-sm font-medium capitalize ${view === item ? 'bg-blue-600 text-white' : 'border border-slate-300 hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800'}`}>{item}</button>)}
        </div>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 lg:items-end">
          <div><label htmlFor="deal-search" className="mb-1 block text-sm font-medium">Search deals</label><input id="deal-search" maxLength={255} type="search" value={search} placeholder="Search by title" onChange={event => changeFilter(() => setSearch(event.target.value))} className={inputClass} /></div>
          <div><label htmlFor="deal-status" className="mb-1 block text-sm font-medium">Status</label><select id="deal-status" value={status} onChange={event => changeFilter(() => setStatus(event.target.value as typeof status))} className={inputClass}><option value="all">All statuses</option>{(['open', 'won', 'lost'] as const).map(item => <option key={item} value={item}>{item[0].toUpperCase() + item.slice(1)}</option>)}</select></div>
          <button type="button" onClick={() => changeFilter(() => { setSearch(''); setStatus('all'); })} className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800">Clear filters</button>
        </div>
        {error && <div className="rounded-lg border border-red-200 bg-red-50 p-4 dark:border-red-900 dark:bg-red-950"><p role="alert" className="text-sm text-red-800 dark:text-red-200">{error}</p><button type="button" onClick={() => setRefreshVersion(value => value + 1)} className="mt-3 rounded-lg bg-blue-600 px-4 py-2 text-sm text-white">Retry</button></div>}
        {loading && <p role="status" className="py-8 text-center text-slate-500">Loading deals…</p>}
        {!loading && !error && deals.length === 0 && <div className="py-10 text-center"><h3 className="font-semibold">{search ? 'No deals match your search' : status !== 'all' ? `No ${status} deals` : view === 'archived' ? 'No archived deals' : 'No deals yet'}</h3><p className="mt-2 text-sm text-slate-500">{search || status !== 'all' ? 'Try changing or clearing the filters.' : view === 'archived' ? 'Archived deal records will appear here.' : 'Deals will appear here when added.'}</p></div>}
        {!loading && !error && deals.length > 0 && <>
          <div className="overflow-x-auto"><table className="w-full min-w-[1120px] text-left text-sm"><caption className="sr-only">{view === 'active' ? 'Active' : 'Archived'} deals</caption><thead className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-500 dark:border-slate-800"><tr><th scope="col" className="px-3 py-3">Title</th><th scope="col" className="px-3 py-3">Amount</th><th scope="col" className="px-3 py-3">Status</th><th scope="col" className="px-3 py-3">Customer</th><th scope="col" className="px-3 py-3">Lead</th><th scope="col" className="px-3 py-3">Assigned user</th><th scope="col" className="px-3 py-3">Created</th><th scope="col" className="px-3 py-3">Updated</th></tr></thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">{deals.map(deal => {
              const customer = deal.customer_id ? customers.get(deal.customer_id) : undefined;
              const lead = deal.lead_id ? leads.get(deal.lead_id) : undefined;
              const assignedUser = deal.assigned_user_id ? users.get(deal.assigned_user_id) : undefined;
              return <tr key={deal.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/60"><th scope="row" className="max-w-xs break-words px-3 py-4 font-medium">{deal.title}{deal.archived === 1 && <span className="ml-2 text-xs text-slate-500">Archived · read only</span>}</th><td className="whitespace-nowrap px-3 py-4 tabular-nums">{formatAmount(deal.amount_minor, deal.currency)}</td><td className="px-3 py-4"><span className="rounded-full bg-blue-50 px-2.5 py-1 text-xs font-medium capitalize text-blue-800 dark:bg-blue-950 dark:text-blue-200">{deal.status}</span></td><td className="px-3 py-4">{!deal.customer_id ? '—' : customer ? <>{customer.name}{customer.archived === 1 && <span className="ml-2 text-xs text-amber-700 dark:text-amber-300">Archived</span>}</> : 'Unknown customer'}</td><td className="px-3 py-4">{!deal.lead_id ? '—' : lead ? <>{lead.title}{lead.archived === 1 && <span className="ml-2 text-xs text-amber-700 dark:text-amber-300">Archived</span>}</> : 'Unknown lead'}</td><td className="px-3 py-4">{!deal.assigned_user_id ? 'Unassigned' : assignedUser?.email ?? 'Unknown user'}</td><td className="whitespace-nowrap px-3 py-4">{formatTimestamp(deal.created_at)}</td><td className="whitespace-nowrap px-3 py-4">{formatTimestamp(deal.updated_at)}</td></tr>;
            })}</tbody></table></div>
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-4 dark:border-slate-800"><p className="text-sm text-slate-500">Page {page} of {pageCount} · {total} matching {total === 1 ? 'deal' : 'deals'}</p><div className="flex gap-2"><button type="button" disabled={page <= 1 || loading} onClick={() => setPage(current => Math.max(1, current - 1))} className="rounded-lg border border-slate-300 px-3 py-2 text-sm disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700">Previous</button><button type="button" disabled={loading || page >= pageCount} onClick={() => setPage(current => Math.min(pageCount, current + 1))} className="rounded-lg border border-slate-300 px-3 py-2 text-sm disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700">Next</button></div></div>
        </>}
      </section>
    </div>
  );
}
