import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { DatabaseSync } from 'node:sqlite';
import { createApp } from '../../src/server/app';
import { openDatabase } from '../../src/server/database/index';

const origin = 'http://127.0.0.1:5173';
const credentials = {
  email: 'customer-admin@example.test',
  password: 'Synthetic-Customer-Password-2026'
};
const validCustomer = {
  type: 'individual',
  name: 'Taylor Example',
  email: 'taylor@example.test',
  phone: '+1 555 0101',
  address: '12 Synthetic Way'
};

describe('Customer management endpoints', () => {
  let db: DatabaseSync;
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    db = openDatabase(':memory:');
    app = createApp(db);
  });

  afterEach(() => db.close());

  async function login() {
    const setup = await request(app)
      .post('/api/auth/setup')
      .set('Origin', origin)
      .send(credentials);
    expect(setup.status).toBe(201);

    const agent = request.agent(app);
    const response = await agent
      .post('/api/auth/login')
      .set('Origin', origin)
      .send(credentials);
    expect(response.status).toBe(200);
    return { agent, csrf: String(response.body.csrfToken) };
  }

  async function configureBusiness(agent: ReturnType<typeof request.agent>, csrf: string) {
    const response = await agent
      .put('/api/business')
      .set('Origin', origin)
      .set('x-csrf-token', csrf)
      .send({ name: 'Synthetic Customer Test Co.' });
    expect(response.status).toBe(200);
  }

  async function createCustomer(agent: ReturnType<typeof request.agent>, csrf: string, customer = validCustomer) {
    return agent
      .post('/api/customers')
      .set('Origin', origin)
      .set('x-csrf-token', csrf)
      .send(customer);
  }

  it('requires authentication for customer reads and mutations', async () => {
    expect((await request(app).get('/api/customers')).status).toBe(401);
    expect((await request(app).get('/api/customers/not-a-customer')).status).toBe(401);
    expect((await request(app).post('/api/customers').set('Origin', origin).send(validCustomer)).status).toBe(401);
    expect((await request(app).put('/api/customers/id').set('Origin', origin).send(validCustomer)).status).toBe(401);
    expect((await request(app).post('/api/customers/id/archive').set('Origin', origin).send({})).status).toBe(401);
  });

  it('allows admin, manager, and sales customer operations per documented roles', async () => {
    const { agent, csrf } = await login();
    await configureBusiness(agent, csrf);

    for (const role of ['manager', 'sales']) {
      db.prepare('UPDATE users SET role = ?').run(role);
      const response = await createCustomer(agent, csrf, { ...validCustomer, name: `${role} customer` });
      expect(response.status).toBe(201);
      expect((await agent.get(`/api/customers/${response.body.id}`)).status).toBe(200);
    }

    db.prepare("UPDATE users SET role = 'admin'").run();
    expect((await createCustomer(agent, csrf)).status).toBe(201);
  });

  it('requires CSRF on create, update, and archive', async () => {
    const { agent, csrf } = await login();
    await configureBusiness(agent, csrf);
    const noCreateToken = await agent.post('/api/customers').set('Origin', origin).send(validCustomer);
    const badCreateToken = await agent.post('/api/customers').set('Origin', origin).set('x-csrf-token', 'wrong').send(validCustomer);
    expect(noCreateToken.status).toBe(403);
    expect(badCreateToken.status).toBe(403);

    const created = await createCustomer(agent, csrf);
    expect(created.status).toBe(201);

    const noToken = await agent.put(`/api/customers/${created.body.id}`).set('Origin', origin).send(validCustomer);
    const badToken = await agent.post(`/api/customers/${created.body.id}/archive`).set('Origin', origin).set('x-csrf-token', 'wrong').send({});
    const noArchiveToken = await agent.post(`/api/customers/${created.body.id}/archive`).set('Origin', origin).send({});
    expect(noToken.status).toBe(403);
    expect(badToken.status).toBe(403);
    expect(noArchiveToken.status).toBe(403);
    expect(db.prepare('SELECT archived FROM customers WHERE id = ?').get(created.body.id)?.archived).toBe(0);
  });

  it('creates individual and company customers and retrieves persisted records', async () => {
    const { agent, csrf } = await login();
    await configureBusiness(agent, csrf);

    for (const customer of [validCustomer, { ...validCustomer, type: 'company', name: 'Synthetic Industries Ltd.' }]) {
      const created = await createCustomer(agent, csrf, customer);
      expect(created.status).toBe(201);
      expect(created.body.id).toMatch(/^[0-9a-f-]{36}$/);
      const retrieved = await agent.get(`/api/customers/${created.body.id}`);
      expect(retrieved.status).toBe(200);
      expect(retrieved.body).toMatchObject({ ...customer, archived: 0 });
    }

    expect((await agent.get('/api/customers')).body.customers).toHaveLength(2);
  });

  it('requires configured business and rejects invalid customer data without writes', async () => {
    const { agent, csrf } = await login();
    expect((await createCustomer(agent, csrf)).status).toBe(400);
    await configureBusiness(agent, csrf);

    for (const input of [
      { ...validCustomer, type: 'other' },
      { ...validCustomer, name: '   ' },
      { ...validCustomer, email: 'not-an-email' },
      { ...validCustomer, unexpected: 'field' }
    ]) {
      expect((await createCustomer(agent, csrf, input)).status).toBe(400);
    }
    expect(db.prepare('SELECT COUNT(*) AS count FROM customers').get()?.count).toBe(0);
  });

  it('searches customers and validates archived filters and pagination', async () => {
    const { agent, csrf } = await login();
    await configureBusiness(agent, csrf);
    for (const name of ['Alpha Synthetic', 'Beta Synthetic', 'Gamma Example']) {
      expect((await createCustomer(agent, csrf, { ...validCustomer, name })).status).toBe(201);
    }

    const search = await agent.get('/api/customers?search=Synthetic');
    expect(search.status).toBe(200);
    expect(search.body.customers.map((customer: { name: string }) => customer.name).sort())
      .toEqual(['Alpha Synthetic', 'Beta Synthetic']);

    const firstPage = await agent.get('/api/customers?page=1&limit=1');
    const secondPage = await agent.get('/api/customers?page=2&limit=1');
    expect(firstPage.body.page).toBe(1);
    expect(secondPage.body.page).toBe(2);
    expect(firstPage.body.limit).toBe(1);
    expect(secondPage.body.customers).toHaveLength(1);
    expect(firstPage.body.customers[0].id).not.toBe(secondPage.body.customers[0].id);

    const typed = await agent.get('/api/customers?type=company&page=1&limit=1');
    expect(typed.body.total).toBe(0);
    expect(typed.body.pageCount).toBe(1);
    expect((await agent.get('/api/customers?type=invalid')).status).toBe(400);

    for (const query of ['?archived=2', '?page=0', '?page=1.5', '?limit=101', '?type=invalid', '?unknown=value']) {
      expect((await agent.get(`/api/customers${query}`)).status).toBe(400);
    }
  });

  it('filters type across the complete dataset and clamps pages beyond the result set', async () => {
    const { agent, csrf } = await login();
    await configureBusiness(agent, csrf);
    const businessId = db.prepare('SELECT id FROM businesses LIMIT 1').get()?.id as string;
    const insert = db.prepare(`INSERT INTO customers
      (id, business_id, type, name, archived, created_at)
      VALUES (?, ?, ?, ?, 0, ?)
    `);
    for (let index = 0; index < 105; index++) {
      insert.run(`00000000-0000-4000-8000-${String(index).padStart(12, '0')}`, businessId,
        index % 5 === 0 ? 'company' : 'individual', `Bulk Synthetic ${index}`, new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString());
    }

    const first = await agent.get('/api/customers?type=company&page=1&limit=20');
    expect(first.status).toBe(200);
    expect(first.body.customers).toHaveLength(20);
    expect(first.body.total).toBe(21);
    expect(first.body.pageCount).toBe(2);
    expect(first.body.customers.every((row: { type: string }) => row.type === 'company')).toBe(true);

    const last = await agent.get('/api/customers?type=company&page=2&limit=20');
    expect(last.body.customers).toHaveLength(1);
    expect(last.body.customers[0].type).toBe('company');

    const clamped = await agent.get('/api/customers?type=company&page=99&limit=20');
    expect(clamped.status).toBe(200);
    expect(clamped.body.page).toBe(2);
    expect(clamped.body.customers).toHaveLength(1);

    const individuals = await agent.get('/api/customers?type=individual&page=1&limit=100');
    expect(individuals.body.total).toBe(84);
    expect(individuals.body.customers.every((row: { type: string }) => row.type === 'individual')).toBe(true);
  });

  it('updates customers, reports nonexistent IDs, and protects archived records', async () => {
    const { agent, csrf } = await login();
    await configureBusiness(agent, csrf);
    const created = await createCustomer(agent, csrf);
    const missingId = '00000000-0000-4000-8000-000000000000';

    expect((await agent.get(`/api/customers/${missingId}`)).status).toBe(404);
    expect((await agent.put(`/api/customers/${missingId}`).set('Origin', origin).set('x-csrf-token', csrf).send(validCustomer)).status).toBe(404);
    expect((await agent.post(`/api/customers/${missingId}/archive`).set('Origin', origin).set('x-csrf-token', csrf).send({})).status).toBe(404);

    const updated = { ...validCustomer, name: 'Updated Synthetic Customer', type: 'company' };
    expect((await agent.put(`/api/customers/${created.body.id}`).set('Origin', origin).set('x-csrf-token', csrf).send(updated)).status).toBe(200);
    expect((await agent.get(`/api/customers/${created.body.id}`)).body).toMatchObject(updated);
    expect((await agent.post(`/api/customers/${created.body.id}/archive`).set('Origin', origin).set('x-csrf-token', csrf).send({})).status).toBe(200);
    expect((await agent.put(`/api/customers/${created.body.id}`).set('Origin', origin).set('x-csrf-token', csrf).send(validCustomer)).status).toBe(409);
    expect((await agent.post(`/api/customers/${created.body.id}/archive`).set('Origin', origin).set('x-csrf-token', csrf).send({})).status).toBe(409);
    expect((await agent.get('/api/customers?archived=0')).body.customers).toHaveLength(0);
    expect((await agent.get('/api/customers?archived=1')).body.customers).toHaveLength(1);
    expect(db.prepare('SELECT COUNT(*) AS count FROM customers WHERE id = ?').get(created.body.id)?.count).toBe(1);
  });

  it('isolates customer detail and mutations to the configured business', async () => {
    const { agent, csrf } = await login();
    await configureBusiness(agent, csrf);
    db.prepare(`INSERT INTO businesses (id, name, created_at)
      VALUES (?, ?, ?)
    `).run('other-business', 'Other Synthetic Business', new Date().toISOString());
    db.prepare(`INSERT INTO customers
      (id, business_id, type, name, archived, created_at)
      VALUES (?, ?, ?, ?, 0, ?)
    `).run('00000000-0000-4000-8000-000000000002', 'other-business', 'individual', 'Isolated Customer', new Date().toISOString());

    const otherCustomerId = '00000000-0000-4000-8000-000000000002';
    expect((await agent.get(`/api/customers/${otherCustomerId}`)).status).toBe(404);
    expect((await agent.get('/api/customers')).body.customers.map((row: { id: string }) => row.id))
      .not.toContain(otherCustomerId);
    const body = { ...validCustomer, name: 'Unauthorized update' };
    expect((await agent.put(`/api/customers/${otherCustomerId}`).set('Origin', origin).set('x-csrf-token', csrf).send(body)).status).toBe(404);
    expect((await agent.post(`/api/customers/${otherCustomerId}/archive`).set('Origin', origin).set('x-csrf-token', csrf).send({})).status).toBe(404);
    expect(db.prepare('SELECT name, archived FROM customers WHERE id = ?').get(otherCustomerId))
      .toMatchObject({ name: 'Isolated Customer', archived: 0 });
  });

  it('does not expose permanent deletion and records customer mutations in audit logs', async () => {
    const { agent, csrf } = await login();
    await configureBusiness(agent, csrf);
    const created = await createCustomer(agent, csrf);
    expect(created.status).toBe(201);

    const deletion = await agent.delete(`/api/customers/${created.body.id}`).set('Origin', origin).set('x-csrf-token', csrf).send({});
    expect(deletion.status).toBe(404);
    expect(db.prepare('SELECT COUNT(*) AS count FROM customers WHERE id = ?').get(created.body.id)?.count).toBe(1);

    expect((await agent.put(`/api/customers/${created.body.id}`).set('Origin', origin).set('x-csrf-token', csrf).send({ ...validCustomer, name: 'Audited update' })).status).toBe(200);
    expect((await agent.post(`/api/customers/${created.body.id}/archive`).set('Origin', origin).set('x-csrf-token', csrf).send({})).status).toBe(200);
    const events = db.prepare("SELECT event FROM audit_logs WHERE event LIKE 'customer_%' ORDER BY id").all().map(row => row.event);
    expect(events).toEqual(['customer_created', 'customer_updated', 'customer_archived']);
  });

  it('treats search wildcards literally including percent, underscore, and backslash', async () => {
    const { agent, csrf } = await login();
    await configureBusiness(agent, csrf);
    for (const name of ['Discount 50%', 'Code_A', 'CodeBA', 'Back\\slash', 'Backslash plain']) {
      expect((await createCustomer(agent, csrf, { ...validCustomer, name })).status).toBe(201);
    }
    const percent = await agent.get('/api/customers?search=%25');
    expect(percent.status).toBe(200);
    expect(percent.body.customers.map((row: { name: string }) => row.name))
      .toEqual(['Discount 50%']);
    const underscore = await agent.get('/api/customers?search=_');
    expect(underscore.status).toBe(200);
    expect(underscore.body.customers.map((row: { name: string }) => row.name))
      .toEqual(['Code_A']);
    const backslash = await agent.get('/api/customers?search=' + encodeURIComponent('Back\\'));
    expect(backslash.status).toBe(200);
    expect(backslash.body.customers.map((row: { name: string }) => row.name))
      .toEqual(['Back\\slash']);
  });

  it('enforces customer archive permissions for every role', async () => {
    const { agent, csrf } = await login();
    await configureBusiness(agent, csrf);

    for (const role of ['sales', 'manager', 'admin']) {
      db.prepare('UPDATE users SET role = ?').run(role);

      const created = await createCustomer(agent, csrf);
      expect(created.status).toBe(201);
      const id = created.body.id;

      expect((await agent.get(`/api/customers/${id}`)).status).toBe(200);

      const updated = await agent.put(`/api/customers/${id}`)
        .set('Origin', origin)
        .set('x-csrf-token', csrf)
        .send({ ...validCustomer, name: `${role} updated` });

      expect(updated.status).toBe(200);

      const before = db.prepare(
        'SELECT * FROM customers WHERE id = ?'
      ).get(id);

      const auditsBefore = db.prepare(
        'SELECT COUNT(*) AS count FROM audit_logs'
      ).get()?.count;

      const archived = await agent.post(`/api/customers/${id}/archive`)
        .set('Origin', origin)
        .set('x-csrf-token', csrf)
        .send({});

      if (role === 'sales') {
        expect(archived.status).toBe(403);
        expect(db.prepare(
          'SELECT * FROM customers WHERE id = ?'
        ).get(id)).toEqual(before);
        expect(db.prepare(
          'SELECT COUNT(*) AS count FROM audit_logs'
        ).get()?.count).toBe(auditsBefore);
      } else {
        expect(archived.status).toBe(200);
        expect(db.prepare(
          'SELECT archived FROM customers WHERE id = ?'
        ).get(id)?.archived).toBe(1);
      }
    }
  });
});
