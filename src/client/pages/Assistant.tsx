import { useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type { AuthUser } from '../lib/auth';
import { cashBox, cashButton, cashError, cashInput, cashPrimary, cashRequest, useCashRead } from '../lib/cash';

type Turn = { role: 'user' | 'assistant'; content: string; withSummary?: boolean };

export default function Assistant({ user }: { user: AuthUser }) {
  const [revision, setRevision] = useState(0);
  const config = useCashRead<{ enabled: boolean }>('/api/assistant', revision);
  const [history, setHistory] = useState<Turn[]>([]);
  const [prompt, setPrompt] = useState('');
  const [share, setShare] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (lock.current || !config?.data?.enabled || !prompt.trim()) return;
    lock.current = true;
    setBusy(true);
    setError('');
    const turn: Turn = { role: 'user', content: prompt.trim() };
    const shareSummary = share;
    setShare(false);
    try {
      const next = [...history.filter(item => !item.withSummary).slice(-6).map(item => ({
        role: item.role, content: item.content.slice(0, 1200)
      })), turn];
      const result = await cashRequest<{ reply: string }>('/api/assistant/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': user.csrfToken },
        body: JSON.stringify({ history: next, shareSummary })
      });
      setHistory(current => [...current.slice(-18), { ...turn, withSummary: shareSummary },
        { role: 'assistant', content: result.reply, withSummary: shareSummary }]);
      setPrompt('');
    } catch (cause) {
      setError(cashError(cause));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  return <div className="space-y-4 min-w-0">
    <h2 className="text-3xl font-bold">AI Assistant</h2>
    {!config && <p role="status">Loading assistant settings…</p>}
    {config?.error && <p role="alert">{config.error} <button className={cashButton} onClick={() => setRevision(value => value + 1)}>Retry settings</button></p>}
    {config?.data && !config.data.enabled && <p className={cashBox}>AI is disabled. An administrator can enable an installed local model in Settings.</p>}
    {config?.data?.enabled && <>
      <p className="text-sm">Prompts and recent turns go to the configured local model on Send. Check any CRM guidance before acting.</p>
      {history.length > 0 && <ol aria-label="Conversation" className="space-y-2">
        {history.map((turn, index) => <li className={cashBox + ' whitespace-pre-wrap break-words'} key={index}>
          <strong className="block">{turn.role === 'user' ? 'You' : 'Assistant'}</strong>
          <p>{turn.content}</p>
        </li>)}
      </ol>}
      <form className={cashBox + ' space-y-3'} onSubmit={event => void submit(event)}>
        <label className="block">Message <textarea className={cashInput} value={prompt} onChange={event => setPrompt(event.target.value)} maxLength={2400} disabled={busy} required /></label>
        <label className="flex items-start gap-2"><input type="checkbox" className="mt-1" checked={share} disabled={busy} onChange={event => setShare(event.target.checked)} />
          Include business counts with this message</label>
        <div className="flex flex-wrap gap-2">
          <button className={cashPrimary} disabled={busy || !prompt.trim()}>{busy ? 'Waiting for model…' : 'Send'}</button>
          {history.length > 0 && <button type="button" className={cashButton} disabled={busy} onClick={() => setHistory([])}>Clear conversation</button>}
        </div>
      </form>
    </>}
    {error && <p role="alert">{error}</p>}
  </div>;
}
