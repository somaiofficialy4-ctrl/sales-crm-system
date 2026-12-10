import { useState } from 'react';
import type { AuthUser } from '../lib/auth';
import { cashBox, cashButton, useCashRead } from '../lib/cash';
import Activities from './Activities';

type Reminder = { id: string; activity_id: string; title: string; due_at: string; type: string };

export default function Tasks({ user }: { user: AuthUser }) {
  const [revision, setRevision] = useState(0);
  const reminders = useCashRead<{ records: Reminder[] }>('/api/reminders', revision);
  return <div className="space-y-5 min-w-0">
    <Activities user={user} taskMode onTaskMutation={() => setRevision(value => value + 1)} />
    <section aria-label="Follow-up reminders" className={cashBox + ' space-y-2'}>
      <div className="flex flex-wrap justify-between gap-2">
        <h3 className="text-lg font-semibold">Follow-up reminders</h3>
        <button className={cashButton} onClick={() => setRevision(value => value + 1)}>Refresh reminders</button>
      </div>
      {!reminders && <p role="status">Loading reminders…</p>}
      {reminders?.error && <p role="alert">{reminders.error}</p>}
      {reminders?.data && <ul className="space-y-2">
        {reminders.data.records.map(item => <li className="break-words" key={item.id}>
          <strong>{item.title}</strong> · {item.type} · Due {new Date(item.due_at).toLocaleString()}
        </li>)}
      </ul>}
      {reminders?.data?.records.length === 0 && <p>No active reminders.</p>}
    </section>
  </div>;
}
