import { useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Link } from 'react-router-dom';
import type { AuthUser } from '../lib/auth';
import { cashBox, cashButton, cashError, cashInput, cashPrimary, cashRequest, useCashRead } from '../lib/cash';
import type { Directory } from '../lib/cash';

type Config = { ai: { enabled: boolean; model: string }; reminders: { enabled: boolean; hours: number } };
type SettingsData = Config & { backups: boolean };
type Audit = { id: string; actor: string | null; event: string; created_at: string };
type Reminder = { id: string; title: string; created_at: string; due_at: string };
const root = '/api/admin/operations';

export default function Settings({ user }: { user: AuthUser }) {
  const [revision, setRevision] = useState(0);
  const [draft, setDraft] = useState<Config>();
  const [search, setSearch] = useState('');
  const [auditPage, setAuditPage] = useState(1);
  const [historyPage, setHistoryPage] = useState(1);
  const [backupId, setBackupId] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const lock = useRef(false);
  const allowed = user.role === 'admin';
  const config = useCashRead<SettingsData>(allowed ? root + '/settings' : '', revision);
  const audit = useCashRead<Directory<Audit>>(allowed ? root + '/audit?' + new URLSearchParams({ search, page: String(auditPage) }) : '', revision);
  const history = useCashRead<Directory<Reminder>>(allowed ? `${root}/reminder-history?page=${historyPage}` : '', revision);
  const backups = useCashRead<{ ids: string[] }>(allowed && config?.data?.backups ? root + '/backups' : '', revision);
  const values = draft ?? config?.data;
  const reload = () => setRevision(value => value + 1);

  async function action<T>(url: string, body: object, done: (result: T) => string, method = 'POST') {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setNotice('');
    setError('');
    try {
      const result = await cashRequest<T>(root + url, {
        method, headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': user.csrfToken },
        body: JSON.stringify(body)
      });
      setNotice(done(result));
      reload();
    } catch (cause) {
      setError(cashError(cause));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!values) return;
    void action('/settings', { ai: values.ai, reminders: values.reminders }, () => {
      setDraft(undefined);
      return 'Settings saved.';
    }, 'PUT');
  }

  if (!allowed) return <p role="alert">Administrator access is required.</p>;
  return <div className="space-y-4 min-w-0">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="text-3xl font-bold">Settings</h2>
      <Link className={cashButton} to="/business-profile">Business profile</Link>
    </div>
    {notice && <p role="status" className="break-words">{notice}</p>}
    {error && <p role="alert">{error}</p>}
    {!config && <p role="status">Loading settings…</p>}
    {config?.error && <p role="alert">{config.error} <button className={cashButton} onClick={reload}>Retry settings</button></p>}
    {values && <form className={cashBox + ' space-y-4'} onSubmit={save}>
      <fieldset disabled={busy} className="space-y-2 min-w-0">
        <legend className="font-semibold">Local AI provider</legend>
        <p className="text-sm">Ollama on this computer. Use a locally installed completion model and control the provider’s network access.</p>
        <label className="block"><input type="checkbox" checked={values.ai.enabled} onChange={event => setDraft({ ...values, ai: { ...values.ai, enabled: event.target.checked } })} /> Enable AI assistant</label>
        <label className="block">Local model tag <input className={cashInput} value={values.ai.model} maxLength={112} required={values.ai.enabled}
          onChange={event => setDraft({ ...values, ai: { ...values.ai, model: event.target.value } })} /></label>
        <button type="button" className={cashButton} disabled={!values.ai.model.trim()} onClick={() => void action('/test-provider',
          { enabled: false, model: values.ai.model }, () => 'Local model connection verified.')}>Test local model</button>
      </fieldset>
      <fieldset disabled={busy} className="space-y-2 min-w-0">
        <legend className="font-semibold">Follow-up rule</legend>
        <label className="block"><input type="checkbox" checked={values.reminders.enabled} onChange={event => setDraft({ ...values, reminders: { ...values.reminders, enabled: event.target.checked } })} /> Enable local reminders</label>
        <label className="block">Hours before due <input className={cashInput} type="number" min={0} max={168} required value={values.reminders.hours}
          onChange={event => setDraft({ ...values, reminders: { ...values.reminders, hours: Number(event.target.value) } })} /></label>
      </fieldset>
      <div className="flex flex-wrap gap-2">
        <button className={cashPrimary} disabled={busy}>Save settings</button>
        <button className={cashButton} type="button" disabled={busy || !config?.data?.reminders.enabled} onClick={() => void action<{ created: number }>(
          '/scan-reminders', {}, result => `Reminders recorded: ${result.created}.`)}>Scan now</button>
      </div>
    </form>}

    <section aria-label="Backup and restore" className={cashBox + ' space-y-3'}>
      <h3 className="text-lg font-semibold">Backup and restore</h3>
      {config?.data && !config.data.backups && <p>Private backup storage is unavailable.</p>}
      {config?.data?.backups && <>
        <p className="text-sm">A staged copy leaves the running database in place. Activation requires restarting the local API with the staged identifier.</p>
        <button className={cashPrimary} disabled={busy} onClick={() => void action<{ id: string }>(
          '/backups/create', {}, result => { setBackupId(result.id); return 'Verified backup created.'; })}>Create backup</button>
        {!backups && <p role="status">Loading backups…</p>}
        {backups?.error && <p role="alert">{backups.error} <button className={cashButton} onClick={reload}>Retry backups</button></p>}
        {backups?.data && <>
          {!backups.data.ids.length && <p>No backups yet.</p>}
          <label htmlFor="settings-backup">Backup identifier</label>
          <select id="settings-backup" className={cashInput} value={backupId} disabled={busy} onChange={event => setBackupId(event.target.value)}>
            <option value="">Select backup</option>
            {backups.data.ids.map(id => <option key={id}>{id}</option>)}
          </select>
          <div className="flex flex-wrap gap-2">
            <button className={cashButton} disabled={busy || !backupId} onClick={() => void action(
              '/backups/verify', { id: backupId }, () => 'Backup verification passed.')}>Verify backup</button>
            <button className={cashButton} disabled={busy || !backupId} onClick={() => {
              if (window.confirm('Stage a separate restore copy of this backup?')) void action<{ staged: string }>(
                '/backups/stage', { id: backupId }, result => `Staged restore identifier: ${result.staged}`);
            }}>Stage restore</button>
          </div>
        </>}
      </>}
    </section>

    <section aria-label="Audit history" className={cashBox + ' space-y-3'}>
      <h3 className="text-lg font-semibold">Audit history</h3>
      <label className="block">Search audit history <input className={cashInput} maxLength={120} value={search}
        onChange={event => { setSearch(event.target.value); setAuditPage(1); }} /></label>
      {!audit && <p role="status">Loading audit history…</p>}
      {audit?.error && <p role="alert">{audit.error} <button className={cashButton} onClick={reload}>Retry audit</button></p>}
      {audit?.data && <>
        {!audit.data.records.length && <p>No matching audit events.</p>}
        <ul className="divide-y divide-slate-200 dark:divide-slate-700">
          {audit.data.records.map(row => <li className="py-2 break-words" key={row.id}>
            <strong>{row.event}</strong><p className="text-sm">{row.actor ?? 'System'} · {row.created_at}</p>
          </li>)}
        </ul>
        <Pages page={audit.data.page} count={audit.data.pageCount} change={setAuditPage} />
      </>}
    </section>

    <section aria-label="Reminder execution history" className={cashBox + ' space-y-3'}>
      <h3 className="text-lg font-semibold">Reminder execution history</h3>
      {!history && <p role="status">Loading reminder history…</p>}
      {history?.error && <p role="alert">{history.error} <button className={cashButton} onClick={reload}>Retry history</button></p>}
      {history?.data && <>
        {!history.data.records.length && <p>No reminder executions yet.</p>}
        <ul className="divide-y divide-slate-200 dark:divide-slate-700">
          {history.data.records.map(row => <li className="py-2 break-words" key={row.id}>{row.title} · Due {row.due_at} · Recorded {row.created_at}</li>)}
        </ul>
        <Pages page={history.data.page} count={history.data.pageCount} change={setHistoryPage} />
      </>}
    </section>
  </div>;
}

function Pages({ page, count, change }: { page: number; count: number; change: (page: number) => void }) {
  if (count <= 1) return null;
  return <div className="flex flex-wrap items-center gap-2">
    <button className={cashButton} disabled={page === 1} onClick={() => change(page - 1)}>Previous</button>
    <span>Page {page} of {count}</span>
    <button className={cashButton} disabled={page === count} onClick={() => change(page + 1)}>Next</button>
  </div>;
}
