import { describe, it, expect } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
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


  function createVersionTwoDatabase(path: string) {
    createVersionOneDatabase(path);
    const db = new DatabaseSync(path);
    try {
      db.exec('PRAGMA foreign_keys = ON');
      db.exec(`
CREATE TABLE businesses (
              id TEXT PRIMARY KEY,
              name TEXT NOT NULL,
              email TEXT,
              phone TEXT,
              address TEXT,
              currency TEXT,
              created_at TEXT NOT NULL
            );

            CREATE TABLE settings (
              business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
              key TEXT NOT NULL,
              value TEXT NOT NULL,
              PRIMARY KEY (business_id, key)
            );

            CREATE TABLE customers (
              id TEXT PRIMARY KEY,
              business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
              type TEXT NOT NULL CHECK (type IN ('individual','company')),
              name TEXT NOT NULL,
              email TEXT,
              phone TEXT,
              address TEXT,
              archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
              created_at TEXT NOT NULL
            );

            CREATE INDEX customers_business_idx ON customers(business_id);
            CREATE INDEX customers_archived_idx ON customers(archived);

            CREATE TABLE contacts (
              id TEXT PRIMARY KEY,
              customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
              name TEXT NOT NULL,
              email TEXT,
              phone TEXT,
              position TEXT,
              archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
              created_at TEXT NOT NULL
            );

            CREATE INDEX contacts_customer_idx ON contacts(customer_id);
            CREATE INDEX contacts_archived_idx ON contacts(archived);

            PRAGMA user_version = 2;
      `);
    } finally {
      db.close();
    }
  }

  it('applies migrations through version three', () => {
    withTemporaryDatabase(path => {
      const db = openDatabase(path);
      try {
        const version = db.prepare('PRAGMA user_version').get();
        expect(version?.user_version).toBe(9);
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
          'contacts',
          'leads',
          'deals',
          'activities'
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
        expect(db.prepare('PRAGMA user_version').get()?.user_version).toBe(9);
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

  it('migrates version 2 while preserving existing business records', () => {
    withTemporaryDatabase(path => {
      createVersionTwoDatabase(path);
      const db = new DatabaseSync(path);
      expect(db.prepare('PRAGMA user_version').get()?.user_version).toBe(2);
      expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'leads'").get()).toBeUndefined();
      db.prepare('INSERT INTO businesses (id, name, created_at) VALUES (?, ?, ?)')
        .run('legacy-business', 'Synthetic Legacy', '2026-01-01T00:00:00.000Z');
      db.prepare(`INSERT INTO customers (id, business_id, type, name, created_at)
        VALUES (?, ?, ?, ?, ?)`)
        .run('legacy-customer', 'legacy-business', 'individual', 'Legacy Customer', '2026-01-01T00:00:00.000Z');
      db.close();
      const migrated = openDatabase(path);
      try {
        expect(migrated.prepare('PRAGMA user_version').get()?.user_version).toBe(9);
        expect(migrated.prepare('SELECT name FROM businesses WHERE id = ?').get('legacy-business')?.name).toBe('Synthetic Legacy');
        expect(migrated.prepare('SELECT name FROM customers WHERE id = ?').get('legacy-customer')?.name).toBe('Legacy Customer');
        expect(migrated.prepare('PRAGMA integrity_check').get()?.integrity_check).toBe('ok');
      } finally { migrated.close(); }
    });
  });

  it('enforces CRM statuses, money, archive protection and business relationships', () => {
    const db = openDatabase(':memory:');
    try {
      for (const id of ['biz-a', 'biz-b']) {
        db.prepare('INSERT INTO businesses (id, name, created_at) VALUES (?, ?, ?)')
          .run(id, 'Synthetic ' + id, '2026-01-01T00:00:00.000Z');
      }
      db.prepare(`INSERT INTO customers (id, business_id, type, name, created_at)
        VALUES ('cust-a', 'biz-a', 'individual', 'Customer A', '2026-01-01T00:00:00.000Z')`).run();
      db.prepare(`INSERT INTO customers (id, business_id, type, name, created_at)
        VALUES ('cust-b', 'biz-b', 'individual', 'Customer B', '2026-01-01T00:00:00.000Z')`).run();
      const lead = db.prepare(`INSERT INTO leads
        (id, business_id, customer_id, title, created_at, updated_at)
        VALUES ('lead-a', 'biz-a', 'cust-a', 'Lead A', '2026-01-01', '2026-01-01')`);
      lead.run();
      expect(() => db.prepare(`INSERT INTO leads
        (id, business_id, customer_id, title, created_at, updated_at)
        VALUES ('bad-lead', 'biz-a', 'cust-b', 'Bad', '2026-01-01', '2026-01-01')`).run()).toThrow();
      const deal = (id: string, amount: number, currency: string, status = 'open') => db.prepare(`INSERT INTO deals
        (id, business_id, lead_id, title, amount_minor, currency, status, created_at, updated_at)
        VALUES (?, 'biz-a', 'lead-a', 'Deal', ?, ?, ?, '2026-01-01', '2026-01-01')`).run(id, amount, currency, status);
      deal('deal-a', 1500, 'USD');
      expect(() => deal('negative', -1, 'USD')).toThrow();
      expect(() => deal('fractional', 1.5, 'USD')).toThrow();
      expect(() => deal('bad-currency', 100, 'usd')).toThrow();
      expect(() => deal('bad-status', 100, 'USD', 'pending')).toThrow();
      expect(() => db.prepare(`INSERT INTO deals
        (id, business_id, lead_id, title, amount_minor, currency, created_at, updated_at)
        VALUES ('cross-deal', 'biz-b', 'lead-a', 'Bad', 1, 'USD', '2026-01-01', '2026-01-01')`).run()).toThrow();
      db.prepare(`INSERT INTO activities
        (id, business_id, lead_id, deal_id, type, title, created_at, updated_at)
        VALUES ('activity-a', 'biz-a', 'lead-a', 'deal-a',
        'call', 'Synthetic Call', '2026-01-01', '2026-01-01')`).run();

      for (const [table, id] of [
        ['leads', 'lead-a'],
        ['deals', 'deal-a'],
        ['activities', 'activity-a']
      ]) {
        expect(() => db.prepare(
          `DELETE FROM ${table} WHERE id = ?`
        ).run(id)).toThrow('Permanent deletion');
      }

      db.prepare("UPDATE activities SET archived = 1 WHERE id = 'activity-a'").run();
      expect(() => db.prepare(
        "UPDATE activities SET status = 'completed' WHERE id = 'activity-a'"
      ).run()).toThrow();

      db.prepare("UPDATE deals SET archived = 1 WHERE id = 'deal-a'").run();
      expect(() => db.prepare("UPDATE deals SET status = 'won' WHERE id = 'deal-a'").run()).toThrow();
      expect(() => db.prepare("DELETE FROM deals WHERE id = 'deal-a'").run()).toThrow();
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    } finally { db.close(); }
  });


  it('rejects new relationships to archived CRM records', () => {
    const db = openDatabase(':memory:');
    try {
      const now = '2026-01-01T00:00:00.000Z';

      db.prepare(`INSERT INTO businesses
        (id, name, created_at) VALUES (?, ?, ?)
      `).run('biz', 'Synthetic Business', now);

      for (const id of ['active', 'archived']) {
        db.prepare(`INSERT INTO customers
          (id, business_id, type, name, created_at)
          VALUES (?, 'biz', 'individual', ?, ?)
        `).run('customer-' + id, id, now);

        db.prepare(`INSERT INTO leads
          (id, business_id, customer_id, title, created_at, updated_at)
          VALUES (?, 'biz', ?, ?, ?, ?)
        `).run('lead-' + id, 'customer-' + id, id, now, now);

        db.prepare(`INSERT INTO deals
          (id, business_id, lead_id, title, amount_minor,
           currency, created_at, updated_at)
          VALUES (?, 'biz', ?, ?, 100, 'USD', ?, ?)
        `).run('deal-' + id, 'lead-' + id, id, now, now);
      }

      db.exec(`
        UPDATE customers SET archived = 1
          WHERE id = 'customer-archived';
        UPDATE leads SET archived = 1
          WHERE id = 'lead-archived';
        UPDATE deals SET archived = 1
          WHERE id = 'deal-archived';
      `);

      const relationships = [
        ['leads', 'customer'],
        ['deals', 'customer'],
        ['deals', 'lead'],
        ['activities', 'customer'],
        ['activities', 'lead'],
        ['activities', 'deal']
      ];

      for (const [table, parent] of relationships) {
        const id = 'test-' + table + '-' + parent;
        const column = parent + '_id';

        const extraColumns = table === 'deals'
          ? ", amount_minor, currency"
          : table === 'activities' ? ", type" : "";

        const extraValues = table === 'deals'
          ? ", 100, 'USD'"
          : table === 'activities' ? ", 'call'" : "";

        const insert = db.prepare(`
          INSERT INTO ${table}
          (id, business_id, ${column}, title,
           created_at, updated_at ${extraColumns})
          VALUES (?, 'biz', ?, 'Synthetic', ?, ? ${extraValues})
        `);

        expect(() => insert.run(
          id, parent + '-archived', now, now
        )).toThrow('Cannot link archived ' + parent);

        insert.run(id, parent + '-active', now, now);

        expect(() => db.prepare(`
          UPDATE ${table} SET ${column} = ? WHERE id = ?
        `).run(parent + '-archived', id))
          .toThrow('Cannot link archived ' + parent);

        expect(db.prepare(`
          SELECT ${column} AS parent_id
          FROM ${table} WHERE id = ?
        `).get(id)?.parent_id).toBe(parent + '-active');
      }

      expect(db.prepare(`
        SELECT customer_id FROM leads
        WHERE id = 'lead-archived'
      `).get()?.customer_id).toBe('customer-archived');

      expect(db.prepare(
        'PRAGMA foreign_key_check'
      ).all()).toEqual([]);

      expect(db.prepare(
        'PRAGMA integrity_check'
      ).get()?.integrity_check).toBe('ok');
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
              if (code !== 0 || output.trim() !== '9') {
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

    for (const version of [-1, 10]) {
      withTemporaryDatabase(path => {
        const db = new DatabaseSync(path);
        db.exec(`PRAGMA user_version = ${version}`);
        db.close();
        expect(() => openDatabase(path)).toThrow('Unsupported database version');
      });
    }
  });

  it('rolls back a failed version 2 to 3 migration atomically', () => {
    withTemporaryDatabase(path => {
      createVersionTwoDatabase(path);
      const db = new DatabaseSync(path);
      db.exec('CREATE TABLE deals (id TEXT PRIMARY KEY);');
      db.close();
      expect(() => openDatabase(path)).toThrow();
      const check = new DatabaseSync(path);
      try {
        expect(check.prepare('PRAGMA user_version').get()?.user_version).toBe(2);
        expect(check.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'leads'").get()).toBeUndefined();
        expect(check.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'deals'").get()).toBeDefined();
      } finally { check.close(); }
    });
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

  it('creates v4 tables and enforces product/category constraints', () => {
    const db = openDatabase(':memory:');
    try {
      const now = '2026-01-01T00:00:00.000Z';
      db.prepare('INSERT INTO businesses (id, name, created_at) VALUES (?, ?, ?)').run('biz-a', 'A', now);
      db.prepare('INSERT INTO businesses (id, name, created_at) VALUES (?, ?, ?)').run('biz-b', 'B', now);

      expect(() => db.prepare(`INSERT INTO product_categories
        (id, business_id, name, created_at, updated_at)
        VALUES ('c0', 'biz-a', '   ', ?, ?)`).run(now, now)).toThrow();
      expect(() => db.prepare(`INSERT INTO product_categories
        (id, business_id, name, created_at, updated_at)
        VALUES ('c1', 'biz-a', ?, ?, ?)`).run('x'.repeat(256), now, now)).toThrow();

      db.prepare(`INSERT INTO product_categories
        (id, business_id, name, description, created_at, updated_at)
        VALUES ('cat-a', 'biz-a', 'Hardware', 'Hand tools', ?, ?)`).run(now, now);

      expect(() => db.prepare(`INSERT INTO product_categories
        (id, business_id, name, created_at, updated_at)
        VALUES ('cat-a2', 'biz-a', 'hardware', ?, ?)`).run(now, now)).toThrow();
      db.prepare(`INSERT INTO product_categories
        (id, business_id, name, created_at, updated_at)
        VALUES ('cat-b', 'biz-b', 'hardware', ?, ?)`).run(now, now);

      db.prepare(`INSERT INTO products
        (id, business_id, category_id, sku, name, price_minor, cost_minor, currency, created_at, updated_at)
        VALUES ('prod-a', 'biz-a', 'cat-a', 'SKU-1', 'Widget', 500, 200, 'USD', ?, ?)`).run(now, now);
      const row = db.prepare("SELECT sku, name, unit, price_minor, cost_minor, stock_quantity, low_stock_threshold, archived FROM products WHERE id = 'prod-a'").get();
      expect(row).toMatchObject({
        sku: 'SKU-1', name: 'Widget', unit: 'piece',
        price_minor: 500, cost_minor: 200, stock_quantity: 0,
        low_stock_threshold: 0, archived: 0
      });

      db.prepare(`INSERT INTO products
        (id, business_id, sku, name, currency, created_at, updated_at)
        VALUES ('prod-default', 'biz-a', 'SKU-2', 'Default', 'USD', ?, ?)`).run(now, now);
      const dflt = db.prepare("SELECT price_minor, cost_minor FROM products WHERE id = 'prod-default'").get();
      expect(dflt).toMatchObject({ price_minor: 0, cost_minor: 0 });

      expect(() => db.prepare(`INSERT INTO products
        (id, business_id, sku, name, price_minor, cost_minor, currency, created_at, updated_at)
        VALUES ('p-sku-long', 'biz-a', ?, 'X', 0, 0, 'USD', ?, ?)`).run('s'.repeat(101), now, now)).toThrow();
      expect(() => db.prepare(`INSERT INTO products
        (id, business_id, sku, name, price_minor, cost_minor, currency, created_at, updated_at)
        VALUES ('p-name-long', 'biz-a', 'SKU-3', ?, 0, 0, 'USD', ?, ?)`).run('n'.repeat(256), now, now)).toThrow();
      expect(() => db.prepare(`INSERT INTO products
        (id, business_id, sku, name, unit, price_minor, cost_minor, currency, created_at, updated_at)
        VALUES ('p-unit-long', 'biz-a', 'SKU-4', 'N', ?, 0, 0, 'USD', ?, ?)`).run('u'.repeat(51), now, now)).toThrow();
      expect(() => db.prepare(`INSERT INTO products
        (id, business_id, sku, name, price_minor, cost_minor, currency, created_at, updated_at)
        VALUES ('p-cur', 'biz-a', 'SKU-5', 'N', 0, 0, 'usd', ?, ?)`).run(now, now)).toThrow();
      expect(() => db.prepare(`INSERT INTO products
        (id, business_id, sku, name, price_minor, cost_minor, currency, created_at, updated_at)
        VALUES ('p-neg-price', 'biz-a', 'SKU-6', 'N', -1, 0, 'USD', ?, ?)`).run(now, now)).toThrow();
      expect(() => db.prepare(`INSERT INTO products
        (id, business_id, sku, name, price_minor, cost_minor, currency, created_at, updated_at)
        VALUES ('p-neg-cost', 'biz-a', 'SKU-7', 'N', 0, -1, 'USD', ?, ?)`).run(now, now)).toThrow();
      expect(() => db.prepare(`INSERT INTO products
        (id, business_id, sku, name, price_minor, cost_minor, currency, created_at, updated_at)
        VALUES ('p-overflow', 'biz-a', 'SKU-8', 'N', 9007199254740992, 0, 'USD', ?, ?)`).run(now, now)).toThrow();
      expect(() => db.prepare(`INSERT INTO products
        (id, business_id, category_id, sku, name, price_minor, cost_minor, currency, created_at, updated_at)
        VALUES ('p-cross', 'biz-b', 'cat-a', 'SKU-9', 'N', 0, 0, 'USD', ?, ?)`).run(now, now)).toThrow();

      expect(() => db.prepare(`INSERT INTO products
        (id, business_id, sku, name, price_minor, cost_minor, currency, created_at, updated_at)
        VALUES ('p-dup-sku', 'biz-a', 'sku-1', 'Dup', 0, 0, 'USD', ?, ?)`).run(now, now)).toThrow();

      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
      expect(db.prepare('PRAGMA integrity_check').get()?.integrity_check).toBe('ok');
    } finally { db.close(); }
  });

  it('enforces inventory movement triggers and atomic stock updates under v5', () => {
    const db = openDatabase(':memory:');
    try {
      const now = '2026-01-01T00:00:00.000Z';
      db.prepare('INSERT INTO businesses (id, name, created_at) VALUES (?, ?, ?)').run('biz', 'B', now);
      db.prepare("INSERT INTO users (id, email, password_hash, salt, role, created_at) VALUES ('u1', 'u@example.test', 'h', 's', 'admin', ?)").run(now);

      // New products must start at stock_quantity = 0.
      expect(() => db.prepare(`INSERT INTO products
        (id, business_id, sku, name, price_minor, cost_minor, currency, stock_quantity, created_at, updated_at)
        VALUES ('prod-bad', 'biz', 'SKU', 'Prod', 100, 50, 'USD', 5, ?, ?)`).run(now, now)).toThrow();

      db.prepare(`INSERT INTO products
        (id, business_id, sku, name, price_minor, cost_minor, currency, created_at, updated_at)
        VALUES ('prod', 'biz', 'SKU', 'Prod', 100, 50, 'USD', ?, ?)`).run(now, now);

      const movement = (id: string, seq: number, type: string, delta: number, before: number, after: number, reason = 'ok', createdBy = 'u1') =>
        db.prepare(`INSERT INTO inventory_movements
          (id, business_id, product_id, ledger_seq, movement_type, quantity_delta, quantity_before, quantity_after, reason, created_by, created_at)
          VALUES (?, 'biz', 'prod', ?, ?, ?, ?, ?, ?, ?, ?)`)
          .run(id, seq, type, delta, before, after, reason, createdBy, now);

      movement('m-in', 1, 'in', 5, 0, 5);
      expect(db.prepare("SELECT stock_quantity FROM products WHERE id = 'prod'").get()?.stock_quantity).toBe(5);
      movement('m-out', 2, 'out', -2, 5, 3);
      expect(db.prepare("SELECT stock_quantity FROM products WHERE id = 'prod'").get()?.stock_quantity).toBe(3);
      movement('m-adj', 3, 'adjustment', -1, 3, 2);
      expect(db.prepare("SELECT stock_quantity FROM products WHERE id = 'prod'").get()?.stock_quantity).toBe(2);

      // Direction, arithmetic, safe-integer, stale-before and sequence
      // violations.
      expect(() => movement('m-bad-in', 4, 'in', -1, 2, 1)).toThrow();
      expect(() => movement('m-bad-out', 4, 'out', 1, 2, 3)).toThrow();
      expect(() => movement('m-bad-adj', 4, 'adjustment', 0, 2, 2)).toThrow();
      expect(() => movement('m-bad-type', 4, 'sideways', 1, 2, 3)).toThrow();
      expect(() => movement('m-stale-before', 4, 'in', 1, 99, 100)).toThrow();
      expect(() => movement('m-insufficient', 4, 'out', -100, 2, -98)).toThrow();
      expect(() => movement('m-empty-reason', 4, 'in', 1, 2, 3, '   ')).toThrow();
      expect(() => movement('m-bad-user', 4, 'in', 1, 2, 3, 'ok', 'missing-user')).toThrow();
      expect(() => movement('m-delta-over', 4, 'in', 9007199254740992, 2, 9007199254740994)).toThrow();
      expect(() => movement('m-seq-skip', 5, 'in', 1, 2, 3)).toThrow();
      expect(() => movement('m-seq-neg', -1, 'in', 1, 2, 3)).toThrow();
      expect(() => movement('m-seq-dup', 3, 'in', 1, 2, 3)).toThrow();

      expect(() => movement('m-bad-arith', 4, 'in', 3, 2, 6)).toThrow();
      expect(() => movement('m-neg-before', 4, 'in', 3, -1, 2)).toThrow();
      expect(() => movement('m-neg-after', 4, 'out', -3, 2, -1)).toThrow();

      const cols = db.prepare("PRAGMA table_info(inventory_movements)").all().map(c => c.name);
      expect(cols).not.toContain('archived');

      // Duplicate id rejection.
      expect(() => movement('m-in', 4, 'in', 1, 2, 3)).toThrow('Duplicate inventory movement id');

      // Movement is immutable.
      expect(() => db.prepare("UPDATE inventory_movements SET reason = 'x' WHERE id = 'm-in'").run()).toThrow();
      expect(() => db.prepare("DELETE FROM inventory_movements WHERE id = 'm-in'").run()).toThrow();

      // Direct stock manipulation is rejected.
      expect(() => db.prepare("UPDATE products SET stock_quantity = 999 WHERE id = 'prod'").run()).toThrow();

      // 0 -> 5 -> 0 replay-to-5 attack is rejected. Historical movement
      // m-in has before=0, after=5, but it is not the latest movement.
      db.prepare(`INSERT INTO inventory_movements
        (id, business_id, product_id, ledger_seq, movement_type, quantity_delta, quantity_before, quantity_after, reason, created_by, created_at)
        VALUES ('m-zero', 'biz', 'prod', 4, 'out', -2, 2, 0, 'cycle', 'u1', ?)`).run(now);
      expect(db.prepare("SELECT stock_quantity FROM products WHERE id = 'prod'").get()?.stock_quantity).toBe(0);
      expect(() => db.prepare("UPDATE products SET stock_quantity = 5 WHERE id = 'prod'").run()).toThrow();

      // Stock still equals latest movement's quantity_after.
      expect(db.prepare("SELECT stock_quantity FROM products WHERE id = 'prod'").get()?.stock_quantity).toBe(0);

      // Archived product protection.
      db.prepare("UPDATE products SET archived = 1 WHERE id = 'prod'").run();
      expect(() => db.prepare("UPDATE products SET name = 'renamed' WHERE id = 'prod'").run()).toThrow();
      expect(() => movement('m-archived', 5, 'in', 1, 0, 1)).toThrow();

      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
      expect(db.prepare('PRAGMA integrity_check').get()?.integrity_check).toBe('ok');
    } finally { db.close(); }
  });

  it('migrates a genuine v3 database to v4 while preserving CRM records', () => {
    withTemporaryDatabase(path => {
      const v3 = new DatabaseSync(path);
      v3.exec('PRAGMA foreign_keys = ON');
      v3.exec(`

            CREATE TABLE users (
              id TEXT PRIMARY KEY,
              email TEXT NOT NULL UNIQUE COLLATE NOCASE,
              password_hash TEXT NOT NULL,
              salt TEXT NOT NULL,
              role TEXT NOT NULL CHECK (
                role IN ('admin', 'manager', 'sales')
              ),
              created_at TEXT NOT NULL
            );

            CREATE TABLE sessions (
              token_hash TEXT PRIMARY KEY,
              user_id TEXT NOT NULL REFERENCES users(id)
                ON DELETE CASCADE,
              csrf_token TEXT NOT NULL,
              expires_at INTEGER NOT NULL
            );

            CREATE INDEX sessions_user_idx
              ON sessions(user_id);

            CREATE INDEX sessions_expiry_idx
              ON sessions(expires_at);

            CREATE TABLE audit_logs (
              id INTEGER PRIMARY KEY,
              user_id TEXT REFERENCES users(id),
              event TEXT NOT NULL,
              created_at TEXT NOT NULL
            );

            PRAGMA user_version = 1;


            CREATE TABLE businesses (
              id TEXT PRIMARY KEY,
              name TEXT NOT NULL,
              email TEXT,
              phone TEXT,
              address TEXT,
              currency TEXT,
              created_at TEXT NOT NULL
            );

            CREATE TABLE settings (
              business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
              key TEXT NOT NULL,
              value TEXT NOT NULL,
              PRIMARY KEY (business_id, key)
            );

            CREATE TABLE customers (
              id TEXT PRIMARY KEY,
              business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
              type TEXT NOT NULL CHECK (type IN ('individual','company')),
              name TEXT NOT NULL,
              email TEXT,
              phone TEXT,
              address TEXT,
              archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
              created_at TEXT NOT NULL
            );

            CREATE INDEX customers_business_idx ON customers(business_id);
            CREATE INDEX customers_archived_idx ON customers(archived);

            CREATE TABLE contacts (
              id TEXT PRIMARY KEY,
              customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
              name TEXT NOT NULL,
              email TEXT,
              phone TEXT,
              position TEXT,
              archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
              created_at TEXT NOT NULL
            );

            CREATE INDEX contacts_customer_idx ON contacts(customer_id);
            CREATE INDEX contacts_archived_idx ON contacts(archived);

            PRAGMA user_version = 2;


            CREATE UNIQUE INDEX customers_id_business_idx ON customers(id, business_id);
            CREATE TABLE leads (
              id TEXT PRIMARY KEY,
              business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
              customer_id TEXT,
              assigned_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
              title TEXT NOT NULL CHECK (length(trim(title)) > 0),
              status TEXT NOT NULL DEFAULT 'new'
                CHECK (status IN ('new', 'contacted', 'qualified', 'converted', 'lost')),
              archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
              created_at TEXT NOT NULL,
              updated_at TEXT NOT NULL,
              FOREIGN KEY (customer_id, business_id)
                REFERENCES customers(id, business_id) ON DELETE RESTRICT
            );
            CREATE UNIQUE INDEX leads_id_business_idx ON leads(id, business_id);
            CREATE INDEX leads_business_idx ON leads(business_id);
            CREATE INDEX leads_customer_idx ON leads(customer_id);
            CREATE INDEX leads_assigned_user_idx ON leads(assigned_user_id);
            CREATE INDEX leads_status_idx ON leads(status);
            CREATE INDEX leads_archived_idx ON leads(archived);

            CREATE TABLE deals (
              id TEXT PRIMARY KEY,
              business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
              customer_id TEXT,
              lead_id TEXT,
              assigned_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
              title TEXT NOT NULL CHECK (length(trim(title)) > 0),
              amount_minor INTEGER NOT NULL CHECK (
                amount_minor >= 0 AND typeof(amount_minor) = 'integer'
              ),
              currency TEXT NOT NULL CHECK (currency GLOB '[A-Z][A-Z][A-Z]'),
              status TEXT NOT NULL DEFAULT 'open'
                CHECK (status IN ('open', 'won', 'lost')),
              archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
              created_at TEXT NOT NULL,
              updated_at TEXT NOT NULL,
              UNIQUE (id, business_id),
              FOREIGN KEY (customer_id, business_id)
                REFERENCES customers(id, business_id) ON DELETE RESTRICT,
              FOREIGN KEY (lead_id, business_id)
                REFERENCES leads(id, business_id) ON DELETE RESTRICT
            );
            CREATE INDEX deals_business_idx ON deals(business_id);
            CREATE INDEX deals_customer_idx ON deals(customer_id);
            CREATE INDEX deals_lead_idx ON deals(lead_id);
            CREATE INDEX deals_assigned_user_idx ON deals(assigned_user_id);
            CREATE INDEX deals_status_idx ON deals(status);
            CREATE INDEX deals_archived_idx ON deals(archived);

            CREATE TABLE activities (
              id TEXT PRIMARY KEY,
              business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
              customer_id TEXT,
              lead_id TEXT,
              deal_id TEXT,
              assigned_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
              type TEXT NOT NULL CHECK (type IN ('call', 'email', 'meeting', 'task', 'note')),
              status TEXT NOT NULL DEFAULT 'planned'
                CHECK (status IN ('planned', 'completed', 'cancelled')),
              title TEXT NOT NULL CHECK (length(trim(title)) > 0),
              due_at TEXT,
              completed_at TEXT,
              archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
              created_at TEXT NOT NULL,
              updated_at TEXT NOT NULL,
              FOREIGN KEY (customer_id, business_id)
                REFERENCES customers(id, business_id) ON DELETE RESTRICT,
              FOREIGN KEY (lead_id, business_id)
                REFERENCES leads(id, business_id) ON DELETE RESTRICT,
              FOREIGN KEY (deal_id, business_id)
                REFERENCES deals(id, business_id) ON DELETE RESTRICT,
              UNIQUE (id, business_id),
              CHECK (customer_id IS NOT NULL OR lead_id IS NOT NULL OR deal_id IS NOT NULL)
            );
            CREATE INDEX activities_business_idx ON activities(business_id);
            CREATE INDEX activities_customer_idx ON activities(customer_id);
            CREATE INDEX activities_lead_idx ON activities(lead_id);
            CREATE INDEX activities_deal_idx ON activities(deal_id);
            CREATE INDEX activities_assigned_user_idx ON activities(assigned_user_id);
            CREATE INDEX activities_status_idx ON activities(status);
            CREATE INDEX activities_due_idx ON activities(due_at);
            CREATE INDEX activities_archived_idx ON activities(archived);

            CREATE TRIGGER leads_archive_read_only
              BEFORE UPDATE ON leads
              WHEN OLD.archived = 1
              BEGIN
                SELECT RAISE(ABORT, 'Archived leads are read-only');
              END;

            CREATE TRIGGER deals_archive_read_only
              BEFORE UPDATE ON deals
              WHEN OLD.archived = 1
              BEGIN
                SELECT RAISE(ABORT, 'Archived deals are read-only');
              END;

            CREATE TRIGGER activities_archive_read_only
              BEFORE UPDATE ON activities
              WHEN OLD.archived = 1
              BEGIN
                SELECT RAISE(ABORT, 'Archived activities are read-only');
              END;

            CREATE TRIGGER leads_prevent_hard_delete
              BEFORE DELETE ON leads
              BEGIN
                SELECT RAISE(ABORT, 'Permanent deletion of leads is prohibited');
              END;

            CREATE TRIGGER deals_prevent_hard_delete
              BEFORE DELETE ON deals
              BEGIN
                SELECT RAISE(ABORT, 'Permanent deletion of deals is prohibited');
              END;

            CREATE TRIGGER activities_prevent_hard_delete
              BEFORE DELETE ON activities
              BEGIN
                SELECT RAISE(ABORT, 'Permanent deletion of activities is prohibited');
              END;


            CREATE TRIGGER leads_customer_active_insert
              BEFORE INSERT ON leads
              WHEN NEW.customer_id IS NOT NULL
                AND EXISTS (
                  SELECT 1 FROM customers
                  WHERE id = NEW.customer_id
                    AND business_id = NEW.business_id
                    AND archived = 1
                )
              BEGIN
                SELECT RAISE(ABORT, 'Cannot link archived customer');
              END;


            CREATE TRIGGER leads_customer_active_update
              BEFORE UPDATE OF customer_id, business_id ON leads
              WHEN NEW.customer_id IS NOT NULL
                AND (
                  NEW.customer_id IS NOT OLD.customer_id
                  OR NEW.business_id IS NOT OLD.business_id
                )
                AND EXISTS (
                  SELECT 1 FROM customers
                  WHERE id = NEW.customer_id
                    AND business_id = NEW.business_id
                    AND archived = 1
                )
              BEGIN
                SELECT RAISE(ABORT, 'Cannot link archived customer');
              END;


            CREATE TRIGGER deals_customer_active_insert
              BEFORE INSERT ON deals
              WHEN NEW.customer_id IS NOT NULL
                AND EXISTS (
                  SELECT 1 FROM customers
                  WHERE id = NEW.customer_id
                    AND business_id = NEW.business_id
                    AND archived = 1
                )
              BEGIN
                SELECT RAISE(ABORT, 'Cannot link archived customer');
              END;


            CREATE TRIGGER deals_customer_active_update
              BEFORE UPDATE OF customer_id, business_id ON deals
              WHEN NEW.customer_id IS NOT NULL
                AND (
                  NEW.customer_id IS NOT OLD.customer_id
                  OR NEW.business_id IS NOT OLD.business_id
                )
                AND EXISTS (
                  SELECT 1 FROM customers
                  WHERE id = NEW.customer_id
                    AND business_id = NEW.business_id
                    AND archived = 1
                )
              BEGIN
                SELECT RAISE(ABORT, 'Cannot link archived customer');
              END;


            CREATE TRIGGER deals_lead_active_insert
              BEFORE INSERT ON deals
              WHEN NEW.lead_id IS NOT NULL
                AND EXISTS (
                  SELECT 1 FROM leads
                  WHERE id = NEW.lead_id
                    AND business_id = NEW.business_id
                    AND archived = 1
                )
              BEGIN
                SELECT RAISE(ABORT, 'Cannot link archived lead');
              END;


            CREATE TRIGGER deals_lead_active_update
              BEFORE UPDATE OF lead_id, business_id ON deals
              WHEN NEW.lead_id IS NOT NULL
                AND (
                  NEW.lead_id IS NOT OLD.lead_id
                  OR NEW.business_id IS NOT OLD.business_id
                )
                AND EXISTS (
                  SELECT 1 FROM leads
                  WHERE id = NEW.lead_id
                    AND business_id = NEW.business_id
                    AND archived = 1
                )
              BEGIN
                SELECT RAISE(ABORT, 'Cannot link archived lead');
              END;


            CREATE TRIGGER activities_customer_active_insert
              BEFORE INSERT ON activities
              WHEN NEW.customer_id IS NOT NULL
                AND EXISTS (
                  SELECT 1 FROM customers
                  WHERE id = NEW.customer_id
                    AND business_id = NEW.business_id
                    AND archived = 1
                )
              BEGIN
                SELECT RAISE(ABORT, 'Cannot link archived customer');
              END;


            CREATE TRIGGER activities_customer_active_update
              BEFORE UPDATE OF customer_id, business_id ON activities
              WHEN NEW.customer_id IS NOT NULL
                AND (
                  NEW.customer_id IS NOT OLD.customer_id
                  OR NEW.business_id IS NOT OLD.business_id
                )
                AND EXISTS (
                  SELECT 1 FROM customers
                  WHERE id = NEW.customer_id
                    AND business_id = NEW.business_id
                    AND archived = 1
                )
              BEGIN
                SELECT RAISE(ABORT, 'Cannot link archived customer');
              END;


            CREATE TRIGGER activities_lead_active_insert
              BEFORE INSERT ON activities
              WHEN NEW.lead_id IS NOT NULL
                AND EXISTS (
                  SELECT 1 FROM leads
                  WHERE id = NEW.lead_id
                    AND business_id = NEW.business_id
                    AND archived = 1
                )
              BEGIN
                SELECT RAISE(ABORT, 'Cannot link archived lead');
              END;


            CREATE TRIGGER activities_lead_active_update
              BEFORE UPDATE OF lead_id, business_id ON activities
              WHEN NEW.lead_id IS NOT NULL
                AND (
                  NEW.lead_id IS NOT OLD.lead_id
                  OR NEW.business_id IS NOT OLD.business_id
                )
                AND EXISTS (
                  SELECT 1 FROM leads
                  WHERE id = NEW.lead_id
                    AND business_id = NEW.business_id
                    AND archived = 1
                )
              BEGIN
                SELECT RAISE(ABORT, 'Cannot link archived lead');
              END;


            CREATE TRIGGER activities_deal_active_insert
              BEFORE INSERT ON activities
              WHEN NEW.deal_id IS NOT NULL
                AND EXISTS (
                  SELECT 1 FROM deals
                  WHERE id = NEW.deal_id
                    AND business_id = NEW.business_id
                    AND archived = 1
                )
              BEGIN
                SELECT RAISE(ABORT, 'Cannot link archived deal');
              END;


            CREATE TRIGGER activities_deal_active_update
              BEFORE UPDATE OF deal_id, business_id ON activities
              WHEN NEW.deal_id IS NOT NULL
                AND (
                  NEW.deal_id IS NOT OLD.deal_id
                  OR NEW.business_id IS NOT OLD.business_id
                )
                AND EXISTS (
                  SELECT 1 FROM deals
                  WHERE id = NEW.deal_id
                    AND business_id = NEW.business_id
                    AND archived = 1
                )
              BEGIN
                SELECT RAISE(ABORT, 'Cannot link archived deal');
              END;

            PRAGMA user_version = 3;

      `);
      const now = '2026-01-01T00:00:00.000Z';
      v3.prepare("INSERT INTO users (id, email, password_hash, salt, role, created_at) VALUES ('u1', 'u@example.test', 'h', 's', 'admin', ?)").run(now);
      v3.prepare('INSERT INTO businesses (id, name, created_at) VALUES (?, ?, ?)').run('biz', 'Synthetic', now);
      v3.prepare(`INSERT INTO customers (id, business_id, type, name, created_at)
        VALUES ('c1', 'biz', 'individual', 'Cust', ?)`).run(now);
      v3.prepare(`INSERT INTO leads (id, business_id, customer_id, title, created_at, updated_at)
        VALUES ('l1', 'biz', 'c1', 'Lead', ?, ?)`).run(now, now);
      v3.prepare(`INSERT INTO deals (id, business_id, customer_id, lead_id, title, amount_minor, currency, created_at, updated_at)
        VALUES ('d1', 'biz', 'c1', 'l1', 'Deal', 12345, 'USD', ?, ?)`).run(now, now);
      v3.prepare(`INSERT INTO activities (id, business_id, customer_id, lead_id, deal_id, type, title, created_at, updated_at)
        VALUES ('a1', 'biz', 'c1', 'l1', 'd1', 'call', 'Call', ?, ?)`).run(now, now);
      expect(v3.prepare('PRAGMA user_version').get()?.user_version).toBe(3);
      v3.close();

      const db = openDatabase(path);
      try {
        expect(db.prepare('PRAGMA user_version').get()?.user_version).toBe(9);
        expect(db.prepare("SELECT name FROM customers WHERE id = 'c1'").get()?.name).toBe('Cust');
        expect(db.prepare("SELECT title FROM leads WHERE id = 'l1'").get()?.title).toBe('Lead');
        expect(db.prepare("SELECT title FROM deals WHERE id = 'd1'").get()?.title).toBe('Deal');
        expect(db.prepare("SELECT title FROM activities WHERE id = 'a1'").get()?.title).toBe('Call');
        expect(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'products'").get()).toBeDefined();
        expect(db.prepare('PRAGMA integrity_check').get()?.integrity_check).toBe('ok');
        expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
      } finally { db.close(); }
    });
  });

  it('rolls back a failed v3 to v4 migration atomically', () => {
    withTemporaryDatabase(path => {
      const v3 = new DatabaseSync(path);
      v3.exec('PRAGMA foreign_keys = ON');
      v3.exec(`

            CREATE TABLE users (
              id TEXT PRIMARY KEY,
              email TEXT NOT NULL UNIQUE COLLATE NOCASE,
              password_hash TEXT NOT NULL,
              salt TEXT NOT NULL,
              role TEXT NOT NULL CHECK (
                role IN ('admin', 'manager', 'sales')
              ),
              created_at TEXT NOT NULL
            );

            CREATE TABLE sessions (
              token_hash TEXT PRIMARY KEY,
              user_id TEXT NOT NULL REFERENCES users(id)
                ON DELETE CASCADE,
              csrf_token TEXT NOT NULL,
              expires_at INTEGER NOT NULL
            );

            CREATE INDEX sessions_user_idx
              ON sessions(user_id);

            CREATE INDEX sessions_expiry_idx
              ON sessions(expires_at);

            CREATE TABLE audit_logs (
              id INTEGER PRIMARY KEY,
              user_id TEXT REFERENCES users(id),
              event TEXT NOT NULL,
              created_at TEXT NOT NULL
            );

            PRAGMA user_version = 1;


            CREATE TABLE businesses (
              id TEXT PRIMARY KEY,
              name TEXT NOT NULL,
              email TEXT,
              phone TEXT,
              address TEXT,
              currency TEXT,
              created_at TEXT NOT NULL
            );

            CREATE TABLE settings (
              business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
              key TEXT NOT NULL,
              value TEXT NOT NULL,
              PRIMARY KEY (business_id, key)
            );

            CREATE TABLE customers (
              id TEXT PRIMARY KEY,
              business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
              type TEXT NOT NULL CHECK (type IN ('individual','company')),
              name TEXT NOT NULL,
              email TEXT,
              phone TEXT,
              address TEXT,
              archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
              created_at TEXT NOT NULL
            );

            CREATE INDEX customers_business_idx ON customers(business_id);
            CREATE INDEX customers_archived_idx ON customers(archived);

            CREATE TABLE contacts (
              id TEXT PRIMARY KEY,
              customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
              name TEXT NOT NULL,
              email TEXT,
              phone TEXT,
              position TEXT,
              archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
              created_at TEXT NOT NULL
            );

            CREATE INDEX contacts_customer_idx ON contacts(customer_id);
            CREATE INDEX contacts_archived_idx ON contacts(archived);

            PRAGMA user_version = 2;


            CREATE UNIQUE INDEX customers_id_business_idx ON customers(id, business_id);
            CREATE TABLE leads (
              id TEXT PRIMARY KEY,
              business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
              customer_id TEXT,
              assigned_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
              title TEXT NOT NULL CHECK (length(trim(title)) > 0),
              status TEXT NOT NULL DEFAULT 'new'
                CHECK (status IN ('new', 'contacted', 'qualified', 'converted', 'lost')),
              archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
              created_at TEXT NOT NULL,
              updated_at TEXT NOT NULL,
              FOREIGN KEY (customer_id, business_id)
                REFERENCES customers(id, business_id) ON DELETE RESTRICT
            );
            CREATE UNIQUE INDEX leads_id_business_idx ON leads(id, business_id);
            CREATE INDEX leads_business_idx ON leads(business_id);
            CREATE INDEX leads_customer_idx ON leads(customer_id);
            CREATE INDEX leads_assigned_user_idx ON leads(assigned_user_id);
            CREATE INDEX leads_status_idx ON leads(status);
            CREATE INDEX leads_archived_idx ON leads(archived);

            CREATE TABLE deals (
              id TEXT PRIMARY KEY,
              business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
              customer_id TEXT,
              lead_id TEXT,
              assigned_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
              title TEXT NOT NULL CHECK (length(trim(title)) > 0),
              amount_minor INTEGER NOT NULL CHECK (
                amount_minor >= 0 AND typeof(amount_minor) = 'integer'
              ),
              currency TEXT NOT NULL CHECK (currency GLOB '[A-Z][A-Z][A-Z]'),
              status TEXT NOT NULL DEFAULT 'open'
                CHECK (status IN ('open', 'won', 'lost')),
              archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
              created_at TEXT NOT NULL,
              updated_at TEXT NOT NULL,
              UNIQUE (id, business_id),
              FOREIGN KEY (customer_id, business_id)
                REFERENCES customers(id, business_id) ON DELETE RESTRICT,
              FOREIGN KEY (lead_id, business_id)
                REFERENCES leads(id, business_id) ON DELETE RESTRICT
            );
            CREATE INDEX deals_business_idx ON deals(business_id);
            CREATE INDEX deals_customer_idx ON deals(customer_id);
            CREATE INDEX deals_lead_idx ON deals(lead_id);
            CREATE INDEX deals_assigned_user_idx ON deals(assigned_user_id);
            CREATE INDEX deals_status_idx ON deals(status);
            CREATE INDEX deals_archived_idx ON deals(archived);

            CREATE TABLE activities (
              id TEXT PRIMARY KEY,
              business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
              customer_id TEXT,
              lead_id TEXT,
              deal_id TEXT,
              assigned_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
              type TEXT NOT NULL CHECK (type IN ('call', 'email', 'meeting', 'task', 'note')),
              status TEXT NOT NULL DEFAULT 'planned'
                CHECK (status IN ('planned', 'completed', 'cancelled')),
              title TEXT NOT NULL CHECK (length(trim(title)) > 0),
              due_at TEXT,
              completed_at TEXT,
              archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
              created_at TEXT NOT NULL,
              updated_at TEXT NOT NULL,
              FOREIGN KEY (customer_id, business_id)
                REFERENCES customers(id, business_id) ON DELETE RESTRICT,
              FOREIGN KEY (lead_id, business_id)
                REFERENCES leads(id, business_id) ON DELETE RESTRICT,
              FOREIGN KEY (deal_id, business_id)
                REFERENCES deals(id, business_id) ON DELETE RESTRICT,
              UNIQUE (id, business_id),
              CHECK (customer_id IS NOT NULL OR lead_id IS NOT NULL OR deal_id IS NOT NULL)
            );
            CREATE INDEX activities_business_idx ON activities(business_id);
            CREATE INDEX activities_customer_idx ON activities(customer_id);
            CREATE INDEX activities_lead_idx ON activities(lead_id);
            CREATE INDEX activities_deal_idx ON activities(deal_id);
            CREATE INDEX activities_assigned_user_idx ON activities(assigned_user_id);
            CREATE INDEX activities_status_idx ON activities(status);
            CREATE INDEX activities_due_idx ON activities(due_at);
            CREATE INDEX activities_archived_idx ON activities(archived);

            CREATE TRIGGER leads_archive_read_only
              BEFORE UPDATE ON leads
              WHEN OLD.archived = 1
              BEGIN
                SELECT RAISE(ABORT, 'Archived leads are read-only');
              END;

            CREATE TRIGGER deals_archive_read_only
              BEFORE UPDATE ON deals
              WHEN OLD.archived = 1
              BEGIN
                SELECT RAISE(ABORT, 'Archived deals are read-only');
              END;

            CREATE TRIGGER activities_archive_read_only
              BEFORE UPDATE ON activities
              WHEN OLD.archived = 1
              BEGIN
                SELECT RAISE(ABORT, 'Archived activities are read-only');
              END;

            CREATE TRIGGER leads_prevent_hard_delete
              BEFORE DELETE ON leads
              BEGIN
                SELECT RAISE(ABORT, 'Permanent deletion of leads is prohibited');
              END;

            CREATE TRIGGER deals_prevent_hard_delete
              BEFORE DELETE ON deals
              BEGIN
                SELECT RAISE(ABORT, 'Permanent deletion of deals is prohibited');
              END;

            CREATE TRIGGER activities_prevent_hard_delete
              BEFORE DELETE ON activities
              BEGIN
                SELECT RAISE(ABORT, 'Permanent deletion of activities is prohibited');
              END;


            CREATE TRIGGER leads_customer_active_insert
              BEFORE INSERT ON leads
              WHEN NEW.customer_id IS NOT NULL
                AND EXISTS (
                  SELECT 1 FROM customers
                  WHERE id = NEW.customer_id
                    AND business_id = NEW.business_id
                    AND archived = 1
                )
              BEGIN
                SELECT RAISE(ABORT, 'Cannot link archived customer');
              END;


            CREATE TRIGGER leads_customer_active_update
              BEFORE UPDATE OF customer_id, business_id ON leads
              WHEN NEW.customer_id IS NOT NULL
                AND (
                  NEW.customer_id IS NOT OLD.customer_id
                  OR NEW.business_id IS NOT OLD.business_id
                )
                AND EXISTS (
                  SELECT 1 FROM customers
                  WHERE id = NEW.customer_id
                    AND business_id = NEW.business_id
                    AND archived = 1
                )
              BEGIN
                SELECT RAISE(ABORT, 'Cannot link archived customer');
              END;


            CREATE TRIGGER deals_customer_active_insert
              BEFORE INSERT ON deals
              WHEN NEW.customer_id IS NOT NULL
                AND EXISTS (
                  SELECT 1 FROM customers
                  WHERE id = NEW.customer_id
                    AND business_id = NEW.business_id
                    AND archived = 1
                )
              BEGIN
                SELECT RAISE(ABORT, 'Cannot link archived customer');
              END;


            CREATE TRIGGER deals_customer_active_update
              BEFORE UPDATE OF customer_id, business_id ON deals
              WHEN NEW.customer_id IS NOT NULL
                AND (
                  NEW.customer_id IS NOT OLD.customer_id
                  OR NEW.business_id IS NOT OLD.business_id
                )
                AND EXISTS (
                  SELECT 1 FROM customers
                  WHERE id = NEW.customer_id
                    AND business_id = NEW.business_id
                    AND archived = 1
                )
              BEGIN
                SELECT RAISE(ABORT, 'Cannot link archived customer');
              END;


            CREATE TRIGGER deals_lead_active_insert
              BEFORE INSERT ON deals
              WHEN NEW.lead_id IS NOT NULL
                AND EXISTS (
                  SELECT 1 FROM leads
                  WHERE id = NEW.lead_id
                    AND business_id = NEW.business_id
                    AND archived = 1
                )
              BEGIN
                SELECT RAISE(ABORT, 'Cannot link archived lead');
              END;


            CREATE TRIGGER deals_lead_active_update
              BEFORE UPDATE OF lead_id, business_id ON deals
              WHEN NEW.lead_id IS NOT NULL
                AND (
                  NEW.lead_id IS NOT OLD.lead_id
                  OR NEW.business_id IS NOT OLD.business_id
                )
                AND EXISTS (
                  SELECT 1 FROM leads
                  WHERE id = NEW.lead_id
                    AND business_id = NEW.business_id
                    AND archived = 1
                )
              BEGIN
                SELECT RAISE(ABORT, 'Cannot link archived lead');
              END;


            CREATE TRIGGER activities_customer_active_insert
              BEFORE INSERT ON activities
              WHEN NEW.customer_id IS NOT NULL
                AND EXISTS (
                  SELECT 1 FROM customers
                  WHERE id = NEW.customer_id
                    AND business_id = NEW.business_id
                    AND archived = 1
                )
              BEGIN
                SELECT RAISE(ABORT, 'Cannot link archived customer');
              END;


            CREATE TRIGGER activities_customer_active_update
              BEFORE UPDATE OF customer_id, business_id ON activities
              WHEN NEW.customer_id IS NOT NULL
                AND (
                  NEW.customer_id IS NOT OLD.customer_id
                  OR NEW.business_id IS NOT OLD.business_id
                )
                AND EXISTS (
                  SELECT 1 FROM customers
                  WHERE id = NEW.customer_id
                    AND business_id = NEW.business_id
                    AND archived = 1
                )
              BEGIN
                SELECT RAISE(ABORT, 'Cannot link archived customer');
              END;


            CREATE TRIGGER activities_lead_active_insert
              BEFORE INSERT ON activities
              WHEN NEW.lead_id IS NOT NULL
                AND EXISTS (
                  SELECT 1 FROM leads
                  WHERE id = NEW.lead_id
                    AND business_id = NEW.business_id
                    AND archived = 1
                )
              BEGIN
                SELECT RAISE(ABORT, 'Cannot link archived lead');
              END;


            CREATE TRIGGER activities_lead_active_update
              BEFORE UPDATE OF lead_id, business_id ON activities
              WHEN NEW.lead_id IS NOT NULL
                AND (
                  NEW.lead_id IS NOT OLD.lead_id
                  OR NEW.business_id IS NOT OLD.business_id
                )
                AND EXISTS (
                  SELECT 1 FROM leads
                  WHERE id = NEW.lead_id
                    AND business_id = NEW.business_id
                    AND archived = 1
                )
              BEGIN
                SELECT RAISE(ABORT, 'Cannot link archived lead');
              END;


            CREATE TRIGGER activities_deal_active_insert
              BEFORE INSERT ON activities
              WHEN NEW.deal_id IS NOT NULL
                AND EXISTS (
                  SELECT 1 FROM deals
                  WHERE id = NEW.deal_id
                    AND business_id = NEW.business_id
                    AND archived = 1
                )
              BEGIN
                SELECT RAISE(ABORT, 'Cannot link archived deal');
              END;


            CREATE TRIGGER activities_deal_active_update
              BEFORE UPDATE OF deal_id, business_id ON activities
              WHEN NEW.deal_id IS NOT NULL
                AND (
                  NEW.deal_id IS NOT OLD.deal_id
                  OR NEW.business_id IS NOT OLD.business_id
                )
                AND EXISTS (
                  SELECT 1 FROM deals
                  WHERE id = NEW.deal_id
                    AND business_id = NEW.business_id
                    AND archived = 1
                )
              BEGIN
                SELECT RAISE(ABORT, 'Cannot link archived deal');
              END;

            PRAGMA user_version = 3;

      `);
      v3.exec('CREATE TABLE products (id TEXT PRIMARY KEY);');
      v3.close();

      expect(() => openDatabase(path)).toThrow();
      const check = new DatabaseSync(path);
      try {
        expect(check.prepare('PRAGMA user_version').get()?.user_version).toBe(3);
        expect(check.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'product_categories'").get()).toBeUndefined();
        expect(check.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'inventory_movements'").get()).toBeUndefined();
        expect(check.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'products'").get()).toBeDefined();
      } finally { check.close(); }
    });
  });

  it('rejects product and category identity, business ownership, and replacement changes', () => {
    const db = openDatabase(':memory:');
    try {
      const now = '2026-01-01T00:00:00.000Z';
      db.prepare('INSERT INTO businesses (id, name, created_at) VALUES (?, ?, ?)').run('biz-a', 'A', now);
      db.prepare('INSERT INTO businesses (id, name, created_at) VALUES (?, ?, ?)').run('biz-b', 'B', now);
      db.prepare(`INSERT INTO product_categories (id, business_id, name, created_at, updated_at)
        VALUES ('cat-a', 'biz-a', 'Cat A', ?, ?)`).run(now, now);
      db.prepare(`INSERT INTO products
        (id, business_id, category_id, sku, name, price_minor, cost_minor, currency, created_at, updated_at)
        VALUES ('prod-a', 'biz-a', 'cat-a', 'SKU-A', 'P', 100, 50, 'USD', ?, ?)`).run(now, now);

      expect(() => db.prepare("UPDATE products SET id = 'prod-z' WHERE id = 'prod-a'").run()).toThrow();
      expect(() => db.prepare("UPDATE products SET business_id = 'biz-b' WHERE id = 'prod-a'").run()).toThrow();
      expect(() => db.prepare("UPDATE product_categories SET id = 'cat-z' WHERE id = 'cat-a'").run()).toThrow();
      expect(() => db.prepare("UPDATE product_categories SET business_id = 'biz-b' WHERE id = 'cat-a'").run()).toThrow();
      expect(() => db.prepare("DELETE FROM products WHERE id = 'prod-a'").run()).toThrow();
      expect(() => db.prepare("DELETE FROM product_categories WHERE id = 'cat-a'").run()).toThrow();

      // Duplicate id and SKU/category name conflicts blocked explicitly.
      expect(() => db.prepare(`INSERT INTO products
        (id, business_id, sku, name, price_minor, cost_minor, currency, created_at, updated_at)
        VALUES ('prod-a', 'biz-a', 'SKU-OTHER', 'X', 100, 50, 'USD', ?, ?)`).run(now, now)).toThrow();
      expect(() => db.prepare(`INSERT INTO products
        (id, business_id, sku, name, price_minor, cost_minor, currency, created_at, updated_at)
        VALUES ('prod-dup-sku', 'biz-a', 'sku-a', 'X', 100, 50, 'USD', ?, ?)`).run(now, now)).toThrow();
      expect(() => db.prepare(`INSERT OR IGNORE INTO products
        (id, business_id, sku, name, price_minor, cost_minor, currency, created_at, updated_at)
        VALUES ('prod-dup-sku2', 'biz-a', 'SKU-A', 'X', 100, 50, 'USD', ?, ?)`).run(now, now)).toThrow();
      expect(() => db.prepare(`INSERT INTO product_categories
        (id, business_id, name, created_at, updated_at)
        VALUES ('cat-dup', 'biz-a', 'cat a', ?, ?)`).run(now, now)).toThrow();
      expect(() => db.prepare(`INSERT OR IGNORE INTO product_categories
        (id, business_id, name, created_at, updated_at)
        VALUES ('cat-dup2', 'biz-a', 'Cat A', ?, ?)`).run(now, now)).toThrow();

      // Archived category cannot be newly linked; existing link preserved.
      db.prepare("UPDATE product_categories SET archived = 1 WHERE id = 'cat-a'").run();
      expect(() => db.prepare(`INSERT INTO products
        (id, business_id, category_id, sku, name, price_minor, cost_minor, currency, created_at, updated_at)
        VALUES ('prod-b', 'biz-a', 'cat-a', 'SKU-B', 'P', 100, 50, 'USD', ?, ?)`).run(now, now)).toThrow();
      expect(() => db.prepare("UPDATE product_categories SET description = 'x' WHERE id = 'cat-a'").run()).toThrow();

      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    } finally { db.close(); }
  });

  it('rejects replacement and conflict-resolution bypasses on the ledger', () => {
    const db = openDatabase(':memory:');
    try {
      const now = '2026-01-01T00:00:00.000Z';
      db.prepare('INSERT INTO businesses (id, name, created_at) VALUES (?, ?, ?)').run('biz', 'B', now);
      db.prepare("INSERT INTO users (id, email, password_hash, salt, role, created_at) VALUES ('u1', 'u@example.test', 'h', 's', 'admin', ?)").run(now);
      db.prepare(`INSERT INTO products
        (id, business_id, sku, name, price_minor, cost_minor, currency, created_at, updated_at)
        VALUES ('prod', 'biz', 'SKU', 'P', 100, 50, 'USD', ?, ?)`).run(now, now);
      db.prepare(`INSERT INTO inventory_movements
        (id, business_id, product_id, ledger_seq, movement_type, quantity_delta, quantity_before, quantity_after, reason, created_by, created_at)
        VALUES ('m1', 'biz', 'prod', 1, 'in', 5, 0, 5, 'ok', 'u1', ?)`).run(now);

      expect(() => db.prepare(`INSERT OR REPLACE INTO inventory_movements
        (id, business_id, product_id, ledger_seq, movement_type, quantity_delta, quantity_before, quantity_after, reason, created_by, created_at)
        VALUES ('m1', 'biz', 'prod', 1, 'in', 5, 0, 5, 'ok', 'u1', ?)`).run(now)).toThrow();
      expect(() => db.prepare(`INSERT OR IGNORE INTO inventory_movements
        (id, business_id, product_id, ledger_seq, movement_type, quantity_delta, quantity_before, quantity_after, reason, created_by, created_at)
        VALUES ('m1', 'biz', 'prod', 1, 'in', 5, 0, 5, 'ok', 'u1', ?)`).run(now)).toThrow();
      expect(() => db.prepare(`REPLACE INTO inventory_movements
        (id, business_id, product_id, ledger_seq, movement_type, quantity_delta, quantity_before, quantity_after, reason, created_by, created_at)
        VALUES ('m1', 'biz', 'prod', 1, 'in', 5, 0, 5, 'ok', 'u1', ?)`).run(now)).toThrow();
      expect(db.prepare("SELECT COUNT(*) AS n FROM inventory_movements WHERE id = 'm1'").get()?.n).toBe(1);
      expect(db.prepare("SELECT stock_quantity FROM products WHERE id = 'prod'").get()?.stock_quantity).toBe(5);
    } finally { db.close(); }
  });

  it('rejects cross-business relationships and movements against foreign products', () => {
    const db = openDatabase(':memory:');
    try {
      const now = '2026-01-01T00:00:00.000Z';
      db.prepare('INSERT INTO businesses (id, name, created_at) VALUES (?, ?, ?)').run('biz-a', 'A', now);
      db.prepare('INSERT INTO businesses (id, name, created_at) VALUES (?, ?, ?)').run('biz-b', 'B', now);
      db.prepare("INSERT INTO users (id, email, password_hash, salt, role, created_at) VALUES ('u1', 'u@example.test', 'h', 's', 'admin', ?)").run(now);
      db.prepare(`INSERT INTO products
        (id, business_id, sku, name, price_minor, cost_minor, currency, created_at, updated_at)
        VALUES ('prod-a', 'biz-a', 'SKU-A', 'P', 100, 50, 'USD', ?, ?)`).run(now, now);
      db.prepare(`INSERT INTO products
        (id, business_id, sku, name, price_minor, cost_minor, currency, created_at, updated_at)
        VALUES ('prod-b', 'biz-b', 'SKU-B', 'P', 100, 50, 'USD', ?, ?)`).run(now, now);
      expect(() => db.prepare(`INSERT INTO inventory_movements
        (id, business_id, product_id, ledger_seq, movement_type, quantity_delta, quantity_before, quantity_after, reason, created_by, created_at)
        VALUES ('m-cross', 'biz-a', 'prod-b', 1, 'in', 1, 0, 1, 'ok', 'u1', ?)`).run(now)).toThrow();
      db.prepare(`INSERT INTO product_categories (id, business_id, name, created_at, updated_at)
        VALUES ('cat-b', 'biz-b', 'Cat', ?, ?)`).run(now, now);
      expect(() => db.prepare(`INSERT INTO products
        (id, business_id, category_id, sku, name, price_minor, cost_minor, currency, created_at, updated_at)
        VALUES ('prod-cross', 'biz-a', 'cat-b', 'SKU-C', 'P', 100, 50, 'USD', ?, ?)`).run(now, now)).toThrow();
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    } finally { db.close(); }
  });

  it('rolls back v4 -> v5 migration if legacy inventory chain is inconsistent', () => {
    withTemporaryDatabase(path => {
      // Build a genuine V4 database from the historical fixture.
      const setup = new DatabaseSync(path);
      setup.exec('PRAGMA foreign_keys = ON');
      setup.exec(readFileSync('tests/fixtures/schema-v4.sql', 'utf8'));
      const now = '2026-01-01T00:00:00.000Z';
      setup.prepare('INSERT INTO businesses (id, name, created_at) VALUES (?, ?, ?)').run('biz', 'B', now);
      setup.prepare("INSERT INTO users (id, email, password_hash, salt, role, created_at) VALUES ('u1', 'u@example.test', 'h', 's', 'admin', ?)").run(now);
      setup.prepare(`INSERT INTO products
        (id, business_id, sku, name, price_minor, cost_minor, currency, stock_quantity, created_at, updated_at)
        VALUES ('prod', 'biz', 'SKU', 'P', 100, 50, 'USD', 3, ?, ?)`).run(now, now);
      setup.prepare(`INSERT INTO inventory_movements
        (id, business_id, product_id, movement_type, quantity_delta, quantity_before, quantity_after, reason, created_by, created_at)
        VALUES ('m-ok', 'biz', 'prod', 'in', 5, 0, 5, 'ok', 'u1', ?)`).run(now);
      setup.close();

      expect(() => openDatabase(path)).toThrow(/pre-migration check failed/);
      const check = new DatabaseSync(path);
      try {
        expect(check.prepare('PRAGMA user_version').get()?.user_version).toBe(4);
        expect(check.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND name = 'inventory_movements_apply_stock'").get()).toBeUndefined();
        expect(check.prepare("SELECT COUNT(*) AS n FROM inventory_movements WHERE id = 'm-ok'").get()?.n).toBe(1);
      } finally { check.close(); }
    });
  });

  it('migrates a genuine v4 database to v5 while preserving CRM and valid inventory records', () => {
    withTemporaryDatabase(path => {
      const setup = new DatabaseSync(path);
      setup.exec('PRAGMA foreign_keys = ON');
      setup.exec(readFileSync('tests/fixtures/schema-v4.sql', 'utf8'));
      const now = '2026-01-01T00:00:00.000Z';
      setup.prepare('INSERT INTO businesses (id, name, created_at) VALUES (?, ?, ?)').run('biz', 'B', now);
      setup.prepare("INSERT INTO users (id, email, password_hash, salt, role, created_at) VALUES ('u1', 'u@example.test', 'h', 's', 'admin', ?)").run(now);
      setup.prepare(`INSERT INTO customers (id, business_id, type, name, created_at) VALUES ('c1', 'biz', 'individual', 'Cust', ?)`).run(now);
      setup.prepare(`INSERT INTO products
        (id, business_id, sku, name, price_minor, cost_minor, currency, stock_quantity, created_at, updated_at)
        VALUES ('prod', 'biz', 'SKU', 'P', 100, 50, 'USD', 5, ?, ?)`).run(now, now);
      setup.prepare(`INSERT INTO inventory_movements
        (id, business_id, product_id, movement_type, quantity_delta, quantity_before, quantity_after, reason, created_by, created_at)
        VALUES ('m1', 'biz', 'prod', 'in', 5, 0, 5, 'ok', 'u1', ?)`).run(now);
      setup.close();

      const db = openDatabase(path);
      try {
        expect(db.prepare('PRAGMA user_version').get()?.user_version).toBe(9);
        expect(db.prepare("SELECT name FROM customers WHERE id = 'c1'").get()?.name).toBe('Cust');
        expect(db.prepare("SELECT stock_quantity FROM products WHERE id = 'prod'").get()?.stock_quantity).toBe(5);
        expect(db.prepare("SELECT ledger_seq FROM inventory_movements WHERE id = 'm1'").get()?.ledger_seq).toBe(1);
        expect(() => db.prepare("UPDATE products SET stock_quantity = 999 WHERE id = 'prod'").run()).toThrow();
        expect(db.prepare('PRAGMA integrity_check').get()?.integrity_check).toBe('ok');
        expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
      } finally { db.close(); }
    });
  });

  it('supports long alternating movements with deltas near MAX_SAFE_INTEGER', () => {
    const db = openDatabase(':memory:');
    try {
      const now = '2026-01-01T00:00:00.000Z';
      const MAX = 9007199254740991;
      db.prepare('INSERT INTO businesses (id, name, created_at) VALUES (?, ?, ?)').run('biz', 'B', now);
      db.prepare("INSERT INTO users (id, email, password_hash, salt, role, created_at) VALUES ('u1', 'u@example.test', 'h', 's', 'admin', ?)").run(now);
      db.prepare(`INSERT INTO products
        (id, business_id, sku, name, price_minor, cost_minor, currency, created_at, updated_at)
        VALUES ('prod', 'biz', 'SKU', 'P', 100, 50, 'USD', ?, ?)`).run(now, now);

      const insert = db.prepare(`INSERT INTO inventory_movements
        (id, business_id, product_id, ledger_seq, movement_type, quantity_delta, quantity_before, quantity_after, reason, created_by, created_at)
        VALUES (?, 'biz', 'prod', ?, ?, ?, ?, ?, 'cycle', 'u1', ?)`);
      db.exec('BEGIN IMMEDIATE');
      try {
        for (let i = 0; i < 2200; i++) {
          const seq = i + 1;
          if (i % 2 === 0) {
            // IN: 0 -> MAX
            insert.run('m' + seq, seq, 'in', MAX, 0, MAX, now);
          } else {
            // OUT: MAX -> 0
            insert.run('m' + seq, seq, 'out', -MAX, MAX, 0, now);
          }

          expect(db.prepare(
            "SELECT stock_quantity FROM products WHERE id = 'prod'"
          ).get()?.stock_quantity).toBe(i % 2 === 0 ? MAX : 0);
        }
        db.exec('COMMIT');
      } catch (e) { db.exec('ROLLBACK'); throw e; }

      // Final state after 2200 movements: stock = 0, ledger_seq = 2200.
      expect(db.prepare("SELECT stock_quantity FROM products WHERE id = 'prod'").get()?.stock_quantity).toBe(0);
      expect(db.prepare("SELECT MAX(ledger_seq) AS s FROM inventory_movements").get()?.s).toBe(2200);
      expect(db.prepare("SELECT COUNT(*) AS n FROM inventory_movements").get()?.n).toBe(2200);

      // Direct replay-to-MAX is rejected.
      expect(() => db.prepare("UPDATE products SET stock_quantity = ? WHERE id = 'prod'").run(MAX)).toThrow();

      // A sequence that skips existing positions is rejected.
      expect(() => insert.run('m9999999999', MAX, 'in', 1, 0, 1, now)).toThrow();

      expect(db.prepare('PRAGMA integrity_check').get()?.integrity_check).toBe('ok');
    } finally { db.close(); }
  });

  it('serializes concurrent stock movements on the same product', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'sales-crm-concurrent-stock-'));
    const path = join(directory, 'concurrent.sqlite');
    try {
      const setup = openDatabase(path);
      const now = '2026-01-01T00:00:00.000Z';
      setup.prepare('INSERT INTO businesses (id, name, created_at) VALUES (?, ?, ?)').run('biz', 'B', now);
      setup.prepare("INSERT INTO users (id, email, password_hash, salt, role, created_at) VALUES ('u1', 'u@example.test', 'h', 's', 'admin', ?)").run(now);
      setup.prepare(`INSERT INTO products
        (id, business_id, sku, name, price_minor, cost_minor, currency, created_at, updated_at)
        VALUES ('prod', 'biz', 'SKU', 'P', 100, 50, 'USD', ?, ?)`).run(now, now);
      setup.close();

      // Two concurrent child processes each try to insert one movement.
      // Only one can win because both compute ledger_seq=1; the other must
      // fail with a duplicate ledger_seq or conflicting sequence error.
      const results = await Promise.all([1, 2].map(i => new Promise<string>((resolve, reject) => {
        const script = `
          import { openDatabase } from './src/server/database/index.ts';
          const db = openDatabase(${JSON.stringify(path)});
          db.exec('BEGIN IMMEDIATE');
          try {
            db.prepare(\`INSERT INTO inventory_movements
              (id, business_id, product_id, ledger_seq, movement_type, quantity_delta, quantity_before, quantity_after, reason, created_by, created_at)
              VALUES (?, 'biz', 'prod', 1, 'in', 5, 0, 5, 'ok', 'u1', ?)\`).run('c${i}', new Date().toISOString());
            db.exec('COMMIT');
            db.close();
            console.log('WON');
          } catch (e) {
            try { db.exec('ROLLBACK'); } catch {}
            db.close();
            console.log('LOST:' + String(e.message).slice(0, 60));
          }
        `;
        const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], { cwd: process.cwd(), stdio: 'pipe' });
        let out = '';
        let err = '';
        child.stdout.on('data', c => { out += c.toString(); });
        child.stderr.on('data', c => { err += c.toString(); });
        child.on('error', reject);
        child.on('close', code => {
          if (code !== 0) return reject(new Error('child failed: ' + err));
          resolve(out.trim());
        });
      })));

      const won = results.filter(r => r === 'WON').length;
      const lost = results.filter(r =>
        r.startsWith('LOST:') &&
        /ledger_seq|quantity_before/.test(r)
      ).length;
      expect(won).toBe(1);
      expect(lost).toBe(1);

      const check = openDatabase(path);
      try {
        expect(check.prepare("SELECT COUNT(*) AS n FROM inventory_movements").get()?.n).toBe(1);
        expect(check.prepare("SELECT stock_quantity FROM products WHERE id = 'prod'").get()?.stock_quantity).toBe(5);
      } finally { check.close(); }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('preserves v6 triggers and ledger across reopen', () => {
    const directory = mkdtempSync(join(tmpdir(), 'sales-crm-reopen-'));
    const path = join(directory, 'reopen.sqlite');
    try {
      let db = openDatabase(path);
      const now = '2026-01-01T00:00:00.000Z';
      db.prepare('INSERT INTO businesses (id, name, created_at) VALUES (?, ?, ?)').run('biz', 'B', now);
      db.prepare("INSERT INTO users (id, email, password_hash, salt, role, created_at) VALUES ('u1', 'u@example.test', 'h', 's', 'admin', ?)").run(now);
      db.prepare(`INSERT INTO products
        (id, business_id, sku, name, price_minor, cost_minor, currency, created_at, updated_at)
        VALUES ('prod', 'biz', 'SKU', 'P', 100, 50, 'USD', ?, ?)`).run(now, now);
      db.prepare(`INSERT INTO inventory_movements
        (id, business_id, product_id, ledger_seq, movement_type, quantity_delta, quantity_before, quantity_after, reason, created_by, created_at)
        VALUES ('m1', 'biz', 'prod', 1, 'in', 5, 0, 5, 'ok', 'u1', ?)`).run(now);
      db.close();

      db = openDatabase(path);
      try {
        expect(db.prepare('PRAGMA user_version').get()?.user_version).toBe(9);
        expect(db.prepare("SELECT stock_quantity FROM products WHERE id = 'prod'").get()?.stock_quantity).toBe(5);
        expect(db.prepare("SELECT ledger_seq FROM inventory_movements WHERE id = 'm1'").get()?.ledger_seq).toBe(1);
        // Triggers still active after reopen.
        expect(() => db.prepare("UPDATE products SET stock_quantity = 999 WHERE id = 'prod'").run()).toThrow();
        expect(() => db.prepare("UPDATE inventory_movements SET reason = 'x' WHERE id = 'm1'").run()).toThrow();
      } finally { db.close(); }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('rejects invalid sequences and rolls back multi-row movements atomically', () => {
    const db = openDatabase(':memory:');
    try {
      const now = '2026-01-01T00:00:00.000Z';

      db.prepare("INSERT INTO businesses (id, name, created_at) VALUES ('biz', 'B', ?)").run(now);

      db.prepare("INSERT INTO users (id, email, password_hash, salt, role, created_at) VALUES ('u1', 'u@example.test', 'h', 's', 'admin', ?)").run(now);

      db.prepare(`INSERT INTO products
        (id, business_id, sku, name, currency, created_at, updated_at)
        VALUES ('prod', 'biz', 'SKU', 'P', 'USD', ?, ?)`).run(now, now);

      const insert = db.prepare(`INSERT OR IGNORE INTO inventory_movements
        (id, business_id, product_id, ledger_seq, movement_type,
         quantity_delta, quantity_before, quantity_after,
         reason, created_by, created_at)
        VALUES ('m1', 'biz', 'prod', ?, 'in', 5, 0, 5, 'ok', 'u1', ?)`);

      for (const seq of [null, -1, 0, 1.5, 2, 9007199254740992]) {
        expect(() => insert.run(seq, now)).toThrow();
      }

      expect(() => db.exec(`INSERT INTO inventory_movements
        (id, business_id, product_id, ledger_seq, movement_type,
         quantity_delta, quantity_before, quantity_after,
         reason, created_by, created_at)
        VALUES
        ('a', 'biz', 'prod', 1, 'in', 5, 0, 5, 'ok', 'u1', '2026-01-02'),
        ('b', 'biz', 'prod', 3, 'in', 2, 5, 7, 'ok', 'u1', '2026-01-01')
      `)).toThrow();

      expect(db.prepare('SELECT COUNT(*) AS n FROM inventory_movements').get()?.n).toBe(0);
      expect(db.prepare("SELECT stock_quantity FROM products WHERE id = 'prod'").get()?.stock_quantity).toBe(0);

      insert.run(1, now);

      expect(() => db.exec("UPDATE products SET _rowid_ = 999 WHERE id = 'prod'")).toThrow();
      expect(() => db.exec("UPDATE inventory_movements SET oid = 999 WHERE id = 'm1'")).toThrow();

      expect(db.prepare("SELECT stock_quantity FROM products WHERE id = 'prod'").get()?.stock_quantity).toBe(5);
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    } finally {
      db.close();
    }
  });


  it('preserves exact signed 64-bit legacy movement rowids', () => {
    withTemporaryDatabase(path => {
      const setup = new DatabaseSync(path);
      const now = '2026-01-01T00:00:00.000Z';

      const ids = [
        -9223372036854775808n,
        9007199254740992n,
        9007199254740993n,
        9223372036854775807n
      ];

      try {
        setup.exec('PRAGMA foreign_keys = ON');
        setup.exec(readFileSync('tests/fixtures/schema-v4.sql', 'utf8'));

        setup.prepare(
          "INSERT INTO businesses (id, name, created_at) VALUES ('biz', 'B', ?)"
        ).run(now);

        setup.prepare(
          "INSERT INTO users (id, email, password_hash, salt, role, created_at) VALUES ('u1', 'u@example.test', 'h', 's', 'admin', ?)"
        ).run(now);

        setup.prepare(`
          INSERT INTO products
          (id, business_id, sku, name, currency,
           stock_quantity, created_at, updated_at)
          VALUES ('prod', 'biz', 'SKU', 'P', 'USD', 4, ?, ?)
        `).run(now, now);

        const insert = setup.prepare(`
          INSERT INTO inventory_movements
          (rowid, id, business_id, product_id,
           movement_type, quantity_delta,
           quantity_before, quantity_after,
           reason, created_by, created_at)
          VALUES (?, ?, 'biz', 'prod', 'in', 1,
                  ?, ?, 'legacy', 'u1', ?)
        `);

        ids.forEach((id, i) => {
          insert.run(id, 'm' + i, i, i + 1, now);
        });
      } finally {
        setup.close();
      }

      const db = openDatabase(path);

      try {
        const stmt = db.prepare(`
          SELECT rowid AS rid, ledger_seq,
                 quantity_before, quantity_after
          FROM inventory_movements
          ORDER BY ledger_seq
        `);

        stmt.setReadBigInts(true);
        const rows = stmt.all();

        expect(rows.map(r => r.rid)).toEqual(ids);
        expect(rows.map(r => r.ledger_seq)).toEqual([1n, 2n, 3n, 4n]);
        expect(rows.map(r => r.quantity_before)).toEqual([0n, 1n, 2n, 3n]);
        expect(rows.map(r => r.quantity_after)).toEqual([1n, 2n, 3n, 4n]);

        expect(db.prepare('PRAGMA user_version').get()?.user_version).toBe(9);
        expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
        expect(db.prepare('PRAGMA integrity_check').get()?.integrity_check).toBe('ok');
      } finally {
        db.close();
      }
    });
  });

  it('rejects NULL initial stock under every conflict policy', () => {
    const db = openDatabase(':memory:');

    try {
      const now = '2026-01-01T00:00:00.000Z';

      db.prepare(
        "INSERT INTO businesses (id, name, created_at) VALUES ('biz', 'B', ?)"
      ).run(now);

      for (const policy of ['', 'OR IGNORE', 'OR REPLACE',
                            'OR ABORT', 'OR FAIL', 'OR ROLLBACK']) {
        expect(() => db.prepare(`
          INSERT ${policy} INTO products
          (id, business_id, sku, name, currency,
           stock_quantity, created_at, updated_at)
          VALUES ('prod', 'biz', 'SKU', 'P', 'USD', NULL, ?, ?)
        `).run(now, now)).toThrow(/New products must start/);
      }

      expect(db.prepare(
        'SELECT COUNT(*) AS n FROM products'
      ).get()?.n).toBe(0);
    } finally {
      db.close();
    }
  });

  it('rejects NULL stock updates without losing existing inventory', () => {
    const db = openDatabase(':memory:');

    try {
      const now = '2026-01-01T00:00:00.000Z';

      db.prepare(
        "INSERT INTO businesses (id, name, created_at) VALUES ('biz', 'B', ?)"
      ).run(now);

      db.prepare(
        "INSERT INTO users (id, email, password_hash, salt, role, created_at) VALUES ('u1', 'u@example.test', 'h', 's', 'admin', ?)"
      ).run(now);

      db.prepare(`
        INSERT INTO products
        (id, business_id, sku, name, currency,
         created_at, updated_at)
        VALUES ('prod', 'biz', 'SKU', 'P', 'USD', ?, ?)
      `).run(now, now);

      db.prepare(`
        INSERT INTO inventory_movements
        (id, business_id, product_id, ledger_seq,
         movement_type, quantity_delta, quantity_before,
         quantity_after, reason, created_by, created_at)
        VALUES ('m1', 'biz', 'prod', 1,
                'in', 5, 0, 5, 'test', 'u1', ?)
      `).run(now);

      for (const policy of ['', 'OR IGNORE', 'OR REPLACE',
                            'OR ABORT', 'OR FAIL', 'OR ROLLBACK']) {
        expect(() => db.exec(`
          UPDATE ${policy} products
          SET stock_quantity = NULL
          WHERE id = 'prod'
        `)).toThrow(/Direct stock changes are prohibited/);

        expect(db.prepare(
          "SELECT stock_quantity FROM products WHERE id = 'prod'"
        ).get()?.stock_quantity).toBe(5);
      }

      expect(db.prepare(
        'SELECT COUNT(*) AS n FROM inventory_movements'
      ).get()?.n).toBe(1);

      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    } finally {
      db.close();
    }
  });


  function seedHistoricalV5(path: string) {
    const db = new DatabaseSync(path);
    const now = '2026-01-01T00:00:00.000Z';

    try {
      db.exec('PRAGMA foreign_keys = ON');
      db.exec('PRAGMA recursive_triggers = ON');
      db.exec(readFileSync('tests/fixtures/schema-v5.sql', 'utf8'));

      db.prepare(
        "INSERT INTO businesses (id, name, created_at) VALUES ('biz', 'B', ?)"
      ).run(now);

      db.prepare(
        "INSERT INTO users (id, email, password_hash, salt, role, created_at) VALUES ('u1', 'u@example.test', 'h', 's', 'admin', ?)"
      ).run(now);

      db.prepare(`
        INSERT INTO products
        (id, business_id, sku, name, currency,
         created_at, updated_at)
        VALUES ('prod', 'biz', 'SKU', 'P', 'USD', ?, ?)
      `).run(now, now);

      db.prepare(`
        INSERT INTO inventory_movements
        (id, business_id, product_id, ledger_seq,
         movement_type, quantity_delta, quantity_before,
         quantity_after, reason, created_by, created_at)
        VALUES ('m1', 'biz', 'prod', 1,
                'in', 5, 0, 5, 'legacy', 'u1', ?)
      `).run(now);

      expect(db.prepare(
        'PRAGMA user_version'
      ).get()?.user_version).toBe(5);

    } finally {
      db.close();
    }
  }

  it('upgrades genuine V5 inventory to V6 without losing records', () => {
    withTemporaryDatabase(path => {
      seedHistoricalV5(path);

      const before = new DatabaseSync(path);
      const snapshot = {
        products: before.prepare('SELECT * FROM products').all(),
        movements: before.prepare('SELECT rowid, * FROM inventory_movements').all(),
        businesses: before.prepare('SELECT * FROM businesses').all(),
        users: before.prepare('SELECT * FROM users').all()
      };
      before.close();

      const db = openDatabase(path);

      try {
        expect(db.prepare(
          'PRAGMA user_version'
        ).get()?.user_version).toBe(9);

        expect(db.prepare('SELECT * FROM products').all()).toEqual(snapshot.products);
        expect(db.prepare('SELECT rowid, * FROM inventory_movements').all()).toEqual(snapshot.movements);
        expect(db.prepare('SELECT * FROM businesses').all()).toEqual(snapshot.businesses);
        expect(db.prepare('SELECT * FROM users').all()).toEqual(snapshot.users);

        expect(() => db.exec(`
          UPDATE OR REPLACE products
          SET stock_quantity = NULL
          WHERE id = 'prod'
        `)).toThrow(/Direct stock changes are prohibited/);

        expect(db.prepare(
          "SELECT stock_quantity FROM products WHERE id = 'prod'"
        ).get()?.stock_quantity).toBe(5);

        expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
        expect(db.prepare('PRAGMA integrity_check').get()?.integrity_check).toBe('ok');
      } finally {
        db.close();
      }
    });
  });

  it('rolls back V6 migration when historical stock is inconsistent', () => {
    withTemporaryDatabase(path => {
      seedHistoricalV5(path);

      const setup = new DatabaseSync(path);

      try {
        // Reproduce the historical NULL conflict-policy bypass.
        setup.exec(`
          UPDATE OR REPLACE products
          SET stock_quantity = NULL
          WHERE id = 'prod'
        `);

        expect(setup.prepare(
          "SELECT stock_quantity FROM products WHERE id = 'prod'"
        ).get()?.stock_quantity).toBe(0);
      } finally {
        setup.close();
      }

      expect(() => openDatabase(path)).toThrow(
        /V6 migration: inconsistent product stock/
      );

      const check = new DatabaseSync(path);

      try {
        expect(check.prepare(
          'PRAGMA user_version'
        ).get()?.user_version).toBe(5);

        expect(check.prepare(
          "SELECT stock_quantity FROM products WHERE id = 'prod'"
        ).get()?.stock_quantity).toBe(0);

        expect(check.prepare(
          "SELECT quantity_after FROM inventory_movements WHERE id = 'm1'"
        ).get()?.quantity_after).toBe(5);

        const trigger = check.prepare(`
          SELECT sql FROM sqlite_schema
          WHERE name = 'products_initial_stock_zero'
        `).get();

        expect(trigger?.sql).toContain('NEW.stock_quantity <> 0');
      } finally {
        check.close();
      }
    });
  });


  it('rejects explicit rowid replacement across inventory tables', () => {
    const db = openDatabase(':memory:');

    try {
      db.exec(`
        INSERT INTO businesses (id, name, created_at)
        VALUES ('biz', 'Business', '2026-01-01');

        INSERT INTO users
          (id, email, password_hash, salt, role, created_at)
        VALUES ('u1', 'u@example.test', 'h', 's', 'admin', '2026-01-01');

        INSERT INTO product_categories
          (rowid, id, business_id, name, created_at, updated_at)
        VALUES (100, 'cat', 'biz', 'Category', '2026-01-01', '2026-01-01');

        INSERT INTO products
          (rowid, id, business_id, sku, name, currency, created_at, updated_at)
        VALUES (200, 'prod', 'biz', 'SKU', 'Product', 'USD', '2026-01-01', '2026-01-01');

        INSERT INTO inventory_movements
          (rowid, id, business_id, product_id, ledger_seq,
           movement_type, quantity_delta, quantity_before,
           quantity_after, reason, created_by, created_at)
        VALUES (300, 'm1', 'biz', 'prod', 1,
                'in', 5, 0, 5, 'test', 'u1', '2026-01-01');
      `);

      const tables = [
        'products',
        'product_categories',
        'inventory_movements'
      ];

      const snapshots = tables.map(table =>
        db.prepare(`SELECT rowid, * FROM ${table}`).all()
      );

      for (const recursive of ['ON', 'OFF']) {
        db.exec(`PRAGMA recursive_triggers = ${recursive}`);

        for (const policy of ['OR REPLACE', 'OR IGNORE']) {
          expect(() => db.exec(`
            INSERT ${policy} INTO product_categories
              (rowid, id, business_id, name, created_at, updated_at)
            VALUES (100, 'cat-new', 'biz', 'Other', '2026-01-01', '2026-01-01')
          `)).toThrow(/Existing rowid cannot be replaced/);

          expect(() => db.exec(`
            INSERT ${policy} INTO products
              (rowid, id, business_id, sku, name, currency, created_at, updated_at)
            VALUES (200, 'prod-new', 'biz', 'OTHER', 'Other', 'USD', '2026-01-01', '2026-01-01')
          `)).toThrow(/Existing rowid cannot be replaced/);

          expect(() => db.exec(`
            INSERT ${policy} INTO inventory_movements
              (rowid, id, business_id, product_id, ledger_seq,
               movement_type, quantity_delta, quantity_before,
               quantity_after, reason, created_by, created_at)
            VALUES (300, 'm2', 'biz', 'prod', 2,
                    'in', 1, 5, 6, 'test', 'u1', '2026-01-01')
          `)).toThrow(/Existing rowid cannot be replaced/);
        }
      }

      tables.forEach((table, index) => {
        expect(
          db.prepare(`SELECT rowid, * FROM ${table}`).all()
        ).toEqual(snapshots[index]);
      });

      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
      expect(db.prepare('PRAGMA integrity_check').get()?.integrity_check).toBe('ok');
    } finally {
      db.close();
    }
  });

});
