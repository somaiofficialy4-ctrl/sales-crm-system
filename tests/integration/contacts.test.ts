import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { DatabaseSync } from 'node:sqlite';
import { createApp } from '../../src/server/app';
import { openDatabase } from '../../src/server/database/index';

const origin = 'http://127.0.0.1:5173';
const credentials = { email: 'contact-admin@example.test', password: 'Synthetic-Contact-Password-2026' };
const customerInput = { type: 'individual', name: 'Contact Test Customer' };
const contactInput = {
  customer_id: '', name: 'Morgan Example', email: 'morgan@example.test',
  phone: '+1 555 0102', position: 'Synthetic Buyer'
};
const missingId = '00000000-0000-4000-8000-000000000000';

describe('Contact management endpoints', () => {
  let db: DatabaseSync;
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    db = openDatabase(':memory:');
    app = createApp(db);
  });
  afterEach(() => db.close());

  async function login() {
    expect((await request(app).post('/api/auth/setup').set('Origin', origin).send(credentials)).status).toBe(201);
    const agent = request.agent(app);
    const response = await agent.post('/api/auth/login').set('Origin', origin).send(credentials);
    expect(response.status).toBe(200);
    return { agent, csrf: String(response.body.csrfToken) };
  }

  async function setupData(agent: ReturnType<typeof request.agent>, csrf: string) {
    expect((await agent.put('/api/business').set('Origin', origin).set('x-csrf-token', csrf).send({ name: 'Synthetic Contact Co.' })).status).toBe(200);
    const customer = await agent.post('/api/customers').set('Origin', origin).set('x-csrf-token', csrf).send(customerInput);
    expect(customer.status).toBe(201);
    return customer.body.id as string;
  }

  async function createContact(agent: ReturnType<typeof request.agent>, csrf: string, customerId: string, input = {}) {
    return agent.post('/api/contacts').set('Origin', origin).set('x-csrf-token', csrf)
      .send({ ...contactInput, customer_id: customerId, ...input });
  }

  it('requires authentication for reads and all mutations', async () => {
    expect((await request(app).get('/api/contacts')).status).toBe(401);
    expect((await request(app).get('/api/contacts/not-a-uuid')).status).toBe(401);
    expect((await request(app).post('/api/contacts').set('Origin', origin).send(contactInput)).status).toBe(401);
    expect((await request(app).put('/api/contacts/id').set('Origin', origin).send(contactInput)).status).toBe(401);
    expect((await request(app).post('/api/contacts/id/archive').set('Origin', origin).send({})).status).toBe(401);
  });

  it('allows authenticated documented roles to perform contact operations; no contact-specific role restriction is documented', async () => {
    const { agent, csrf } = await login();
    const customerId = await setupData(agent, csrf);
    for (const role of ['manager', 'sales', 'admin']) {
      db.prepare('UPDATE users SET role = ?').run(role);
      const response = await createContact(agent, csrf, customerId, { name: `${role} synthetic contact` });
      expect(response.status).toBe(201);
      expect((await agent.get(`/api/contacts/${response.body.id}`)).status).toBe(200);
    }
  });

  it('requires valid CSRF tokens on contact creation, update, and archive', async () => {
    const { agent, csrf } = await login();
    const customerId = await setupData(agent, csrf);
    expect((await agent.post('/api/contacts').set('Origin', origin).send({ ...contactInput, customer_id: customerId })).status).toBe(403);
    const created = await createContact(agent, csrf, customerId);
    expect(created.status).toBe(201);
    expect((await agent.put(`/api/contacts/${created.body.id}`).set('Origin', origin).send(contactInput)).status).toBe(403);
    expect((await agent.put(`/api/contacts/${created.body.id}`).set('Origin', origin).set('x-csrf-token', 'invalid').send(contactInput)).status).toBe(403);
    expect((await agent.post(`/api/contacts/${created.body.id}/archive`).set('Origin', origin).send({})).status).toBe(403);
    expect((await agent.post(`/api/contacts/${created.body.id}/archive`).set('Origin', origin).set('x-csrf-token', 'invalid').send({})).status).toBe(403);
    expect(db.prepare('SELECT archived FROM contacts WHERE id = ?').get(created.body.id)?.archived).toBe(0);
  });

  it('creates and retrieves contacts with their customer relationship and supports updates', async () => {
    const { agent, csrf } = await login();
    const customerId = await setupData(agent, csrf);
    const created = await createContact(agent, csrf, customerId);
    expect(created.status).toBe(201);
    expect(created.body.id).toMatch(/^[0-9a-f-]{36}$/);
    expect((await agent.get(`/api/contacts/${created.body.id}`)).body).toMatchObject({ ...contactInput, customer_id: customerId, archived: 0 });
    const update = { name: 'Updated Synthetic Contact', email: 'updated@example.test', phone: '+1 555 0103', position: 'Synthetic Manager' };
    expect((await agent.put(`/api/contacts/${created.body.id}`).set('Origin', origin).set('x-csrf-token', csrf).send(update)).status).toBe(200);
    expect((await agent.get(`/api/contacts/${created.body.id}`)).body).toMatchObject(update);
  });

  it('rejects nonexistent customers and prevents adding contacts to archived customers', async () => {
    const { agent, csrf } = await login();
    const customerId = await setupData(agent, csrf);
    expect((await createContact(agent, csrf, missingId)).status).toBe(400);
    expect((await agent.post(`/api/customers/${customerId}/archive`).set('Origin', origin).set('x-csrf-token', csrf).send({})).status).toBe(200);
    expect((await createContact(agent, csrf, customerId)).status).toBe(400);
    expect(db.prepare('SELECT COUNT(*) AS count FROM contacts').get()?.count).toBe(0);
  });

  it('validates contact fields, including whitespace-only names and malformed relationship IDs', async () => {
    const { agent, csrf } = await login();
    const customerId = await setupData(agent, csrf);
    for (const input of [
      { name: '   ' }, { email: 'not-an-email' }, { phone: 'x'.repeat(51) },
      { position: 'x'.repeat(101) }, { unexpected: 'field' }, { customer_id: 'not-a-uuid' }
    ]) {
      expect((await createContact(agent, csrf, customerId, input)).status).toBe(400);
    }
    expect(db.prepare('SELECT COUNT(*) AS count FROM contacts').get()?.count).toBe(0);
  });

  it('filters contacts by customer and archive state and validates list filters', async () => {
    const { agent, csrf } = await login();
    const first = await setupData(agent, csrf);
    const secondCustomer = await agent.post('/api/customers').set('Origin', origin).set('x-csrf-token', csrf).send({ ...customerInput, name: 'Second Synthetic Customer' });
    expect(secondCustomer.status).toBe(201);
    const one = await createContact(agent, csrf, first);
    const two = await createContact(agent, csrf, secondCustomer.body.id, { name: 'Second Synthetic Contact' });
    expect(one.status).toBe(201);
    expect(two.status).toBe(201);
    expect((await agent.get(`/api/contacts?customerId=${first}`)).body.contacts.map((row: { id: string }) => row.id)).toEqual([one.body.id]);
    expect((await agent.get('/api/contacts')).body.contacts).toHaveLength(2);
    expect((await agent.get('/api/contacts?archived=1')).body.contacts).toHaveLength(0);
    for (const query of ['?archived=2', '?customerId=invalid', '?unknown=value']) {
      expect((await agent.get(`/api/contacts${query}`)).status).toBe(400);
    }
  });

  it('archives without deletion and rejects mutations of archived or nonexistent contacts', async () => {
    const { agent, csrf } = await login();
    const customerId = await setupData(agent, csrf);
    const created = await createContact(agent, csrf, customerId);
    expect(created.status).toBe(201);
    expect((await agent.post(`/api/contacts/${created.body.id}/archive`).set('Origin', origin).set('x-csrf-token', csrf).send({})).status).toBe(200);
    expect((await agent.put(`/api/contacts/${created.body.id}`).set('Origin', origin).set('x-csrf-token', csrf).send({ name: 'No longer editable' })).status).toBe(409);
    expect((await agent.post(`/api/contacts/${created.body.id}/archive`).set('Origin', origin).set('x-csrf-token', csrf).send({})).status).toBe(409);
    expect((await agent.get(`/api/contacts/${created.body.id}`)).body.archived).toBe(1);
    expect((await agent.get('/api/contacts?archived=0')).body.contacts).toHaveLength(0);
    expect((await agent.get('/api/contacts?archived=1')).body.contacts).toHaveLength(1);
    expect(db.prepare('SELECT COUNT(*) AS count FROM contacts WHERE id = ?').get(created.body.id)?.count).toBe(1);
    for (const invalid of ['not-a-uuid', missingId]) {
      const expected = invalid === missingId ? 404 : 400;
      expect((await agent.get(`/api/contacts/${invalid}`)).status).toBe(expected);
      expect((await agent.put(`/api/contacts/${invalid}`).set('Origin', origin).set('x-csrf-token', csrf).send({ name: 'Missing' })).status).toBe(expected);
      expect((await agent.post(`/api/contacts/${invalid}/archive`).set('Origin', origin).set('x-csrf-token', csrf).send({})).status).toBe(expected);
    }
  });

  it('blocks contact mutations when the related customer is archived and audits successful changes only', async () => {
    const { agent, csrf } = await login();
    const customerId = await setupData(agent, csrf);
    const created = await createContact(agent, csrf, customerId);
    expect(created.status).toBe(201);
    expect((await agent.post(`/api/customers/${customerId}/archive`).set('Origin', origin).set('x-csrf-token', csrf).send({})).status).toBe(200);
    expect((await agent.put(`/api/contacts/${created.body.id}`).set('Origin', origin).set('x-csrf-token', csrf).send({ name: 'Blocked update' })).status).toBe(409);
    expect((await agent.post(`/api/contacts/${created.body.id}/archive`).set('Origin', origin).set('x-csrf-token', csrf).send({})).status).toBe(409);
    expect(db.prepare('SELECT name FROM contacts WHERE id = ?').get(created.body.id)?.name).toBe(contactInput.name);
    const events = db.prepare("SELECT event FROM audit_logs WHERE event LIKE 'contact_%' ORDER BY id").all().map(row => row.event);
    expect(events).toEqual(['contact_created']);
  });

  it('isolates contact reads and mutations from contacts in another business', async () => {
    const { agent, csrf } = await login();
    const customerId = await setupData(agent, csrf);
    db.prepare(`INSERT INTO businesses (id, name, created_at)
      VALUES (?, ?, ?)
    `).run('other-business', 'Other Synthetic Business', new Date().toISOString());
    db.prepare(`INSERT INTO customers
      (id, business_id, type, name, archived, created_at)
      VALUES (?, ?, ?, ?, 0, ?)
    `).run('other-customer', 'other-business', 'individual', 'Other Customer', new Date().toISOString());
    db.prepare(`INSERT INTO contacts
      (id, customer_id, name, archived, created_at)
      VALUES (?, ?, ?, 0, ?)
    `).run(missingId, 'other-customer', 'Isolated Contact', new Date().toISOString());

    expect((await agent.get(`/api/contacts/${missingId}`)).status).toBe(404);
    expect((await agent.get('/api/contacts')).body.contacts.map((row: { id: string }) => row.id))
      .not.toContain(missingId);
    expect((await agent.get('/api/contacts?customerId=00000000-0000-4000-8000-000000000001')).body.contacts)
      .toHaveLength(0);
    expect((await agent.put(`/api/contacts/${missingId}`).set('Origin', origin).set('x-csrf-token', csrf).send({ name: 'Tampered' })).status).toBe(404);
    expect((await agent.post(`/api/contacts/${missingId}/archive`).set('Origin', origin).set('x-csrf-token', csrf).send({})).status).toBe(404);
    expect(db.prepare('SELECT name, archived FROM contacts WHERE id = ?').get(missingId))
      .toMatchObject({ name: 'Isolated Contact', archived: 0 });
    expect((await agent.get(`/api/contacts?customerId=${customerId}`)).body.contacts).toHaveLength(0);
  });

  it('supports customer associations beyond the first 100 customers', async () => {
    const { agent, csrf } = await login();
    await setupData(agent, csrf);
    const businessId = db.prepare('SELECT id FROM businesses LIMIT 1').get()?.id as string;
    const insert = db.prepare(`INSERT INTO customers
      (id, business_id, type, name, archived, created_at)
      VALUES (?, ?, 'individual', ?, 0, ?)
    `);
    for (let index = 0; index < 120; index++) {
      insert.run(`10000000-0000-4000-8000-${String(index).padStart(12, '0')}`, businessId, `Roster Customer ${index}`, new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString());
    }

    for (const page of [1, 2]) {
      const response = await agent.get(`/api/customers?archived=0&page=${page}&limit=100`);
      expect(response.status).toBe(200);
      expect(response.body.total).toBe(121);
      expect(response.body.pageCount).toBe(2);
      expect(response.body.customers.length).toBe(page === 1 ? 100 : 21);
    }
    const beyondFirstPage = '10000000-0000-4000-8000-000000000119';
    expect((await agent.get(`/api/customers/${beyondFirstPage}`)).body.name).toBe('Roster Customer 119');
    expect((await createContact(agent, csrf, beyondFirstPage, { name: 'Late Page Contact' })).status).toBe(201);
  });

  it('does not expose permanent deletion and logs successful contact mutations', async () => {
    const { agent, csrf } = await login();
    const customerId = await setupData(agent, csrf);
    const created = await createContact(agent, csrf, customerId);
    expect(created.status).toBe(201);
    expect((await agent.delete(`/api/contacts/${created.body.id}`).set('Origin', origin).set('x-csrf-token', csrf).send({})).status).toBe(404);
    expect((await agent.put(`/api/contacts/${created.body.id}`).set('Origin', origin).set('x-csrf-token', csrf).send({ name: 'Audited update' })).status).toBe(200);
    expect((await agent.post(`/api/contacts/${created.body.id}/archive`).set('Origin', origin).set('x-csrf-token', csrf).send({})).status).toBe(200);
    expect(db.prepare("SELECT event FROM audit_logs WHERE event LIKE 'contact_%' ORDER BY id").all().map(row => row.event))
      .toEqual(['contact_created', 'contact_updated', 'contact_archived']);
  });

  it('enforces contact archive permissions for every role', async () => {
    const { agent, csrf } = await login();
    const customerId = await setupData(agent, csrf);

    for (const role of ['sales', 'manager', 'admin']) {
      db.prepare('UPDATE users SET role = ?').run(role);

      const created = await createContact(agent, csrf, customerId);
      expect(created.status).toBe(201);
      const id = created.body.id;

      expect((await agent.get(`/api/contacts/${id}`)).status).toBe(200);

      const updated = await agent.put(`/api/contacts/${id}`)
        .set('Origin', origin)
        .set('x-csrf-token', csrf)
        .send({ name: `${role} updated` });

      expect(updated.status).toBe(200);

      const before = db.prepare(
        'SELECT * FROM contacts WHERE id = ?'
      ).get(id);

      const auditsBefore = db.prepare(
        'SELECT COUNT(*) AS count FROM audit_logs'
      ).get()?.count;

      const archived = await agent.post(`/api/contacts/${id}/archive`)
        .set('Origin', origin)
        .set('x-csrf-token', csrf)
        .send({});

      if (role === 'sales') {
        expect(archived.status).toBe(403);
        expect(db.prepare(
          'SELECT * FROM contacts WHERE id = ?'
        ).get(id)).toEqual(before);
        expect(db.prepare(
          'SELECT COUNT(*) AS count FROM audit_logs'
        ).get()?.count).toBe(auditsBefore);
      } else {
        expect(archived.status).toBe(200);
        expect(db.prepare(
          'SELECT archived FROM contacts WHERE id = ?'
        ).get(id)?.archived).toBe(1);
      }
    }
  });
});
