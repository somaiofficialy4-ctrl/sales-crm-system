import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { createLatestRequestGate } from '../lib/latestRequest';
import type { AuthUser } from '../lib/auth';

const pageSize = 20;
const inputClass = 'w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100';
const cardClass = 'rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900';
type LeadStatus = 'new' | 'contacted' | 'qualified' | 'converted' | 'lost';
type Lead = { id: string; title: string; status: LeadStatus; customer_id: string | null; assigned_user_id: string | null; archived: number; created_at: string; updated_at: string };
type Customer = { id: string; name: string; archived: number };
type AssignableUser = { id: string; email: string; role: string };
type LeadListResponse = { leads: Lead[]; page: number; pageCount: number; total: number };
type ArchiveView = 'active' | 'archived';
type LeadForm = { title: string; status: LeadStatus; customer_id: string; assigned_user_id: string };
const blankForm: LeadForm = { title: '', status: 'new', customer_id: '', assigned_user_id: '' };

const statuses: LeadStatus[] = ['new', 'contacted', 'qualified', 'converted', 'lost'];

function formatTimestamp(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(date);
}

export default function Leads({ user }: { user: AuthUser }) {
  const [leads, setLeads] = useState<Lead[]>([]);
  const [customers, setCustomers] = useState<Map<string, Customer>>(new Map());
  const [customerOptions, setCustomerOptions] = useState<Customer[]>([]);
  const [filterCustomers, setFilterCustomers] = useState<Customer[]>([]);
  const [users, setUsers] = useState<Map<string, AssignableUser>>(new Map());
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<'all' | LeadStatus>('all');
  const [customerFilter, setCustomerFilter] = useState('all');
  const [assignedUserFilter, setAssignedUserFilter] = useState('all');
  const [view, setView] = useState<ArchiveView>('active');
  const [page, setPage] = useState(1);
  const [pageCount, setPageCount] = useState(1);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [refreshVersion, setRefreshVersion] = useState(0);
  const [form, setForm] = useState<LeadForm>(blankForm);
  const [formOpen, setFormOpen] = useState(false);
  const [customerOptionsLoading, setCustomerOptionsLoading] = useState(false);
  const [customerOptionsError, setCustomerOptionsError] = useState('');
  const [editingLead, setEditingLead] = useState<Lead | null>(null);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [formError, setFormError] = useState('');
  const [success, setSuccess] = useState('');
  const [archivingLead, setArchivingLead] = useState<Lead | null>(null);
  const [archiveError, setArchiveError] = useState('');
  const [archiving, setArchiving] = useState(false);
  const archivingRef = useRef(false);
  const requestGate = useRef(createLatestRequestGate());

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
        if (customerFilter !== 'all') params.set('customerId', customerFilter);
        if (assignedUserFilter !== 'all') params.set('assignedUserId', assignedUserFilter);

        const response = await fetch(`/api/leads?${params}`, { credentials: 'same-origin', cache: 'no-store', signal: controller.signal });
        if (!isCurrent()) return;
        if (!response.ok) {
          if (response.status === 401) throw new Error('Your session has expired. Sign in again.');
          if (response.status === 400) {
            const body = await response.json() as { error?: string };
            if (!isCurrent()) return;
            if (body.error === 'Business not configured') throw new Error('Set up your business profile before viewing leads.');
          }
          throw new Error('Unable to load leads. Please try again.');
        }
        const data = await response.json() as LeadListResponse;
        if (!isCurrent()) return;

        const userRequest = fetch('/api/users/assignable', { credentials: 'same-origin', cache: 'no-store', signal: controller.signal })
          .then(async result => result.ok ? await result.json() as { users: AssignableUser[] } : null)
          .catch(() => null);
        const customerIds = [...new Set(data.leads.flatMap(lead => lead.customer_id ? [lead.customer_id] : []))];
        const customerRequests = customerIds.map(async id => {
          const result = await fetch(`/api/customers/${encodeURIComponent(id)}`, { credentials: 'same-origin', cache: 'no-store', signal: controller.signal });
          if (!result.ok) return null;
          return await result.json() as Customer;
        });
        const [userData, customerResults] = await Promise.all([userRequest, Promise.allSettled(customerRequests)]);
        if (!isCurrent()) return;
        const customerMap = new Map<string, Customer>();
        customerResults.forEach(result => {
          if (result.status === 'fulfilled' && result.value) customerMap.set(result.value.id, result.value);
        });
        setLeads(data.leads);
        setCustomers(customerMap);
        setFilterCustomers(current => {
          const options = new Map(current.map(customer => [customer.id, customer]));
          customerMap.forEach((customer, id) => options.set(id, customer));
          return [...options.values()].sort((a, b) => a.name.localeCompare(b.name));
        });
        if (userData) {
          setUsers(new Map(userData.users.map(user => [user.id, user])));
        }
        setPageCount(data.pageCount);
        setTotal(data.total);
        if (data.page !== page) setPage(data.page);
      } catch (loadError) {
        if (loadError instanceof DOMException && loadError.name === 'AbortError') return;
        if (!isCurrent()) return;
        setError(loadError instanceof Error ? loadError.message : 'Unable to load leads. Please try again.');
        setLeads([]);
      } finally {
        if (isCurrent()) setLoading(false);
      }
    }

    void load();
    return () => {
      controller.abort();
      requestGate.current.invalidate();
    };
  }, [assignedUserFilter, customerFilter, page, refreshVersion, search, status, view]);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setCustomerOptionsLoading(true);
    setCustomerOptionsError('');
    async function loadCustomers() {
      try {
        const userResponse = await fetch('/api/users/assignable', { credentials: 'same-origin', cache: 'no-store', signal: controller.signal });
        if (!userResponse.ok) throw new Error('Unable to load user options.');
        const userData = await userResponse.json() as { users: AssignableUser[] };
        if (active) setUsers(new Map(userData.users.map(assigned => [assigned.id, assigned])));
        const loadCustomerPages = async (archived: '0' | '1') => {
          const firstResponse = await fetch(`/api/customers?archived=${archived}&page=1&limit=100`, { credentials: 'same-origin', cache: 'no-store', signal: controller.signal });
          if (!firstResponse.ok) throw new Error('Unable to load customer options.');
          const first = await firstResponse.json() as { customers: Customer[]; pageCount: number };
          const rows = [...first.customers];
          for (let nextPage = 2; nextPage <= first.pageCount; nextPage += 1) {
            const response = await fetch(`/api/customers?archived=${archived}&page=${nextPage}&limit=100`, { credentials: 'same-origin', cache: 'no-store', signal: controller.signal });
            if (!response.ok) throw new Error('Unable to load customer options.');
            const result = await response.json() as { customers: Customer[] };
            rows.push(...result.customers);
          }
          return rows;
        };
        const [activeCustomers, archivedCustomers] = await Promise.all([loadCustomerPages('0'), loadCustomerPages('1')]);
        if (active) {
          setCustomerOptions(activeCustomers);
          setFilterCustomers([...activeCustomers, ...archivedCustomers].sort((a, b) => a.name.localeCompare(b.name)));
        }
      } catch (loadError) {
        if (active && !(loadError instanceof DOMException && loadError.name === 'AbortError')) setCustomerOptionsError('Unable to refresh association options. Existing selections are preserved. Retry before choosing new associations.');
      } finally {
        if (active) setCustomerOptionsLoading(false);
      }
    }
    void loadCustomers();
    return () => { active = false; controller.abort(); };
  }, [refreshVersion]);

  const archiveDialogRef = useRef<HTMLElement>(null);
  const archiveTriggerRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!archivingLead) return;

    const dialog = archiveDialogRef.current;
    if (!dialog) return;

    const trigger = archiveTriggerRef.current;

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault();
        if (!archivingRef.current) {
          setArchivingLead(null);
          setArchiveError('');
        }
        return;
      }

      if (event.key !== 'Tab' || !dialog) return;

      const controls = Array.from(
        dialog.querySelectorAll<HTMLElement>(
          'button:not(:disabled)'
        )
      );

      if (controls.length === 0) {
        event.preventDefault();
        dialog.focus();
        return;
      }

      const first = controls[0];
      const last = controls[controls.length - 1];

      if (!dialog.contains(document.activeElement)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      } else if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }

    dialog.querySelector<HTMLElement>('button:not(:disabled)')?.focus();
    document.addEventListener('keydown', handleKeyDown);

    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      if (trigger?.isConnected) trigger.focus();
    };
  }, [archivingLead]);

  function openCreate() {
    if (savingRef.current || archivingRef.current) return;
    setForm(blankForm);
    setEditingLead(null);
    setFormOpen(true);
    setFormError('');
    setError('');
    setSuccess('');
  }

  function openEdit(lead: Lead) {
    if (savingRef.current || archivingRef.current || lead.archived) return;
    setForm({ title: lead.title, status: lead.status, customer_id: lead.customer_id ?? '', assigned_user_id: lead.assigned_user_id ?? '' });
    setEditingLead(lead);
    setFormOpen(true);
    setFormError('');
    setError('');
    setSuccess('');
  }

  function closeForm() {
    if (savingRef.current) return;
    setFormOpen(false);
    setEditingLead(null);
    setForm(blankForm);
    setFormError('');
  }

  async function submitForm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (savingRef.current || archivingRef.current) return;
    const title = form.title.trim();
    if (!title || title.length > 255) {
      setFormError('Enter a lead title between 1 and 255 characters.');
      document.getElementById('lead-title')?.focus();
      return;
    }
    savingRef.current = true;
    setSaving(true);
    setFormError('');
    setSuccess('');
    try {
      const payload = { title, status: form.status, customer_id: form.customer_id || null, assigned_user_id: form.assigned_user_id || null };
      const response = await fetch(editingLead ? `/api/leads/${encodeURIComponent(editingLead.id)}` : '/api/leads', {
        method: editingLead ? 'PUT' : 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': user.csrfToken },
        body: JSON.stringify(payload)
      });
      if (response.status === 400) {
        const body = await response.json() as { error?: string };
        if (body.error === 'Business not configured') throw new Error('Set up your business profile before adding leads.');
        if (body.error === 'Customer is unavailable') throw new Error('That customer is no longer available. Select an active customer or clear the customer field.');
        if (body.error === 'Assigned user not found') throw new Error('That assigned user is no longer available. Select another user or clear the assignment.');
        throw new Error('Some lead details are invalid. Review the fields and try again.');
      }
      if (response.status === 401) throw new Error('Your session has expired. Sign in again.');
      if (response.status === 403) throw new Error('Your security token expired or you are not authorized. Refresh and try again.');
      if (response.status === 404) throw new Error('This lead could not be found. Refresh the list and try again.');
      if (response.status === 409) throw new Error('This lead is archived and cannot be changed.');
      if (!response.ok) throw new Error('Unable to save this lead. Please try again.');
      setFormOpen(false);
      setEditingLead(null);
      setForm(blankForm);
      setPage(1);
      setSuccess(editingLead ? 'Lead updated successfully.' : 'Lead created successfully.');
      setRefreshVersion(version => version + 1);
    } catch (saveError) {
      setFormError(saveError instanceof Error ? saveError.message : 'Unable to save this lead.');
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  async function archiveLead() {
    if (!archivingLead || archivingLead.archived || archivingRef.current || savingRef.current) return;
    archivingRef.current = true;
    setArchiving(true);
    setArchiveError('');
    try {
      const response = await fetch(`/api/leads/${encodeURIComponent(archivingLead.id)}/archive`, {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': user.csrfToken },
        body: '{}'
      });
      if (response.status === 401) throw new Error('Your session has expired. Sign in again.');
      if (response.status === 403) throw new Error('You are not authorized to archive leads, or your security token expired. Refresh and try again.');
      if (response.status === 404) throw new Error('This lead could not be found. Refresh the list and try again.');
      if (response.status === 409) throw new Error('This lead is already archived. Refresh the list.');
      if (!response.ok) throw new Error('Unable to archive this lead. Please try again.');
      const title = archivingLead.title;
      setArchivingLead(null);
      setSuccess(`“${title}” was archived.`);
      setRefreshVersion(version => version + 1);
    } catch (archiveFailure) {
      setArchiveError(archiveFailure instanceof Error ? archiveFailure.message : 'Unable to archive this lead.');
    } finally {
      archivingRef.current = false;
      setArchiving(false);
    }
  }

  function changeFilter(update: () => void) {
    if (savingRef.current || archivingRef.current) return;
    update();
    setPage(1);
  }

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      <header>
        <p className="text-sm font-semibold uppercase tracking-wide text-blue-600">Relationships</p>
        <h2 className="mt-1 text-3xl font-bold">Leads</h2>
        <p className="mt-2 text-slate-500">Track prospective customers and their progress.</p>
        {view === 'active' && <button type="button" onClick={openCreate} disabled={saving || archiving} className="mt-4 rounded-lg bg-blue-600 px-4 py-2.5 font-medium text-white hover:bg-blue-700">Add lead</button>}
      </header>

      {success && <p role="status" className="rounded-lg border border-green-200 bg-green-50 p-3 text-sm text-green-800 dark:border-green-900 dark:bg-green-950 dark:text-green-200">{success}</p>}

      {formOpen && <section aria-labelledby="lead-form-title" className={`${cardClass} space-y-5`}>
        <div><h3 id="lead-form-title" className="text-xl font-semibold">{editingLead ? 'Edit lead' : 'Create lead'}</h3><p className="mt-1 text-sm text-slate-500">Title is required. Customer and assigned user are optional.</p></div>
        <form onSubmit={submitForm} noValidate className="space-y-5">
          {formError && <p id="lead-form-error" role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800 dark:bg-red-950 dark:text-red-200">{formError}</p>}
          {customerOptionsError && <p role="status" className="text-sm text-amber-700 dark:text-amber-300">{customerOptionsError}</p>}
          <div className="grid gap-5 sm:grid-cols-2">
            <div><label htmlFor="lead-title" className="mb-1 block text-sm font-medium">Title <span aria-hidden="true">*</span></label><input id="lead-title" disabled={saving || archiving} autoComplete="off" maxLength={255} required value={form.title} onChange={event => { setFormError(''); setForm(current => ({ ...current, title: event.target.value })); }} className={inputClass} aria-invalid={Boolean(formError && !form.title.trim())} aria-describedby={formError ? 'lead-form-error' : undefined} /></div>
            <div><label htmlFor="lead-form-status" className="mb-1 block text-sm font-medium">Status <span aria-hidden="true">*</span></label><select id="lead-form-status" disabled={saving || archiving} value={form.status} onChange={event => setForm(current => ({ ...current, status: event.target.value as LeadStatus }))} className={inputClass}>{statuses.map(item => <option key={item} value={item}>{item[0].toUpperCase() + item.slice(1)}</option>)}</select></div>
            <div><label htmlFor="lead-customer" className="mb-1 block text-sm font-medium">Customer</label><select id="lead-customer" value={form.customer_id} disabled={customerOptionsLoading || saving || archiving} onChange={event => setForm(current => ({ ...current, customer_id: event.target.value }))} className={inputClass}><option value="">No customer</option>{editingLead?.customer_id && !customerOptions.some(customer => customer.id === editingLead.customer_id) && <option value={editingLead.customer_id}>{customers.get(editingLead.customer_id)?.name ?? 'Unknown customer'} (archived historical association)</option>}{customerOptions.map(customer => <option key={customer.id} value={customer.id}>{customer.name}</option>)}</select><p className="mt-1 text-xs text-slate-500">Archived historical customers can be retained or cleared, but not newly selected.</p></div>
            <div><label htmlFor="lead-assignee" className="mb-1 block text-sm font-medium">Assigned user</label><select id="lead-assignee" disabled={saving || archiving} value={form.assigned_user_id} onChange={event => setForm(current => ({ ...current, assigned_user_id: event.target.value }))} className={inputClass}><option value="">Unassigned</option>{editingLead?.assigned_user_id && !users.has(editingLead.assigned_user_id) && <option value={editingLead.assigned_user_id}>Unknown user (current assignment)</option>}{[...users.values()].map(assigned => <option key={assigned.id} value={assigned.id}>{assigned.email} ({assigned.role})</option>)}</select></div>
          </div>
          <div className="flex flex-wrap gap-3"><button type="submit" disabled={saving || archiving} className="rounded-lg bg-blue-600 px-5 py-2 font-medium text-white hover:bg-blue-700">{saving ? 'Saving…' : editingLead ? 'Save changes' : 'Create lead'}</button><button type="button" disabled={saving} onClick={closeForm} className="rounded-lg border border-slate-300 px-5 py-2 font-medium hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800">Cancel</button></div>
        </form>
      </section>}

      {archiveError && !archivingLead && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900 dark:bg-red-950 dark:text-red-200">{archiveError}</p>}
      {archivingLead && <div className="fixed inset-0 z-50 grid place-items-center bg-slate-950/60 p-4" ><section ref={archiveDialogRef} tabIndex={-1} role="alertdialog" aria-modal="true" aria-labelledby="archive-lead-title" aria-describedby="archive-lead-description" className={`${cardClass} w-full max-w-lg shadow-xl`}><h3 id="archive-lead-title" className="text-xl font-semibold">Archive lead?</h3><p id="archive-lead-description" className="mt-2 text-sm text-slate-600 dark:text-slate-300">Archive “{archivingLead.title}”? This lead will remain available in the archived view and can no longer be edited.</p>{archiveError && <p role="alert" className="mt-3 text-sm text-red-700 dark:text-red-300">{archiveError}</p>}<div className="mt-5 flex flex-wrap justify-end gap-3"><button type="button" disabled={archiving} onClick={() => { setArchivingLead(null); setArchiveError(''); }} className="rounded-lg border border-slate-300 px-4 py-2 font-medium dark:border-slate-700">Cancel</button><button type="button" disabled={archiving} onClick={() => void archiveLead()} className="rounded-lg bg-red-600 px-4 py-2 font-medium text-white hover:bg-red-700">{archiving ? 'Archiving…' : 'Archive lead'}</button></div></section></div>}

      <section aria-label="Lead directory" className={`${cardClass} space-y-5`}>
        <div className="flex flex-wrap gap-2" aria-label="Lead archive views">
          {(['active', 'archived'] as const).map(item => <button key={item} type="button" aria-pressed={view === item} onClick={() => changeFilter(() => setView(item))} className={`rounded-lg px-4 py-2 text-sm font-medium capitalize ${view === item ? 'bg-blue-600 text-white' : 'border border-slate-300 hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800'}`}>{item}</button>)}
        </div>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5 lg:items-end">
          <div><label htmlFor="lead-search" className="mb-1 block text-sm font-medium">Search leads</label><input id="lead-search" maxLength={255} disabled={saving || archiving} type="search" value={search} placeholder="Search by title" onChange={event => changeFilter(() => setSearch(event.target.value))} className={inputClass} /></div>
          <div><label htmlFor="lead-status" className="mb-1 block text-sm font-medium">Status</label><select id="lead-status" disabled={saving || archiving} value={status} onChange={event => changeFilter(() => setStatus(event.target.value as typeof status))} className={inputClass}><option value="all">All statuses</option>{statuses.map(item => <option key={item} value={item}>{item[0].toUpperCase() + item.slice(1)}</option>)}</select></div>
          <div><label htmlFor="lead-customer-filter" className="mb-1 block text-sm font-medium">Customer</label><select id="lead-customer-filter" disabled={saving || archiving} value={customerFilter} onChange={event => changeFilter(() => setCustomerFilter(event.target.value))} className={inputClass}><option value="all">All customers</option>{filterCustomers.map(customer => <option key={customer.id} value={customer.id}>{customer.name}{customer.archived ? ' (archived)' : ''}</option>)}</select></div>
          <div><label htmlFor="lead-assignee-filter" className="mb-1 block text-sm font-medium">Assigned user</label><select id="lead-assignee-filter" disabled={saving || archiving} value={assignedUserFilter} onChange={event => changeFilter(() => setAssignedUserFilter(event.target.value))} className={inputClass}><option value="all">All users</option>{[...users.values()].map(assigned => <option key={assigned.id} value={assigned.id}>{assigned.email}</option>)}</select></div>
          <button type="button" disabled={saving || archiving} onClick={() => changeFilter(() => { setSearch(''); setStatus('all'); setCustomerFilter('all'); setAssignedUserFilter('all'); })} className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800">Clear filters</button>
        </div>
        {error && <div className="rounded-lg border border-red-200 bg-red-50 p-4 dark:border-red-900 dark:bg-red-950"><p role="alert" className="text-sm text-red-800 dark:text-red-200">{error}</p><button type="button" onClick={() => setRefreshVersion(value => value + 1)} className="mt-3 rounded-lg bg-blue-600 px-4 py-2 text-sm text-white">Retry</button></div>}
        {loading && <p role="status" className="py-8 text-center text-slate-500">Loading leads…</p>}
        {!loading && !error && leads.length === 0 && <div className="py-10 text-center"><h3 className="font-semibold">{search ? 'No leads match your search' : status !== 'all' ? `No ${status} leads` : customerFilter !== 'all' || assignedUserFilter !== 'all' ? 'No leads match these filters' : view === 'archived' ? 'No archived leads' : 'No leads yet'}</h3><p className="mt-2 text-sm text-slate-500">{search || status !== 'all' || customerFilter !== 'all' || assignedUserFilter !== 'all' ? 'Try changing or clearing the filters.' : view === 'archived' ? 'Archived lead records will appear here.' : 'Leads will appear here when added.'}</p></div>}
        {!loading && !error && leads.length > 0 && <>
          <div className="overflow-x-auto"><table className="w-full min-w-[920px] text-left text-sm"><caption className="sr-only">{view === 'active' ? 'Active' : 'Archived'} leads</caption><thead className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-500 dark:border-slate-800"><tr><th scope="col" className="px-3 py-3">Title</th><th scope="col" className="px-3 py-3">Actions</th><th scope="col" className="px-3 py-3">Status</th><th scope="col" className="px-3 py-3">Customer</th><th scope="col" className="px-3 py-3">Assigned user</th><th scope="col" className="px-3 py-3">Created</th><th scope="col" className="px-3 py-3">Updated</th></tr></thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">{leads.map(lead => {
              const customer = lead.customer_id ? customers.get(lead.customer_id) : undefined;
              const assignedUser = lead.assigned_user_id ? users.get(lead.assigned_user_id) : undefined;
              return <tr key={lead.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/60"><th scope="row" className="max-w-xs break-words px-3 py-4 font-medium">{lead.title}{lead.archived === 1 && <span className="ml-2 text-xs text-slate-500">Archived · read only</span>}</th><td className="px-3 py-4"><div className="flex flex-wrap gap-2">{lead.archived === 0 && <button type="button" onClick={() => openEdit(lead)} disabled={saving || archiving} className="rounded-md px-2 py-1 font-medium text-blue-700 underline underline-offset-2 dark:text-blue-300">Edit</button>}{lead.archived === 0 && (user.role === 'admin' || user.role === 'manager') && <button type="button" disabled={saving || archiving} onClick={event => { if (savingRef.current || archivingRef.current) return; archiveTriggerRef.current = event.currentTarget; setArchiveError(''); setArchivingLead(lead); }} className="rounded-md px-2 py-1 font-medium text-slate-700 underline underline-offset-2 hover:text-red-700 dark:text-slate-300 dark:hover:text-red-300">Archive</button>}</div></td><td className="px-3 py-4"><span className="rounded-full bg-blue-50 px-2.5 py-1 text-xs font-medium capitalize text-blue-800 dark:bg-blue-950 dark:text-blue-200">{lead.status}</span></td><td className="px-3 py-4">{!lead.customer_id ? '—' : customer ? <>{customer.name}{customer.archived === 1 && <span className="ml-2 text-xs text-amber-700 dark:text-amber-300">Archived</span>}</> : 'Unknown customer'}</td><td className="px-3 py-4">{!lead.assigned_user_id ? 'Unassigned' : assignedUser?.email ?? 'Unknown user'}</td><td className="whitespace-nowrap px-3 py-4">{formatTimestamp(lead.created_at)}</td><td className="whitespace-nowrap px-3 py-4">{formatTimestamp(lead.updated_at)}</td></tr>;
            })}</tbody>
          </table></div>
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-4 dark:border-slate-800"><p className="text-sm text-slate-500">Page {page} of {pageCount} · {total} matching {total === 1 ? 'lead' : 'leads'}</p><div className="flex gap-2"><button type="button" disabled={page <= 1 || loading || saving || archiving} onClick={() => setPage(current => Math.max(1, current - 1))} className="rounded-lg border border-slate-300 px-3 py-2 text-sm disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700">Previous</button><button type="button" disabled={loading || page >= pageCount || saving || archiving} onClick={() => setPage(current => Math.min(pageCount, current + 1))} className="rounded-lg border border-slate-300 px-3 py-2 text-sm disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700">Next</button></div></div>
        </>}
      </section>
    </div>
  );
}
