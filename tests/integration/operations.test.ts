import { randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../../src/server/app';
import type { OperationsOptions } from '../../src/server/routes-operations';
import { openDatabase } from '../../src/server/database';
import { restoreFile, verifyStagedRestore } from '../../src/server/services/backups';

const origin = 'http://127.0.0.1:5173';
const root = '/api/admin/operations';
const credentials = { email: 'ops@example.test', password: 'Synthetic Operations Password' };
const off = { ai: { enabled: false, model: '' }, reminders: { enabled: false, hours: 24 } };
const model = 'synthetic:local';

async function fixture(db: DatabaseSync, options: OperationsOptions = {}) {
  const app = createApp(db, options);
  const guest = request(app);
  const agent = request.agent(app);
  expect((await guest.post('/api/auth/setup').set('Origin', origin).send(credentials)).status).toBe(201);
  const logged = await agent.post('/api/auth/login').set('Origin', origin).send(credentials);
  expect(logged.status).toBe(200);
  const token = String(logged.body.csrfToken);
  const post = (path: string, body = {}) => agent.post(path).set('Origin', origin).set('X-CSRF-Token', token).send(body);
  const put = (path: string, body = {}) => agent.put(path).set('Origin', origin).set('X-CSRF-Token', token).send(body);
  expect((await put('/api/business', { name: 'Synthetic Operations', currency: 'USD' })).status).toBe(200);
  const customer = await post('/api/customers', { type: 'individual', name: 'Synthetic Private Customer' });
  expect(customer.status).toBe(201);
  return { guest, agent, put, post, customer: String(customer.body.id) };
}

describe('Batch 07 operations', () => {
  it('defaults off, enforces CSRF and admin roles, and rejects hosted provider settings', async () => {
    const db = openDatabase(':memory:');
    const providerFetch = vi.fn<typeof fetch>();
    try {
      const { guest, agent, put, post } = await fixture(db, { providerFetch });
      expect((await agent.get(root + '/settings')).body).toMatchObject(off);
      expect((await guest.get(root + '/settings')).status).toBe(401);
      expect((await agent.put(root + '/settings').set('Origin', origin).send(off)).status).toBe(403);
      expect((await post('/api/assistant/chat', { history: [{ role: 'user', content: 'Test' }], shareSummary: false })).status).toBe(409);
      expect((await put(root + '/settings', { ...off, ai: { enabled: true, model: 'synthetic:cloud' } })).status).toBe(400);
      expect((await put(root + '/settings', { ...off, ai: { enabled: true, model, token: 'synthetic' } })).status).toBe(400);
      db.exec("UPDATE users SET role = 'manager'");
      for (const path of ['/settings', '/backups', '/audit', '/reminder-history']) {
        expect((await agent.get(root + path)).status).toBe(403);
      }
      expect((await post(root + '/scan-reminders')).status).toBe(403);
      expect((await agent.get('/api/assistant')).body.enabled).toBe(false);
      expect(providerFetch).not.toHaveBeenCalled();
    } finally {
      db.close();
    }
  });

  it('tests only local model metadata and sends aggregate counts only with consent', async () => {
    const db = openDatabase(':memory:');
    const providerFetch = vi.fn<typeof fetch>().mockImplementation(async url =>
      String(url).endsWith('/show')
        ? Response.json({ capabilities: ['completion'] })
        : Response.json({ message: { content: 'Synthetic local response' } })
    );
    try {
      const { agent, put, post } = await fixture(db, { providerFetch });
      expect((await post(root + '/test-provider', { model, enabled: false })).body).toEqual({ reachable: true });
      expect(providerFetch.mock.calls).toHaveLength(1);
      expect(providerFetch.mock.calls[0][0]).toBe('http://127.0.0.1:11434/api/show');
      expect(JSON.parse(String(providerFetch.mock.calls[0][1]?.body))).toEqual({ model });
      expect((await put(root + '/settings', { ...off, ai: { enabled: true, model } })).status).toBe(200);
      const history = [{ role: 'user', content: 'Summarize' }];
      expect((await post('/api/assistant/chat', { history, shareSummary: false })).body.reply).toBe('Synthetic local response');
      expect(String(providerFetch.mock.calls[2][1]?.body)).not.toContain('active_customers');
      expect((await post('/api/assistant/chat', { history, shareSummary: true })).status).toBe(200);
      const payload = String(providerFetch.mock.calls[4][1]?.body);
      expect(payload).toContain('active_customers');
      expect(payload).not.toContain('Synthetic Private Customer');
      expect(payload).not.toContain('tools');
      expect(providerFetch.mock.calls[4][1]?.redirect).toBe('error');

      providerFetch.mockResolvedValueOnce(Response.json({ capabilities: ['completion'], remote_host: 'synthetic' }));
      expect((await post('/api/assistant/chat', { history, shareSummary: true })).status).toBe(503);
      expect(providerFetch.mock.calls).toHaveLength(6);
      providerFetch.mockResolvedValueOnce(new Response(null, { status: 429 }));
      expect((await post('/api/assistant/chat', { history, shareSummary: false })).status).toBe(429);
      providerFetch.mockRejectedValueOnce(new Error('synthetic connection error'));
      expect((await post('/api/assistant/chat', { history, shareSummary: false })).body.error).toBe('Local provider is unavailable');
      expect((await agent.get(root + '/audit')).text).not.toContain('Summarize');
    } finally {
      db.close();
    }
  });

  it('deduplicates reminders, keeps immutable history and rolls back an unaudited scan', async () => {
    const db = openDatabase(':memory:');
    try {
      const { agent, put, post, customer } = await fixture(db);
      const activity = { title: 'Synthetic overdue follow-up', type: 'task', customer_id: customer, due_at: '2020-01-01T12:00:00.000Z' };
      const added = await post('/api/activities', activity);
      expect(added.status).toBe(201);
      expect((await post(root + '/scan-reminders')).body.created).toBe(0);
      expect((await put(root + '/settings', { ...off, reminders: { enabled: true, hours: 24 } })).status).toBe(200);
      db.exec(`CREATE TRIGGER ignore_reminder_audit BEFORE INSERT ON audit_logs
        WHEN NEW.event = 'reminder_scan_created' BEGIN SELECT RAISE(IGNORE); END`);
      expect((await post(root + '/scan-reminders')).status).toBe(500);
      expect((await agent.get('/api/reminders')).body.records).toEqual([]);
      db.exec('DROP TRIGGER ignore_reminder_audit');

      const runs = await Promise.all([post(root + '/scan-reminders'), post(root + '/scan-reminders')]);
      expect(runs.map(res => Number(res.body.created)).sort()).toEqual([0, 1]);
      expect((await agent.get('/api/reminders')).body.records[0].title).toBe(activity.title);
      const path = '/api/activities/' + added.body.id;
      expect((await put(path, { due_at: '2020-01-02T12:00:00.000Z' })).status).toBe(200);
      expect((await agent.get('/api/reminders')).body.records).toEqual([]);
      expect((await post(root + '/scan-reminders')).body.created).toBe(1);
      expect((await put(path, { status: 'completed' })).status).toBe(200);
      expect((await agent.get('/api/reminders')).body.records).toEqual([]);
      expect((await agent.get(root + '/reminder-history')).body.total).toBe(2);
      const audit = await agent.get(root + '/audit?search=reminder_scan_created');
      expect(audit.body.records).toHaveLength(2);
      expect(audit.body.records[0].actor).toBeNull();
      expect(() => db.exec('DELETE FROM reminder_executions')).toThrow('Reminder history is immutable');

      const snapshot = db.prepare('SELECT * FROM reminder_executions ORDER BY id').all();

      for (const recursive of ['ON', 'OFF']) {
        db.exec(`PRAGMA recursive_triggers = ${recursive}`);
        expect(() => db.exec(`
          INSERT OR REPLACE INTO reminder_executions
            (id, business_id, activity_id, due_at, created_at)
          SELECT id, business_id, activity_id, due_at, 'tampered'
          FROM reminder_executions LIMIT 1
        `)).toThrow('Reminder history is immutable');

        expect(() => db.exec(`
          INSERT OR REPLACE INTO reminder_executions
            (business_id, activity_id, due_at, created_at)
          SELECT business_id, activity_id, due_at, 'tampered'
          FROM reminder_executions LIMIT 1
        `)).toThrow('Reminder history is immutable');

        expect(db.prepare('SELECT * FROM reminder_executions ORDER BY id').all()).toEqual(snapshot);
      }

      db.exec('PRAGMA recursive_triggers = ON');
    } finally {
      db.close();
    }
  });

  it('creates verified backups, stages a session-free copy and preserves the live database', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'sales-crm-operations-'));
    const db = openDatabase(join(directory, 'live.sqlite'));
    const backupDirectory = join(directory, 'backups');
    try {
      const { agent, post, customer } = await fixture(db, { backupDirectory });
      expect((await post(root + '/backups/stage', { id: '../live.sqlite' })).status).toBe(400);
      db.exec(`CREATE TRIGGER ignore_backup_audit BEFORE INSERT ON audit_logs
        WHEN NEW.event = 'backup_created' BEGIN SELECT RAISE(IGNORE); END`);
      expect((await post(root + '/backups/create')).status).toBe(409);
      expect(readdirSync(backupDirectory)).toEqual([]);
      db.exec('DROP TRIGGER ignore_backup_audit');
      const created = await post(root + '/backups/create');
      expect(created.status).toBe(200);
      const id = String(created.body.id);
      expect((await agent.get(root + '/backups')).body.ids).toEqual([id]);
      expect((await post(root + '/backups/verify', { id })).status).toBe(200);
      const newer = await post('/api/customers', { name: 'Synthetic later customer', type: 'individual' });
      expect(newer.status).toBe(201);
      const stage = await post(root + '/backups/stage', { id });
      expect(stage.status).toBe(200);
      const restored = new DatabaseSync(restoreFile(backupDirectory, String(stage.body.staged)), { readOnly: true });
      try {
        expect(restored.prepare('SELECT name FROM customers WHERE id = ?').get(customer)?.name).toBe('Synthetic Private Customer');
        expect(restored.prepare('SELECT 1 FROM customers WHERE id = ?').get(String(newer.body.id))).toBeUndefined();
        expect(restored.prepare('SELECT 1 FROM sessions LIMIT 1').get()).toBeUndefined();
        expect(restored.prepare('PRAGMA user_version').get()?.user_version).toBe(9);
      } finally {
        restored.close();
      }
      expect((await agent.get('/api/auth/me')).status).toBe(200);
      expect((await agent.get('/api/customers/' + newer.body.id)).status).toBe(200);

      const stagedPath = restoreFile(backupDirectory, String(stage.body.staged));
      expect(() => verifyStagedRestore(stagedPath, join(directory, 'live.sqlite'))).not.toThrow();

      const tampered = new DatabaseSync(stagedPath);
      try {
        tampered.exec('CREATE TABLE synthetic_restore_tamper (id INTEGER)');
      } finally {
        tampered.close();
      }

      expect(() => verifyStagedRestore(stagedPath, join(directory, 'live.sqlite')))
        .toThrow('Backup schema does not match');

      const altered = new DatabaseSync(join(backupDirectory, `backup-${id}.sqlite`));
      altered.exec('CREATE TABLE synthetic_unexpected (id INTEGER)');
      altered.close();
      expect((await post(root + '/backups/verify', { id })).status).toBe(409);
      expect((await post(root + '/backups/stage', { id })).status).toBe(409);
    } finally {
      db.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('pages admin audit history and rejects ambiguous business configuration', async () => {
    const db = openDatabase(':memory:');
    try {
      const { agent, put, post } = await fixture(db);
      const insert = db.prepare("INSERT INTO audit_logs (event, created_at) VALUES ('synthetic_probe', '2020-01-01')");
      for (let index = 0; index < 21; index += 1) insert.run();
      const result = await agent.get(root + '/audit?search=synthetic_probe&page=2');
      expect(result.body).toMatchObject({ page: 2, pageCount: 2, total: 21 });
      expect(result.body.records).toHaveLength(1);
      expect((await agent.get(root + '/audit?search=%25')).body.total).toBe(0);
      db.prepare("INSERT INTO businesses (id, name, created_at) VALUES (?, 'Synthetic Other', '2020-01-01')").run(randomUUID());
      expect((await agent.get('/api/reminders')).status).toBe(500);
      expect((await put(root + '/settings', off)).status).toBe(500);
      expect((await post(root + '/backups/create')).status).toBe(500);
    } finally {
      db.close();
    }
  });
});
