import { useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type { AuthUser } from '../lib/auth';
import { createLatestRequestGate } from '../lib/latestRequest';

type ActivityType = 'call' | 'email' | 'meeting' | 'task' | 'note';
type ActivityStatus = 'planned' | 'completed' | 'cancelled';
type Activity = {
  id: string;
  type: ActivityType;
  status: ActivityStatus;
  title: string;
  customer_id: string | null;
  lead_id: string | null;
  deal_id: string | null;
  assigned_user_id: string | null;
  due_at: string | null;
  completed_at: string | null;
  archived: number;
  created_at: string;
  updated_at: string;
};
type Customer = { id: string; name: string; archived: number };
type Lead = { id: string; title: string; archived: number };
type Deal = { id: string; title: string; archived: number };
type AssignableUser = { id: string; email: string; role: string };
type ArchiveView = 'active' | 'archived';
type ListResponse = { activities: Activity[]; page: number; pageCount: number; total: number };
type Form = {
  type: ActivityType;
  status: ActivityStatus;
  title: string;
  customer_id: string;
  lead_id: string;
  deal_id: string;
  assigned_user_id: string;
  due_at: string;
};

const pageSize = 20;
const inputClass = 'w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100';
const cardClass = 'rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900';
const types: ActivityType[] = ['call', 'email', 'meeting', 'task', 'note'];
const statuses: ActivityStatus[] = ['planned', 'completed', 'cancelled'];
const blank: Form = { type: 'task', status: 'planned', title: '', customer_id: '', lead_id: '', deal_id: '', assigned_user_id: '', due_at: '' };

function formatTs(value: string | null): string {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(date);
}
function toDateTimeInput(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function fromDateTimeInput(value: string): string | null {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export default function Activities({ user, taskMode = false, onTaskMutation }: {
  user: AuthUser; taskMode?: boolean; onTaskMutation?: () => void;
}) {
  const [activities, setActivities] = useState<Activity[]>([]);
  const [customers, setCustomers] = useState<Map<string, Customer>>(new Map());
  const [leads, setLeads] = useState<Map<string, Lead>>(new Map());
  const [deals, setDeals] = useState<Map<string, Deal>>(new Map());
  const [users, setUsers] = useState<Map<string, AssignableUser>>(new Map());
  const [customerOptions, setCustomerOptions] = useState<Customer[]>([]);
  const [leadOptions, setLeadOptions] = useState<Lead[]>([]);
  const [dealOptions, setDealOptions] = useState<Deal[]>([]);
  const [optionsLoading, setOptionsLoading] = useState(false);
  const [optionsError, setOptionsError] = useState('');

  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState<'all' | ActivityType>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | ActivityStatus>('all');
  const [overdueOnly, setOverdueOnly] = useState(false);
  const [view, setView] = useState<ArchiveView>('active');
  const [page, setPage] = useState(1);
  const [pageCount, setPageCount] = useState(1);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [refreshVersion, setRefreshVersion] = useState(0);

  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Activity | null>(null);
  const [form, setForm] = useState<Form>(blank);
  const [formError, setFormError] = useState('');
  const [success, setSuccess] = useState('');
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);

  const [quickStatusId, setQuickStatusId] = useState<string | null>(null);
  const quickStatusRef = useRef(false);
  const [quickStatusError, setQuickStatusError] = useState<{ id: string; message: string } | null>(null);

  const [archivingActivity, setArchivingActivity] = useState<Activity | null>(null);
  const [archiveError, setArchiveError] = useState('');
  const [archiving, setArchiving] = useState(false);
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
        const loadPages = async <T,>(path: string, key: string): Promise<T[]> => {
          const rows: T[] = [];
          let p = 1;
          while (true) {
            const res = await fetch(`${path}?archived=0&page=${p}&limit=100`, { credentials: 'same-origin', cache: 'no-store', signal: controller.signal });
            if (!res.ok) throw new Error(`Failed to load ${key}`);
            const data = await res.json() as Record<string, unknown> & { pageCount?: number };
            const arr = (data[key] as T[] | undefined) ?? [];
            rows.push(...arr);
            const pc = Number(data.pageCount ?? 1);
            if (p >= pc) break;
            p += 1;
          }
          return rows;
        };
        const [cs, ls, ds] = await Promise.all([
          loadPages<Customer>('/api/customers', 'customers'),
          loadPages<Lead>('/api/leads', 'leads'),
          loadPages<Deal>('/api/deals', 'deals')
        ]);
        const usersRes = await fetch('/api/users/assignable', { credentials: 'same-origin', cache: 'no-store', signal: controller.signal });
        if (!usersRes.ok) throw new Error('Failed to load users');
        const usersData = await usersRes.json() as { users: AssignableUser[] };
        if (!active) return;
        setCustomerOptions(cs);
        setLeadOptions(ls);
        setDealOptions(ds);
        setUsers(new Map(usersData.users.map(u => [u.id, u])));
      } catch (e) {
        if (active && !(e instanceof DOMException && e.name === 'AbortError')) {
          setOptionsError(e instanceof Error ? e.message : 'Unable to load form options.');
        }
      } finally {
        if (active) setOptionsLoading(false);
      }
    }
    void loadOptions();
    return () => { active = false; controller.abort(); };
  }, [refreshVersion]);

  useEffect(() => {
    const controller = new AbortController();
    const requestId = requestGate.current.begin();
    const isCurrent = () => !controller.signal.aborted && requestGate.current.isCurrent(requestId);
    setLoading(true);
    setError('');
    async function load() {
      try {
        const params = new URLSearchParams({
          archived: view === 'archived' ? '1' : '0',
          page: String(page),
          limit: String(pageSize)
        });
        if (search.trim()) params.set('search', search.trim());
        if (taskMode || typeFilter !== 'all') params.set('type', taskMode ? 'task' : typeFilter);
        if (statusFilter !== 'all') params.set('status', statusFilter);
        if (overdueOnly) params.set('overdue', '1');
        const response = await fetch(`/api/activities?${params}`, { credentials: 'same-origin', cache: 'no-store', signal: controller.signal });
        if (!isCurrent()) return;
        if (!response.ok) {
          if (response.status === 401) throw new Error('Your session has expired. Sign in again.');
          if (response.status === 400) {
            const body = await response.json() as { error?: string };
            if (!isCurrent()) return;
            if (body.error === 'Business not configured') throw new Error('Set up your business profile before viewing activities.');
          }
          throw new Error('Unable to load activities. Please try again.');
        }
        const data = await response.json() as ListResponse;
        if (!isCurrent()) return;
        setActivities(data.activities);
        setPageCount(data.pageCount);
        setTotal(data.total);
        if (data.page !== page) setPage(data.page);

        const customerMap = new Map<string, Customer>();
        const leadMap = new Map<string, Lead>();
        const dealMap = new Map<string, Deal>();
        await Promise.all([
          ...data.activities.flatMap(a => a.customer_id && !customerMap.has(a.customer_id)
            ? [fetch(`/api/customers/${encodeURIComponent(a.customer_id)}`, { credentials: 'same-origin', cache: 'no-store', signal: controller.signal })
                .then(r => r.ok ? r.json() as Promise<Customer> : null).then(c => { if (c) customerMap.set(c.id, c); })]
            : []),
          ...data.activities.flatMap(a => a.lead_id && !leadMap.has(a.lead_id)
            ? [fetch(`/api/leads/${encodeURIComponent(a.lead_id)}`, { credentials: 'same-origin', cache: 'no-store', signal: controller.signal })
                .then(r => r.ok ? r.json() as Promise<Lead> : null).then(l => { if (l) leadMap.set(l.id, l); })]
            : []),
          ...data.activities.flatMap(a => a.deal_id && !dealMap.has(a.deal_id)
            ? [fetch(`/api/deals/${encodeURIComponent(a.deal_id)}`, { credentials: 'same-origin', cache: 'no-store', signal: controller.signal })
                .then(r => r.ok ? r.json() as Promise<Deal> : null).then(d => { if (d) dealMap.set(d.id, d); })]
            : [])
        ]);
        if (!isCurrent()) return;
        setCustomers(customerMap);
        setLeads(leadMap);
        setDeals(dealMap);
      } catch (loadError) {
        if (loadError instanceof DOMException && loadError.name === 'AbortError') return;
        if (!isCurrent()) return;
        setError(loadError instanceof Error ? loadError.message : 'Unable to load activities.');
        setActivities([]);
      } finally {
        if (isCurrent()) setLoading(false);
      }
    }
    void load();
    return () => { controller.abort(); requestGate.current.invalidate(); };
  }, [overdueOnly, page, refreshVersion, search, statusFilter, taskMode, typeFilter, view]);

  function changeFilter(update: () => void) {
    update();
    setPage(1);
    setQuickStatusError(null);
  }

  function openCreate() {
    if (savingRef.current || archivingRef.current || quickStatusRef.current) return;
    setEditing(null);
    setForm(blank);
    setFormError('');
    setSuccess('');
    setFormOpen(true);
  }

  function openEdit(a: Activity) {
    if (savingRef.current || archivingRef.current || quickStatusRef.current || a.archived) return;
    setEditing(a);
    setForm({
      type: a.type,
      status: a.status,
      title: a.title,
      customer_id: a.customer_id ?? '',
      lead_id: a.lead_id ?? '',
      deal_id: a.deal_id ?? '',
      assigned_user_id: a.assigned_user_id ?? '',
      due_at: toDateTimeInput(a.due_at)
    });
    setFormError('');
    setSuccess('');
    setFormOpen(true);
  }

  function closeForm() {
    if (savingRef.current) return;
    setFormOpen(false);
    setEditing(null);
    setForm(blank);
    setFormError('');
  }

  async function submitForm(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (savingRef.current || archivingRef.current || quickStatusRef.current) return;
    setFormError('');
    setSuccess('');
    const title = form.title.trim();
    if (!title) { setFormError('Enter a title.'); document.getElementById('activity-title')?.focus(); return; }
    if (!form.customer_id && !form.lead_id && !form.deal_id) { setFormError('Link this activity to a customer, lead, or deal.'); return; }
    const dueIso = fromDateTimeInput(form.due_at);
    if (form.due_at && dueIso === null) { setFormError('Due date is invalid.'); return; }
    savingRef.current = true;
    setSaving(true);
    try {
      const payload = {
        type: form.type,
        status: form.status,
        title,
        customer_id: form.customer_id || null,
        lead_id: form.lead_id || null,
        deal_id: form.deal_id || null,
        assigned_user_id: form.assigned_user_id || null,
        due_at: dueIso
      };
      const response = await fetch(editing ? `/api/activities/${encodeURIComponent(editing.id)}` : '/api/activities', {
        method: editing ? 'PUT' : 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': user.csrfToken },
        body: JSON.stringify(payload)
      });
      if (response.status === 400) {
        const body = await response.json() as { error?: string };
        if (body.error === 'Business not configured') throw new Error('Set up your business profile first.');
        throw new Error(body.error ?? 'Some activity details are invalid.');
      }
      if (response.status === 401) throw new Error('Your session has expired. Sign in again.');
      if (response.status === 403) throw new Error('Your security token expired or you are not authorized.');
      if (response.status === 404) throw new Error('This activity could not be found.');
      if (response.status === 409) throw new Error('This activity is archived and cannot be changed.');
      if (!response.ok) throw new Error('Unable to save this activity.');
      setFormOpen(false);
      setEditing(null);
      setForm(blank);
      setSuccess(editing ? 'Activity updated successfully.' : 'Activity created successfully.');
      setRefreshVersion(v => v + 1);
      onTaskMutation?.();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Unable to save this activity.');
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  async function quickStatus(a: Activity, next: ActivityStatus) {
    if (savingRef.current || archivingRef.current || quickStatusRef.current || a.archived || a.status === next) return;
    quickStatusRef.current = true;
    setQuickStatusError(null);
    setQuickStatusId(a.id);
    try {
      const response = await fetch(`/api/activities/${encodeURIComponent(a.id)}`, {
        method: 'PUT',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': user.csrfToken },
        body: JSON.stringify({ status: next })
      });
      if (response.status === 401) throw new Error('Your session has expired.');
      if (response.status === 403) throw new Error('Your security token expired or you are not authorized.');
      if (response.status === 404) throw new Error('This activity could not be found.');
      if (response.status === 409) throw new Error('This activity is archived and cannot be changed.');
      if (!response.ok) throw new Error('Unable to update status.');
      setSuccess('Activity status updated.');
      setRefreshVersion(v => v + 1);
      onTaskMutation?.();
    } catch (err) {
      setQuickStatusError({ id: a.id, message: err instanceof Error ? err.message : 'Unable to update status.' });
    } finally {
      quickStatusRef.current = false;
      setQuickStatusId(null);
    }
  }

  function openArchiveDialog(a: Activity, trigger: HTMLElement) {
    if (savingRef.current || archivingRef.current || quickStatusRef.current) return;
    archiveTriggerRef.current = trigger;
    setArchiveError('');
    setArchivingActivity(a);
  }

  useEffect(() => {
    if (!archivingActivity) return;
    const dialog = archiveDialogRef.current;
    if (!dialog) return;
    const activeDialog: HTMLElement = dialog;
    const trigger = archiveTriggerRef.current;
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault();
        if (!archivingRef.current) { setArchivingActivity(null); setArchiveError(''); }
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
    activeDialog.querySelector<HTMLElement>('button:not(:disabled)')?.focus();
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      if (trigger?.isConnected) trigger.focus();
    };
  }, [archivingActivity]);

  async function confirmArchive() {
    if (!archivingActivity || archivingActivity.archived || archivingRef.current || savingRef.current || quickStatusRef.current) return;
    archivingRef.current = true;
    setArchiving(true);
    setArchiveError('');
    try {
      const response = await fetch(`/api/activities/${encodeURIComponent(archivingActivity.id)}/archive`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': user.csrfToken },
        body: '{}'
      });
      if (response.status === 401) throw new Error('Your session has expired.');
      if (response.status === 403) throw new Error('You are not authorized to archive activities, or your security token expired.');
      if (response.status === 404) throw new Error('This activity could not be found.');
      if (response.status === 409) throw new Error('This activity is already archived.');
      if (!response.ok) throw new Error('Unable to archive this activity.');
      setArchivingActivity(null);
      setSuccess('Activity archived.');
      setRefreshVersion(v => v + 1);
      onTaskMutation?.();
    } catch (err) {
      setArchiveError(err instanceof Error ? err.message : 'Unable to archive this activity.');
    } finally {
      archivingRef.current = false;
      setArchiving(false);
    }
  }

  const now = Date.now();
  const overdueIds = useMemo(() => {
    const set = new Set<string>();
    for (const a of activities) {
      if (a.status === 'planned' && a.due_at && new Date(a.due_at).getTime() < now) set.add(a.id);
    }
    return set;
  }, [activities, now]);

  const canArchive = user.role === 'admin' || user.role === 'manager';
  const anyMutationInFlight = saving || archiving || quickStatusId !== null;

  const editingCustomerMissing = editing?.customer_id && !customerOptions.some(c => c.id === editing.customer_id);
  const editingLeadMissing = editing?.lead_id && !leadOptions.some(l => l.id === editing.lead_id);
  const editingDealMissing = editing?.deal_id && !dealOptions.some(d => d.id === editing.deal_id);

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="text-sm font-semibold uppercase tracking-wide text-blue-600">Pipeline</p>
          <h2 className="mt-1 text-3xl font-bold">{taskMode ? 'Tasks' : 'Activities'}</h2>
          <p className="mt-2 text-slate-500">Calls, emails, meetings, tasks and notes linked to your pipeline.</p>
        </div>
        {view === 'active' && <button type="button" onClick={openCreate} disabled={anyMutationInFlight} className="rounded-lg bg-blue-600 px-4 py-2.5 font-medium text-white hover:bg-blue-700">{taskMode ? 'Add task' : 'Add activity'}</button>}
      </header>

      {success && <p role="status" className="rounded-lg border border-green-200 bg-green-50 p-3 text-sm text-green-800 dark:border-green-900 dark:bg-green-950 dark:text-green-200">{success}</p>}

      {formOpen && (
        <section className={`${cardClass} space-y-5`}>
          <h3 className="text-xl font-semibold">{editing ? 'Edit activity' : 'Create activity'}</h3>
          {formError && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800 dark:bg-red-950 dark:text-red-200">{formError}</p>}
          {optionsError && <p role="status" className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200">{optionsError} <button type="button" onClick={() => setRefreshVersion(v => v + 1)} className="underline">Retry options</button></p>}
          <form onSubmit={submitForm} noValidate className="grid gap-5 sm:grid-cols-2">
            {!taskMode && <div><label htmlFor="activity-type" className="mb-1 block text-sm font-medium">Type</label><select id="activity-type" disabled={anyMutationInFlight} value={form.type} onChange={e => setForm(c => ({ ...c, type: e.target.value as ActivityType }))} className={inputClass}>{types.map(t => <option key={t} value={t}>{t}</option>)}</select></div>}
            <div><label htmlFor="activity-status" className="mb-1 block text-sm font-medium">Status</label><select id="activity-status" disabled={anyMutationInFlight} value={form.status} onChange={e => setForm(c => ({ ...c, status: e.target.value as ActivityStatus }))} className={inputClass}>{statuses.map(s => <option key={s} value={s}>{s}</option>)}</select></div>
            <div className="sm:col-span-2"><label htmlFor="activity-title" className="mb-1 block text-sm font-medium">Title <span aria-hidden="true">*</span></label><input id="activity-title" disabled={anyMutationInFlight} maxLength={255} required value={form.title} onChange={e => setForm(c => ({ ...c, title: e.target.value }))} className={inputClass} /></div>
            <div>
              <label htmlFor="activity-customer" className="mb-1 block text-sm font-medium">Customer</label>
              <select id="activity-customer" disabled={optionsLoading || anyMutationInFlight} value={form.customer_id} onChange={e => setForm(c => ({ ...c, customer_id: e.target.value }))} className={inputClass}>
                <option value="">None</option>
                {editingCustomerMissing && editing?.customer_id && <option value={editing.customer_id}>{customers.get(editing.customer_id)?.name ?? 'Unknown customer'} (historical)</option>}
                {customerOptions.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </div>
            <div>
              <label htmlFor="activity-lead" className="mb-1 block text-sm font-medium">Lead</label>
              <select id="activity-lead" disabled={optionsLoading || anyMutationInFlight} value={form.lead_id} onChange={e => setForm(c => ({ ...c, lead_id: e.target.value }))} className={inputClass}>
                <option value="">None</option>
                {editingLeadMissing && editing?.lead_id && <option value={editing.lead_id}>{leads.get(editing.lead_id)?.title ?? 'Unknown lead'} (historical)</option>}
                {leadOptions.map(l => <option key={l.id} value={l.id}>{l.title}</option>)}
              </select>
            </div>
            <div>
              <label htmlFor="activity-deal" className="mb-1 block text-sm font-medium">Deal</label>
              <select id="activity-deal" disabled={optionsLoading || anyMutationInFlight} value={form.deal_id} onChange={e => setForm(c => ({ ...c, deal_id: e.target.value }))} className={inputClass}>
                <option value="">None</option>
                {editingDealMissing && editing?.deal_id && <option value={editing.deal_id}>{deals.get(editing.deal_id)?.title ?? 'Unknown deal'} (historical)</option>}
                {dealOptions.map(d => <option key={d.id} value={d.id}>{d.title}</option>)}
              </select>
            </div>
            <div><label htmlFor="activity-assignee" className="mb-1 block text-sm font-medium">Assigned user</label><select id="activity-assignee" disabled={anyMutationInFlight} value={form.assigned_user_id} onChange={e => setForm(c => ({ ...c, assigned_user_id: e.target.value }))} className={inputClass}><option value="">Unassigned</option>{[...users.values()].map(u => <option key={u.id} value={u.id}>{u.email}</option>)}</select></div>
            <div className="sm:col-span-2"><label htmlFor="activity-due" className="mb-1 block text-sm font-medium">Due</label><input id="activity-due" disabled={anyMutationInFlight} type="datetime-local" value={form.due_at} onChange={e => setForm(c => ({ ...c, due_at: e.target.value }))} className={inputClass} /></div>
            <div className="sm:col-span-2 flex flex-wrap gap-3"><button type="submit" disabled={anyMutationInFlight} className="rounded-lg bg-blue-600 px-5 py-2 font-medium text-white hover:bg-blue-700">{saving ? 'Saving…' : editing ? 'Save changes' : 'Create activity'}</button><button type="button" disabled={anyMutationInFlight} onClick={closeForm} className="rounded-lg border border-slate-300 px-5 py-2 font-medium dark:border-slate-700">Cancel</button></div>
          </form>
        </section>
      )}

      {archivingActivity && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-slate-950/60 p-4">
          <section ref={archiveDialogRef} tabIndex={-1} role="alertdialog" aria-modal="true" aria-labelledby="archive-activity-title" aria-describedby="archive-activity-description" className={`${cardClass} w-full max-w-lg shadow-xl`}>
            <h3 id="archive-activity-title" className="text-xl font-semibold">Archive activity?</h3>
            <p id="archive-activity-description" className="mt-2 text-sm text-slate-600 dark:text-slate-300">Archive “{archivingActivity.title}”? This activity will remain available in the archived view and will be read-only.</p>
            {archiveError && <p role="alert" className="mt-3 text-sm text-red-700 dark:text-red-300">{archiveError}</p>}
            <div className="mt-5 flex flex-wrap justify-end gap-3">
              <button type="button" disabled={archiving} onClick={() => { setArchivingActivity(null); setArchiveError(''); }} className="rounded-lg border border-slate-300 px-4 py-2 font-medium dark:border-slate-700">Cancel</button>
              <button type="button" disabled={archiving} onClick={() => void confirmArchive()} className="rounded-lg bg-red-600 px-4 py-2 font-medium text-white hover:bg-red-700">{archiving ? 'Archiving…' : 'Archive activity'}</button>
            </div>
          </section>
        </div>
      )}

      <section aria-label="Activity directory" className={`${cardClass} space-y-5`}>
        <div className="flex flex-wrap gap-2" aria-label="Activity archive views">
          {(['active', 'archived'] as const).map(item => <button key={item} type="button" disabled={anyMutationInFlight} aria-pressed={view === item} onClick={() => changeFilter(() => setView(item))} className={`rounded-lg px-4 py-2 text-sm font-medium capitalize disabled:opacity-50 ${view === item ? 'bg-blue-600 text-white' : 'border border-slate-300 hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800'}`}>{item}</button>)}
        </div>

        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5 lg:items-end">
          <div><label htmlFor="activity-search" className="mb-1 block text-sm font-medium">Search</label><input id="activity-search" type="search" disabled={anyMutationInFlight} maxLength={255} value={search} onChange={e => changeFilter(() => setSearch(e.target.value))} className={inputClass} placeholder="Search title" /></div>
          {!taskMode && <div><label htmlFor="activity-type-filter" className="mb-1 block text-sm font-medium">Type</label><select id="activity-type-filter" disabled={anyMutationInFlight} value={typeFilter} onChange={e => changeFilter(() => setTypeFilter(e.target.value as typeof typeFilter))} className={inputClass}><option value="all">All</option>{types.map(t => <option key={t} value={t}>{t}</option>)}</select></div>}
          <div><label htmlFor="activity-status-filter" className="mb-1 block text-sm font-medium">Status</label><select id="activity-status-filter" disabled={anyMutationInFlight} value={statusFilter} onChange={e => changeFilter(() => setStatusFilter(e.target.value as typeof statusFilter))} className={inputClass}><option value="all">All</option>{statuses.map(s => <option key={s} value={s}>{s}</option>)}</select></div>
          <div className="flex items-center gap-2"><input id="activity-overdue" type="checkbox" disabled={anyMutationInFlight} checked={overdueOnly} onChange={e => changeFilter(() => setOverdueOnly(e.target.checked))} /><label htmlFor="activity-overdue" className="text-sm font-medium">Overdue only</label></div>
          <button type="button" disabled={anyMutationInFlight} onClick={() => changeFilter(() => { setSearch(''); setTypeFilter('all'); setStatusFilter('all'); setOverdueOnly(false); })} className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800">Clear filters</button>
        </div>

        {error && <div className="rounded-lg border border-red-200 bg-red-50 p-4 dark:border-red-900 dark:bg-red-950"><p role="alert" className="text-sm text-red-800 dark:text-red-200">{error}</p><button type="button" onClick={() => setRefreshVersion(v => v + 1)} className="mt-3 rounded-lg bg-blue-600 px-4 py-2 text-sm text-white">Retry</button></div>}
        {loading && <p role="status" className="py-8 text-center text-slate-500">Loading activities…</p>}
        {!loading && !error && activities.length === 0 && <div className="py-10 text-center"><h3 className="font-semibold">{view === 'archived' ? 'No archived activities' : 'No activities yet'}</h3><p className="mt-2 text-sm text-slate-500">{view === 'archived' ? 'Archived activities appear here.' : 'Add a call, email, meeting, task or note.'}</p></div>}
        {!loading && !error && activities.length > 0 && <>
          <div className="overflow-x-auto"><table className="w-full min-w-[1020px] text-left text-sm">
            <caption className="sr-only">{view === 'active' ? 'Active' : 'Archived'} activities</caption>
            <thead className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-500 dark:border-slate-800">
              <tr>
                <th scope="col" className="px-3 py-3">Title</th>
                <th scope="col" className="px-3 py-3">Type</th>
                <th scope="col" className="px-3 py-3">Status</th>
                <th scope="col" className="px-3 py-3">Linked</th>
                <th scope="col" className="px-3 py-3">Assignee</th>
                <th scope="col" className="px-3 py-3">Due</th>
                <th scope="col" className="px-3 py-3">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {activities.map(a => {
                const overdue = overdueIds.has(a.id);
                const customer = a.customer_id ? customers.get(a.customer_id) : undefined;
                const lead = a.lead_id ? leads.get(a.lead_id) : undefined;
                const deal = a.deal_id ? deals.get(a.deal_id) : undefined;
                const assignedUser = a.assigned_user_id ? users.get(a.assigned_user_id) : undefined;
                const rowBusy = anyMutationInFlight || quickStatusId === a.id;
                const quickErr = quickStatusError?.id === a.id ? quickStatusError.message : null;
                return <tr key={a.id} className={`hover:bg-slate-50 dark:hover:bg-slate-800/60 ${overdue ? 'bg-amber-50 dark:bg-amber-950/40' : ''}`}>
                  <th scope="row" className="max-w-xs break-words px-3 py-4 font-medium">{a.title}{a.archived === 1 && <span className="ml-2 text-xs text-slate-500">Archived · read only</span>}</th>
                  <td className="px-3 py-4 capitalize">{a.type}</td>
                  <td className="px-3 py-4">
                    <span className="rounded-full bg-blue-50 px-2.5 py-1 text-xs font-medium capitalize text-blue-800 dark:bg-blue-950 dark:text-blue-200">{a.status}</span>
                    {overdue && <span className="ml-2 text-xs font-medium text-amber-700 dark:text-amber-300">Overdue</span>}
                  </td>
                  <td className="px-3 py-4 text-xs">
                    {customer ? <div>Customer: {customer.name}</div> : null}
                    {lead ? <div>Lead: {lead.title}</div> : null}
                    {deal ? <div>Deal: {deal.title}</div> : null}
                    {!customer && !lead && !deal && '—'}
                  </td>
                  <td className="px-3 py-4">{assignedUser?.email ?? (a.assigned_user_id ? 'Unknown user' : 'Unassigned')}</td>
                  <td className="whitespace-nowrap px-3 py-4">{formatTs(a.due_at)}</td>
                  <td className="px-3 py-4">
                    <div className="flex flex-wrap gap-2">
                      {a.archived === 0 && <button type="button" disabled={rowBusy} onClick={() => openEdit(a)} className="rounded-md px-2 py-1 font-medium text-blue-700 underline dark:text-blue-300">Edit</button>}
                      {a.archived === 0 && a.status === 'planned' && <button type="button" disabled={rowBusy} onClick={() => void quickStatus(a, 'completed')} className="rounded-md px-2 py-1 font-medium text-green-700 underline dark:text-green-300">{quickStatusId === a.id ? 'Updating…' : 'Complete'}</button>}
                      {a.archived === 0 && a.status === 'planned' && <button type="button" disabled={rowBusy} onClick={() => void quickStatus(a, 'cancelled')} className="rounded-md px-2 py-1 font-medium text-slate-700 underline dark:text-slate-300">Cancel</button>}
                      {a.archived === 0 && canArchive && <button type="button" disabled={rowBusy} onClick={e => openArchiveDialog(a, e.currentTarget)} className="rounded-md px-2 py-1 font-medium text-slate-700 underline hover:text-red-700 dark:text-slate-300 dark:hover:text-red-300">Archive</button>}
                    </div>
                    {quickErr && <p role="alert" className="mt-2 text-xs text-red-700 dark:text-red-300">{quickErr}</p>}
                  </td>
                </tr>;
              })}
            </tbody>
          </table></div>
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-4 dark:border-slate-800">
            <p className="text-sm text-slate-500">Page {page} of {pageCount} · {total} matching {total === 1 ? 'activity' : 'activities'}</p>
            <div className="flex gap-2">
              <button type="button" disabled={page <= 1 || loading || anyMutationInFlight} onClick={() => setPage(c => Math.max(1, c - 1))} className="rounded-lg border border-slate-300 px-3 py-2 text-sm disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700">Previous</button>
              <button type="button" disabled={loading || page >= pageCount || anyMutationInFlight} onClick={() => setPage(c => Math.min(pageCount, c + 1))} className="rounded-lg border border-slate-300 px-3 py-2 text-sm disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700">Next</button>
            </div>
          </div>
        </>}
      </section>
    </div>
  );
}
