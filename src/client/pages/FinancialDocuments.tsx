import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type { AuthUser } from '../lib/auth';
import { parseAmountMajor } from '../../shared/money';
import { formatLedgerAmount } from '../lib/displayMoney';

type Totals = {
  subtotal_minor: number;
  discount_minor: number;
  tax_minor: number;
  total_minor: number;
};
type Item = Totals & {
  product_id: string;
  product_name: string;
  sku: string;
  unit: string;
  quantity: number;
  price_minor: number;
};
type Document = Totals & {
  id: string;
  reference: string;
  customer_name: string;
  customer_email: string | null;
  customer_phone: string | null;
  customer_address: string | null;
  currency: string;
  status: 'draft' | 'finalized' | 'issued' | 'cancelled';
  created_at: string;
  business_name?: string;
  business_email?: string | null;
  business_phone?: string | null;
  business_address?: string | null;
  paid_minor?: number | null;
  outstanding_minor?: number | null;
  payment_status?: 'unpaid' | 'partial' | 'paid' | null;
  issue_date?: string;
  due_date?: string;
};
type Details = Document & { items: Item[] };
type Directory = { records: Document[]; page: number; pageCount: number; total: number };
type Customer = { id: string; name: string };
type Product = Customer & { sku: string; currency: string; price_minor: number; stock_quantity: number };
type Line = { key: string; product_id: string; quantity: string; discount: string; tax: string };
type Options = { customers: Customer[]; products: Product[]; sales: Document[] };

const box = 'rounded-lg border border-slate-300 bg-white p-4 dark:border-slate-700 dark:bg-slate-900';
const control = 'w-full min-w-0 rounded border border-slate-300 bg-white px-3 py-2 dark:border-slate-700 dark:bg-slate-950';
const button = 'rounded border border-slate-300 px-3 py-2 dark:border-slate-700';
const primary = 'rounded bg-blue-700 px-4 py-2 text-white';
const dateToday = () => new Date().toISOString().slice(0, 10);
const newLine = () => ({ key: crypto.randomUUID(), product_id: '', quantity: '1', discount: '0', tax: '0' });

class RequestError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

async function load<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(path, { credentials: 'same-origin', cache: 'no-store', ...options });
  if (!response.ok) {
    const body = await response.json().catch(() => ({})) as { error?: string };
    throw new RequestError(response.status, body.error || 'Unable to complete the request.');
  }
  return response.json() as Promise<T>;
}

async function loadOptions<T>(path: string, field: string, signal: AbortSignal) {
  const all: T[] = [];
  for (let page = 1; ; page += 1) {
    const separator = path.includes('?') ? '&' : '?';
    const result = await load<Record<string, T[]> & { pageCount: number }>(
      `${path}${separator}page=${page}&limit=100`, { signal }
    );
    all.push(...result[field]);
    if (page >= result.pageCount) return all;
  }
}

function message(cause: unknown) {
  return cause instanceof Error ? cause.message : 'Unable to complete the request.';
}

function invoicePrint(record: Details) {
  return record.status === 'issued' || record.status === 'cancelled';
}

