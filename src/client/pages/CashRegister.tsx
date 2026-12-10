import { useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type { AuthUser } from '../lib/auth';
import { allCashOptions, cashBox, cashButton, cashError, cashInput, cashPrimary,
  cashRequest, CashRequestError, cashToday, useCashRead } from '../lib/cash';
import type { Directory } from '../lib/cash';
import { currencyCodes } from '../../shared/currency';
import { paymentMethods } from '../../shared/cash';
import { parseAmountMajor } from '../../shared/money';
import { formatLedgerAmount } from '../lib/displayMoney';

type Category = { id: string; name: string; archived: number };
type Invoice = { id: string; reference: string; customer_name: string; currency: string; outstanding_minor: number; issue_date: string };
type Entry = {
  id: string; currency: string; amount_minor: number; method: string; entry_date: string;
  reversed_at: string | null; reversal_reason: string | null; reference?: string; notes?: string;
  category_name?: string; description?: string; invoice_reference?: string; customer_name?: string;
};
type Mutation = { url: string; method?: 'POST' | 'PUT'; body: object; saved: (id: string) => void };

function methodLabel(method: string) {
  return method.replaceAll('_', ' ');
}

function EntryDetails({ entry }: { entry: Entry }) {
  return <dl className="grid gap-2 break-words sm:grid-cols-2">
    <div><dt className="font-medium">Amount</dt><dd>{formatLedgerAmount(entry.amount_minor, entry.currency)}</dd></div>
    <div><dt className="font-medium">Date and method</dt><dd>{entry.entry_date} · {methodLabel(entry.method)}</dd></div>
    {entry.invoice_reference && <div><dt className="font-medium">Invoice</dt><dd><span className="document-reference">{entry.invoice_reference}</span> · {entry.customer_name}</dd></div>}
    {entry.category_name && <div><dt className="font-medium">Category at recording</dt><dd>{entry.category_name}</dd></div>}
    {entry.reference && <div><dt className="font-medium">Reference</dt><dd>{entry.reference}</dd></div>}
    {(entry.notes || entry.description) && <div><dt className="font-medium">{entry.description ? 'Description' : 'Notes'}</dt><dd className="whitespace-pre-wrap">{entry.description || entry.notes}</dd></div>}
    {entry.reversed_at && <div><dt className="font-medium">Reversed</dt><dd>{entry.reversed_at.slice(0, 10)} · {entry.reversal_reason}</dd></div>}
  </dl>;
}

export default function CashRegister({ user, payment = false }: { user: AuthUser; payment?: boolean }) {
  const type = payment ? 'payment' : 'expense';
  const name = payment ? 'Payments' : 'Expenses';
  const endpoint = `/api/${name.toLowerCase()}`;
  const allowed = user.role === 'admin' || user.role === 'manager';
  const [filters, setFilters] = useState({ search: '', status: '', start: '', end: '', method: '', currency: '' });
  const [page, setPage] = useState(1);
  const [revision, setRevision] = useState(0);
  const [selected, setSelected] = useState('');
  const [form, setForm] = useState(false);
  const [invoiceId, setInvoiceId] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [categoryName, setCategoryName] = useState('');
  const [editing, setEditing] = useState<Category | null>(null);
  const [categoryOpen, setCategoryOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<Mutation | null>(null);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const lock = useRef(false);
  const requestId = useRef('');
  const categoryRequestId = useRef('');

  const query = new URLSearchParams({ page: String(page) });
  for (const [key, value] of Object.entries(filters)) if (value) query.set(key, value);
  const directory = useCashRead<Directory<Entry>>(allowed ? `${endpoint}?${query}` : '', revision);
  const detail = useCashRead<Entry>(allowed && selected ? `${endpoint}/${selected}` : '', revision);
  const invoices = useCashRead<Invoice[]>(allowed && payment && form ? '/api/payments/invoices?payable=1' : '', revision, allCashOptions);
  const categories = useCashRead<Category[]>(allowed && !payment && (form || categoryOpen) ? '/api/expense-categories' : '', revision, allCashOptions);
  const candidates = payment ? invoices : categories;
  const invoice = invoices?.data?.find(record => record.id === invoiceId);
  const disabled = busy || Boolean(pending);

  function reload() {
    setRevision(value => value + 1);
  }

  async function mutate(action: Mutation) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setNotice('');
    setError('');
    try {
      const result = await cashRequest<{ id: string }>(action.url, {
        method: action.method || 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': user.csrfToken },
        body: JSON.stringify(action.body)
      });
      setPending(null);
      action.saved(result.id);
      reload();
    } catch (cause) {
      if (!(cause instanceof CashRequestError) || cause.status >= 500) {
        setPending(action);
        setError('The result is uncertain. Check history or retry the same request.');
      } else {
        setPending(null);
        setError(cashError(cause));
      }
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  function saveEntry(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled) return;
    const data = new FormData(event.currentTarget);
    const field = (key: string) => String(data.get(key) ?? '');
    const currency = payment ? invoice?.currency : field('currency');
    const amount = currency ? parseAmountMajor(field('amount'), currency) : null;
    if (!currency || amount === null || amount <= 0) {
      setError('Enter a valid positive amount and currency.');
      return;
    }
    if (invoice && amount > invoice.outstanding_minor) {
      setError('Payment exceeds outstanding balance.');
      return;
    }
    const common = { request_id: requestId.current, currency, amount_minor: amount,
      entry_date: field('entry_date'), method: field('method') };
    const body = payment
      ? { ...common, invoice_id: invoiceId, reference: field('reference'), notes: field('notes') }
      : { ...common, category_id: categoryId, description: field('description') };
    void mutate({ url: endpoint, body, saved(id) {
      setForm(false);
      setSelected(id);
      setNotice(payment ? 'Payment recorded.' : 'Expense recorded.');
    } });
  }

  function saveCategory(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled) return;
    void mutate({
      url: editing ? `/api/expense-categories/${editing.id}` : '/api/expense-categories',
      method: editing ? 'PUT' : 'POST',
      body: editing ? { name: categoryName } : { name: categoryName, request_id: categoryRequestId.current },
      saved() {
        setEditing(null);
        setCategoryName('');
        categoryRequestId.current = crypto.randomUUID();
        setNotice('Expense category saved.');
      }
    });
  }

  function filter(key: keyof typeof filters, value: string) {
    setFilters(current => ({ ...current, [key]: value }));
    setPage(1);
  }

  return <div className="space-y-4 min-w-0">
    <header className="flex flex-wrap items-center justify-between gap-3">
      <h2 className="text-3xl font-bold">{name}</h2>
      {allowed && <div className="flex flex-wrap gap-2">
        {!payment && <button type="button" className={cashButton} disabled={disabled} onClick={() => {
          categoryRequestId.current = crypto.randomUUID();
          setCategoryOpen(value => !value);
        }}>Expense categories</button>}
        <button type="button" className={cashPrimary} disabled={disabled || form} onClick={() => {
          requestId.current = crypto.randomUUID();
          setInvoiceId('');
          setCategoryId('');
          setError('');
          setForm(true);
        }}>Record {type}</button>
      </div>}
    </header>
    {!allowed && <p role="alert">Only administrators and managers can access this register.</p>}
    {notice && <p role="status" className="text-green-700 dark:text-green-300">{notice}</p>}
    {error && <p role="alert" className="text-red-700 dark:text-red-300">{error}</p>}
    {pending && <div className="flex flex-wrap gap-2">
      <button type="button" className={cashPrimary} disabled={busy} onClick={() => void mutate(pending)}>Retry same request</button>
      <button type="button" className={cashButton} disabled={busy} onClick={() => {
        setPending(null);
        setForm(false);
        setCategoryOpen(false);
        setStatusAfterReview();
      }}>Refresh and review history</button>
    </div>}

    {categoryOpen && <section aria-label="Manage expense categories" className={`${cashBox} space-y-3`}>
      <h3 className="text-lg font-semibold">Expense categories</h3>
      {categories?.error && <p role="alert">{categories.error} <button className={cashButton} onClick={reload}>Retry categories</button></p>}
      {!categories && <p role="status">Loading categories…</p>}
      <form onSubmit={saveCategory} className="flex flex-wrap items-end gap-2">
        <label className="min-w-0 flex-1">Category name <input className={cashInput} maxLength={120} value={categoryName} required disabled={disabled} onChange={event => setCategoryName(event.target.value)} /></label>
        <button className={cashPrimary} disabled={disabled} type="submit">{editing ? 'Save category name' : 'Add category'}</button>
        {editing && <button className={cashButton} disabled={disabled} type="button" onClick={() => {
          setEditing(null);
          setCategoryName('');
        }}>Cancel rename</button>}
      </form>
      {categories?.data?.length === 0 && <p>No expense categories yet.</p>}
      {categories?.data?.map(category => <div key={category.id} className="flex flex-wrap items-center gap-2 border-t border-slate-200 pt-2 dark:border-slate-700">
        <span className="min-w-0 break-words">{category.name}{category.archived ? ' (Archived)' : ''}</span>
        {!category.archived && <>
          <button className={cashButton} type="button" disabled={disabled} aria-label={`Rename ${category.name}`} onClick={() => {
            setEditing(category);
            setCategoryName(category.name);
          }}>Rename</button>
          <button className={cashButton} type="button" disabled={disabled} aria-label={`Archive ${category.name}`} onClick={() => {
            if (window.confirm(`Archive ${category.name}?`)) void mutate({
              url: `/api/expense-categories/${category.id}/archive`, body: {},
              saved() { setNotice('Expense category archived.'); }
            });
          }}>Archive</button>
        </>}
      </div>)}
    </section>}

    {form && <form onSubmit={saveEntry} className={`${cashBox} space-y-3`}>
      <h3 className="text-lg font-semibold">New {type}</h3>
      {!candidates && <p role="status">Loading options…</p>}
      {candidates?.error && <p role="alert">{candidates.error} <button type="button" className={cashButton} onClick={reload}>Retry options</button></p>}
      <fieldset disabled={disabled || !candidates?.data} className="min-w-0 grid gap-3 sm:grid-cols-2">
        {payment ? <div className="min-w-0 sm:col-span-2">
          <label htmlFor="cash-invoice">Issued invoice</label>
          <select id="cash-invoice" className={cashInput} required value={invoiceId} onChange={event => setInvoiceId(event.target.value)}>
            <option value="">Select invoice</option>
            {invoices?.data?.map(record => <option value={record.id} key={record.id}>{record.customer_name} · {record.reference}</option>)}
          </select>
          {invoices?.data?.length === 0 && <p>No issued invoices with an outstanding balance.</p>}
          {invoice && <p>Outstanding {formatLedgerAmount(invoice.outstanding_minor, invoice.currency)}</p>}
        </div> : <>
          <div className="min-w-0"><label htmlFor="cash-category">Expense category</label>
            <select id="cash-category" className={cashInput} required value={categoryId} onChange={event => setCategoryId(event.target.value)}>
              <option value="">Select category</option>
              {categories?.data?.filter(record => !record.archived).map(record => <option key={record.id} value={record.id}>{record.name}</option>)}
            </select>
            {categories?.data?.every(record => record.archived) && <p>Add an active expense category to record an expense.</p>}
          </div>
          <div><label htmlFor="cash-currency">Currency</label><select id="cash-currency" className={cashInput} name="currency" required defaultValue="">
            <option value="">Select currency</option>{currencyCodes.map(code => <option key={code}>{code}</option>)}
          </select></div>
        </>}
        <label className="min-w-0">Amount <input className={cashInput} name="amount" inputMode="decimal" maxLength={24} required /></label>
        <label className="min-w-0">Entry date <input className={cashInput} name="entry_date" type="date" max={cashToday()} min={invoice?.issue_date} defaultValue={cashToday()} required /></label>
        <div><label htmlFor="cash-method">Payment method</label><select id="cash-method" className={cashInput} name="method" required>
          {paymentMethods.map(method => <option value={method} key={method}>{methodLabel(method)}</option>)}
        </select></div>
        {payment && <label className="min-w-0">Reference <input className={cashInput} name="reference" maxLength={120} /></label>}
        <label className="min-w-0 sm:col-span-2">{payment ? 'Notes' : 'Description'}
          <textarea className={cashInput} name={payment ? 'notes' : 'description'} maxLength={2000} required={!payment} />
        </label>
      </fieldset>
      <div className="flex flex-wrap gap-2">
        <button type="submit" className={cashPrimary} disabled={disabled || !candidates?.data}>Save {type}</button>
        <button type="button" className={cashButton} disabled={disabled} onClick={() => setForm(false)}>Close entry form</button>
      </div>
    </form>}

    {selected && <section aria-label={`${type} details`} className={`${cashBox} space-y-3`}>
      <div className="flex flex-wrap justify-between gap-2"><h3 className="text-lg font-semibold capitalize">{type} details</h3>
        <button className={cashButton} type="button" disabled={disabled} onClick={() => setSelected('')}>Close details</button>
      </div>
      {!detail && <p role="status">Loading details…</p>}
      {detail?.error && <p role="alert">{detail.error} <button className={cashButton} onClick={reload}>Retry details</button></p>}
      {detail?.data && <>
        <EntryDetails entry={detail.data} />
        {!detail.data.reversed_at && <form key={selected} onSubmit={event => {
          event.preventDefault();
          const reason = String(new FormData(event.currentTarget).get('reason') ?? '').trim();
          if (!reason || disabled || !window.confirm(`Reverse this ${type}?`)) return;
          void mutate({ url: `${endpoint}/${selected}/reverse`, body: { reason },
            saved() { setNotice(payment ? 'Payment reversed.' : 'Expense reversed.'); } });
        }} className="flex flex-wrap items-end gap-2">
          <label className="min-w-0 flex-1">Reversal reason <input name="reason" className={cashInput} disabled={disabled} maxLength={500} required /></label>
          <button className={cashButton} type="submit" disabled={disabled}>Reverse {type}</button>
        </form>}
      </>}
    </section>}

    {allowed && <section aria-label={`${name} history`} className={`${cashBox} space-y-3`}>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        <label className="min-w-0">Search {name.toLowerCase()} <input className={cashInput} maxLength={255} value={filters.search} onChange={event => filter('search', event.target.value)} /></label>
        <div><label htmlFor="cash-history-status">Entry status</label><select id="cash-history-status" className={cashInput} value={filters.status} onChange={event => filter('status', event.target.value)}>
          <option value="">All statuses</option><option value="posted">Posted</option><option value="reversed">Reversed</option>
        </select></div>
        <div><label htmlFor="cash-history-method">Method filter</label><select id="cash-history-method" className={cashInput} value={filters.method} onChange={event => filter('method', event.target.value)}>
          <option value="">All methods</option>{paymentMethods.map(value => <option key={value} value={value}>{methodLabel(value)}</option>)}
        </select></div>
        <div><label htmlFor="cash-history-currency">Currency filter</label><select id="cash-history-currency" className={cashInput} value={filters.currency} onChange={event => filter('currency', event.target.value)}>
          <option value="">All currencies</option>{currencyCodes.map(value => <option key={value}>{value}</option>)}
        </select></div>
        <label className="min-w-0">From date <input className={cashInput} type="date" value={filters.start} max={filters.end || undefined} onChange={event => filter('start', event.target.value)} /></label>
        <label className="min-w-0">To date <input className={cashInput} type="date" value={filters.end} min={filters.start || undefined} onChange={event => filter('end', event.target.value)} /></label>
      </div>
      {!directory && <p role="status">Loading history…</p>}
      {directory?.error && <p role="alert">{directory.error} <button className={cashButton} onClick={reload}>Retry history</button></p>}
      {directory?.data && <>
        {!directory.data.records.length && <p>No {name.toLowerCase()} found.</p>}
        <ul className="divide-y divide-slate-200 dark:divide-slate-700">
          {directory.data.records.map(entry => <li className="flex flex-wrap items-center justify-between gap-2 py-3" key={entry.id}>
            <div className="min-w-0 break-words">
              <p className="font-medium">{payment ? entry.customer_name : entry.description}</p>
              <p className="text-sm">{formatLedgerAmount(entry.amount_minor, entry.currency)} · {entry.entry_date} · {entry.reversed_at ? 'Reversed' : 'Posted'}</p>
            </div>
            <button className={cashButton} type="button" disabled={disabled} onClick={() => setSelected(entry.id)}>View {type}</button>
          </li>)}
        </ul>
        {directory.data.pageCount > 1 && <nav aria-label={`${name} pagination`} className="flex flex-wrap items-center gap-3">
          <button className={cashButton} disabled={directory.data.page <= 1} onClick={() => setPage(directory.data!.page - 1)}>Previous</button>
          <span>Page {directory.data.page} of {directory.data.pageCount}</span>
          <button className={cashButton} disabled={directory.data.page >= directory.data.pageCount} onClick={() => setPage(directory.data!.page + 1)}>Next</button>
        </nav>}
      </>}
    </section>}
  </div>;

  function setStatusAfterReview() {
    setError('');
    setNotice('History refreshed. Verify the entry before submitting another request.');
    reload();
  }
}
