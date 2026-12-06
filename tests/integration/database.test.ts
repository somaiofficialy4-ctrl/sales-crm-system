import { describe, it, expect } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';

import { openDatabase } from '../../src/server/database/index';
import { createApp } from '../../src/server/app';

describe('SQLite database', () => {
  function withTemporaryDatabase(run: (path: string) => void) {
    const directory = mkdtempSync(join(tmpdir(), 'sales-crm-migration-'));
    try {
      run(join(directory, 'synthetic.sqlite'));
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }

  function createVersionOneDatabase(path: string) {
    const db = new DatabaseSync(path);
    db.exec(`
      PRAGMA foreign_keys = ON;
      CREATE TABLE users (
        id TEXT PRIMARY KEY,
        email TEXT NOT NULL UNIQUE COLLATE NOCASE,
        password_hash TEXT NOT NULL,
        salt TEXT NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('admin', 'manager', 'sales')),
        created_at TEXT NOT NULL
      );
      CREATE TABLE sessions (
        token_hash TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        csrf_token TEXT NOT NULL,
        expires_at INTEGER NOT NULL
      );
      CREATE TABLE audit_logs (
        id INTEGER PRIMARY KEY,
        user_id TEXT REFERENCES users(id),
        event TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      PRAGMA user_version = 1;
    `);
    db.close();
  }

  it('applies migrations through version two', () => {
    withTemporaryDatabase(path => {
      const db = openDatabase(path);
      try {
        const version = db.prepare('PRAGMA user_version').get();
        expect(version?.user_version).toBe(2);
        expect(db.prepare('PRAGMA journal_mode').get()?.journal_mode).toBe('wal');

        const tables = db.prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table'"
        ).all().map(row => row.name);

        expect(tables).toEqual(expect.arrayContaining([
          'users',
          'sessions',
          'audit_logs',
          'businesses',
          'settings',
          'customers',
          'contacts'
        ]));
      } finally {
        db.close();
      }
    });
  });

  it('migrates a version 1 database and preserves users, sessions and audit logs', () => {
    withTemporaryDatabase(path => {
      createVersionOneDatabase(path);
      const legacy = new DatabaseSync(path);
      legacy.prepare(`INSERT INTO users
        (id, email, password_hash, salt, role, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run('synthetic-user', 'migration@example.test', 'hash', 'salt', 'admin', '2026-01-01T00:00:00.000Z');
      legacy.prepare(`INSERT INTO sessions
        (token_hash, user_id, csrf_token, expires_at) VALUES (?, ?, ?, ?)
      `).run('synthetic-session-hash', 'synthetic-user', 'csrf', 2000000000000);
      legacy.prepare(`INSERT INTO audit_logs (user_id, event, created_at)
        VALUES (?, ?, ?)
      `).run('synthetic-user', 'synthetic_event', '2026-01-01T00:00:00.000Z');
      legacy.close();
      const db = openDatabase(path);
      try {
        expect(db.prepare('PRAGMA user_version').get()?.user_version).toBe(2);
        expect(db.prepare('SELECT id, email FROM users').get()).toMatchObject({ id: 'synthetic-user', email: 'migration@example.test' });
        expect(db.prepare('SELECT token_hash, user_id FROM sessions').get()).toMatchObject({ token_hash: 'synthetic-session-hash', user_id: 'synthetic-user' });
        expect(db.prepare('SELECT event FROM audit_logs').get()?.event).toBe('synthetic_event');
      } finally {
        db.close();
      }
    });
  });

  it('preserves version 1 data after close and reopen', () => {
    withTemporaryDatabase(path => {
      let db = openDatabase(path);
      db.prepare(`INSERT INTO users
        (id, email, password_hash, salt, role, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run('persistent-user', 'persistent@example.test', 'hash', 'salt', 'admin', '2026-01-01T00:00:00.000Z');
      db.prepare(`INSERT INTO sessions
        (token_hash, user_id, csrf_token, expires_at) VALUES (?, ?, ?, ?)
      `).run('persistent-session', 'persistent-user', 'csrf', 2000000000000);
      db.prepare(`INSERT INTO audit_logs (user_id, event, created_at)
        VALUES (?, ?, ?)
      `).run('persistent-user', 'persistent_event', '2026-01-01T00:00:00.000Z');
      db.close();
      db = openDatabase(path);
      try {
        expect(db.prepare('SELECT email FROM users').get()?.email).toBe('persistent@example.test');
        expect(db.prepare('SELECT token_hash FROM sessions').get()?.token_hash).toBe('persistent-session');
        expect(db.prepare('SELECT event FROM audit_logs').get()?.event).toBe('persistent_event');
      } finally {
        db.close();
      }
    });
  });

  it('enforces settings composite keys and archive constraints', () => {
    const db = openDatabase(':memory:');
    try {
      db.prepare('INSERT INTO businesses (id, name, created_at) VALUES (?, ?, ?)')
        .run('business-1', 'Synthetic Business', '2026-01-01T00:00:00.000Z');
      db.prepare('INSERT INTO settings (business_id, key, value) VALUES (?, ?, ?)')
        .run('business-1', 'theme', 'dark');
      expect(() => db.prepare('INSERT INTO settings (business_id, key, value) VALUES (?, ?, ?)')
        .run('business-1', 'theme', 'light')).toThrow();

      db.prepare(`INSERT INTO customers (id, business_id, type, name, created_at)
        VALUES (?, ?, ?, ?, ?)
      `).run('customer-1', 'business-1', 'individual', 'Synthetic Customer', '2026-01-01T00:00:00.000Z');
      expect(() => db.prepare(`INSERT INTO customers
        (id, business_id, type, name, archived, created_at) VALUES (?, ?, ?, ?, ?, ?)
      `).run('customer-invalid', 'business-1', 'individual', 'Invalid', 2, '2026-01-01T00:00:00.000Z')).toThrow();

      expect(() => db.prepare(`INSERT INTO contacts
        (id, customer_id, name, archived, created_at) VALUES (?, ?, ?, ?, ?)
      `).run('contact-invalid', 'customer-1', 'Invalid', -1, '2026-01-01T00:00:00.000Z')).toThrow();
      expect(() => db.prepare(`INSERT INTO contacts
        (id, customer_id, name, archived, created_at) VALUES (?, ?, ?, ?, ?)
      `).run('contact-orphan', 'missing-customer', 'Orphan', 0, '2026-01-01T00:00:00.000Z')).toThrow();
    } finally {
      db.close();
    }
  });

  it('serializes concurrent migrations of a fresh database', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'sales-crm-concurrent-'));
    try {
      for (let round = 0; round < 3; round += 1) {
        const path = join(directory, `synthetic-${round}.sqlite`);
        await new Promise<void>((resolve, reject) => {
          const script = `import { openDatabase } from './src/server/database/index.ts'; const db = openDatabase(${JSON.stringify(path)}); console.log(db.prepare('PRAGMA user_version').get().user_version); db.close();`;
          const children = [1, 2].map(() => spawn(process.execPath, [
            '--import', 'tsx', '--input-type=module', '-e', script
          ], { cwd: process.cwd(), stdio: 'pipe' }));
          let completed = 0;
          for (const child of children) {
            let output = '';
            let errorOutput = '';
            child.stdout.on('data', chunk => { output += chunk.toString(); });
            child.stderr.on('data', chunk => { errorOutput += chunk.toString(); });
            child.once('error', reject);
            child.once('close', code => {
              if (code !== 0 || output.trim() !== '2') {
                reject(new Error(`Concurrent migration failed: code=${code}, output=${output}, stderr=${errorOutput}`));
                return;
              }
              completed += 1;
              if (completed === children.length) resolve();
            });
          }
        });
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('rolls back failed migrations and rejects unsupported versions', () => {
    withTemporaryDatabase(path => {
      const setup = new DatabaseSync(path);
      setup.exec(`
        CREATE TABLE users (id TEXT PRIMARY KEY);
        CREATE TABLE sessions (token_hash TEXT PRIMARY KEY);
        CREATE TABLE audit_logs (id INTEGER PRIMARY KEY);
        CREATE TABLE contacts (id TEXT PRIMARY KEY);
        PRAGMA user_version = 1;
      `);
      setup.close();

      expect(() => openDatabase(path)).toThrow();
      const check = new DatabaseSync(path);
      try {
        expect(check.prepare('PRAGMA user_version').get()?.user_version).toBe(1);
        expect(check.prepare("SELECT name FROM sqlite_master WHERE name = 'settings'").get()).toBeUndefined();
      } finally {
        check.close();
      }
    });

    for (const version of [-1, 3]) {
      withTemporaryDatabase(path => {
        const db = new DatabaseSync(path);
        db.exec(`PRAGMA user_version = ${version}`);
        db.close();
        expect(() => openDatabase(path)).toThrow('Unsupported database version');
      });
    }
  });

  it('enables foreign key enforcement', () => {
    const db = openDatabase(':memory:');

    try {
      const result = db.prepare(
        'PRAGMA foreign_keys'
      ).get();

      expect(result?.foreign_keys).toBe(1);

      expect(() => db.prepare(`
        INSERT INTO sessions
          (token_hash, user_id, csrf_token, expires_at)
        VALUES (?, ?, ?, ?)
      `).run('test', 'missing-user', 'test', Date.now()))
        .toThrow();
    } finally {
      db.close();
    }
  });

  it('preserves users and sessions after reopening database', async () => {
    const directory = mkdtempSync(
      join(tmpdir(), 'sales-crm-test-')
    );

    const path = join(directory, 'test.sqlite');
    let db = openDatabase(path);

    const credentials = {
      email: 'persistence@example.test',
      password: 'Synthetic-Persistence-2026'
    };

    try {
      const app = createApp(db);

      const setup = await request(app)
        .post('/api/auth/setup')
        .set('Origin', 'http://127.0.0.1:5173')
        .send(credentials);

      expect(setup.status).toBe(201);

      const login = await request(app)
        .post('/api/auth/login')
        .set('Origin', 'http://127.0.0.1:5173')
        .send(credentials);

      expect(login.status).toBe(200);

      const cookie = String(
        login.headers['set-cookie']
      ).split(';')[0];

      db.close();
      db = openDatabase(path);

      const reopened = createApp(db);

      const response = await request(reopened)
        .get('/api/auth/me')
        .set('Cookie', cookie);

      expect(response.status).toBe(200);
      expect(response.body.email).toBe(credentials.email);

      const integrity = db.prepare(
        'PRAGMA integrity_check'
      ).get();

      expect(integrity?.integrity_check).toBe('ok');

      expect(db.prepare(
        'PRAGMA foreign_key_check'
      ).all()).toEqual([]);
    } finally {
      db.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
