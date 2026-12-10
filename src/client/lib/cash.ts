import { useEffect, useState } from 'react';

export class CashRequestError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export async function cashRequest<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { cache: 'no-store', credentials: 'same-origin', ...init });
  if (!response.ok) {
    const data = await response.json().catch(() => ({})) as { error?: string };
    throw new CashRequestError(response.status, data.error || 'Unable to complete the request.');
  }
  return response.json() as Promise<T>;
}

export function cashError(error: unknown) {
  return error instanceof Error ? error.message : 'Connection interrupted.';
}

export type Directory<T> = { records: T[]; page: number; pageCount: number };

export async function allCashOptions<T>(url: string, signal: AbortSignal) {
  const records: T[] = [];
  const separator = url.includes('?') ? '&' : '?';
  for (let page = 1; ; page += 1) {
    const result = await cashRequest<Directory<T>>(`${url}${separator}page=${page}&limit=100`, { signal });
    records.push(...result.records);
    if (page >= result.pageCount) return records;
  }
}

function readCash<T>(path: string, signal: AbortSignal) {
  return cashRequest<T>(path, { signal });
}

export function useCashRead<T>(
  url: string,
  revision: number,
  reader: (url: string, signal: AbortSignal) => Promise<T> = readCash
) {
  const [result, setResult] = useState<{ key: string; data?: T; error?: string }>();
  const key = `${revision}:${url}`;
  // Use a module-level caller for custom readers.
  useEffect(() => {
    if (!url) return;
    const controller = new AbortController();
    const { signal } = controller;
    void reader(url, signal).then(data => {
      if (!signal.aborted) setResult({ key, data });
    }).catch(cause => {
      if (!signal.aborted) setResult({ key, error: cashError(cause) });
    });
    return () => controller.abort();
  }, [key, reader, url]);
  return result?.key === key ? result : undefined;
}

export const cashBox = 'min-w-0 rounded-lg border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900';
export const cashInput = 'w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 py-2 dark:border-slate-700 dark:bg-slate-950';
export const cashButton = 'rounded-lg border border-slate-300 px-3 py-2 dark:border-slate-700';
export const cashPrimary = 'rounded-lg bg-blue-700 px-4 py-2 text-white';
export const cashToday = () => new Date().toISOString().slice(0, 10);
