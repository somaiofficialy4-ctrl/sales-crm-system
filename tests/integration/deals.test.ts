import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { createApp } from '../../src/server/app';
import { openDatabase } from '../../src/server/database/index';

const origin = 'http://127.0.0.1:5173';
const credentials = { email: 'deal-admin@example.test', password: 'Synthetic-Deal-Password-2026' };
const missingId = '00000000-0000-4000-8000-000000000000';
const dealInput = { title: 'Synthetic pipeline opportunity', amount_minor: 12500, currency: 'USD' };

describe('Deal management API', () => {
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
      .send({ name: 'Synthetic Deal Business' })).status).toBe(200);
  }
  async function customer(agent: ReturnType<typeof request.agent>, csrf: string, name = 'Synthetic Deal Customer') {
    const response = await agent.post('/api/customers').set('Origin', origin).set('x-csrf-token', csrf)
      .send({ type: 'individual', name });
    expect(response.status).toBe(201); return response.body.id as string;
  }
  async function lead(agent: ReturnType<typeof request.agent>, csrf: string, customer_id?: string) {
    const response = await agent.post('/api/leads').set('Origin', origin).set('x-csrf-token', csrf)
      .send({ title: 'Synthetic qualified lead', ...(customer_id ? { customer_id } : {}) });
    expect(response.status).toBe(201); return response.body.id as string;
  }
  async function create(agent: ReturnType<typeof request.agent>, csrf: string, body: object = dealInput) {
    return agent.post('/api/deals').set('Origin', origin).set('x-csrf-token', csrf).send(body);
  }
  async function assignee() {
    const id = randomUUID();
    db.prepare(`INSERT INTO users (id, email, password_hash, salt, role, created_at)
      VALUES (?, ?, 'synthetic-hash', 'synthetic-salt', 'sales', ?)`).run(id, `deal-${id}@example.test`, new Date().toISOString());
    return id;
  }

  it('requires authentication and CSRF for deal operations', async () => {
    for (const result of [request(app).get('/api/deals'), request(app).get(`/api/deals/${missingId}`),
      request(app).post('/api/deals').set('Origin', origin).send(dealInput),
      request(app).put(`/api/deals/${missingId}`).set('Origin', origin).send({ title: 'No auth' }),
      request(app).post(`/api/deals/${missingId}/archive`).set('Origin', origin).send({})]) {
      expect((await result).status).toBe(401);
    }
    const { agent, csrf } = await login(); await configure(agent, csrf);
    expect((await create(agent, 'bad')).status).toBe(403);
    expect((await create(agent, csrf)).status).toBe(201);
  });

  it('creates, details, partially updates, searches, filters and paginates deals', async () => {
    const { agent, csrf } = await login(); await configure(agent, csrf);
    const customerId = await customer(agent, csrf);
    const leadId = await lead(agent, csrf, customerId);
    const assignedUserId = await assignee();
    const created = await create(agent, csrf, { ...dealInput, customer_id: customerId, lead_id: leadId, assigned_user_id: assignedUserId });
    expect(created.status).toBe(201);
    const details = await agent.get(`/api/deals/${created.body.id}`);
    expect(details.status).toBe(200);
    expect(details.body).toMatchObject({ ...dealInput, customer_id: customerId, lead_id: leadId, assigned_user_id: assignedUserId, status: 'open', archived: 0 });
    expect(new Date(details.body.created_at).toISOString()).toBe(details.body.created_at);
    const updated = await agent.put(`/api/deals/${created.body.id}`).set('Origin', origin).set('x-csrf-token', csrf)
      .send({ amount_minor: Number.MAX_SAFE_INTEGER, status: 'won' });
    expect(updated.status).toBe(200);
    expect((await agent.get(`/api/deals/${created.body.id}`)).body).toMatchObject({ amount_minor: Number.MAX_SAFE_INTEGER, status: 'won', title: dealInput.title });
    expect((await create(agent, csrf, { ...dealInput, title: 'Lost synthetic opportunity', status: 'lost' })).status).toBe(201);
    const list = await agent.get('/api/deals?search=pipeline&status=won&customerId=' + customerId + '&leadId=' + leadId + '&assignedUserId=' + assignedUserId);
    expect(list.status).toBe(200); expect(list.body.total).toBe(1); expect(list.body.deals[0].id).toBe(created.body.id);
    const page = await agent.get('/api/deals?page=1&limit=1');
    expect(page.body.total).toBe(2); expect(page.body.pageCount).toBe(2); expect(page.body.deals).toHaveLength(1);
  });

  it('strictly validates money, fields, statuses, filters and IDs', async () => {
    const { agent, csrf } = await login(); await configure(agent, csrf);
    for (const body of [{ ...dealInput, amount_minor: -1 }, { ...dealInput, amount_minor: 1.5 },
      { ...dealInput, amount_minor: Number.MAX_SAFE_INTEGER + 1 }, { ...dealInput, amount_minor: '10' },
      { ...dealInput, currency: 'usd' }, { ...dealInput, status: 'pending' }, { ...dealInput, extra: true },
      { ...dealInput, title: '  ' }]) expect((await create(agent, csrf, body)).status).toBe(400);
    const created = await create(agent, csrf); expect(created.status).toBe(201);
    for (const body of [{ amount_minor: -1 }, { status: 'pending' }, { unrecognized: 1 }, {}]) {
      expect((await agent.put(`/api/deals/${created.body.id}`).set('Origin', origin).set('x-csrf-token', csrf).send(body)).status).toBe(400);
    }
    for (const query of ['?unknown=1', '?status=pending', '?archived=2', '?customerId=no', '?leadId=no', '?assignedUserId=no', '?page=0', '?limit=101']) {
      expect((await agent.get(`/api/deals${query}`)).status).toBe(400);
    }
    expect((await agent.get('/api/deals/not-a-uuid')).status).toBe(400);
  });

  it('validates ownership and coherent customer/lead links and rejects new archived links', async () => {
    const { agent, csrf } = await login(); await configure(agent, csrf);
    const linkedCustomer = await customer(agent, csrf, 'Lead-owned customer');
    const otherCustomer = await customer(agent, csrf, 'Different synthetic customer');
    const leadId = await lead(agent, csrf, linkedCustomer);
    const linked = await create(agent, csrf, { ...dealInput, lead_id: leadId, customer_id: linkedCustomer });
    expect(linked.status).toBe(201);
    expect((await create(agent, csrf, { ...dealInput, customer_id: missingId })).status).toBe(400);
    expect((await create(agent, csrf, { ...dealInput, lead_id: missingId })).status).toBe(400);
    expect((await create(agent, csrf, { ...dealInput, assigned_user_id: missingId })).status).toBe(400);
    expect((await create(agent, csrf, { ...dealInput, lead_id: leadId, customer_id: otherCustomer })).status).toBe(400);
    const archivedLead = await lead(agent, csrf);
    expect((await agent.post(`/api/leads/${archivedLead}/archive`).set('Origin', origin).set('x-csrf-token', csrf).send({})).status).toBe(200);
    expect((await create(agent, csrf, { ...dealInput, lead_id: archivedLead })).status).toBe(400);
    expect((await agent.post(`/api/customers/${otherCustomer}/archive`).set('Origin', origin).set('x-csrf-token', csrf).send({})).status).toBe(200);
    expect((await create(agent, csrf, { ...dealInput, customer_id: otherCustomer })).status).toBe(400);
    expect((await agent.put(`/api/deals/${linked.body.id}`).set('Origin', origin).set('x-csrf-token', csrf).send({ customer_id: otherCustomer })).status).toBe(400);
    expect((await agent.get(`/api/deals/${linked.body.id}`)).body.customer_id).toBe(linkedCustomer);
  });

  it('preserves historical archived associations, but deals remain read-only after archive', async () => {
    const { agent, csrf } = await login(); await configure(agent, csrf);
    const customerId = await customer(agent, csrf);
    const leadId = await lead(agent, csrf, customerId);
    const created = await create(agent, csrf, { ...dealInput, customer_id: customerId, lead_id: leadId });
    expect(created.status).toBe(201);
    expect((await agent.post(`/api/customers/${customerId}/archive`).set('Origin', origin).set('x-csrf-token', csrf).send({})).status).toBe(200);
    expect((await agent.post(`/api/leads/${leadId}/archive`).set('Origin', origin).set('x-csrf-token', csrf).send({})).status).toBe(200);
    expect((await agent.put(`/api/deals/${created.body.id}`).set('Origin', origin).set('x-csrf-token', csrf).send({ title: 'Retain historical links' })).status).toBe(200);
    expect((await agent.get(`/api/deals/${created.body.id}`)).body).toMatchObject({ customer_id: customerId, lead_id: leadId });
    db.prepare("UPDATE users SET role = 'sales'").run();
    expect((await agent.post(`/api/deals/${created.body.id}/archive`).set('Origin', origin).set('x-csrf-token', csrf).send({})).status).toBe(403);
    db.prepare("UPDATE users SET role = 'manager'").run();
    expect((await agent.post(`/api/deals/${created.body.id}/archive`).set('Origin', origin).set('x-csrf-token', csrf).send({})).status).toBe(200);
    const adminDeal = await create(agent, csrf, { ...dealInput, title: 'Admin archive opportunity' });
    expect(adminDeal.status).toBe(201);
    db.prepare("UPDATE users SET role = 'admin'").run();
    expect((await agent.post(`/api/deals/${adminDeal.body.id}/archive`).set('Origin', origin).set('x-csrf-token', csrf).send({})).status).toBe(200);
    expect((await agent.get('/api/deals?archived=1')).body.total).toBe(2);
    expect((await agent.put(`/api/deals/${created.body.id}`).set('Origin', origin).set('x-csrf-token', csrf).send({ amount_minor: 1 })).status).toBe(409);
    expect((await agent.post(`/api/deals/${created.body.id}/archive`).set('Origin', origin).set('x-csrf-token', csrf).send({})).status).toBe(409);
    expect((await agent.delete(`/api/deals/${created.body.id}`).set('Origin', origin).set('x-csrf-token', csrf).send({})).status).toBe(404);
    expect(db.prepare('SELECT COUNT(*) AS count FROM deals WHERE id = ?').get(created.body.id)?.count).toBe(1);
  });

  it('rejects unsupported currencies on create and update', async () => {
    const { agent, csrf } = await login();
    await configure(agent, csrf);

    expect((await create(agent, csrf, {
      ...dealInput, currency: 'ZZZ'
    })).status).toBe(400);

    const created = await create(agent, csrf, {
      ...dealInput, currency: 'UGX'
    });
    expect(created.status).toBe(201);

    const id = created.body.id;

    expect((await agent.put(`/api/deals/${id}`)
      .set('Origin', origin)
      .set('x-csrf-token', csrf)
      .send({ currency: 'ZZZ' })).status).toBe(400);

    expect((await agent.get(`/api/deals/${id}`))
      .body.currency).toBe('UGX');

    expect((await agent.put(`/api/deals/${id}`)
      .set('Origin', origin)
      .set('x-csrf-token', csrf)
      .send({ currency: 'SOS' })).status).toBe(200);

    expect((await agent.get(`/api/deals/${id}`))
      .body.currency).toBe('SOS');
  });

  it('prevents lead customer changes that conflict with linked deals', async () => {
    const { agent, csrf } = await login();
    await configure(agent, csrf);

    const first = await customer(agent, csrf, 'First customer');
    const second = await customer(agent, csrf, 'Second customer');
    const leadId = await lead(agent, csrf, first);

    const created = await create(agent, csrf, {
      ...dealInput,
      customer_id: first,
      lead_id: leadId
    });
    expect(created.status).toBe(201);

    const changeCustomer = (id: string | null) =>
      agent.put(`/api/leads/${leadId}`)
        .set('Origin', origin)
        .set('x-csrf-token', csrf)
        .send({ customer_id: id });

    expect((await changeCustomer(second)).status).toBe(409);
    expect((await agent.get(`/api/leads/${leadId}`))
      .body.customer_id).toBe(first);

    expect((await agent.post(`/api/deals/${created.body.id}/archive`)
      .set('Origin', origin)
      .set('x-csrf-token', csrf)
      .send({})).status).toBe(200);

    expect((await changeCustomer(second)).status).toBe(409);
    expect((await changeCustomer(null)).status).toBe(200);
    expect((await changeCustomer(first)).status).toBe(200);

    expect((await agent.get(`/api/deals/${created.body.id}`))
      .body.customer_id).toBe(first);
  });

  it('rejects missing and invalid CSRF tokens on all deal mutations', async () => {
    const { agent, csrf } = await login();
    await configure(agent, csrf);

    const created = await create(agent, csrf);
    expect(created.status).toBe(201);
    const id = created.body.id;

    const before = db.prepare(
      'SELECT * FROM deals WHERE id = ?'
    ).get(id);

    for (const token of [null, 'invalid-token']) {
      const requests = [
        agent.post('/api/deals').send(dealInput),
        agent.put(`/api/deals/${id}`).send({
          title: 'Unauthorized change'
        }),
        agent.post(`/api/deals/${id}/archive`).send({})
      ];

      for (const req of requests) {
        req.set('Origin', origin);
        if (token !== null) {
          req.set('x-csrf-token', token);
        }
        expect((await req).status).toBe(403);
      }
    }

    expect(db.prepare(
      'SELECT * FROM deals WHERE id = ?'
    ).get(id)).toEqual(before);

    expect(db.prepare(
      'SELECT COUNT(*) AS count FROM deals'
    ).get()?.count).toBe(1);
  });

  it('rolls back deal mutations when audit logging fails', async () => {
    const { agent, csrf } = await login();
    await configure(agent, csrf);

    const created = await create(agent, csrf);
    expect(created.status).toBe(201);
    const id = created.body.id;

    const before = db.prepare(
      'SELECT * FROM deals WHERE id = ?'
    ).get(id);

    db.exec(`
      CREATE TRIGGER synthetic_deal_audit_failure
      BEFORE INSERT ON audit_logs
      WHEN NEW.event IN (
        'deal_created', 'deal_updated', 'deal_archived'
      )
      BEGIN
        SELECT RAISE(ABORT, 'Synthetic audit failure');
      END;
    `);

    expect((await create(agent, csrf)).status).toBe(500);

    expect((await agent.put(`/api/deals/${id}`)
      .set('Origin', origin)
      .set('x-csrf-token', csrf)
      .send({ title: 'Rejected update' })).status).toBe(500);

    expect((await agent.post(`/api/deals/${id}/archive`)
      .set('Origin', origin)
      .set('x-csrf-token', csrf)
      .send({})).status).toBe(500);

    expect(db.prepare(
      'SELECT COUNT(*) AS count FROM deals'
    ).get()?.count).toBe(1);

    expect(db.prepare(
      'SELECT * FROM deals WHERE id = ?'
    ).get(id)).toEqual(before);

    db.exec('DROP TRIGGER synthetic_deal_audit_failure');

    expect((await create(agent, csrf)).status).toBe(201);
  });

  it('refuses deal customer changes that would orphan an existing activity', async () => {
    const { agent, csrf } = await login(); await configure(agent, csrf);
    const cA = await customer(agent, csrf, 'Guard customer A');
    const cB = await customer(agent, csrf, 'Guard customer B');
    const dealId = await create(agent, csrf, { ...dealInput, customer_id: cA });
    expect(dealId.status).toBe(201);
    const act = await agent.post('/api/activities').set('Origin', origin).set('x-csrf-token', csrf).send({
      type: 'task', title: 'Deal customer guarded',
      customer_id: cA, deal_id: dealId.body.id
    });
    expect(act.status).toBe(201);
    expect((await agent.put(`/api/deals/${dealId.body.id}`)
      .set('Origin', origin).set('x-csrf-token', csrf)
      .send({ customer_id: cB })).status).toBe(409);
  });

  it('refuses deal lead changes that would orphan an existing activity', async () => {
    const { agent, csrf } = await login(); await configure(agent, csrf);
    const c = await customer(agent, csrf, 'Guard lead customer');
    const leadOld = await lead(agent, csrf, c);
    const leadNew = await lead(agent, csrf, c);
    const dealId = await create(agent, csrf, { ...dealInput, lead_id: leadOld });
    expect(dealId.status).toBe(201);
    const act = await agent.post('/api/activities').set('Origin', origin).set('x-csrf-token', csrf).send({
      type: 'task', title: 'Deal lead guarded',
      customer_id: c, deal_id: dealId.body.id, lead_id: leadOld
    });
    expect(act.status).toBe(201);
    expect((await agent.put(`/api/deals/${dealId.body.id}`)
      .set('Origin', origin).set('x-csrf-token', csrf)
      .send({ lead_id: leadNew })).status).toBe(409);
  });

  it('refuses lead customer changes that would orphan an existing activity', async () => {
    const { agent, csrf } = await login(); await configure(agent, csrf);
    const cA = await customer(agent, csrf, 'Lead guard A');
    const cB = await customer(agent, csrf, 'Lead guard B');
    const leadId = await lead(agent, csrf, cA);
    const act = await agent.post('/api/activities').set('Origin', origin).set('x-csrf-token', csrf).send({
      type: 'task', title: 'Lead customer guarded',
      customer_id: cA, lead_id: leadId
    });
    expect(act.status).toBe(201);
    expect((await agent.put(`/api/leads/${leadId}`)
      .set('Origin', origin).set('x-csrf-token', csrf)
      .send({ customer_id: cB })).status).toBe(409);
  });

  it('writes audit events atomically and rejects ambiguous business access', async () => {
    const { agent, csrf } = await login(); await configure(agent, csrf);
    const created = await create(agent, csrf); expect(created.status).toBe(201);
    expect((await agent.put(`/api/deals/${created.body.id}`).set('Origin', origin).set('x-csrf-token', csrf).send({ status: 'won' })).status).toBe(200);
    expect((await agent.post(`/api/deals/${created.body.id}/archive`).set('Origin', origin).set('x-csrf-token', csrf).send({})).status).toBe(200);
    expect(db.prepare("SELECT event FROM audit_logs WHERE event LIKE 'deal_%' ORDER BY id").all().map(row => row.event))
      .toEqual(['deal_created', 'deal_updated', 'deal_archived']);
    db.prepare("INSERT INTO businesses (id, name, created_at) VALUES ('other-business', 'Other Synthetic Business', ?)").run(new Date().toISOString());
    const foreignCustomer = '00000000-0000-4000-8000-000000000127';
    db.prepare(`INSERT INTO customers (id, business_id, type, name, archived, created_at) VALUES (?, 'other-business', 'individual', 'Foreign Customer', 0, ?)`).run(foreignCustomer, new Date().toISOString());
    expect((await create(agent, csrf, { ...dealInput, customer_id: foreignCustomer })).status).toBe(500);
    const foreignDeal = '00000000-0000-4000-8000-000000000128';
    db.prepare(`INSERT INTO deals (id, business_id, title, amount_minor, currency, status, archived, created_at, updated_at)
      VALUES (?, 'other-business', 'Foreign deal', 100, 'USD', 'open', 0, ?, ?)`).run(foreignDeal, new Date().toISOString(), new Date().toISOString());
    expect((await agent.get(`/api/deals/${foreignDeal}`)).status).toBe(500);
    expect((await agent.put(`/api/deals/${foreignDeal}`).set('Origin', origin).set('x-csrf-token', csrf).send({ title: 'tamper' })).status).toBe(500);
    expect((await agent.post(`/api/deals/${foreignDeal}/archive`).set('Origin', origin).set('x-csrf-token', csrf).send({})).status).toBe(500);
    expect((await agent.get('/api/deals')).status).toBe(500);
    expect(db.prepare(
      'SELECT title, archived FROM deals WHERE id = ?'
    ).get(foreignDeal)).toMatchObject({
      title: 'Foreign deal', archived: 0
    });
  });
});