export default function FinancialDocuments({ user, invoice = false }: { user: AuthUser; invoice?: boolean }) {
  const endpoint = invoice ? '/api/invoices' : '/api/sales';
  const title = invoice ? 'Invoices' : 'Sales';
  const singular = invoice ? 'invoice' : 'sale';
  const active = invoice ? 'issued' : 'finalized';
  const manage = user.role === 'admin' || user.role === 'manager';
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [refresh, setRefresh] = useState(0);
  const [directory, setDirectory] = useState<Directory | null>(null);
  const [listError, setListError] = useState('');
  const [selected, setSelected] = useState('');
  const [details, setDetails] = useState<Details | null>(null);
  const [detailError, setDetailError] = useState('');
  const [creating, setCreating] = useState(false);
  const [options, setOptions] = useState<Options | null>(null);
  const [optionError, setOptionError] = useState('');
  const [customer, setCustomer] = useState('');
  const [sale, setSale] = useState('');
  const [issueDate, setIssueDate] = useState(dateToday);
  const [dueDate, setDueDate] = useState(dateToday);
  const [lines, setLines] = useState<Line[]>(() => [newLine()]);
  const [pending, setPending] = useState<object | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const lock = useRef(false);
  const requestId = useRef('');

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const query = new URLSearchParams({ search, page: String(page) });
    if (status) query.set('status', status);
    void load<Directory>(`${endpoint}?${query}`, { signal }).then(result => {
      if (!signal.aborted) setDirectory(result);
    }).catch(cause => {
      if (!signal.aborted) setListError(message(cause));
    });
    return () => controller.abort();
  }, [endpoint, page, refresh, search, status]);

  useEffect(() => {
    if (!selected) return;
    const controller = new AbortController();
    const { signal } = controller;
    void load<Details>(`${endpoint}/${selected}`, { signal }).then(result => {
      if (!signal.aborted) setDetails(result);
    }).catch(cause => {
      if (!signal.aborted) setDetailError(message(cause));
    });
    return () => controller.abort();
  }, [endpoint, selected, refresh]);

  useEffect(() => {
    if (!creating) return;
    const controller = new AbortController();
    const { signal } = controller;
    async function fetchOptions() {
      const [customers, products, sales] = invoice
        ? [[], [], await loadOptions<Document>('/api/sales?invoiceEligible=1', 'records', signal)] as const
        : await Promise.all([
          loadOptions<Customer>('/api/customers', 'customers', signal),
          loadOptions<Product>('/api/products', 'products', signal),
          Promise.resolve([] as Document[])
        ]);
      if (!signal.aborted) setOptions({ customers: [...customers], products: [...products], sales: [...sales] });
    }
    void fetchOptions().catch(cause => {
      if (!signal.aborted) setOptionError(message(cause));
    });
    return () => controller.abort();
  }, [creating, invoice, refresh]);

  function changePage(next: number) {
    setDirectory(null);
    setListError('');
    setPage(next);
  }

  function openRecord(id: string) {
    setDetails(null);
    setDetailError('');
    setSelected(id);
    setError('');
  }

  function refreshRecords() {
    setDirectory(null);
    setListError('');
    setDetailError('');
    setRefresh(value => value + 1);
  }

  function openForm() {
    requestId.current = crypto.randomUUID();
    setCustomer('');
    setSale('');
    setIssueDate(dateToday());
    setDueDate(dateToday());
    setLines([newLine()]);
    setPending(null);
    setOptions(null);
    setOptionError('');
    setError('');
    setNotice('');
    setCreating(true);
  }

  function updateLine(key: string, change: Partial<Line>) {
    setLines(current => current.map(line => line.key === key ? { ...line, ...change } : line));
  }

  function draftPayload() {
    if (invoice) return { sale_id: sale, issue_date: issueDate, due_date: dueDate };
    if (!options || !customer) throw new Error('Select a customer.');
    const ids = new Set<string>();
    let currency: string | undefined;
    const items = lines.map(line => {
      const product = options.products.find(entry => entry.id === line.product_id);
      if (!product || ids.has(product.id)) throw new Error('Select a different product for each line.');
      ids.add(product.id);
      currency ??= product.currency;
      if (currency !== product.currency) throw new Error('All products must use the same currency.');
      const quantity = Number(line.quantity);
      if (!/^\d+$/.test(line.quantity) || !Number.isSafeInteger(quantity) || quantity < 1) {
        throw new Error('Enter a positive whole-number quantity.');
      }
      const discount = parseAmountMajor(line.discount || '0', currency);
      const tax = parseAmountMajor(line.tax || '0', currency);
      if (discount === null || tax === null) throw new Error('Enter valid discount and tax amounts.');
      if (BigInt(discount) > BigInt(quantity) * BigInt(product.price_minor)) {
        throw new Error('The discount cannot exceed the line subtotal.');
      }
      return { product_id: product.id, quantity, discount_minor: discount, tax_minor: tax };
    });
    return { request_id: requestId.current, customer_id: customer, items };
  }

  function mutate<T>(path: string, body: object) {
    return load<T>(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': user.csrfToken },
      body: JSON.stringify(body)
    });
  }

  async function saveDraft(event: FormEvent) {
    event.preventDefault();
    if (lock.current) return;
    setError('');
    let payload: object;
    try {
      payload = pending ?? draftPayload();
    } catch (cause) {
      setError(message(cause));
      return;
    }
    lock.current = true;
    setSaving(true);
    try {
      const result = await mutate<{ id: string }>(endpoint, payload);
      setCreating(false);
      setPending(null);
      openRecord(result.id);
      refreshRecords();
      setNotice(`Draft ${singular} saved.`);
    } catch (cause) {
      if (!(cause instanceof RequestError) || cause.status >= 500) {
        setPending(payload);
        setError('The outcome is uncertain. Retry the same draft or check the directory before creating another.');
      } else {
        setError(message(cause));
      }
    } finally {
      lock.current = false;
      setSaving(false);
    }
  }

  async function transition(action: 'finalize' | 'issue' | 'cancel') {
    if (!details || lock.current || !window.confirm(`${action[0].toUpperCase()}${action.slice(1)} ${details.reference}?`)) return;
    lock.current = true;
    setSaving(true);
    setError('');
    setNotice('');
    try {
      await mutate(`${endpoint}/${details.id}/${action}`, {});
      setNotice(`${invoice ? 'Invoice' : 'Sale'} updated.`);
    } catch (cause) {
      setError(message(cause));
    } finally {
      refreshRecords();
      lock.current = false;
      setSaving(false);
    }
  }

  return (
    <div className="space-y-5 min-w-0" data-financial-page>
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-3xl font-bold">{title}</h2>
        {(!invoice || manage) && <button type="button" className={primary} disabled={saving || creating} onClick={openForm}>
          {invoice ? 'Create invoice draft' : 'Create sale draft'}
        </button>}
      </header>
      {notice && <p role="status" className="text-green-700 dark:text-green-300">{notice}</p>}
      {error && <p role="alert" className="text-red-700 dark:text-red-300">{error}</p>}

      {creating && <form onSubmit={event => void saveDraft(event)} className={`${box} space-y-4`}>
        <h3 className="text-lg font-semibold">{invoice ? 'New invoice' : 'New sale'}</h3>
        {optionError && <div role="alert">{optionError} <button type="button" className={button} onClick={() => {
          setOptionError('');
          refreshRecords();
        }}>Retry options</button></div>}
        {!options && !optionError && <p role="status">Loading options…</p>}
        {options && <fieldset disabled={saving || pending !== null} className="space-y-3 min-w-0">
          {invoice ? <>
            <div><label htmlFor="invoice-source" className="block">Finalized sale</label>
            <select id="invoice-source" className={control} required value={sale} onChange={event => setSale(event.target.value)}>
              <option value="">Select sale</option>
              {options.sales.map(record => <option key={record.id} value={record.id}>{record.reference} · {record.customer_name}</option>)}
            </select></div>
            {!options.sales.length && <p>No finalized sales are available.</p>}
            <div className="grid gap-3 sm:grid-cols-2">
              <label>Issue date <input className={control} type="date" required value={issueDate} onChange={event => setIssueDate(event.target.value)} /></label>
              <label>Due date <input className={control} type="date" required min={issueDate} value={dueDate} onChange={event => setDueDate(event.target.value)} /></label>
            </div>
          </> : <>
            <div><label htmlFor="sale-customer" className="block">Customer</label>
            <select id="sale-customer" className={control} required value={customer} onChange={event => setCustomer(event.target.value)}>
              <option value="">Select customer</option>
              {options.customers.map(record => <option key={record.id} value={record.id}>{record.name}</option>)}
            </select></div>
            {(!options.customers.length || !options.products.length) && <p>Create an active customer and product to start a sale.</p>}
            {lines.map((line, index) => {
              const product = options.products.find(entry => entry.id === line.product_id);
              return <fieldset className="min-w-0 rounded border border-slate-300 p-3 dark:border-slate-700" key={line.key}>
                <legend className="px-1 font-medium">Line {index + 1}</legend>
                <div><label htmlFor={`sale-product-${line.key}`} className="block">Product</label>
                <select id={`sale-product-${line.key}`} className={control} required value={line.product_id} onChange={event => updateLine(line.key, { product_id: event.target.value })}>
                  <option value="">Select product</option>
                  {options.products.map(entry => <option key={entry.id} value={entry.id}>{entry.sku} · {entry.name}</option>)}
                </select></div>
                {product && <p className="mt-1 text-sm text-slate-500 break-words">
                  Unit price {formatLedgerAmount(product.price_minor, product.currency)} · In stock {product.stock_quantity}
                </p>}
                <div className="mt-2 grid gap-2 sm:grid-cols-3">
                  <label>Quantity <input className={control} inputMode="numeric" required value={line.quantity} onChange={event => updateLine(line.key, { quantity: event.target.value })} /></label>
                  <label>Discount <input className={control} inputMode="decimal" value={line.discount} onChange={event => updateLine(line.key, { discount: event.target.value })} /></label>
                  <label>Tax <input className={control} inputMode="decimal" value={line.tax} onChange={event => updateLine(line.key, { tax: event.target.value })} /></label>
                </div>
                {product && /^\d+$/.test(line.quantity) && Number.isSafeInteger(Number(line.quantity)) && (() => {
                  const discount = parseAmountMajor(line.discount || '0', product.currency);
                  const tax = parseAmountMajor(line.tax || '0', product.currency);
                  if (discount === null || tax === null) return null;
                  const total = BigInt(line.quantity) * BigInt(product.price_minor) - BigInt(discount) + BigInt(tax);
                  return total >= 0n && total <= BigInt(Number.MAX_SAFE_INTEGER)
                    ? <p className="mt-2 text-sm">Estimated line total {formatLedgerAmount(Number(total), product.currency)}</p>
                    : null;
                })()}
                {lines.length > 1 && <button type="button" className={`${button} mt-2`} onClick={() => setLines(current => current.filter(entry => entry.key !== line.key))}>Remove line {index + 1}</button>}
              </fieldset>;
            })}
            <button type="button" className={button} disabled={lines.length >= 30} onClick={() => setLines(current => [...current, newLine()])}>Add line</button>
          </>}
        </fieldset>}
        <div className="flex flex-wrap gap-2">
          <button className={primary} disabled={!options || saving} type="submit">{saving ? 'Saving…' : pending ? 'Retry same draft' : 'Save draft'}</button>
          <button type="button" className={button} disabled={saving} onClick={() => { setCreating(false); setError(''); }}>Close draft form</button>
        </div>
      </form>}

      {selected && <section className="space-y-3" aria-label={invoice ? 'Invoice details' : 'Sale details'} data-financial-details>
        <div className="flex flex-wrap gap-2" data-financial-controls>
          <button type="button" className={button} disabled={saving} onClick={() => { setSelected(''); setError(''); }}>Close details</button>
          {details && manage && details.status === 'draft' && <button type="button" className={primary} disabled={saving} onClick={() => void transition(invoice ? 'issue' : 'finalize')}>{invoice ? 'Issue invoice' : 'Finalize sale'}</button>}
          {details && manage && details.status !== 'cancelled' && <button type="button" className={button} disabled={saving} onClick={() => void transition('cancel')}>Cancel {singular}</button>}
          {invoice && details && invoicePrint(details) && <button type="button" className={button} onClick={() => window.print()}>Print / Save as PDF</button>}
        </div>
        {detailError && <div role="alert">{detailError} <button type="button" className={button} onClick={refreshRecords}>Retry details</button></div>}
        {!details && !detailError && <p role="status">Loading details…</p>}
        {details && <DocumentView record={details} invoice={invoice} />}
      </section>}

      <section className={`${box} space-y-3`} aria-label={`${title} directory`}>
        <div className="grid gap-3 sm:grid-cols-2">
          <label>Search {title.toLowerCase()} <input className={control} maxLength={255} value={search} onChange={event => {
            setSearch(event.target.value);
            changePage(1);
          }} /></label>
          <div><label htmlFor="financial-status" className="block">Status</label>
          <select id="financial-status" className={control} value={status} onChange={event => {
            setStatus(event.target.value);
            changePage(1);
          }}>
            <option value="">All statuses</option>
            {['draft', active, 'cancelled'].map(value => <option key={value} value={value}>{value}</option>)}
          </select></div>
        </div>
        {listError && <div role="alert">{listError} <button type="button" className={button} onClick={refreshRecords}>Retry list</button></div>}
        {!directory && !listError && <p role="status">Loading {title.toLowerCase()}…</p>}
        {directory && <>
          {directory.records.length === 0 && <p>No {title.toLowerCase()} found.</p>}
          <ul className="divide-y divide-slate-200 dark:divide-slate-700">
            {directory.records.map(record => <li key={record.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
              <div className="min-w-0 break-words">
                <p className="font-medium">{record.customer_name}</p>
                <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-slate-500">
                  {invoice ? <span className="document-reference">{record.reference}</span> : <span>{record.reference}</span>}
                  <span className="capitalize">{record.status}</span>
                  <span>{formatLedgerAmount(record.total_minor, record.currency)}</span>
                </p>
              </div>
              <button type="button" className={button} disabled={saving || selected === record.id} aria-label={`View ${record.reference}`} onClick={() => openRecord(record.id)}>View</button>
            </li>)}
          </ul>
          {directory.pageCount > 1 && <nav aria-label={`${title} pagination`} className="flex flex-wrap items-center gap-3">
            <button type="button" className={button} disabled={directory.page <= 1} onClick={() => changePage(directory.page - 1)}>Previous</button>
            <span>Page {directory.page} of {directory.pageCount}</span>
            <button type="button" className={button} disabled={directory.page >= directory.pageCount} onClick={() => changePage(directory.page + 1)}>Next</button>
          </nav>}
        </>}
      </section>
    </div>
  );
}

