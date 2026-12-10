import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, linkSync, symlinkSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { desktopDataDirectory, desktopRequestHeader, startDesktopBackend } from '../../src/desktop/backend';

describe('Desktop backend', () => {
  let root: string;
  let client: string;
  let browserDatabase: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'crm-desktop-test-'));
    client = join(root, 'client');
    mkdirSync(client);
    writeFileSync(join(client, 'index.html'), '<div id="root"></div>');
    mkdirSync(join(root, 'data'));
    browserDatabase = join(root, 'data', 'studio.sqlite');
    writeFileSync(browserDatabase, 'browser database sentinel');
  });

  afterEach(() => {
    expect(readFileSync(browserDatabase, 'utf8')).toBe('browser database sentinel');
    rmSync(root, { recursive: true });
  });

  it('serves the SPA and gated loopback API on a private origin and releases the listener', async () => {
    const backend = await startDesktopBackend(root, client);
    try {
      const headers = { [desktopRequestHeader]: backend.secret };
      expect(backend.origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
      expect((await fetch(backend.origin + '/api/health')).status).toBe(403);
      const invalidHost = await new Promise<number | undefined>((resolve, reject) => {
        request(backend.origin + '/api/health', { headers: { ...headers, host: 'localhost' } }, response => {
          response.resume();
          resolve(response.statusCode);
        }).on('error', reject).end();
      });
      expect(invalidHost).toBe(403);
      const health = await fetch(backend.origin + '/api/health', { headers });
      expect(await health.json()).toEqual({ status: 'ok' });
      const page = await fetch(backend.origin + '/sales', { headers: { ...headers, accept: 'text/html' } });
      expect(await page.text()).toContain('id="root"');
      expect((await fetch(backend.origin + '/api/missing', { headers: { ...headers, accept: 'text/html' } })).status).toBe(404);
      expect((await fetch(backend.origin + '/assets/missing.js', { headers })).status).toBe(404);

      const credentials = (path: string, origin: string) => fetch(backend.origin + path, {
        method: 'POST',
        headers: { ...headers, origin, 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'desktop@example.test', password: 'synthetic-password' })
      });
      expect((await credentials('/api/auth/setup', 'http://127.0.0.1:5173')).status).toBe(403);
      expect((await credentials('/api/auth/setup', backend.origin)).status).toBe(201);
      const response = await credentials('/api/auth/login', backend.origin);
      expect(response.status).toBe(200);
      expect(response.headers.get('set-cookie')).toMatch(/HttpOnly.*SameSite=Strict/i);
    } finally {
      const closing = backend.close();
      expect(backend.close()).toBe(closing);
      await closing;
    }
    await expect(fetch(backend.origin)).rejects.toThrow();
  });

  it.each(['hard', 'symbolic'])('rejects a %s link to the browser database', async kind => {
    const path = join(desktopDataDirectory(root), 'desktop.sqlite');
    if (kind === 'hard') linkSync(browserDatabase, path);
    else symlinkSync(browserDatabase, path, 'file');

    await expect(startDesktopBackend(root, client)).rejects.toThrow('Desktop database and sidecars');
  });
});
