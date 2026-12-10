import { z } from 'zod';

export const aiSettings = z.object({
  enabled: z.boolean(),
  model: z.string().trim().regex(/^[a-z0-9][a-z0-9._-]{0,70}(?::[a-z0-9][a-z0-9._-]{0,40})?$/i)
    .refine(name => !/cloud/i.test(name))
}).strict();

export const chatInput = z.object({
  history: z.array(z.object({
    role: z.enum(['user', 'assistant']),
    content: z.string().trim().min(1).max(2400)
  }).strict()).min(1).max(7),
  shareSummary: z.boolean()
}).strict().refine(value => value.history.at(-1)?.role === 'user');

export class ProviderError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

export function assistantProvider(fetchProvider: typeof fetch = fetch) {
  let busy = false;

  async function request(path: '/api/show' | '/api/chat', body: object, signal: AbortSignal) {
    const response = await fetchProvider('http://127.0.0.1:11434' + path, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      redirect: 'error', signal, body: JSON.stringify(body)
    });
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 429) throw new ProviderError(429, 'Local provider rate limit reached');
      if (response.status === 404) throw new ProviderError(503, 'Install the selected local model first');
      throw new ProviderError(503, 'Local provider is unavailable');
    }
    const reader = response.body?.getReader();
    if (!reader) throw new ProviderError(502, 'Local provider returned an invalid response');
    const decoder = new TextDecoder();
    let text = '';
    let size = 0;
    let finished = false;
    try {
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) { finished = true; break; }
        size += chunk.value.byteLength;
        if (size > 1024 * 1024) throw new ProviderError(502, 'Local provider response exceeded the size limit');
        text += decoder.decode(chunk.value, { stream: true });
      }
      return JSON.parse(text + decoder.decode()) as unknown;
    } finally {
      if (!finished) await reader.cancel().catch(() => undefined);
    }
  }

  type Message = { role: 'user' | 'assistant' | 'system'; content: string };

  return async (model: string, messages?: Message[], beforeSend?: () => void) => {
    if (busy) throw new ProviderError(429, 'A local provider request is already running');
    busy = true;
    const signal = AbortSignal.timeout(20_000);
    try {
      const info = z.object({
        capabilities: z.array(z.string()),
        remote_host: z.unknown().optional(),
        remote_model: z.unknown().optional()
      }).safeParse(await request('/api/show', { model }, signal));
      if (!info.success || !info.data.capabilities.includes('completion') || info.data.remote_host || info.data.remote_model) {
        throw new ProviderError(503, 'Select a locally installed completion model');
      }
      if (!messages) return null;
      beforeSend?.();

      const parsed = z.object({ message: z.object({ content: z.string().trim().min(1).max(12000) }) })
        .safeParse(await request('/api/chat', { model, messages, stream: false, options: { num_predict: 400 } }, signal));
      if (!parsed.success) throw new ProviderError(502, 'Local provider returned an invalid response');
      return parsed.data.message.content;
    } catch (error) {
      if (error instanceof ProviderError) throw error;
      if (signal.aborted) throw new ProviderError(504, 'Local provider request timed out');
      throw new ProviderError(503, 'Local provider is unavailable');
    } finally {
      busy = false;
    }
  };
}
