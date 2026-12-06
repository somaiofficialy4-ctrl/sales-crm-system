import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Link } from 'react-router-dom';
import type { AuthUser } from '../lib/auth';
import { createLatestRequestGate } from '../lib/latestRequest';

type Customer = {
  id: string;
  type: 'individual' | 'company';
  name: string;
  email: string | null;
  phone: string | null;
  address: string | null;
  archived: number;
  created_at: string;
};
type CustomerForm = { type: Customer['type']; name: string; email: string; phone: string; address: string };
type View = 'active' | 'archived';

const pageSize = 20;
const emptyForm: CustomerForm = { type: 'individual', name: '', email: '', phone: '', address: '' };
const inputClass = 'w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100';
const cardClass = 'rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900';

function toForm(customer: Customer): CustomerForm {
  return { type: customer.type, name: customer.name, email: customer.email ?? '', phone: customer.phone ?? '', address: customer.address ?? '' };
}

export default function Customers({ user }: { user: AuthUser }) {
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [view, setView] = useState<View>('active');
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [businessMissing, setBusinessMissing] = useState(false);
  const [form, setForm] = useState<CustomerForm>(emptyForm);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState('');
  const [success, setSuccess] = useState('');
  const [selected, setSelected] = useState<Customer | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState('');
  const [typeFilter, setTypeFilter] = useState<'all' | Customer['type']>('all');
  const [pageCount, setPageCount] = useState(1);
  const [total, setTotal] = useState(0);
  const [refreshVersion, setRefreshVersion] = useState(0);
  const requestSequence = useRef(0);
  const detailGate = useRef(createLatestRequestGate());
  const canArchive = user.role === 'admin' || user.role === 'manager';

  const loadCustomers = useCallback(async (signal?: AbortSignal) => {
    const requestId = ++requestSequence.current;
    const apply = () => !signal?.aborted && requestId === requestSequence.current;
    setLoading(true);
    setLoadError('');
    setBusinessMissing(false);
    try {
      const params = new URLSearchParams({ search, archived: view === 'archived' ? '1' : '0', page: String(page), limit: String(pageSize) });
      if (typeFilter !== 'all') params.set('type', typeFilter);
      const response = await fetch(`/api/customers?${params}`, { credentials: 'same-origin', cache: 'no-store', signal });
      if (!apply()) return;
      if (response.status === 400) {
        const body = await response.json() as { error?: string };
        if (!apply()) return;
        if (body.error === 'Business not configured') {
          setBusinessMissing(true);
          setCustomers([]);
          setTotal(0);
          setPageCount(1);
          return;
        }
        throw new Error('Unable to load customers. Check the search and try again.');
      }
      if (!response.ok) throw new Error(response.status === 401 ? 'Your session has expired. Sign in again.' : 'Unable to load customers. Please try again.');
      const data = await response.json() as { customers: Customer[]; page: number; pageCount: number; total: number };
      if (!apply()) return;
      setCustomers(data.customers);
      setPageCount(data.pageCount);
      setTotal(data.total);
      if (data.page !== page) setPage(data.page);
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
      if (!apply()) return;
      setLoadError(error instanceof Error ? error.message : 'Unable to load customers.');
    } finally {
      if (!signal?.aborted && apply()) setLoading(false);
    }
  }, [page, refreshVersion, search, typeFilter, view]);

  useEffect(() => {
    const controller = new AbortController();
    void loadCustomers(controller.signal);
    return () => controller.abort();
  }, [loadCustomers]);

  useEffect(() => {
    const gate = detailGate.current;
    return () => gate.invalidate();
  }, []);

  function invalidateDetails() {
    detailGate.current.invalidate();
    setSelected(null);
    setDetailLoading(false);
    setDetailError('');
  }

  function changeView(next: View) {
    if (saving) return;
    closeForm();
    setView(next);
    setPage(1);
    invalidateDetails();
    setSuccess('');
  }

  function beginCreate() {
    if (saving) return;
    setCreating(true);
    setEditingId(null);
    invalidateDetails();
    setForm(emptyForm);
    setFormError('');
    setSuccess('');
  }

  async function showDetails(customer: Customer) {
    const requestId = detailGate.current.begin();
    setSelected(null);
    setDetailError('');
    setDetailLoading(true);
    try {
      const response = await fetch(`/api/customers/${customer.id}`, { credentials: 'same-origin', cache: 'no-store' });
      if (!detailGate.current.isCurrent(requestId)) return;
      if (!response.ok) throw new Error('Unable to load customer details. Please try again.');
      const data = await response.json() as Customer;
      if (!detailGate.current.isCurrent(requestId)) return;
      setSelected(data);
    } catch (error) {
      if (!detailGate.current.isCurrent(requestId)) return;
      setDetailError(error instanceof Error ? error.message : 'Unable to load customer details.');
    } finally {
      if (detailGate.current.isCurrent(requestId)) setDetailLoading(false);
    }
  }

  function beginEdit(customer: Customer) {
    if (saving || customer.archived) return;
    invalidateDetails();
    setCreating(false);
    setEditingId(customer.id);
    setForm(toForm(customer));
    setFormError('');
    setSuccess('');
  }

  function closeForm() {
    invalidateDetails();
    setCreating(false);
    setEditingId(null);
    setForm(emptyForm);
    setFormError('');
  }

  async function submitForm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    setFormError('');
    setSuccess('');
    const name = form.name.trim();
    const email = form.email.trim();
    if (!name) {
      setFormError('Enter a customer name.');
      document.getElementById('customer-name')?.focus();
      return;
    }
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setFormError('Enter a valid email address.');
      document.getElementById('customer-email')?.focus();
      return;
    }
    setSaving(true);
    try {
      const payload = { type: form.type, name, ...(email ? { email } : {}), ...(form.phone.trim() ? { phone: form.phone.trim() } : {}), ...(form.address.trim() ? { address: form.address.trim() } : {}) };
      const response = await fetch(editingId ? `/api/customers/${editingId}` : '/api/customers', {
        method: editingId ? 'PUT' : 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': user.csrfToken },
        body: JSON.stringify(payload)
      });
      if (response.status === 400) {
        const body = await response.json() as { error?: string };
        if (body.error === 'Business not configured') {
          setBusinessMissing(true);
          setFormError('Set up your business profile before adding customers.');
        } else setFormError('Some customer details are invalid. Review the fields and try again.');
        return;
      }
      if (response.status === 403) throw new Error('Your security token expired or you are not authorized. Refresh and try again.');
      if (response.status === 409) throw new Error('This customer is archived and cannot be changed.');
      if (!response.ok) throw new Error('Unable to save this customer. Please try again.');
      closeForm();
      setPage(1);
      setSearch('');
      setSearchInput('');
      setTypeFilter('all');
      setSuccess(editingId ? 'Customer updated successfully.' : 'Customer created successfully.');
      setRefreshVersion(version => version + 1);
    } catch (error) {
      setFormError(error instanceof Error ? error.message : 'Unable to save this customer.');
    } finally {
      setSaving(false);
    }
  }

  async function archiveCustomer(customer: Customer) {
    if (saving || !canArchive || customer.archived || !window.confirm(`Archive ${customer.name}? Archived customers will be read-only.`)) return;
    invalidateDetails();
    setSuccess('');
    try {
      const response = await fetch(`/api/customers/${customer.id}/archive`, {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': user.csrfToken }, body: '{}'
      });
      if (response.status === 403) throw new Error('You are not authorized to archive customers, or your security token expired. Refresh and try again.');
      if (!response.ok) throw new Error('Unable to archive this customer. Please try again.');
      invalidateDetails();
      setSuccess('Customer archived. It is now read-only in the archived view.');
      setRefreshVersion(version => version + 1);
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : 'Unable to archive this customer.');
    }
  }

  const visibleCustomers = customers.filter(customer => typeFilter === 'all' || customer.type === typeFilter);
  const editingCustomer = customers.find(customer => customer.id === editingId);

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="text-sm font-semibold uppercase tracking-wide text-blue-600">Relationships</p>
          <h2 className="mt-1 text-3xl font-bold">Customers</h2>
          <p className="mt-2 text-slate-500">Manage individual and company customer records.</p>
        </div>
        {view === 'active' && <button type="button" onClick={beginCreate} className="rounded-lg bg-blue-600 px-4 py-2.5 font-medium text-white hover:bg-blue-700 focus-visible:outline-blue-600">Add customer</button>}
      </header>

      {success && <p role="status" className="rounded-lg border border-green-200 bg-green-50 p-3 text-sm text-green-800 dark:border-green-900 dark:bg-green-950 dark:text-green-200">{success}</p>}
      {businessMissing && <section className={cardClass} role="status"><h3 className="font-semibold">Business profile required</h3><p className="mt-2 text-sm text-slate-500">Configure your business before managing customers.</p><Link className="mt-3 inline-block font-medium text-blue-700 underline dark:text-blue-300" to="/business-profile">Set up business profile</Link></section>}

      {(creating || editingId) && <section aria-labelledby="customer-form-title" className={`${cardClass} space-y-5`}>
        <div><h3 id="customer-form-title" className="text-xl font-semibold">{creating ? 'Create customer' : `Edit ${editingCustomer?.name ?? 'customer'}`}</h3><p className="mt-1 text-sm text-slate-500">Fields marked required must be completed.</p></div>
        <form onSubmit={submitForm} noValidate className="space-y-5">
          {formError && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800 dark:bg-red-950 dark:text-red-200">{formError}</p>}
          <div className="grid gap-5 sm:grid-cols-2">
            <div><label htmlFor="customer-type" className="mb-1 block text-sm font-medium">Customer type <span aria-hidden="true">*</span></label><select id="customer-type" value={form.type} onChange={event => setForm(current => ({ ...current, type: event.target.value as Customer['type'] }))} className={inputClass}><option value="individual">Individual</option><option value="company">Company</option></select></div>
            <div><label htmlFor="customer-name" className="mb-1 block text-sm font-medium">Name <span aria-hidden="true">*</span></label><input id="customer-name" autoComplete="name" maxLength={255} required value={form.name} onChange={event => setForm(current => ({ ...current, name: event.target.value }))} className={inputClass} /></div>
            <div><label htmlFor="customer-email" className="mb-1 block text-sm font-medium">Email</label><input id="customer-email" type="email" autoComplete="email" maxLength={254} value={form.email} onChange={event => setForm(current => ({ ...current, email: event.target.value }))} className={inputClass} /></div>
            <div><label htmlFor="customer-phone" className="mb-1 block text-sm font-medium">Phone</label><input id="customer-phone" type="tel" autoComplete="tel" maxLength={50} value={form.phone} onChange={event => setForm(current => ({ ...current, phone: event.target.value }))} className={inputClass} /></div>
            <div className="sm:col-span-2"><label htmlFor="customer-address" className="mb-1 block text-sm font-medium">Address</label><textarea id="customer-address" autoComplete="street-address" maxLength={255} rows={2} value={form.address} onChange={event => setForm(current => ({ ...current, address: event.target.value }))} className={inputClass} /></div>
          </div>
          <div className="flex flex-wrap gap-3"><button type="submit" disabled={saving} className="rounded-lg bg-blue-600 px-5 py-2 font-medium text-white hover:bg-blue-700">{saving ? 'Saving…' : creating ? 'Create customer' : 'Save changes'}</button><button type="button" disabled={saving} onClick={closeForm} className="rounded-lg border border-slate-300 px-5 py-2 font-medium hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800">Cancel</button></div>
        </form>
      </section>}

      {detailLoading && <p role="status" className={cardClass}>Loading customer details…</p>}
      {detailError && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800 dark:bg-red-950 dark:text-red-200">{detailError}</p>}
      {selected && <section aria-labelledby="customer-details-title" className={`${cardClass} space-y-5`}>
        <div className="flex flex-wrap items-start justify-between gap-3"><div><div className="flex flex-wrap items-center gap-2"><h3 id="customer-details-title" className="text-xl font-semibold">{selected.name}</h3><span className="rounded-full bg-blue-50 px-2.5 py-1 text-xs font-medium capitalize text-blue-800 dark:bg-blue-950 dark:text-blue-200">{selected.type}</span>{selected.archived === 1 && <span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-700 dark:bg-slate-800 dark:text-slate-200">Archived · read only</span>}</div><p className="mt-1 text-sm text-slate-500">Customer details</p></div><button type="button" onClick={invalidateDetails} className="rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-700">Close details</button></div>
        <dl className="grid gap-4 sm:grid-cols-2"><div><dt className="text-sm text-slate-500">Email</dt><dd className="mt-1 break-words">{selected.email || 'Not provided'}</dd></div><div><dt className="text-sm text-slate-500">Phone</dt><dd className="mt-1 break-words">{selected.phone || 'Not provided'}</dd></div><div className="sm:col-span-2"><dt className="text-sm text-slate-500">Address</dt><dd className="mt-1 whitespace-pre-wrap break-words">{selected.address || 'Not provided'}</dd></div></dl>
      </section>}

      <section aria-label="Customer directory" className={`${cardClass} space-y-5`}>
        <div className="flex flex-wrap gap-2" aria-label="Customer status views">
          {(['active', 'archived'] as const).map(item => <button type="button" key={item} aria-pressed={view === item} onClick={() => changeView(item)} className={`rounded-lg px-4 py-2 text-sm font-medium capitalize ${view === item ? 'bg-blue-600 text-white' : 'border border-slate-300 hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800'}`}>{item}</button>)}
        </div>
        <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_12rem_auto] sm:items-end">
          <div><label htmlFor="customer-search" className="mb-1 block text-sm font-medium">Search customers</label><input id="customer-search" type="search" value={searchInput} placeholder="Search by name" onChange={event => { invalidateDetails(); setSearchInput(event.target.value); setSearch(event.target.value); setPage(1); }} className={inputClass} /></div>
          <div><label htmlFor="customer-type-filter" className="mb-1 block text-sm font-medium">Customer type</label><select id="customer-type-filter" value={typeFilter} onChange={event => { invalidateDetails(); setTypeFilter(event.target.value as typeof typeFilter); setPage(1); }} className={inputClass}><option value="all">All types</option><option value="individual">Individuals</option><option value="company">Companies</option></select></div>
          <button type="button" onClick={() => { invalidateDetails(); setSearchInput(''); setSearch(''); setTypeFilter('all'); setPage(1); }} className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800">Clear filters</button>
        </div>
        {loadError && <div className="rounded-lg border border-red-200 bg-red-50 p-4 dark:border-red-900 dark:bg-red-950"><p role="alert" className="text-sm text-red-800 dark:text-red-200">{loadError}</p><button type="button" onClick={() => setRefreshVersion(version => version + 1)} className="mt-3 rounded-lg bg-blue-600 px-4 py-2 text-sm text-white">Retry</button></div>}
        {loading && <p role="status" className="py-8 text-center text-slate-500">Loading customers…</p>}
        {!loading && !loadError && !businessMissing && customers.length === 0 && <div className="py-10 text-center"><h3 className="font-semibold">{view === 'archived' ? 'No archived customers' : search ? 'No customers match your search' : 'No customers yet'}</h3><p className="mt-2 text-sm text-slate-500">{view === 'archived' ? 'Archived customer records will appear here.' : search ? 'Try a different name or clear your search.' : 'Create a customer to get started.'}</p>{view === 'active' && !search && <button type="button" onClick={beginCreate} className="mt-4 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white">Add customer</button>}</div>}
        {!loading && !loadError && customers.length === 0 && typeFilter !== 'all' && <p className="py-8 text-center text-sm text-slate-500">No {typeFilter === 'company' ? 'company' : 'individual'} customers match this view. Clear the type filter to see all customers.</p>}
        {!loading && !loadError && visibleCustomers.length > 0 && <>
          <div className="overflow-x-auto"><table className="w-full min-w-[700px] text-left text-sm"><caption className="sr-only">{view === 'active' ? 'Active' : 'Archived'} customers</caption><thead className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-500 dark:border-slate-800"><tr><th scope="col" className="px-3 py-3">Name</th><th scope="col" className="px-3 py-3">Type</th><th scope="col" className="px-3 py-3">Email</th><th scope="col" className="px-3 py-3">Phone</th><th scope="col" className="px-3 py-3">Actions</th></tr></thead><tbody className="divide-y divide-slate-100 dark:divide-slate-800">{visibleCustomers.map(customer => <tr key={customer.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/60"><th scope="row" className="px-3 py-4 font-medium">{customer.name}</th><td className="px-3 py-4 capitalize">{customer.type}</td><td className="max-w-52 break-words px-3 py-4">{customer.email || '—'}</td><td className="px-3 py-4">{customer.phone || '—'}</td><td className="px-3 py-4"><div className="flex flex-wrap gap-2"><button type="button" onClick={() => void showDetails(customer)} className="rounded-md px-2 py-1 font-medium text-blue-700 underline underline-offset-2 dark:text-blue-300">View</button>{view === 'active' && <button type="button" onClick={() => beginEdit(customer)} className="rounded-md px-2 py-1 font-medium text-blue-700 underline underline-offset-2 dark:text-blue-300">Edit</button>}{view === 'active' && canArchive && <button type="button" onClick={() => void archiveCustomer(customer)} className="rounded-md px-2 py-1 font-medium text-slate-700 underline underline-offset-2 hover:text-red-700 dark:text-slate-300 dark:hover:text-red-300">Archive</button>}</div></td></tr>)}</tbody></table></div>
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-4 dark:border-slate-800"><p className="text-sm text-slate-500">Page {page} of {pageCount} · {total} matching {total === 1 ? 'customer' : 'customers'}</p><div className="flex gap-2"><button type="button" disabled={page <= 1 || loading} onClick={() => { invalidateDetails(); setPage(current => Math.max(1, current - 1)); }} className="rounded-lg border border-slate-300 px-3 py-2 text-sm disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700">Previous</button><button type="button" disabled={loading || page >= pageCount} onClick={() => { invalidateDetails(); setPage(current => Math.min(pageCount, current + 1)); }} className="rounded-lg border border-slate-300 px-3 py-2 text-sm disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700">Next</button></div></div>
        </>}
      </section>
    </div>
  );
}
