import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, linkSync, symlinkSync, rmSync, readdirSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join, win32 } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { desktopDataDirectory, desktopRequestHeader, startDesktopBackend } from '../../src/desktop/backend';

import { packagedDataPath } from '../../src/desktop/storage';
import { recoveryArgument } from '../../src/desktop/recovery';
import { openDatabase } from '../../src/server/database/index';
import { backupService } from '../../src/server/services/backups';
import * as auth from '../../src/server/services/auth';

function deferred() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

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
    vi.restoreAllMocks();
    expect(readFileSync(browserDatabase, 'utf8')).toBe('browser database sentinel');
    rmSync(root, { recursive: true });
  });

  it('serves the SPA and gated loopback API on a private origin and releases the listener', async () => {
    const backend = await startDesktopBackend(desktopDataDirectory(root), client);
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

    await expect(startDesktopBackend(desktopDataDirectory(root), client)).rejects.toThrow('Desktop database and sidecars');
  });

  it('uses separate packaged storage paths on Linux and Windows', () => {
    expect(packagedDataPath('linux', '/home/user', { XDG_DATA_HOME: 'relative' })).toBe('/home/user/.local/share/sales-crm-system');
    expect(packagedDataPath('linux', '/home/user', { XDG_DATA_HOME: '/custom/data' })).toBe('/custom/data/sales-crm-system');
    expect(packagedDataPath('win32', 'C:/Users/User', { LOCALAPPDATA: 'D:/Profile/Local' })).toBe(
      win32.normalize('D:/Profile/Local/Sales CRM System')
    );
    expect(packagedDataPath('win32', 'C:/Users/User', {})).toBe(win32.normalize('C:/Users/User/AppData/Local/Sales CRM System'));
  });

  it('rejects linked directories and unsafe recovery arguments', async () => {
    const linkedProject = join(root, 'linked');
    mkdirSync(linkedProject);
    symlinkSync(join(root, 'data'), join(linkedProject, '.desktop-development'), 'junction');
    expect(() => desktopDataDirectory(linkedProject)).toThrow('private directory');

    const directory = desktopDataDirectory(root);
    symlinkSync(join(root, 'data'), join(directory, 'backups'), 'junction');
    await expect(startDesktopBackend(directory, client)).rejects.toThrow('private directory');
    expect(() => recoveryArgument(['--crm-restore=../../data/studio.sqlite'])).toThrow('Invalid');
    expect(() => recoveryArgument(['--crm-recover-previous', '--crm-restore=unknown'])).toThrow('one');
  });

  it('persists a verified restore and recovers the previous generation after corruption', async () => {
    const directory = desktopDataDirectory(root);
    const previous = join(directory, 'desktop.sqlite');
    await (await startDesktopBackend(directory, client)).close();

    const original = openDatabase(previous);
    let staged: string;
    try {
      original.prepare('INSERT INTO businesses (id, name, created_at) VALUES (?, ?, ?)').run('test', 'Snapshot', '2026-01-01');
      const backups = backupService(original, join(directory, 'backups'));
      const created = await backups.run('create', 'test', undefined, () => {});
      const stage = await backups.run('stage', 'test', created.id, () => {});
      if (!('staged' in stage) || !stage.staged) throw new Error('Expected a staged restore');
      staged = stage.staged;
      original.prepare('UPDATE businesses SET name = ?').run('Before restore');
    } finally {
      original.close();
    }

    await (await startDesktopBackend(directory, client, { staged })).close();
    const selected = readdirSync(directory).find(file => file.startsWith('active-') && file.endsWith('.sqlite'));
    if (!selected) throw new Error('Expected a restored database generation');
    const restored = join(directory, selected);
    await (await startDesktopBackend(directory, client)).close();

    const businessName = (path: string) => {
      const db = openDatabase(path);
      try { return db.prepare('SELECT name FROM businesses').get()?.name; }
      finally { db.close(); }
    };
    expect(businessName(restored)).toBe('Snapshot');
    expect(businessName(previous)).toBe('Before restore');

    writeFileSync(restored, 'corrupt generation');
    await expect(startDesktopBackend(directory, client)).rejects.toThrow();
    await (await startDesktopBackend(directory, client, { previous: true })).close();
    const manifest = JSON.parse(readFileSync(join(directory, 'active-database.json'), 'utf8'));
    expect(manifest).toEqual({ active: 'desktop.sqlite', previous: selected });
    expect(readFileSync(restored, 'utf8')).toBe('corrupt generation');
  });

  it('leaves the active database unchanged when restore validation fails', async () => {
    const directory = desktopDataDirectory(root);
    await (await startDesktopBackend(directory, client)).close();
    const id = '00000000-0000-4000-8000-000000000000';
    const path = join(directory, 'backups', 'restore-' + id + '.sqlite');
    writeFileSync(path, 'invalid snapshot', { mode: 0o600 });
    await expect(startDesktopBackend(directory, client, { staged: id })).rejects.toThrow();
    expect(readdirSync(directory).filter(file => file.startsWith('active-'))).toEqual([]);
    writeFileSync(join(directory, 'active-database.json'), '{"active":"../data/studio.sqlite"}', { mode: 0o600 });
    await expect(startDesktopBackend(directory, client)).rejects.toThrow();
  });

  it.each([
    ['modified schema', 'CREATE TABLE unexpected_table (id INTEGER PRIMARY KEY)', 'schema does not match'],
    ['unsupported version', 'PRAGMA user_version = 10', 'Unsupported active desktop database schema version']
  ])('rejects an active database with %s', async (_kind, sql, error) => {
    const directory = desktopDataDirectory(root);
    await (await startDesktopBackend(directory, client)).close();

    const path = join(directory, 'desktop.sqlite');
    const db = openDatabase(path);
    try {
      db.exec(sql);
    } finally {
      db.close();
    }

    const before = readFileSync(path);
    await expect(startDesktopBackend(directory, client)).rejects.toThrow(error);
    expect(readFileSync(path)).toEqual(before);
  });

  it('waits for async authentication work after its request disconnects', async () => {
    const directory = desktopDataDirectory(root);
    const backend = await startDesktopBackend(directory, client);
    const entered = deferred();
    const release = deferred();
    const hashPassword = auth.hashPassword;
    vi.spyOn(auth, 'hashPassword').mockImplementationOnce(async password => {
      entered.resolve();
      await release.promise;
      return hashPassword(password);
    });
    const body = JSON.stringify({ email: 'shutdown@example.test', password: 'synthetic-password' });
    const req = request(backend.origin + '/api/auth/setup', {
      method: 'POST',
      headers: {
        [desktopRequestHeader]: backend.secret, origin: backend.origin,
        'content-type': 'application/json', 'content-length': Buffer.byteLength(body)
      }
    });
    req.on('error', error => entered.reject(error));
    try {
      req.end(body);
      await entered.promise;
      req.destroy();
      const closing = backend.close();
      const state = await Promise.race([closing.then(() => 'closed'), new Promise(resolve => setTimeout(resolve, 50, 'waiting'))]);
      expect(state).toBe('waiting');
    } finally {
      release.resolve();
      await backend.close();
    }
    const restarted = await startDesktopBackend(directory, client);
    try {
      const response = await fetch(restarted.origin + '/api/auth/status', { headers: { [desktopRequestHeader]: restarted.secret } });
      expect(await response.json()).toEqual({ setupRequired: false });
    } finally {
      await restarted.close();
    }
  });
});
