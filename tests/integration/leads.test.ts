import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { createApp } from '../../src/server/app';
import { openDatabase } from '../../src/server/database/index';

const origin = 'http://127.0.0.1:5173';
const credentials = { email: 'lead-admin@example.test', password: 'Synthetic-Lead-Password-2026' };
const missingId = '00000000-0000-4000-8000-000000000000';
const leadInput = { title: 'Synthetic prospective account' };

describe('Lead management API', () => {
  let db: DatabaseSync;
  let app: ReturnType<typeof createApp>;
  beforeEach(() => { db = openDatabase(':memory:'); app = createApp(db); });
  afterEach(() => db.close());

  async function login() {
    expect((await request(app).post('/api/auth/setup').set('Origin', origin).send(credentials)).status).toBe(201);
    const agent = request.agent(app);
    const response = await agent.post('/api/auth/login').set('Origin', origin).send(credentials);
    expect(response.status).toBe(200);
    return { agent, csrf: String(response.body.csrfToken) };
  }

  async function configure(agent: ReturnType<typeof request.agent>, csrf: string) {
    expect((await agent.put('/api/business').set('Origin', origin).set('x-csrf-token', csrf)
      .send({ name: 'Synthetic Lead Business' })).status).toBe(200);
  }

  async function createCustomer(agent: ReturnType<typeof request.agent>, csrf: string, name = 'Lead Synthetic Customer') {
    const response = await agent.post('/api/customers').set('Origin', origin).set('x-csrf-token', csrf)
      .send({ type: 'individual', name });
    expect(response.status).toBe(201);
    return response.body.id as string;
  }

  async function createLead(agent: ReturnType<typeof request.agent>, csrf: string, body: object = leadInput) {
    return agent.post('/api/leads').set('Origin', origin).set('x-csrf-token', csrf).send(body);
  }

  async function createAssignee() {
    const id = randomUUID();
    db.prepare(`INSERT INTO users (id, email, password_hash, salt, role, created_at)
      VALUES (?, ?, 'not-a-real-hash', 'synthetic-salt', 'sales', ?)`)
      .run(id, `assignee-${id}@example.test`, new Date().toISOString());
    return id;
  }

  it('requires authentication on every lead and directory endpoint', async () => {
    for (const result of [
      request(app).get('/api/leads'), request(app).get(`/api/leads/${missingId}`),
      request(app).post('/api/leads').set('Origin', origin).send(leadInput),
      request(app).put(`/api/leads/${missingId}`).set('Origin', origin).send({ title: 'x' }),
      request(app).post(`/api/leads/${missingId}/archive`).set('Origin', origin).send({}),
      request(app).get('/api/users/assignable')
    ]) expect((await result).status).toBe(401);
  });

  it('requires CSRF for create, update, and archive mutations', async () => {
    const { agent, csrf } = await login(); await configure(agent, csrf);
    expect((await agent.post('/api/leads').set('Origin', origin).send(leadInput)).status).toBe(403);
    expect((await agent.post('/api/leads').set('Origin', origin).set('x-csrf-token', 'bad').send(leadInput)).status).toBe(403);
    const created = await createLead(agent, csrf); expect(created.status).toBe(201);
    expect((await agent.put(`/api/leads/${created.body.id}`).set('Origin', origin).send({ title: 'No token' })).status).toBe(403);
    expect((await agent.put(`/api/leads/${created.body.id}`).set('Origin', origin).set('x-csrf-token', 'bad').send({ title: 'Bad token' })).status).toBe(403);
    expect((await agent.post(`/api/leads/${created.body.id}/archive`).set('Origin', origin).send({})).status).toBe(403);
    expect(db.prepare('SELECT title, archived FROM leads WHERE id = ?').get(created.body.id)).toMatchObject({ title: leadInput.title, archived: 0 });
  });

  it('creates, retrieves, updates, persists timestamps and supports every allowed status', async () => {
    const { agent, csrf } = await login(); await configure(agent, csrf);
    for (const status of ['new', 'contacted', 'qualified', 'converted', 'lost']) {
      const created = await createLead(agent, csrf, { ...leadInput, status });
      expect(created.status).toBe(201);
      const fetched = await agent.get(`/api/leads/${created.body.id}`);
      expect(fetched.status).toBe(200);
      expect(fetched.body).toMatchObject({ ...leadInput, status, archived: 0 });
      expect(new Date(fetched.body.created_at).toISOString()).toBe(fetched.body.created_at);
      expect(new Date(fetched.body.updated_at).toISOString()).toBe(fetched.body.updated_at);
    }
    const lead = (await agent.get('/api/leads')).body.leads[0];
    const update = await agent.put(`/api/leads/${lead.id}`).set('Origin', origin).set('x-csrf-token', csrf)
      .send({ title: 'Updated synthetic lead', status: 'converted' });
    expect(update.status).toBe(200);
    expect((await agent.get(`/api/leads/${lead.id}`)).body).toMatchObject({ title: 'Updated synthetic lead', status: 'converted' });
    expect(db.prepare('SELECT COUNT(*) AS count FROM leads').get()?.count).toBe(5);
    expect((await createLead(agent, csrf, { title: 'Conversion is metadata' })).status).toBe(201);
    expect(db.prepare('SELECT COUNT(*) AS count FROM customers').get()?.count).toBe(0);
    expect(db.prepare('SELECT COUNT(*) AS count FROM deals').get()?.count).toBe(0);
  });

  it('validates status, inputs, unknown keys, empty updates and pagination strictly', async () => {
    const { agent, csrf } = await login(); await configure(agent, csrf);
    for (const body of [{ title: 'x', status: 'pending' }, { title: '   ' }, { title: 'x'.repeat(256) },
      { title: 'valid', extra: 'unknown' }, { title: 'x', customer_id: 'invalid' },
      { title: 'x', assigned_user_id: 'invalid' }]) expect((await createLead(agent, csrf, body)).status).toBe(400);
    const created = await createLead(agent, csrf); expect(created.status).toBe(201);
    for (const body of [{ status: 'other' }, { unexpected: true }, {}]) {
      expect((await agent.put(`/api/leads/${created.body.id}`).set('Origin', origin).set('x-csrf-token', csrf).send(body)).status).toBe(400);
    }
    for (const query of ['?unknown=1', '?status=other', '?archived=2', '?customerId=no', '?assignedUserId=no', '?page=0', '?page=1.5', '?limit=101']) {
      expect((await agent.get(`/api/leads${query}`)).status).toBe(400);
    }
    expect((await agent.get('/api/leads?page=999999999')).status).toBe(400);
  });

  it('validates customer and assignee existence and business ownership; archived customers cannot be newly linked', async () => {
    const { agent, csrf } = await login(); await configure(agent, csrf);
    const customerId = await createCustomer(agent, csrf);
    const assigneeId = await createAssignee();
    const good = await createLead(agent, csrf, { title: 'Associated', customer_id: customerId, assigned_user_id: assigneeId });
    expect(good.status).toBe(201);
    expect((await agent.get(`/api/leads/${good.body.id}`)).body).toMatchObject({ customer_id: customerId, assigned_user_id: assigneeId });
    expect((await createLead(agent, csrf, { title: 'Missing customer', customer_id: missingId })).status).toBe(400);
    expect((await createLead(agent, csrf, { title: 'Missing assignee', assigned_user_id: missingId })).status).toBe(400);
    expect((await agent.post(`/api/customers/${customerId}/archive`).set('Origin', origin).set('x-csrf-token', csrf).send({})).status).toBe(200);
    expect((await createLead(agent, csrf, { title: 'Archived customer', customer_id: customerId })).status).toBe(400);
    expect((await agent.put(`/api/leads/${good.body.id}`).set('Origin', origin).set('x-csrf-token', csrf).send({ customer_id: missingId })).status).toBe(400);
    expect(db.prepare('SELECT customer_id FROM leads WHERE id = ?').get(good.body.id)?.customer_id).toBe(customerId);
  });

  it('preserves historical relationships when a customer is archived and permits clearing associations', async () => {
    const { agent, csrf } = await login(); await configure(agent, csrf);
    const customerId = await createCustomer(agent, csrf);
    const lead = await createLead(agent, csrf, { title: 'Historical', customer_id: customerId });
    expect(lead.status).toBe(201);
    expect((await agent.post(`/api/customers/${customerId}/archive`).set('Origin', origin).set('x-csrf-token', csrf).send({})).status).toBe(200);
    expect((await agent.put(`/api/leads/${lead.body.id}`).set('Origin', origin).set('x-csrf-token', csrf).send({ title: 'Preserve historic link' })).status).toBe(200);
    expect((await agent.get(`/api/leads/${lead.body.id}`)).body.customer_id).toBe(customerId);
    expect((await agent.put(`/api/leads/${lead.body.id}`).set('Origin', origin).set('x-csrf-token', csrf).send({ customer_id: null })).status).toBe(200);
    expect((await agent.get(`/api/leads/${lead.body.id}`)).body.customer_id).toBeNull();
  });

  it('filters search, status, customer, assignee, archive, paginates and sorts deterministically', async () => {
    const { agent, csrf } = await login(); await configure(agent, csrf);
    const customerId = await createCustomer(agent, csrf);
    const assigneeId = await createAssignee();
    const one = await createLead(agent, csrf, { title: 'Alpha synthetic', status: 'new', customer_id: customerId, assigned_user_id: assigneeId });
    const two = await createLead(agent, csrf, { title: 'Beta synthetic', status: 'qualified' });
    const three = await createLead(agent, csrf, { title: 'Gamma example', status: 'new' });
    expect([one.status, two.status, three.status]).toEqual([201, 201, 201]);
    const matching = await agent.get(`/api/leads?search=synthetic&status=new&customerId=${customerId}&assignedUserId=${assigneeId}`);
    expect(matching.status).toBe(200); expect(matching.body.leads.map((row: { id: string }) => row.id)).toEqual([one.body.id]);
    const page1 = await agent.get('/api/leads?page=1&limit=1');
    const page2 = await agent.get('/api/leads?page=2&limit=1');
    expect(page1.body.total).toBe(3); expect(page1.body.pageCount).toBe(3); expect(page1.body.leads).toHaveLength(1);
    expect(page1.body.leads[0].id).not.toBe(page2.body.leads[0].id);
    expect((await agent.get('/api/leads?search=not-found')).body.pageCount).toBe(1);
    expect((await agent.post(`/api/leads/${one.body.id}/archive`).set('Origin', origin).set('x-csrf-token', csrf).send({})).status).toBe(200);
    expect((await agent.get('/api/leads?archived=1')).body.leads.map((row: { id: string }) => row.id)).toEqual([one.body.id]);
    expect((await agent.get('/api/leads?archived=0')).body.total).toBe(2);
  });

  it('isolates lead reads and writes to configured business', async () => {
    const { agent, csrf } = await login(); await configure(agent, csrf);
    const businessId = String(db.prepare('SELECT id FROM businesses LIMIT 1').get()?.id);
    db.prepare('INSERT INTO businesses (id, name, created_at) VALUES (?, ?, ?)').run('other-business', 'Other Synthetic', new Date().toISOString());
    const otherLead = '00000000-0000-4000-8000-000000000123';
    db.prepare(`INSERT INTO leads (id, business_id, title, status, archived, created_at, updated_at)
      VALUES (?, 'other-business', 'Isolated synthetic lead', 'new', 0, ?, ?)`)
      .run(otherLead, new Date().toISOString(), new Date().toISOString());
    expect(businessId).not.toBe('other-business');
    expect((await agent.get(`/api/leads/${otherLead}`)).status).toBe(404);
    expect((await agent.get('/api/leads')).body.leads.map((row: { id: string }) => row.id)).not.toContain(otherLead);
    expect((await agent.put(`/api/leads/${otherLead}`).set('Origin', origin).set('x-csrf-token', csrf).send({ title: 'tamper' })).status).toBe(404);
    expect((await agent.post(`/api/leads/${otherLead}/archive`).set('Origin', origin).set('x-csrf-token', csrf).send({})).status).toBe(404);
    expect(db.prepare('SELECT title FROM leads WHERE id = ?').get(otherLead)?.title).toBe('Isolated synthetic lead');
    const otherCustomerId = '00000000-0000-4000-8000-000000000124';
    db.prepare(`INSERT INTO customers (id, business_id, type, name, archived, created_at) VALUES (?, 'other-business', 'individual', 'Other Customer', 0, ?)`)
      .run(otherCustomerId, new Date().toISOString());
    expect((await createLead(agent, csrf, { title: 'Cross business association', customer_id: otherCustomerId })).status).toBe(400);
  });

  it('enforces role-specific archive permission and archived records are read-only', async () => {
    const { agent, csrf } = await login(); await configure(agent, csrf);
    for (const role of ['sales', 'manager', 'admin']) {
      db.prepare('UPDATE users SET role = ?').run(role);
      const lead = await createLead(agent, csrf, { title: `${role} synthetic lead` }); expect(lead.status).toBe(201);
      expect((await agent.get(`/api/leads/${lead.body.id}`)).status).toBe(200);
      expect((await agent.put(`/api/leads/${lead.body.id}`).set('Origin', origin).set('x-csrf-token', csrf)
        .send({ title: `${role} updated lead` })).status).toBe(200);
      const before = db.prepare('SELECT * FROM leads WHERE id = ?').get(lead.body.id);
      const auditCount = db.prepare('SELECT COUNT(*) AS count FROM audit_logs').get()?.count;
      const archived = await agent.post(`/api/leads/${lead.body.id}/archive`).set('Origin', origin).set('x-csrf-token', csrf).send({});
      if (role === 'sales') {
        expect(archived.status).toBe(403);
        expect(db.prepare('SELECT * FROM leads WHERE id = ?').get(lead.body.id)).toEqual(before);
        expect(db.prepare('SELECT COUNT(*) AS count FROM audit_logs').get()?.count).toBe(auditCount);
      } else {
        expect(archived.status).toBe(200);
        expect((await agent.get(`/api/leads/${lead.body.id}`)).body.archived).toBe(1);
        expect((await agent.put(`/api/leads/${lead.body.id}`).set('Origin', origin).set('x-csrf-token', csrf).send({ title: 'Blocked' })).status).toBe(409);
        expect((await agent.post(`/api/leads/${lead.body.id}/archive`).set('Origin', origin).set('x-csrf-token', csrf).send({})).status).toBe(409);
      }
    }
  });

  it('records successful mutations transactionally, excludes rejected mutations, and offers no delete API', async () => {
    const { agent, csrf } = await login(); await configure(agent, csrf);
    expect((await createLead(agent, csrf, { title: 'Audited lead' })).status).toBe(201);
    const lead = (await agent.get('/api/leads')).body.leads[0];
    expect((await agent.put(`/api/leads/${lead.id}`).set('Origin', origin).set('x-csrf-token', csrf).send({ title: 'Audited update' })).status).toBe(200);
    expect((await agent.post(`/api/leads/${lead.id}/archive`).set('Origin', origin).set('x-csrf-token', csrf).send({})).status).toBe(200);
    expect(db.prepare("SELECT event FROM audit_logs WHERE event LIKE 'lead_%' ORDER BY id").all().map(row => row.event))
      .toEqual(['lead_created', 'lead_updated', 'lead_archived']);
    expect((await agent.put(`/api/leads/${lead.id}`).set('Origin', origin).set('x-csrf-token', csrf).send({ title: 'Rejected' })).status).toBe(409);
    expect((await agent.delete(`/api/leads/${lead.id}`).set('Origin', origin).set('x-csrf-token', csrf).send({})).status).toBe(404);
    expect(db.prepare('SELECT COUNT(*) AS count FROM leads WHERE id = ?').get(lead.id)?.count).toBe(1);
    expect(db.prepare("SELECT COUNT(*) AS count FROM audit_logs WHERE event = 'lead_updated'").get()?.count).toBe(1);
  });

  it('returns only safe assignment user fields with deterministic order', async () => {
    const { agent } = await login();
    const id = await createAssignee();
    const response = await agent.get('/api/users/assignable');
    expect(response.status).toBe(200);
    expect(response.body.users.length).toBe(2);
    expect(response.body.users.map((user: { id: string }) => user.id)).toContain(id);
    for (const user of response.body.users) expect(Object.keys(user).sort()).toEqual(['email', 'id', 'role']);
    expect(JSON.stringify(response.body)).not.toMatch(/password_hash|salt|session|token/i);
  });


  it('treats search wildcards literally and clamps pagination', async () => {
    const { agent, csrf } = await login();
    await configure(agent, csrf);

    for (const title of ['Discount 50%', 'Code_A', 'CodeBA']) {
      expect((await createLead(agent, csrf, { title })).status).toBe(201);
    }

    const percent = await agent.get('/api/leads?search=%25');
    expect(percent.status).toBe(200);
    expect(percent.body.leads.map((row: { title: string }) => row.title))
      .toEqual(['Discount 50%']);

    const underscore = await agent.get('/api/leads?search=_');
    expect(underscore.status).toBe(200);
    expect(underscore.body.leads.map((row: { title: string }) => row.title))
      .toEqual(['Code_A']);

    const page = await agent.get('/api/leads?page=999&limit=2');
    expect(page.status).toBe(200);
    expect(page.body.page).toBe(2);
    expect(page.body.total).toBe(3);
    expect(page.body.leads).toHaveLength(1);
  });

  it('preserves omitted fields and explicitly clears an assigned user', async () => {
    const { agent, csrf } = await login();
    await configure(agent, csrf);

    const customerId = await createCustomer(agent, csrf);
    const assigneeId = await createAssignee();

    const created = await createLead(agent, csrf, {
      title: 'Synthetic assignment',
      customer_id: customerId,
      assigned_user_id: assigneeId,
      status: 'qualified'
    });

    expect(created.status).toBe(201);
    const id = created.body.id;

    const cleared = await agent.put(`/api/leads/${id}`)
      .set('Origin', origin)
      .set('x-csrf-token', csrf)
      .send({ assigned_user_id: null });

    expect(cleared.status).toBe(200);

    const fetched = await agent.get(`/api/leads/${id}`);
    expect(fetched.body).toMatchObject({
      title: 'Synthetic assignment',
      customer_id: customerId,
      assigned_user_id: null,
      status: 'qualified'
    });
  });

  it('rolls back lead mutations when audit logging fails', async () => {
    const { agent, csrf } = await login();
    await configure(agent, csrf);

    const created = await createLead(agent, csrf);
    expect(created.status).toBe(201);
    const id = created.body.id;

    const before = db.prepare(
      'SELECT * FROM leads WHERE id = ?'
    ).get(id);

    db.exec(`
      CREATE TRIGGER synthetic_audit_failure
      BEFORE INSERT ON audit_logs
      WHEN NEW.event IN (
        'lead_created', 'lead_updated', 'lead_archived'
      )
      BEGIN
        SELECT RAISE(ABORT, 'Synthetic audit failure');
      END;
    `);

    expect((await createLead(agent, csrf)).status).toBe(500);

    expect((await agent.put(`/api/leads/${id}`)
      .set('Origin', origin)
      .set('x-csrf-token', csrf)
      .send({ title: 'Rejected update' })).status).toBe(500);

    expect((await agent.post(`/api/leads/${id}/archive`)
      .set('Origin', origin)
      .set('x-csrf-token', csrf)
      .send({})).status).toBe(500);

    expect(db.prepare(
      'SELECT COUNT(*) AS count FROM leads'
    ).get()?.count).toBe(1);

    expect(db.prepare(
      'SELECT * FROM leads WHERE id = ?'
    ).get(id)).toEqual(before);

    db.exec('DROP TRIGGER synthetic_audit_failure');

    expect((await createLead(agent, csrf)).status).toBe(201);
  });

  it('returns standard missing/malformed errors and rejects origin and unknown deletion requests', async () => {
    const { agent, csrf } = await login(); await configure(agent, csrf);
    expect((await agent.get('/api/leads/not-a-uuid')).status).toBe(400);
    expect((await agent.get(`/api/leads/${missingId}`)).status).toBe(404);
    expect((await agent.put('/api/leads/not-a-uuid').set('Origin', origin).set('x-csrf-token', csrf).send({ title: 'x' })).status).toBe(400);
    expect((await agent.post(`/api/leads/${missingId}/archive`).set('Origin', origin).set('x-csrf-token', csrf).send({})).status).toBe(404);
    const active = await createLead(agent, csrf);
    expect((await agent.post(`/api/leads/${active.body.id}/archive`).set('Origin', origin).set('x-csrf-token', csrf)
      .send({ unexpected: true })).status).toBe(400);
    expect((await agent.post('/api/leads').set('Origin', 'https://invalid.example').set('x-csrf-token', csrf).send(leadInput)).status).toBe(403);
    expect((await agent.delete(`/api/leads/${missingId}`).set('Origin', origin).set('x-csrf-token', csrf).send({})).status).toBe(404);
  });
});
