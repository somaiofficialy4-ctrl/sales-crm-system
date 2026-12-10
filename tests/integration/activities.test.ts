import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { createApp } from '../../src/server/app';
import { openDatabase } from '../../src/server/database/index';

const origin = 'http://127.0.0.1:5173';
const credentials = { email: 'activity-admin@example.test', password: 'Synthetic-Activity-Password-2026' };
const missingId = '00000000-0000-4000-8000-000000000000';

describe('Activity management API', () => {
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
      .send({ name: 'Synthetic Activity Business' })).status).toBe(200);
  }
  async function customer(agent: ReturnType<typeof request.agent>, csrf: string, name = 'Activity Customer') {
    const r = await agent.post('/api/customers').set('Origin', origin).set('x-csrf-token', csrf)
      .send({ type: 'individual', name });
    expect(r.status).toBe(201); return r.body.id as string;
  }
  async function lead(agent: ReturnType<typeof request.agent>, csrf: string, customer_id?: string) {
    const r = await agent.post('/api/leads').set('Origin', origin).set('x-csrf-token', csrf)
      .send({ title: 'Activity lead', ...(customer_id ? { customer_id } : {}) });
    expect(r.status).toBe(201); return r.body.id as string;
  }
  async function deal(agent: ReturnType<typeof request.agent>, csrf: string, customer_id?: string) {
    const r = await agent.post('/api/deals').set('Origin', origin).set('x-csrf-token', csrf)
      .send({ title: 'Activity deal', amount_minor: 1000, currency: 'USD', ...(customer_id ? { customer_id } : {}) });
    expect(r.status).toBe(201); return r.body.id as string;
  }
  async function assignee() {
    const id = randomUUID();
    db.prepare(`INSERT INTO users (id, email, password_hash, salt, role, created_at)
      VALUES (?, ?, 'not-a-real-hash', 'synthetic-salt', 'sales', ?)`)
      .run(id, `assignee-${id}@example.test`, new Date().toISOString());
    return id;
  }
  async function create(agent: ReturnType<typeof request.agent>, csrf: string, body: object) {
    return agent.post('/api/activities').set('Origin', origin).set('x-csrf-token', csrf).send(body);
  }

  it('requires auth on every endpoint and CSRF on every mutation', async () => {
    for (const r of [
      request(app).get('/api/activities'),
      request(app).get(`/api/activities/${missingId}`),
      request(app).post('/api/activities').set('Origin', origin).send({}),
      request(app).put(`/api/activities/${missingId}`).set('Origin', origin).send({ title: 'x' }),
      request(app).post(`/api/activities/${missingId}/archive`).set('Origin', origin).send({})
    ]) expect((await r).status).toBe(401);
    const { agent, csrf } = await login(); await configure(agent, csrf);
    const cid = await customer(agent, csrf);
    const created = await create(agent, csrf, { type: 'task', title: 'CSRF probe', customer_id: cid });
    expect(created.status).toBe(201);
    const id = created.body.id;
    expect((await agent.post('/api/activities').set('Origin', origin).send({ type: 'task', title: 'x', customer_id: cid })).status).toBe(403);
    expect((await agent.put(`/api/activities/${id}`).set('Origin', origin).send({ title: 'x' })).status).toBe(403);
    expect((await agent.post(`/api/activities/${id}/archive`).set('Origin', origin).send({})).status).toBe(403);
    expect((await agent.post('/api/activities').set('Origin', origin).set('x-csrf-token', 'bad').send({ type: 'task', title: 'x', customer_id: cid })).status).toBe(403);
    expect((await agent.put(`/api/activities/${id}`).set('Origin', origin).set('x-csrf-token', 'bad').send({ title: 'x' })).status).toBe(403);
    expect((await agent.post(`/api/activities/${id}/archive`).set('Origin', origin).set('x-csrf-token', 'bad').send({})).status).toBe(403);
  });

  it('creates each activity type and supports statuses with completed_at side-effects', async () => {
    const { agent, csrf } = await login(); await configure(agent, csrf);
    const cid = await customer(agent, csrf);
    const lid = await lead(agent, csrf, cid);
    const did = await deal(agent, csrf, cid);
    const uid = await assignee();
    const due = new Date(Date.now() + 3600_000).toISOString();
    for (const type of ['call', 'email', 'meeting', 'task', 'note']) {
      const r = await create(agent, csrf, { type, title: `Synthetic ${type}`, customer_id: cid, lead_id: lid, deal_id: did, assigned_user_id: uid, due_at: due });
      expect(r.status).toBe(201);
      const detail = await agent.get(`/api/activities/${r.body.id}`);
      expect(detail.status).toBe(200);
      expect(detail.body).toMatchObject({ type, status: 'planned', customer_id: cid, lead_id: lid, deal_id: did, assigned_user_id: uid });
      expect(detail.body.completed_at).toBeNull();
    }
    const one = await create(agent, csrf, { type: 'task', title: 'Complete one', customer_id: cid });
    expect((await agent.put(`/api/activities/${one.body.id}`).set('Origin', origin).set('x-csrf-token', csrf).send({ status: 'completed' })).status).toBe(200);
    const after = (await agent.get(`/api/activities/${one.body.id}`)).body;
    expect(after.status).toBe('completed');
    expect(typeof after.completed_at).toBe('string');
    expect((await agent.put(`/api/activities/${one.body.id}`).set('Origin', origin).set('x-csrf-token', csrf).send({ status: 'planned' })).status).toBe(200);
    expect((await agent.get(`/api/activities/${one.body.id}`)).body.completed_at).toBeNull();
  });

  it('rejects invalid body, unknown keys, missing relations, and archived relations', async () => {
    const { agent, csrf } = await login(); await configure(agent, csrf);
    const cid = await customer(agent, csrf);
    for (const body of [
      {},
      { type: 'pending', title: 'x', customer_id: cid },
      { type: 'task', title: '   ', customer_id: cid },
      { type: 'task', title: 'x', customer_id: cid, extra: 1 },
      { type: 'task', title: 'x' }
    ]) expect((await create(agent, csrf, body)).status).toBe(400);
    expect((await create(agent, csrf, { type: 'task', title: 'x', customer_id: missingId })).status).toBe(400);
    expect((await create(agent, csrf, { type: 'task', title: 'x', lead_id: missingId })).status).toBe(400);
    expect((await create(agent, csrf, { type: 'task', title: 'x', deal_id: missingId })).status).toBe(400);
    expect((await create(agent, csrf, { type: 'task', title: 'x', customer_id: cid, assigned_user_id: missingId })).status).toBe(400);
    expect((await agent.post(`/api/customers/${cid}/archive`).set('Origin', origin).set('x-csrf-token', csrf).send({})).status).toBe(200);
    expect((await create(agent, csrf, { type: 'task', title: 'x', customer_id: cid })).status).toBe(400);
    for (const q of ['?unknown=1', '?type=bad', '?status=bad', '?overdue=2', '?archived=2', '?page=0', '?limit=101']) {
      expect((await agent.get(`/api/activities${q}`)).status).toBe(400);
    }
  });

  it('rejects relationship mismatches between customer, lead, and deal', async () => {
    const { agent, csrf } = await login(); await configure(agent, csrf);
    const cA = await customer(agent, csrf, 'Customer A');
    const cB = await customer(agent, csrf, 'Customer B');
    const leadOnA = await lead(agent, csrf, cA);
    const dealOnA = await deal(agent, csrf, cA);
    expect((await create(agent, csrf, { type: 'task', title: 'mismatch1', customer_id: cB, lead_id: leadOnA })).status).toBe(400);
    expect((await create(agent, csrf, { type: 'task', title: 'mismatch2', customer_id: cB, deal_id: dealOnA })).status).toBe(400);
    expect((await create(agent, csrf, { type: 'task', title: 'mismatch3', customer_id: cB, lead_id: leadOnA, deal_id: dealOnA })).status).toBe(400);
  });

  it('filters search, type, status, links, overdue, archive; paginates; preserves archived history on edit', async () => {
    const { agent, csrf } = await login(); await configure(agent, csrf);
    const cid = await customer(agent, csrf);
    const lid = await lead(agent, csrf, cid);
    const did = await deal(agent, csrf, cid);
    const past = new Date(Date.now() - 3600_000).toISOString();
    const future = new Date(Date.now() + 3600_000).toISOString();
    const o1 = await create(agent, csrf, { type: 'task', title: 'Overdue alpha', customer_id: cid, due_at: past });
    const o2 = await create(agent, csrf, { type: 'call', title: 'Overdue beta', lead_id: lid, due_at: past });
    const s1 = await create(agent, csrf, { type: 'meeting', title: 'Soon gamma', deal_id: did, due_at: future });
    expect([o1.status, o2.status, s1.status]).toEqual([201, 201, 201]);

    const overdue = await agent.get('/api/activities?overdue=1');
    expect(overdue.body.activities.map((a: { id: string }) => a.id).sort()).toEqual([o1.body.id, o2.body.id].sort());
    const byType = await agent.get('/api/activities?type=call');
    expect(byType.body.activities.map((a: { id: string }) => a.id)).toEqual([o2.body.id]);
    const byLead = await agent.get(`/api/activities?leadId=${lid}`);
    expect(byLead.body.activities.map((a: { id: string }) => a.id)).toEqual([o2.body.id]);
    const byDeal = await agent.get(`/api/activities?dealId=${did}`);
    expect(byDeal.body.activities.map((a: { id: string }) => a.id)).toEqual([s1.body.id]);
    const search = await agent.get('/api/activities?search=gamma');
    expect(search.body.activities.map((a: { id: string }) => a.id)).toEqual([s1.body.id]);

    const p1 = await agent.get('/api/activities?page=1&limit=1');
    const p2 = await agent.get('/api/activities?page=2&limit=1');
    expect(p1.body.total).toBe(3); expect(p1.body.pageCount).toBe(3);
    expect(p1.body.activities[0].id).not.toBe(p2.body.activities[0].id);

    expect((await agent.post(`/api/customers/${cid}/archive`).set('Origin', origin).set('x-csrf-token', csrf).send({})).status).toBe(200);
    expect((await agent.put(`/api/activities/${o1.body.id}`).set('Origin', origin).set('x-csrf-token', csrf).send({ title: 'Overdue alpha edited' })).status).toBe(200);
    expect((await agent.get(`/api/activities/${o1.body.id}`)).body.customer_id).toBe(cid);
    expect((await agent.put(`/api/activities/${o2.body.id}`).set('Origin', origin).set('x-csrf-token', csrf).send({ customer_id: cid })).status).toBe(400);

    expect((await agent.post(`/api/activities/${s1.body.id}/archive`).set('Origin', origin).set('x-csrf-token', csrf).send({})).status).toBe(200);
    expect((await agent.get('/api/activities?archived=1')).body.activities.map((a: { id: string }) => a.id)).toEqual([s1.body.id]);
    expect((await agent.get('/api/activities?archived=0')).body.total).toBe(2);
  });

  it('rejects activity access when business configuration is ambiguous', async () => {
    const { agent, csrf } = await login(); await configure(agent, csrf);
    const cid = await customer(agent, csrf);
    const own = await create(agent, csrf, { type: 'task', title: 'Owned activity', customer_id: cid });
    expect(own.status).toBe(201);

    // Build a second business with its own customer so the fixture satisfies
    // the activities CHECK constraint (customer_id OR lead_id OR deal_id).
    db.prepare(`INSERT INTO businesses (id, name, created_at) VALUES (?, ?, ?)`)
      .run('other-business', 'Other Synthetic', new Date().toISOString());
    const foreignCustomerId = '00000000-0000-4000-8000-000000000778';
    db.prepare(`INSERT INTO customers (id, business_id, type, name, archived, created_at)
      VALUES (?, 'other-business', 'individual', 'Foreign Customer', 0, ?)`)
      .run(foreignCustomerId, new Date().toISOString());
    const foreignId = '00000000-0000-4000-8000-000000000777';
    db.prepare(`INSERT INTO activities
      (id, business_id, customer_id, type, status, title, archived, created_at, updated_at)
      VALUES (?, 'other-business', ?, 'task', 'planned', 'Foreign activity', 0, ?, ?)`)
      .run(foreignId, foreignCustomerId, new Date().toISOString(), new Date().toISOString());

    expect((await agent.get(`/api/activities/${foreignId}`)).status).toBe(500);
    expect((await agent.put(`/api/activities/${foreignId}`).set('Origin', origin).set('x-csrf-token', csrf).send({ title: 'tamper' })).status).toBe(500);
    expect((await agent.post(`/api/activities/${foreignId}/archive`).set('Origin', origin).set('x-csrf-token', csrf).send({})).status).toBe(500);
    expect((await agent.get('/api/activities')).status).toBe(500);
    expect(db.prepare(
      'SELECT title, archived FROM activities WHERE id = ?'
    ).get(foreignId)).toMatchObject({
      title: 'Foreign activity', archived: 0
    });
  });

  it('enforces archive role, archived read-only, and rejects deletion', async () => {
    const { agent, csrf } = await login(); await configure(agent, csrf);
    const cid = await customer(agent, csrf);
    const created = await create(agent, csrf, { type: 'task', title: 'Role activity', customer_id: cid });
    expect(created.status).toBe(201);
    db.prepare("UPDATE users SET role = 'sales'").run();
    expect((await agent.post(`/api/activities/${created.body.id}/archive`).set('Origin', origin).set('x-csrf-token', csrf).send({})).status).toBe(403);
    db.prepare("UPDATE users SET role = 'manager'").run();
    expect((await agent.post(`/api/activities/${created.body.id}/archive`).set('Origin', origin).set('x-csrf-token', csrf).send({})).status).toBe(200);
    expect((await agent.put(`/api/activities/${created.body.id}`).set('Origin', origin).set('x-csrf-token', csrf).send({ title: 'blocked' })).status).toBe(409);
    expect((await agent.post(`/api/activities/${created.body.id}/archive`).set('Origin', origin).set('x-csrf-token', csrf).send({})).status).toBe(409);
    expect((await agent.delete(`/api/activities/${created.body.id}`).set('Origin', origin).set('x-csrf-token', csrf).send({})).status).toBe(404);
  });

  it('rolls back activity mutations when audit logging fails', async () => {
    const { agent, csrf } = await login(); await configure(agent, csrf);
    const cid = await customer(agent, csrf);
    const created = await create(agent, csrf, { type: 'task', title: 'Audit activity', customer_id: cid });
    expect(created.status).toBe(201);
    const before = db.prepare('SELECT * FROM activities WHERE id = ?').get(created.body.id);
    db.exec(`CREATE TRIGGER synthetic_activity_audit_failure
      BEFORE INSERT ON audit_logs
      WHEN NEW.event IN ('activity_created','activity_updated','activity_archived')
      BEGIN SELECT RAISE(ABORT, 'Synthetic activity audit failure'); END;`);
    expect((await create(agent, csrf, { type: 'task', title: 'x', customer_id: cid })).status).toBe(500);
    expect((await agent.put(`/api/activities/${created.body.id}`).set('Origin', origin).set('x-csrf-token', csrf).send({ title: 'rejected' })).status).toBe(500);
    expect((await agent.post(`/api/activities/${created.body.id}/archive`).set('Origin', origin).set('x-csrf-token', csrf).send({})).status).toBe(500);
    expect(db.prepare('SELECT * FROM activities WHERE id = ?').get(created.body.id)).toEqual(before);
    db.exec('DROP TRIGGER synthetic_activity_audit_failure');
  });

  it('rejects an activity with no customer whose linked lead and deal resolve to different customers', async () => {
    const { agent, csrf } = await login(); await configure(agent, csrf);
    const cA = await customer(agent, csrf, 'Indirect Customer A');
    const cB = await customer(agent, csrf, 'Indirect Customer B');
    const leadOnA = await lead(agent, csrf, cA);
    const dealOnB = await deal(agent, csrf, cB);
    expect((await create(agent, csrf, {
      type: 'task', title: 'Indirect mismatch',
      lead_id: leadOnA, deal_id: dealOnB
    })).status).toBe(400);
    const dealOnA = await deal(agent, csrf, cA);
    expect((await create(agent, csrf, {
      type: 'task', title: 'Indirect match',
      lead_id: leadOnA, deal_id: dealOnA
    })).status).toBe(201);
  });

  it('rejects an activity whose deal carries a conflicting linked lead', async () => {
    const { agent, csrf } = await login(); await configure(agent, csrf);
    const cA = await customer(agent, csrf, 'DealLead A');
    const cB = await customer(agent, csrf, 'DealLead B');
    const leadOnA = await lead(agent, csrf, cA);
    const leadOnB = await lead(agent, csrf, cB);
    const dealOnB = await deal(agent, csrf, cB);
    expect((await agent.put(`/api/deals/${dealOnB}`)
      .set('Origin', origin).set('x-csrf-token', csrf)
      .send({ lead_id: leadOnB })).status).toBe(200);
    expect((await create(agent, csrf, {
      type: 'task', title: 'Indirect via deal lead mismatch',
      lead_id: leadOnA, deal_id: dealOnB
    })).status).toBe(400);
  });

  it('refuses a lead customer change that would orphan an activity linked only through a deal', async () => {
    const { agent, csrf } = await login(); await configure(agent, csrf);
    const cA = await customer(agent, csrf, 'LeadUpdate A');
    const cB = await customer(agent, csrf, 'LeadUpdate B');
    const leadOnA = await lead(agent, csrf, cA);
    const dealOnA = await deal(agent, csrf, undefined);
    expect((await agent.put(`/api/deals/${dealOnA}`)
      .set('Origin', origin).set('x-csrf-token', csrf)
      .send({ lead_id: leadOnA })).status).toBe(200);
    const act = await agent.post('/api/activities').set('Origin', origin).set('x-csrf-token', csrf).send({
      type: 'task', title: 'Deal-only activity with explicit customer',
      customer_id: cA, deal_id: dealOnA
    });
    expect(act.status).toBe(201);
    expect((await agent.put(`/api/leads/${leadOnA}`)
      .set('Origin', origin).set('x-csrf-token', csrf)
      .send({ customer_id: cB })).status).toBe(409);
  });

  it('allows a lead customer change when only a deal-only activity exists and it has no explicit customer', async () => {
    const { agent, csrf } = await login(); await configure(agent, csrf);
    const cA = await customer(agent, csrf, 'Valid2 A');
    const cB = await customer(agent, csrf, 'Valid2 B');
    const leadOnA = await lead(agent, csrf, cA);
    const dealOnA = await deal(agent, csrf, undefined);
    expect((await agent.put(`/api/deals/${dealOnA}`)
      .set('Origin', origin).set('x-csrf-token', csrf)
      .send({ lead_id: leadOnA })).status).toBe(200);
    const act = await agent.post('/api/activities').set('Origin', origin).set('x-csrf-token', csrf).send({
      type: 'task', title: 'Deal-only activity with no explicit customer',
      deal_id: dealOnA
    });
    expect(act.status).toBe(201);
    expect((await agent.put(`/api/leads/${leadOnA}`)
      .set('Origin', origin).set('x-csrf-token', csrf)
      .send({ customer_id: cB })).status).toBe(200);
  });

  it('refuses a lead customer change that would conflict with a deal independently linked to the same activity', async () => {
    const { agent, csrf } = await login(); await configure(agent, csrf);
    const cA = await customer(agent, csrf, 'Indep A');
    const cB = await customer(agent, csrf, 'Indep B');
    const leadOnA = await lead(agent, csrf, cA);
    // Both deal and lead start on customer A.
    const dealOnA = await deal(agent, csrf, cA);
    const act = await agent.post('/api/activities').set('Origin', origin).set('x-csrf-token', csrf).send({
      type: 'task', title: 'Lead + independent deal activity',
      lead_id: leadOnA, deal_id: dealOnA
    });
    expect(act.status).toBe(201);
    // Attempting to change the lead's customer to B would leave the
    // activity with {A from deal, B from lead}; must 409.
    expect((await agent.put(`/api/leads/${leadOnA}`)
      .set('Origin', origin).set('x-csrf-token', csrf)
      .send({ customer_id: cB })).status).toBe(409);
  });

  it('refuses a lead customer change when an archived activity would become inconsistent', async () => {
    const { agent, csrf } = await login(); await configure(agent, csrf);
    const cA = await customer(agent, csrf, 'Archived Guard A');
    const cB = await customer(agent, csrf, 'Archived Guard B');
    const leadOnA = await lead(agent, csrf, cA);
    const created = await agent.post('/api/activities').set('Origin', origin).set('x-csrf-token', csrf).send({
      type: 'task', title: 'Archived guard activity',
      customer_id: cA, lead_id: leadOnA
    });
    expect(created.status).toBe(201);
    expect((await agent.post(`/api/activities/${created.body.id}/archive`)
      .set('Origin', origin).set('x-csrf-token', csrf)
      .send({})).status).toBe(200);
    expect((await agent.put(`/api/leads/${leadOnA}`)
      .set('Origin', origin).set('x-csrf-token', csrf)
      .send({ customer_id: cB })).status).toBe(409);
  });

  it('canonicalizes due_at on create and update', async () => {
    const { agent, csrf } = await login(); await configure(agent, csrf);
    const cid = await customer(agent, csrf);
    const created = await agent.post('/api/activities').set('Origin', origin).set('x-csrf-token', csrf).send({
      type: 'task', title: 'Canonical create', customer_id: cid,
      due_at: '2026-06-01T12:00:00Z'
    });
    expect(created.status).toBe(201);
    const createdDetail = await agent.get(`/api/activities/${created.body.id}`);
    expect(createdDetail.body.due_at).toBe('2026-06-01T12:00:00.000Z');
    expect((await agent.put(`/api/activities/${created.body.id}`)
      .set('Origin', origin).set('x-csrf-token', csrf)
      .send({ due_at: '2026-06-02T08:30:00Z' })).status).toBe(200);
    const updatedDetail = await agent.get(`/api/activities/${created.body.id}`);
    expect(updatedDetail.body.due_at).toBe('2026-06-02T08:30:00.000Z');
  });

  it('orders and filters legacy mixed-precision due_at in activities list and dashboard', async () => {
    const { agent, csrf } = await login(); await configure(agent, csrf);
    const cid = await customer(agent, csrf);
    const businessRow = db.prepare('SELECT id FROM businesses LIMIT 1').get() as { id: string };
    const businessId = businessRow.id;
    const nowIso = new Date().toISOString();
    db.prepare(`INSERT INTO activities
      (id, business_id, customer_id, type, status, title, due_at, archived, created_at, updated_at)
      VALUES ('00000000-0000-4000-8000-0000000009a1', ?, ?, 'task', 'planned', 'Legacy no-millis', '2020-01-01T12:00:00Z', 0, ?, ?)`)
      .run(businessId, cid, nowIso, nowIso);
    db.prepare(`INSERT INTO activities
      (id, business_id, customer_id, type, status, title, due_at, archived, created_at, updated_at)
      VALUES ('00000000-0000-4000-8000-0000000009a2', ?, ?, 'task', 'planned', 'Legacy with-millis', '2020-01-01T12:00:00.001Z', 0, ?, ?)`)
      .run(businessId, cid, nowIso, nowIso);
    const future = new Date(Date.now() + 86_400_000);
    const futureIso = future.toISOString().replace(/\.\d{3}Z$/, 'Z');
    db.prepare(`INSERT INTO activities
      (id, business_id, customer_id, type, status, title, due_at, archived, created_at, updated_at)
      VALUES ('00000000-0000-4000-8000-0000000009a3', ?, ?, 'task', 'planned', 'Legacy future no-millis', ?, 0, ?, ?)`)
      .run(businessId, cid, futureIso, nowIso, nowIso);

    const overdue = await agent.get('/api/activities?overdue=1');
    expect(overdue.status).toBe(200);
    const overdueTitles = overdue.body.activities.map((a: { title: string }) => a.title);
    expect(overdueTitles).toContain('Legacy no-millis');
    expect(overdueTitles).toContain('Legacy with-millis');
    expect(overdueTitles.indexOf('Legacy no-millis')).toBeLessThan(overdueTitles.indexOf('Legacy with-millis'));

    const all = await agent.get('/api/activities?limit=100');
    const allTitles = all.body.activities.map((a: { title: string }) => a.title);
    expect(allTitles.indexOf('Legacy no-millis')).toBeLessThan(allTitles.indexOf('Legacy with-millis'));

    const dash = await agent.get('/api/dashboard');
    expect(dash.status).toBe(200);
    const upcomingTitles = dash.body.upcomingFollowUps.map((a: { title: string }) => a.title);
    expect(upcomingTitles).toContain('Legacy future no-millis');
    expect(dash.body.activities.overdue).toBeGreaterThanOrEqual(2);
  });

  it('rejects unknown query keys and malformed IDs', async () => {
    const { agent } = await login();
    expect((await agent.get('/api/activities?bogus=1')).status).toBe(400);
    expect((await agent.get('/api/activities/not-a-uuid')).status).toBe(400);
    expect((await agent.get(`/api/activities/${missingId}`)).status).toBe(404);
  });
});