function DocumentView({ record, invoice }: { record: Details; invoice: boolean }) {
  const amount = (value: number) => formatLedgerAmount(value, record.currency);
  return <article className={`${box} space-y-5 break-words`} data-print-invoice={invoice && invoicePrint(record) ? '' : undefined}>
    <header className="flex flex-wrap justify-between gap-4">
      <div className="min-w-0">
        <h3 className="text-2xl font-semibold">{invoice ? 'Invoice' : 'Sale'}</h3>
        {invoice ? <div className="mt-2 min-w-0">
          <p className="metric-label">Invoice number</p>
          <p className="document-reference">{record.reference}</p>
        </div> : <p>{record.reference}</p>}
      </div>
      <div>
        <p className="font-semibold capitalize">{record.status}</p>
        {record.payment_status && <p>{({ unpaid: 'Unpaid', partial: 'Partially paid', paid: 'Fully paid' })[record.payment_status]}</p>}
        {invoice && <><p>Issue date {record.issue_date}</p><p>Due date {record.due_date}</p></>}
      </div>
    </header>
    <div className="grid gap-4 sm:grid-cols-2">
      {invoice && <div>
        <h4 className="font-semibold">From</h4>
        <p>{record.business_name}</p><p>{record.business_address}</p><p>{record.business_email}</p><p>{record.business_phone}</p>
      </div>}
      <div>
        <h4 className="font-semibold">Bill to</h4>
        <p>{record.customer_name}</p><p>{record.customer_address}</p><p>{record.customer_email}</p><p>{record.customer_phone}</p>
      </div>
    </div>
    <div className="overflow-x-auto" data-financial-lines>
      <table className="w-full text-left text-sm">
        <thead><tr className="border-b border-slate-300 dark:border-slate-700">
          {['Item', 'Quantity', 'Unit price', 'Discount', 'Tax', 'Total'].map(label => <th key={label} scope="col" className="p-2">{label}</th>)}
        </tr></thead>
        <tbody>{record.items.map(item => <tr key={item.product_id} className="border-b border-slate-200 dark:border-slate-700">
          <th scope="row" className="p-2 font-medium">{item.product_name}<span className="block text-xs">{item.sku}</span></th>
          <td className="p-2">{item.quantity} {item.unit}</td><td className="p-2">{amount(item.price_minor)}</td>
          <td className="p-2">{amount(item.discount_minor)}</td><td className="p-2">{amount(item.tax_minor)}</td>
          <td className="p-2">{amount(item.total_minor)}</td>
        </tr>)}</tbody>
      </table>
    </div>
    <dl className="ml-auto grid max-w-xs grid-cols-2 gap-2">
      <dt>Subtotal</dt><dd className="text-right">{amount(record.subtotal_minor)}</dd>
      <dt>Discounts</dt><dd className="text-right">{amount(record.discount_minor)}</dd>
      <dt>Taxes</dt><dd className="text-right">{amount(record.tax_minor)}</dd>
      <dt className="font-bold">Total ({record.currency})</dt><dd className="text-right font-bold">{amount(record.total_minor)}</dd>
      {record.paid_minor != null && record.outstanding_minor != null && <>
        <dt>Recorded payments</dt><dd className="text-right">{amount(record.paid_minor)}</dd>
        <dt>Outstanding</dt><dd className="text-right">{amount(record.outstanding_minor)}</dd>
      </>}
    </dl>
  </article>;
}
