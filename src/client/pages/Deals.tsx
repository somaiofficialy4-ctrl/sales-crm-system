import { currencyCodes } from '../../shared/currency';
import { parseAmountMajor, amountMinorToMajorInput, formatAmount } from '../../shared/money';
export { parseAmountMajor, formatAmount } from '../../shared/money';
import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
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
type DealForm = { title: string; amount_major: string; currency: string; status: DealStatus; customer_id: string; lead_id: string; assigned_user_id: string };
type DealMutation = { title?: string; amount_minor?: number; currency?: string; status?: DealStatus; customer_id?: string | null; lead_id?: string | null; assigned_user_id?: string | null };
type DealOptionResponse<T> = { customers?: T[]; leads?: T[]; page?: number; pageCount?: number };
const blankForm: DealForm = { title: '', amount_major: '', currency: 'USD', status: 'open', customer_id: '', lead_id: '', assigned_user_id: '' };
const dealStatuses: DealStatus[] = ['open', 'won', 'lost'];

function formatTimestamp(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(date);
}

export default function Deals({ user }: { user: AuthUser }) {
  const [deals, setDeals] = useState<Deal[]>([]);
  const [customers, setCustomers] = useState<Map<string, Customer>>(new Map());
  const [leads, setLeads] = useState<Map<string, Lead>>(new Map());
  const [users, setUsers] = useState<Map<string, AssignableUser>>(new Map());
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<'all' | DealStatus>('all');
  const [customerFilter, setCustomerFilter] = useState('all');
  const [leadFilter, setLeadFilter] = useState('all');
  const [assignedUserFilter, setAssignedUserFilter] = useState('all');
  const [view, setView] = useState<ArchiveView>('active');
  const [mode, setMode] = useState<'list' | 'kanban'>('list');
  const [movingId, setMovingId] = useState<string | null>(null);
  const movingRef = useRef(false);
  const [moveError, setMoveError] = useState('');
  const [page, setPage] = useState(1);
  const [pageCount, setPageCount] = useState(1);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [refreshVersion, setRefreshVersion] = useState(0);
  const [form, setForm] = useState<DealForm>(blankForm);
  const [formOpen, setFormOpen] = useState(false);
  const [editingDeal, setEditingDeal] = useState<Deal | null>(null);
  const [formError, setFormError] = useState('');
  const [success, setSuccess] = useState('');
  const [saving, setSaving] = useState(false);
  const [optionsLoading, setOptionsLoading] = useState(false);
  const [optionsError, setOptionsError] = useState('');
  const [customerOptions, setCustomerOptions] = useState<Customer[]>([]);
  const [leadOptions, setLeadOptions] = useState<Lead[]>([]);
  const [assignableUsers, setAssignableUsers] = useState<AssignableUser[]>([]);
  const [filterCustomers, setFilterCustomers] = useState<Customer[]>([]);
  const [filterLeads, setFilterLeads] = useState<Lead[]>([]);
  const [archivingDeal, setArchivingDeal] = useState<Deal | null>(null);
  const [archiveError, setArchiveError] = useState('');
  const [archiving, setArchiving] = useState(false);
  const savingRef = useRef(false);
  const archivingRef = useRef(false);
  const archiveDialogRef = useRef<HTMLElement>(null);
  const archiveTriggerRef = useRef<HTMLElement | null>(null);
  const requestGate = useRef(createLatestRequestGate());

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setOptionsLoading(true);
    setOptionsError('');
    async function loadOptions() {
      try {
        const loadPages = async <T extends Customer | Lead>(endpoint: 'customers' | 'leads', archived: '0' | '1') => {
          const rows: T[] = [];
          let currentPage = 1;
          let hasMore = true;
          while (hasMore) {
            const response = await fetch(`/api/${endpoint}?archived=${archived}&page=${currentPage}&limit=100`, { credentials: 'same-origin', cache: 'no-store', signal: controller.signal });
            if (!response.ok) throw new Error('Unable to load deal associations. Retry before selecting related records.');
            const data = await response.json() as DealOptionResponse<T> & { customers?: Customer[]; leads?: Lead[] };
            rows.push(...(endpoint === 'customers' ? data.customers ?? [] : data.leads ?? []) as T[]);
            hasMore = currentPage < (data.pageCount ?? 1);
            currentPage += 1;
          }
          return rows;
        };
        const [activeCustomers, archivedCustomers, activeLeads, archivedLeads, userResponse] = await Promise.all([
          loadPages<Customer>('customers', '0'), loadPages<Customer>('customers', '1'),
          loadPages<Lead>('leads', '0'), loadPages<Lead>('leads', '1'),
          fetch('/api/users/assignable', { credentials: 'same-origin', cache: 'no-store', signal: controller.signal })
        ]);
        if (!userResponse.ok) throw new Error('Unable to load deal associations. Retry before selecting related records.');
        const userData = await userResponse.json() as { users: AssignableUser[] };
        if (!active) return;
        setCustomerOptions(activeCustomers);
        setLeadOptions(activeLeads);
        setFilterCustomers([...activeCustomers, ...archivedCustomers].sort((a, b) => a.name.localeCompare(b.name)));
        setFilterLeads([...activeLeads, ...archivedLeads].sort((a, b) => a.title.localeCompare(b.title)));
        setAssignableUsers(userData.users);
      } catch (loadError) {
        if (active && !(loadError instanceof DOMException && loadError.name === 'AbortError')) setOptionsError(loadError instanceof Error ? loadError.message : 'Unable to load deal associations.');
      } finally {
        if (active) setOptionsLoading(false);
      }
    }
    void loadOptions();
    return () => { active = false; controller.abort(); };
  }, []);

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
        if (leadFilter !== 'all') params.set('leadId', leadFilter);
        if (assignedUserFilter !== 'all') params.set('assignedUserId', assignedUserFilter);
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
  }, [assignedUserFilter, customerFilter, leadFilter, page, refreshVersion, search, status, view]);

  const archiveDialogTriggerRef = archiveTriggerRef;

  useEffect(() => {
    if (!archivingDeal) return;
    const dialog = archiveDialogRef.current;
    if (!dialog) return;
    const activeDialog: HTMLElement = dialog;
    const trigger = archiveDialogTriggerRef.current;
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault();
        if (!archivingRef.current) { setArchivingDeal(null); setArchiveError(''); }
        return;
      }
      if (event.key !== 'Tab') return;
      const controls = Array.from(activeDialog.querySelectorAll<HTMLElement>('button:not(:disabled)'));
      if (!controls.length) { event.preventDefault(); activeDialog.focus(); return; }
      const first = controls[0];
      const last = controls[controls.length - 1];
      if (!activeDialog.contains(document.activeElement)) { event.preventDefault(); (event.shiftKey ? last : first).focus(); }
      else if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    }
    dialog.querySelector<HTMLElement>('button:not(:disabled)')?.focus();
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      if (trigger?.isConnected) trigger.focus();
    };
  }, [archivingDeal]);

  function openCreate() {
    if (savingRef.current || archivingRef.current) return;
    setSuccess('');
    setFormError('');
    setEditingDeal(null);
    setForm(blankForm);
    setFormOpen(true);
  }

  function openEdit(deal: Deal) {
    if (savingRef.current || archivingRef.current || deal.archived) return;
    setSuccess('');
    setFormError('');
    setEditingDeal(deal);
    setForm({
      title: deal.title,
      amount_major: amountMinorToMajorInput(deal.amount_minor, deal.currency),
      currency: deal.currency,
      status: deal.status,
      customer_id: deal.customer_id ?? '',
      lead_id: deal.lead_id ?? '',
      assigned_user_id: deal.assigned_user_id ?? ''
    });
    setFormOpen(true);
  }

  async function archiveDeal() {
    if (!archivingDeal || archivingDeal.archived || archivingRef.current || savingRef.current) return;
    archivingRef.current = true;
    setArchiving(true);
    setArchiveError('');
    try {
      const response = await fetch(`/api/deals/${encodeURIComponent(archivingDeal.id)}/archive`, {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': user.csrfToken },
        body: '{}'
      });
      if (response.status === 401) throw new Error('Your session has expired. Sign in again.');
      if (response.status === 403) throw new Error('You are not authorized to archive deals, or your security token expired. Refresh and try again.');
      if (response.status === 404) throw new Error('This deal could not be found. Refresh the list and try again.');
      if (response.status === 409) throw new Error('This deal is already archived. Refresh the list.');
      if (!response.ok) throw new Error('Unable to archive this deal. Please try again.');
      setArchivingDeal(null);
      setSuccess('Deal archived.');
      setRefreshVersion(version => version + 1);
    } catch (archiveFailure) {
      setArchiveError(archiveFailure instanceof Error ? archiveFailure.message : 'Unable to archive this deal.');
    } finally {
      archivingRef.current = false;
      setArchiving(false);
    }
  }

  async function moveDeal(deal: Deal, next: DealStatus) {
    if (movingRef.current || savingRef.current || archivingRef.current || deal.status === next || deal.archived === 1) return;
    setMoveError('');
    setSuccess('');
    movingRef.current = true;
    setMovingId(deal.id);
    try {
      const response = await fetch(`/api/deals/${encodeURIComponent(deal.id)}`, {
        method: 'PUT',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': user.csrfToken },
        body: JSON.stringify({ status: next })
      });
      if (response.status === 401) throw new Error('Your session has expired. Sign in again.');
      if (response.status === 403) throw new Error('Your security token expired or you are not authorized. Refresh and try again.');
      if (response.status === 404) throw new Error('This deal could not be found. Refresh the list.');
      if (response.status === 409) throw new Error('This deal is archived and cannot be changed.');
      if (!response.ok) throw new Error('Unable to move this deal. Please try again.');
      setDeals(current => current.map(d => d.id === deal.id ? { ...d, status: next } : d));
      setSuccess(`Deal moved to ${next}.`);
      setRefreshVersion(v => v + 1);
    } catch (err) {
      setMoveError(err instanceof Error ? err.message : 'Unable to move this deal.');
    } finally {
      movingRef.current = false;
      setMovingId(null);
    }
  }

  function closeForm() {
    if (savingRef.current) return;
    setFormOpen(false);
    setEditingDeal(null);
    setFormError('');
  }

  async function submitForm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (savingRef.current) return;
    const title = form.title.trim();
    if (!title || title.length > 255) {
      setFormError('Enter a deal title between 1 and 255 characters.');
      document.getElementById('deal-title')?.focus();
      return;
    }
    const amountMinor = parseAmountMajor(form.amount_major, form.currency);
    if (amountMinor === null) {
      setFormError('Enter a valid nonnegative amount using the selected currency precision.');
      document.getElementById('deal-amount')?.focus();
      return;
    }
    savingRef.current = true;
    setSaving(true);
    setFormError('');
    setSuccess('');
    try {
      // PUT sends all editable values; omitted historical associations are kept selectable below.
      const payload: DealMutation = {
        title, amount_minor: amountMinor, currency: form.currency, status: form.status,
        customer_id: form.customer_id || null, lead_id: form.lead_id || null,
        assigned_user_id: form.assigned_user_id || null
      };
      const response = await fetch(editingDeal ? `/api/deals/${encodeURIComponent(editingDeal.id)}` : '/api/deals', {
        method: editingDeal ? 'PUT' : 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': user.csrfToken },
        body: JSON.stringify(payload)
      });
      if (response.status === 400) {
        const body = await response.json() as { error?: string };
        if (body.error === 'Business not configured') throw new Error('Set up your business profile before saving deals.');
        throw new Error('Some deal details are invalid or an associated record is unavailable. Review the form and try again.');
      }
      if (response.status === 401) throw new Error('Your session has expired. Sign in again.');
      if (response.status === 403) throw new Error('Your security token expired or you are not authorized. Refresh and try again.');
      if (response.status === 404) throw new Error('This deal could not be found. Refresh the list and try again.');
      if (response.status === 409) throw new Error('This deal is archived and cannot be changed.');
      if (!response.ok) throw new Error('Unable to save this deal. Please try again.');
      setFormOpen(false);
      setEditingDeal(null);
      setForm(blankForm);
      setPage(1);
      setSuccess(editingDeal ? 'Deal updated successfully.' : 'Deal created successfully.');
      setRefreshVersion(version => version + 1);
    } catch (saveError) {
      setFormError(saveError instanceof Error ? saveError.message : 'Unable to save this deal.');
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  function updateForm(update: (current: DealForm) => DealForm) {
    setSuccess('');
    setFormError('');
    setForm(update);
  }

  function changeFilter(update: () => void) {
    setSuccess('');
    update();
    setPage(1);
  }

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      <header>
        <p className="text-sm font-semibold uppercase tracking-wide text-blue-600">Relationships</p>
        <h2 className="mt-1 text-3xl font-bold">Deals</h2>
        <p className="mt-2 text-slate-500">Review deal value, status, and related records.</p>
        {view === 'active' && (user.role === 'admin' || user.role === 'manager' || user.role === 'sales') && <button type="button" onClick={openCreate} disabled={saving || archiving || movingId !== null} className="mt-4 rounded-lg bg-blue-600 px-4 py-2.5 font-medium text-white hover:bg-blue-700">Add deal</button>}
      </header>
      {success && <p role="status" className="rounded-lg border border-green-200 bg-green-50 p-3 text-sm text-green-800 dark:border-green-900 dark:bg-green-950 dark:text-green-200">{success}</p>}
      {formOpen && <section aria-labelledby="deal-form-title" className={`${cardClass} space-y-5`}>
        <div><h3 id="deal-form-title" className="text-xl font-semibold">{editingDeal ? 'Edit deal' : 'Create deal'}</h3><p className="mt-1 text-sm text-slate-500">Title, amount and currency are required.</p></div>
        {formError && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800 dark:bg-red-950 dark:text-red-200">{formError}</p>}
        {optionsError && <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200" role="status">{optionsError} <button type="button" disabled={saving || archiving || movingId !== null} onClick={() => window.location.reload()} className="underline">Reload options</button></div>}
        <form onSubmit={submitForm} noValidate className="space-y-5">
          <div className="grid gap-5 sm:grid-cols-2">
            <div><label htmlFor="deal-title" className="mb-1 block text-sm font-medium">Title <span aria-hidden="true">*</span></label><input id="deal-title" maxLength={255} required autoComplete="off" value={form.title} onChange={event => updateForm(current => ({ ...current, title: event.target.value }))} className={inputClass} aria-invalid={Boolean(formError && !form.title.trim())} /></div>
            <div><label htmlFor="deal-currency" className="mb-1 block text-sm font-medium">Currency <span aria-hidden="true">*</span></label><select id="deal-currency" required value={form.currency} onChange={event => updateForm(current => ({ ...current, currency: event.target.value }))} className={inputClass}>{currencyCodes.map(code => <option key={code} value={code}>{code}</option>)}</select></div>
            <div><label htmlFor="deal-amount" className="mb-1 block text-sm font-medium">Amount <span aria-hidden="true">*</span></label><input id="deal-amount" required inputMode="decimal" autoComplete="off" value={form.amount_major} onChange={event => updateForm(current => ({ ...current, amount_major: event.target.value }))} className={inputClass} aria-describedby="deal-amount-hint" /><p id="deal-amount-hint" className="mt-1 text-xs text-slate-500">Enter major units, e.g. 125.50.</p></div>
            <div><label htmlFor="deal-form-status" className="mb-1 block text-sm font-medium">Status</label><select id="deal-form-status" value={form.status} onChange={event => updateForm(current => ({ ...current, status: event.target.value as DealStatus }))} className={inputClass}>{dealStatuses.map(item => <option key={item} value={item}>{item[0].toUpperCase() + item.slice(1)}</option>)}</select></div>
            <div><label htmlFor="deal-customer" className="mb-1 block text-sm font-medium">Customer</label><select id="deal-customer" value={form.customer_id} disabled={optionsLoading} onChange={event => updateForm(current => ({ ...current, customer_id: event.target.value }))} className={inputClass}><option value="">No customer</option>{editingDeal?.customer_id && !customerOptions.some(item => item.id === editingDeal.customer_id) && <option value={editingDeal.customer_id}>{customers.get(editingDeal.customer_id)?.name ?? 'Unknown customer'} (historical)</option>}{customerOptions.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></div>
            <div><label htmlFor="deal-lead" className="mb-1 block text-sm font-medium">Lead</label><select id="deal-lead" value={form.lead_id} disabled={optionsLoading} onChange={event => updateForm(current => ({ ...current, lead_id: event.target.value }))} className={inputClass}><option value="">No lead</option>{editingDeal?.lead_id && !leadOptions.some(item => item.id === editingDeal.lead_id) && <option value={editingDeal.lead_id}>{leads.get(editingDeal.lead_id)?.title ?? 'Unknown lead'} (historical)</option>}{leadOptions.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}</select></div>
            <div><label htmlFor="deal-assignee" className="mb-1 block text-sm font-medium">Assigned user</label><select id="deal-assignee" value={form.assigned_user_id} disabled={optionsLoading} onChange={event => updateForm(current => ({ ...current, assigned_user_id: event.target.value }))} className={inputClass}><option value="">Unassigned</option>{editingDeal?.assigned_user_id && !assignableUsers.some(item => item.id === editingDeal.assigned_user_id) && <option value={editingDeal.assigned_user_id}>Unknown user (current assignment)</option>}{assignableUsers.map(item => <option key={item.id} value={item.id}>{item.email} ({item.role})</option>)}</select></div>
          </div>
          <div className="flex flex-wrap gap-3"><button type="submit" disabled={saving || archiving || optionsLoading} className="rounded-lg bg-blue-600 px-5 py-2 font-medium text-white hover:bg-blue-700">{saving ? 'Saving…' : editingDeal ? 'Save changes' : 'Create deal'}</button><button type="button" disabled={saving} onClick={closeForm} className="rounded-lg border border-slate-300 px-5 py-2 font-medium dark:border-slate-700">Cancel</button></div>
        </form>
      </section>}
      {archivingDeal && <div className="fixed inset-0 z-50 grid place-items-center bg-slate-950/60 p-4"><section ref={archiveDialogRef} tabIndex={-1} role="alertdialog" aria-modal="true" aria-labelledby="archive-deal-title" aria-describedby="archive-deal-description" className={`${cardClass} w-full max-w-lg shadow-xl`}><h3 id="archive-deal-title" className="text-xl font-semibold">Archive deal?</h3><p id="archive-deal-description" className="mt-2 text-sm text-slate-600 dark:text-slate-300">Archive “{archivingDeal.title}”? This deal will remain available in the archived view and can no longer be edited.</p>{archiveError && <p role="alert" className="mt-3 text-sm text-red-700 dark:text-red-300">{archiveError}</p>}<div className="mt-5 flex flex-wrap justify-end gap-3"><button type="button" disabled={archiving} onClick={() => { setArchivingDeal(null); setArchiveError(''); }} className="rounded-lg border border-slate-300 px-4 py-2 font-medium dark:border-slate-700">Cancel</button><button type="button" disabled={archiving} onClick={() => void archiveDeal()} className="rounded-lg bg-red-600 px-4 py-2 font-medium text-white hover:bg-red-700">{archiving ? 'Archiving…' : 'Archive deal'}</button></div></section></div>}
      <section aria-label="Deal directory" className={`${cardClass} space-y-5`}>
        <div className="flex flex-wrap items-center gap-2" aria-label="Deal view controls">
          <div className="flex flex-wrap gap-2" aria-label="Deal archive views">
            {(['active', 'archived'] as const).map(item => <button key={item} type="button" disabled={saving || archiving || movingId !== null} aria-pressed={view === item} onClick={() => changeFilter(() => setView(item))} className={`rounded-lg px-4 py-2 text-sm font-medium capitalize disabled:opacity-50 ${view === item ? 'bg-blue-600 text-white' : 'border border-slate-300 hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800'}`}>{item}</button>)}
          </div>
          <div className="ml-auto flex gap-2" aria-label="Deal display mode">
            {(['list', 'kanban'] as const).map(item => <button key={item} type="button" disabled={saving || archiving || movingId !== null} aria-pressed={mode === item} onClick={() => { setMoveError(''); setMode(item); }} className={`rounded-lg px-3 py-2 text-sm font-medium capitalize disabled:opacity-50 ${mode === item ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900' : 'border border-slate-300 hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800'}`}>{item}</button>)}
          </div>
        </div>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 lg:items-end">
          <div><label htmlFor="deal-search" className="mb-1 block text-sm font-medium">Search deals</label><input id="deal-search" maxLength={255} disabled={saving || archiving || movingId !== null} type="search" value={search} placeholder="Search by title" onChange={event => changeFilter(() => setSearch(event.target.value))} className={inputClass} /></div>
          <div><label htmlFor="deal-status" className="mb-1 block text-sm font-medium">Status</label><select id="deal-status" disabled={saving || archiving || movingId !== null} value={status} onChange={event => changeFilter(() => setStatus(event.target.value as typeof status))} className={inputClass}><option value="all">All statuses</option>{dealStatuses.map(item => <option key={item} value={item}>{item[0].toUpperCase() + item.slice(1)}</option>)}</select></div>
          <div><label htmlFor="deal-customer-filter" className="mb-1 block text-sm font-medium">Customer</label><select id="deal-customer-filter" disabled={saving || archiving || optionsLoading} value={customerFilter} onChange={event => changeFilter(() => setCustomerFilter(event.target.value))} className={inputClass}><option value="all">All customers</option>{filterCustomers.map(item => <option key={item.id} value={item.id}>{item.name}{item.archived === 1 ? ' (archived)' : ''}</option>)}</select></div>
          <div><label htmlFor="deal-lead-filter" className="mb-1 block text-sm font-medium">Lead</label><select id="deal-lead-filter" disabled={saving || archiving || optionsLoading} value={leadFilter} onChange={event => changeFilter(() => setLeadFilter(event.target.value))} className={inputClass}><option value="all">All leads</option>{filterLeads.map(item => <option key={item.id} value={item.id}>{item.title}{item.archived === 1 ? ' (archived)' : ''}</option>)}</select></div>
          <div><label htmlFor="deal-assignee-filter" className="mb-1 block text-sm font-medium">Assigned user</label><select id="deal-assignee-filter" disabled={saving || archiving || optionsLoading} value={assignedUserFilter} onChange={event => changeFilter(() => setAssignedUserFilter(event.target.value))} className={inputClass}><option value="all">All users</option>{assignableUsers.map(item => <option key={item.id} value={item.id}>{item.email}</option>)}</select></div>
          <button type="button" disabled={saving || archiving || movingId !== null} onClick={() => changeFilter(() => { setSearch(''); setStatus('all'); setCustomerFilter('all'); setLeadFilter('all'); setAssignedUserFilter('all'); })} className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800">Clear filters</button>
        </div>
        {error && <div className="rounded-lg border border-red-200 bg-red-50 p-4 dark:border-red-900 dark:bg-red-950"><p role="alert" className="text-sm text-red-800 dark:text-red-200">{error}</p><button type="button" onClick={() => { setSuccess(''); setRefreshVersion(value => value + 1); }} className="mt-3 rounded-lg bg-blue-600 px-4 py-2 text-sm text-white">Retry</button></div>}
        {loading && <p role="status" className="py-8 text-center text-slate-500">Loading deals…</p>}
        {!loading && !error && deals.length === 0 && <div className="py-10 text-center"><h3 className="font-semibold">{search ? 'No deals match your search' : status !== 'all' ? `No ${status} deals` : customerFilter !== 'all' || leadFilter !== 'all' || assignedUserFilter !== 'all' ? 'No deals match these filters' : view === 'archived' ? 'No archived deals' : 'No deals yet'}</h3><p className="mt-2 text-sm text-slate-500">{search || status !== 'all' || customerFilter !== 'all' || leadFilter !== 'all' || assignedUserFilter !== 'all' ? 'Try changing or clearing the filters.' : view === 'archived' ? 'Archived deal records will appear here.' : 'Deals will appear here when added.'}</p></div>}
        {moveError && (
          <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900 dark:bg-red-950 dark:text-red-200" role="alert">
            <p>{moveError}</p>
            <button type="button" onClick={() => setMoveError('')} className="mt-2 rounded-md border border-red-300 px-2 py-1 text-xs dark:border-red-800">Dismiss</button>
          </div>
        )}
        {!loading && !error && deals.length > 0 && mode === 'kanban' && (
          <div className="space-y-4">
            <div className="grid gap-4 md:grid-cols-3" role="region" aria-label="Kanban board">
              {dealStatuses.map(col => {
                const columnDeals = deals.filter(d => d.status === col);
                return (
                  <section key={col} aria-labelledby={`kanban-${col}`} className="rounded-xl border border-slate-200 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-950">
                    <header className="flex items-center justify-between gap-2 px-1 pb-2">
                      <h3 id={`kanban-${col}`} className="text-sm font-semibold uppercase tracking-wide text-slate-700 dark:text-slate-200">{col}</h3>
                      <span className="rounded-full bg-white px-2 py-0.5 text-xs text-slate-500 dark:bg-slate-900 dark:text-slate-400">{columnDeals.length}</span>
                    </header>
                    <ul className="space-y-2">
                      {columnDeals.length === 0 && <li className="rounded-lg border border-dashed border-slate-300 p-3 text-sm text-slate-500 dark:border-slate-700">No {col} deals</li>}
                      {columnDeals.map(deal => {
                        const customer = deal.customer_id ? customers.get(deal.customer_id) : undefined;
                        const targetStatuses = dealStatuses.filter(st => st !== deal.status);
                        const isMoving = movingId === deal.id;
                        const busy = movingId !== null || saving || archiving;
                        return (
                          <li key={deal.id} className="rounded-lg border border-slate-200 bg-white p-3 shadow-sm dark:border-slate-800 dark:bg-slate-900">
                            <p className="font-medium break-words">{deal.title}{deal.archived === 1 && <span className="ml-2 text-xs text-slate-500">Archived</span>}</p>
                            <p className="mt-1 text-sm tabular-nums">{formatAmount(deal.amount_minor, deal.currency)}</p>
                            <p className="mt-1 text-xs text-slate-500">{customer?.name ?? (deal.customer_id ? 'Unknown customer' : 'No customer')}</p>
                            {deal.archived === 0 && (
                              <div className="mt-3 flex flex-wrap gap-2" aria-label={`Move ${deal.title}`}>
                                {targetStatuses.map(st => (
                                  <button key={st} type="button" disabled={busy} onClick={() => void moveDeal(deal, st)} className="rounded-md border border-slate-300 px-2 py-1 text-xs font-medium capitalize hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700 dark:hover:bg-slate-800">{isMoving ? 'Moving…' : `Move to ${st}`}</button>
                                ))}
                              </div>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  </section>
                );
              })}
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-4 dark:border-slate-800">
              <p className="text-sm text-slate-500">Page {page} of {pageCount} · {total} matching {total === 1 ? 'deal' : 'deals'}</p>
              <div className="flex gap-2">
                <button type="button" disabled={page <= 1 || loading || movingId !== null} onClick={() => setPage(current => Math.max(1, current - 1))} className="rounded-lg border border-slate-300 px-3 py-2 text-sm disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700">Previous</button>
                <button type="button" disabled={loading || page >= pageCount || movingId !== null} onClick={() => setPage(current => Math.min(pageCount, current + 1))} className="rounded-lg border border-slate-300 px-3 py-2 text-sm disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700">Next</button>
              </div>
            </div>
          </div>
        )}
        {!loading && !error && deals.length > 0 && mode === 'list' && <>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[1120px] text-left text-sm"><caption className="sr-only">{view === 'active' ? 'Active' : 'Archived'} deals</caption><thead className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-500 dark:border-slate-800"><tr><th scope="col" className="px-3 py-3">Title</th>{view === 'active' && <th scope="col" className="px-3 py-3">Actions</th>}<th scope="col" className="px-3 py-3">Amount</th><th scope="col" className="px-3 py-3">Status</th><th scope="col" className="px-3 py-3">Customer</th><th scope="col" className="px-3 py-3">Lead</th><th scope="col" className="px-3 py-3">Assigned user</th><th scope="col" className="px-3 py-3">Created</th><th scope="col" className="px-3 py-3">Updated</th></tr></thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">{deals.map(deal => {
              const customer = deal.customer_id ? customers.get(deal.customer_id) : undefined;
              const lead = deal.lead_id ? leads.get(deal.lead_id) : undefined;
              const assignedUser = deal.assigned_user_id ? users.get(deal.assigned_user_id) : undefined;
              return <tr key={deal.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/60"><th scope="row" className="max-w-xs break-words px-3 py-4 font-medium">{deal.title}{deal.archived === 1 && <span className="ml-2 text-xs text-slate-500">Archived · read only</span>}</th>{view === 'active' && <td className="px-3 py-4"><div className="flex flex-wrap gap-2">{deal.archived === 0 && <button type="button" onClick={() => openEdit(deal)} disabled={saving || archiving || movingId !== null} className="rounded-md px-2 py-1 font-medium text-blue-700 underline underline-offset-2 dark:text-blue-300">Edit</button>}{deal.archived === 0 && (user.role === 'admin' || user.role === 'manager') && <button type="button" disabled={saving || archiving || movingId !== null} onClick={event => { if (savingRef.current || archivingRef.current) return; archiveTriggerRef.current = event.currentTarget; setArchiveError(''); setArchivingDeal(deal); }} className="rounded-md px-2 py-1 font-medium text-slate-700 underline underline-offset-2 hover:text-red-700 dark:text-slate-300 dark:hover:text-red-300">Archive</button>}</div></td>}<td className="whitespace-nowrap px-3 py-4 tabular-nums">{formatAmount(deal.amount_minor, deal.currency)}</td><td className="px-3 py-4"><span className="rounded-full bg-blue-50 px-2.5 py-1 text-xs font-medium capitalize text-blue-800 dark:bg-blue-950 dark:text-blue-200">{deal.status}</span></td><td className="px-3 py-4">{!deal.customer_id ? '—' : customer ? <>{customer.name}{customer.archived === 1 && <span className="ml-2 text-xs text-amber-700 dark:text-amber-300">Archived</span>}</> : 'Unknown customer'}</td><td className="px-3 py-4">{!deal.lead_id ? '—' : lead ? <>{lead.title}{lead.archived === 1 && <span className="ml-2 text-xs text-amber-700 dark:text-amber-300">Archived</span>}</> : 'Unknown lead'}</td><td className="px-3 py-4">{!deal.assigned_user_id ? 'Unassigned' : assignedUser?.email ?? 'Unknown user'}</td><td className="whitespace-nowrap px-3 py-4">{formatTimestamp(deal.created_at)}</td><td className="whitespace-nowrap px-3 py-4">{formatTimestamp(deal.updated_at)}</td></tr>;
            })}</tbody></table></div>
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-4 dark:border-slate-800"><p className="text-sm text-slate-500">Page {page} of {pageCount} · {total} matching {total === 1 ? 'deal' : 'deals'}</p><div className="flex gap-2"><button type="button" disabled={page <= 1 || loading} onClick={() => setPage(current => Math.max(1, current - 1))} className="rounded-lg border border-slate-300 px-3 py-2 text-sm disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700">Previous</button><button type="button" disabled={loading || page >= pageCount} onClick={() => setPage(current => Math.min(pageCount, current + 1))} className="rounded-lg border border-slate-300 px-3 py-2 text-sm disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700">Next</button></div></div>
        </>}
      </section>
    </div>
  );
}
