import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type { AuthUser } from '../lib/auth';

type Customer = { id: string; name: string; archived: number };
type Contact = { id: string; customer_id: string; name: string; email: string | null; phone: string | null; position: string | null; archived: number; created_at: string };
type Form = { customer_id: string; name: string; email: string; phone: string; position: string };
type View = 'active' | 'archived';
const blank: Form = { customer_id: '', name: '', email: '', phone: '', position: '' };
const input = 'w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100';
const card = 'rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900';

export default function Contacts({ user }: { user: AuthUser }) {
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [view, setView] = useState<View>('active');
  const [customerFilter, setCustomerFilter] = useState('all');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [form, setForm] = useState<Form>(blank);
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<Contact | null>(null);
  const [selected, setSelected] = useState<Contact | null>(null);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState('');
  const [refreshVersion, setRefreshVersion] = useState(0);
  const requestSequence = useRef(0);
  const detailSequence = useRef(0);
  const canArchive = user.role === 'admin' || user.role === 'manager';
  const customerById = new Map(customers.map(customer => [customer.id, customer]));

  const load = useCallback(async (signal?: AbortSignal) => {
    const requestId = ++requestSequence.current;
    const apply = () => !signal?.aborted && requestId === requestSequence.current;
    setLoading(true); setError('');
    try {
      const params = new URLSearchParams({ archived: view === 'archived' ? '1' : '0' });
      if (customerFilter !== 'all') params.set('customerId', customerFilter);
      const customerPages = async (archived: string): Promise<Customer[]> => {
        const first = await fetch(`/api/customers?archived=${archived}&page=1&limit=100`, { credentials: 'same-origin', cache: 'no-store', signal });
        if (!first.ok) throw new Error('Unable to load contacts and customers. Please try again.');
        const data = await first.json() as { customers: Customer[]; pageCount: number };
        const rows = [...data.customers];
        for (let page = 2; page <= data.pageCount; page++) {
          signal?.throwIfAborted();
          const response = await fetch(
            `/api/customers?archived=${archived}&page=${page}&limit=100`,
            { credentials: 'same-origin', cache: 'no-store', signal }
          );
          if (!response.ok) throw new Error('Unable to load contacts and customers. Please try again.');
          const next = await response.json() as { customers: Customer[] };
          rows.push(...next.customers);
        }
        return Array.from(new Map(rows.map(row => [row.id, row])).values());
      };
      const [contactResponse, activeCustomers, archivedCustomers] = await Promise.all([
        fetch(`/api/contacts?${params}`, { credentials: 'same-origin', cache: 'no-store', signal }),
        customerPages('0'), customerPages('1')
      ]);
      if (!apply()) return;
      if (!contactResponse.ok) throw new Error(contactResponse.status === 401 ? 'Your session has expired. Sign in again.' : 'Unable to load contacts and customers. Please try again.');
      const contactData = await contactResponse.json() as { contacts: Contact[] };
      if (!apply()) return;
      setContacts(contactData.contacts);
      setCustomers([...activeCustomers, ...archivedCustomers]);
    } catch (reason) {
      if (reason instanceof DOMException && reason.name === 'AbortError') return;
      if (!apply()) return;
      setError(reason instanceof Error ? reason.message : 'Unable to load contacts.');
    } finally { if (!signal?.aborted && apply()) setLoading(false); }
  }, [customerFilter, refreshVersion, view]);

  useEffect(() => { const controller = new AbortController(); void load(controller.signal); return () => controller.abort(); }, [load]);

  function invalidateDetails() {
    detailSequence.current += 1;
    setSelected(null);
  }

  useEffect(() => () => {
    detailSequence.current += 1;
  }, []);

  function startCreate() { setCreating(true); setEditing(null); invalidateDetails(); setForm(blank); setFormError(''); setSuccess(''); }
  function startEdit(contact: Contact) {
    if (contact.archived || customerById.get(contact.customer_id)?.archived !== 0) return;
    invalidateDetails(); setCreating(false); setEditing(contact); setForm({ customer_id: contact.customer_id, name: contact.name, email: contact.email ?? '', phone: contact.phone ?? '', position: contact.position ?? '' }); setFormError(''); setSuccess('');
  }
  function closeForm() { invalidateDetails(); setCreating(false); setEditing(null); setForm(blank); setFormError(''); }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setFormError(''); setSuccess('');
    if (!form.name.trim()) { setFormError('Enter a contact name.'); document.getElementById('contact-name')?.focus(); return; }
    if (!editing && !form.customer_id) { setFormError('Choose a customer.'); document.getElementById('contact-customer')?.focus(); return; }
    if (form.email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim())) { setFormError('Enter a valid email address.'); document.getElementById('contact-email')?.focus(); return; }
    setSaving(true);
    try {
      const payload = { ...(editing ? {} : { customer_id: form.customer_id }), name: form.name.trim(), ...(form.email.trim() ? { email: form.email.trim() } : {}), ...(form.phone.trim() ? { phone: form.phone.trim() } : {}), ...(form.position.trim() ? { position: form.position.trim() } : {}) };
      const response = await fetch(editing ? `/api/contacts/${editing.id}` : '/api/contacts', { method: editing ? 'PUT' : 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': user.csrfToken }, body: JSON.stringify(payload) });
      if (response.status === 409) throw new Error('This contact or its customer is archived and cannot be changed.');
      if (response.status === 403) throw new Error('Your security token expired or you are not authorized. Refresh and try again.');
      if (!response.ok) throw new Error('Unable to save this contact. Verify the customer and fields, then try again.');
      const wasEditing = Boolean(editing); closeForm(); setSuccess(wasEditing ? 'Contact updated successfully.' : 'Contact created successfully.'); setRefreshVersion(version => version + 1);
    } catch (reason) { setFormError(reason instanceof Error ? reason.message : 'Unable to save this contact.'); }
    finally { setSaving(false); }
  }

  async function archive(contact: Contact) {
    const parent = customerById.get(contact.customer_id);
    if (!canArchive || contact.archived || parent?.archived !== 0 || !window.confirm(`Archive ${contact.name}? Archived contacts will be read-only.`)) return;
    invalidateDetails(); setError(''); setSuccess('');
    try {
      const response = await fetch(`/api/contacts/${contact.id}/archive`, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': user.csrfToken }, body: '{}' });
      if (response.status === 409) throw new Error('This contact or its customer is archived and cannot be changed.');
      if (response.status === 403) throw new Error('Your security token expired. Refresh and try again.');
      if (!response.ok) throw new Error('Unable to archive this contact. Please try again.');
      invalidateDetails();
      setSuccess('Contact archived successfully. It is now read-only.'); setRefreshVersion(version => version + 1);
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Unable to archive this contact.'); }
  }

  async function viewContact(contact: Contact) {
    const requestId = ++detailSequence.current;
    setSelected(null); setError('');
    try {
      const response = await fetch(`/api/contacts/${contact.id}`, { credentials: 'same-origin', cache: 'no-store' });
      if (requestId !== detailSequence.current) return;
      if (!response.ok) throw new Error('Unable to load contact details.');
      const data = await response.json() as Contact;
      if (requestId !== detailSequence.current) return;
      setSelected(data);
    }
    catch (reason) {
      if (requestId !== detailSequence.current) return;
      setError(reason instanceof Error ? reason.message : 'Unable to load contact details.');
    }
  }

  const canCreate = customers.some(customer => customer.archived === 0);
  return <div className="mx-auto max-w-7xl space-y-6">
    <header className="flex flex-wrap items-start justify-between gap-4"><div><p className="text-sm font-semibold uppercase tracking-wide text-blue-600">Relationships</p><h2 className="mt-1 text-3xl font-bold">Contacts</h2><p className="mt-2 text-slate-500">Manage people and their customer relationships.</p></div>{view === 'active' && <button type="button" onClick={startCreate} className="rounded-lg bg-blue-600 px-4 py-2.5 font-medium text-white hover:bg-blue-700">Add contact</button>}</header>
    {success && <p role="status" className="rounded-lg border border-green-200 bg-green-50 p-3 text-sm text-green-800 dark:border-green-900 dark:bg-green-950 dark:text-green-200">{success}</p>}
    {error && <div className="rounded-lg border border-red-200 bg-red-50 p-4 dark:border-red-900 dark:bg-red-950"><p role="alert" className="text-sm text-red-800 dark:text-red-200">{error}</p><button type="button" onClick={() => setRefreshVersion(version => version + 1)} className="mt-3 rounded-lg bg-blue-600 px-4 py-2 text-sm text-white">Retry</button></div>}
    {(creating || editing) && <section aria-labelledby="contact-form-title" className={`${card} space-y-5`}><div><h3 id="contact-form-title" className="text-xl font-semibold">{creating ? 'Create contact' : `Edit ${editing?.name ?? 'contact'}`}</h3><p className="mt-1 text-sm text-slate-500">Add contact details and associate them with a customer.</p></div><form onSubmit={submit} noValidate className="space-y-5">
      {formError && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800 dark:bg-red-950 dark:text-red-200">{formError}</p>}
      <div className="grid gap-5 sm:grid-cols-2">
        <div className="sm:col-span-2"><label htmlFor="contact-customer" className="mb-1 block text-sm font-medium">Customer <span aria-hidden="true">*</span></label><select id="contact-customer" disabled={Boolean(editing)} value={form.customer_id} onChange={event => setForm(value => ({ ...value, customer_id: event.target.value }))} className={input}><option value="">Choose a customer</option>{customers.filter(customer => customer.archived === 0).map(customer => <option key={customer.id} value={customer.id}>{customer.name}</option>)}</select></div>
        <div><label htmlFor="contact-name" className="mb-1 block text-sm font-medium">Name <span aria-hidden="true">*</span></label><input id="contact-name" autoComplete="name" maxLength={255} required value={form.name} onChange={event => setForm(value => ({ ...value, name: event.target.value }))} className={input} /></div>
        <div><label htmlFor="contact-position" className="mb-1 block text-sm font-medium">Position</label><input id="contact-position" autoComplete="organization-title" maxLength={100} value={form.position} onChange={event => setForm(value => ({ ...value, position: event.target.value }))} className={input} /></div>
        <div><label htmlFor="contact-email" className="mb-1 block text-sm font-medium">Email</label><input id="contact-email" type="email" autoComplete="email" maxLength={254} value={form.email} onChange={event => setForm(value => ({ ...value, email: event.target.value }))} className={input} /></div>
        <div><label htmlFor="contact-phone" className="mb-1 block text-sm font-medium">Phone</label><input id="contact-phone" type="tel" autoComplete="tel" maxLength={50} value={form.phone} onChange={event => setForm(value => ({ ...value, phone: event.target.value }))} className={input} /></div>
      </div><div className="flex flex-wrap gap-3"><button type="submit" disabled={saving} className="rounded-lg bg-blue-600 px-5 py-2 font-medium text-white">{saving ? 'Saving…' : creating ? 'Create contact' : 'Save changes'}</button><button type="button" disabled={saving} onClick={closeForm} className="rounded-lg border border-slate-300 px-5 py-2 font-medium dark:border-slate-700">Cancel</button></div>
    </form></section>}
    {selected && <section aria-labelledby="contact-details-title" className={`${card} space-y-4`}><div className="flex items-start justify-between gap-3"><div><h3 id="contact-details-title" className="text-xl font-semibold">{selected.name}</h3><p className="text-sm text-slate-500">{customerById.get(selected.customer_id)?.name ?? 'Customer'}</p>{(selected.archived === 1 || customerById.get(selected.customer_id)?.archived !== 0) && <p className="mt-1 text-sm font-medium text-amber-700 dark:text-amber-300">Read only · {selected.archived ? 'Archived contact' : 'Archived customer'}</p>}</div><button type="button" onClick={invalidateDetails} className="rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-700">Close details</button></div><dl className="grid gap-4 sm:grid-cols-2"><div><dt className="text-sm text-slate-500">Email</dt><dd className="mt-1 break-words">{selected.email || 'Not provided'}</dd></div><div><dt className="text-sm text-slate-500">Phone</dt><dd className="mt-1">{selected.phone || 'Not provided'}</dd></div><div><dt className="text-sm text-slate-500">Position</dt><dd className="mt-1">{selected.position || 'Not provided'}</dd></div></dl></section>}
    <section aria-label="Contact directory" className={`${card} space-y-5`}><div className="flex flex-wrap gap-2" aria-label="Contact status views">{(['active', 'archived'] as const).map(item => <button type="button" key={item} aria-pressed={view === item} onClick={() => { if (saving) return; setView(item); closeForm(); setSuccess(''); }} className={`rounded-lg px-4 py-2 text-sm font-medium capitalize ${view === item ? 'bg-blue-600 text-white' : 'border border-slate-300 dark:border-slate-700'}`}>{item}</button>)}</div>
      <div className="max-w-md"><label htmlFor="contact-customer-filter" className="mb-1 block text-sm font-medium">Filter by customer</label><select id="contact-customer-filter" value={customerFilter} onChange={event => { invalidateDetails(); setCustomerFilter(event.target.value); }} className={input}><option value="all">All customers</option>{customers.map(customer => <option key={customer.id} value={customer.id}>{customer.name}{customer.archived ? ' (archived)' : ''}</option>)}</select></div>
      {loading && <p role="status" className="py-8 text-center text-slate-500">Loading contacts…</p>}
      {!loading && !error && contacts.length === 0 && <div className="py-10 text-center"><h3 className="font-semibold">{view === 'archived' ? 'No archived contacts' : 'No contacts yet'}</h3><p className="mt-2 text-sm text-slate-500">{view === 'archived' ? 'Archived contact records will appear here.' : canCreate ? 'Create a contact to get started.' : 'Create an active customer before adding contacts.'}</p>{view === 'active' && canCreate && <button type="button" onClick={startCreate} className="mt-4 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white">Add contact</button>}</div>}
      {!loading && !error && contacts.length > 0 && <div className="overflow-x-auto"><table className="w-full min-w-[760px] text-left text-sm"><caption className="sr-only">{view === 'active' ? 'Active' : 'Archived'} contacts</caption><thead className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-500 dark:border-slate-800"><tr><th scope="col" className="px-3 py-3">Name</th><th scope="col" className="px-3 py-3">Customer</th><th scope="col" className="px-3 py-3">Position</th><th scope="col" className="px-3 py-3">Email</th><th scope="col" className="px-3 py-3">Phone</th><th scope="col" className="px-3 py-3">Actions</th></tr></thead><tbody className="divide-y divide-slate-100 dark:divide-slate-800">{contacts.map(contact => { const parent = customerById.get(contact.customer_id); const parentArchived = parent?.archived !== 0; const readOnly = view === 'archived' || contact.archived === 1 || parentArchived; return <tr key={contact.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/60"><th scope="row" className="px-3 py-4 font-medium">{contact.name}</th><td className="px-3 py-4">{parent?.name ?? 'Unknown customer'}{parentArchived && <span className="ml-2 text-xs text-amber-700 dark:text-amber-300">Archived · read only</span>}</td><td className="px-3 py-4">{contact.position || '—'}</td><td className="max-w-52 break-words px-3 py-4">{contact.email || '—'}</td><td className="px-3 py-4">{contact.phone || '—'}</td><td className="px-3 py-4"><div className="flex flex-wrap gap-2"><button type="button" onClick={() => void viewContact(contact)} className="rounded-md px-2 py-1 font-medium text-blue-700 underline dark:text-blue-300">View</button>{!readOnly && <><button type="button" onClick={() => startEdit(contact)} className="rounded-md px-2 py-1 font-medium text-blue-700 underline dark:text-blue-300">Edit</button>{canArchive && <button type="button" onClick={() => void archive(contact)} className="rounded-md px-2 py-1 font-medium text-slate-700 underline hover:text-red-700 dark:text-slate-300">Archive</button>}</>}</div></td></tr>; })}</tbody></table></div>}
    </section>
  </div>;
}
