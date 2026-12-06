import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { DatabaseSync } from 'node:sqlite';
import { createApp } from '../../src/server/app';
import { openDatabase } from '../../src/server/database/index';

const origin = 'http://127.0.0.1:5173';
const credentials = {
  email: 'business-admin@example.test',
  password: 'Synthetic-Business-Password-2026'
};

const validBusiness = {
  name: 'Synthetic Trading Co.',
  email: 'office@example.test',
  phone: '+1 555 0100',
  address: '10 Example Street',
  currency: 'USD'
};

describe('Business profile endpoints', () => {
  let db: DatabaseSync;
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    db = openDatabase(':memory:');
    app = createApp(db);
  });

  afterEach(() => {
    db.close();
  });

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

  it('requires authentication for reads and updates', async () => {
    expect((await request(app).get('/api/business')).status).toBe(401);
    expect((await request(app)
      .put('/api/business')
      .set('Origin', origin)
      .send(validBusiness)).status).toBe(401);
  });

  it('returns not found when an authenticated read has no business', async () => {
    const { agent } = await login();
    const response = await agent.get('/api/business');

    expect(response.status).toBe(404);
    expect(response.body.error).toBe('Business not found');
  });

  it('allows only administrators to update the profile', async () => {
    const { agent, csrf } = await login();
    db.prepare("UPDATE users SET role = 'manager'").run();

    const response = await agent
      .put('/api/business')
      .set('Origin', origin)
      .set('x-csrf-token', csrf)
      .send(validBusiness);

    expect(response.status).toBe(403);
    expect(db.prepare('SELECT COUNT(*) AS count FROM businesses').get()?.count)
      .toBe(0);
  });

  it('requires a valid CSRF token for updates', async () => {
    const { agent, csrf } = await login();

    const missingToken = await agent
      .put('/api/business')
      .set('Origin', origin)
      .send(validBusiness);
    expect(missingToken.status).toBe(403);
    expect(missingToken.body.error).toBe('Invalid CSRF token');

    const invalidToken = await agent
      .put('/api/business')
      .set('Origin', origin)
      .set('x-csrf-token', 'invalid-token')
      .send(validBusiness);
    expect(invalidToken.status).toBe(403);
    expect(invalidToken.body.error).toBe('Invalid CSRF token');
    expect(csrf).toBeTruthy();
    expect(db.prepare('SELECT COUNT(*) AS count FROM businesses').get()?.count)
      .toBe(0);
  });

  it('rejects invalid fields and unknown input without writing a business', async () => {
    const { agent, csrf } = await login();
    const invalidInputs = [
      { ...validBusiness, name: '' },
      { ...validBusiness, email: 'not-an-email' },
      { ...validBusiness, currency: 'US' },
      { ...validBusiness, unexpected: 'field' }
    ];

    for (const input of invalidInputs) {
      const response = await agent
        .put('/api/business')
        .set('Origin', origin)
        .set('x-csrf-token', csrf)
        .send(input);
      expect(response.status).toBe(400);
    }

    expect(db.prepare('SELECT COUNT(*) AS count FROM businesses').get()?.count)
      .toBe(0);
  });

  it('creates and updates a business, including optional fields, and returns persisted values', async () => {
    const { agent, csrf } = await login();

    const initial = await agent
      .put('/api/business')
      .set('Origin', origin)
      .set('x-csrf-token', csrf)
      .send({ name: 'Synthetic Trading Co.' });

    expect(initial.status).toBe(200);
    expect(db.prepare('SELECT COUNT(*) AS count FROM businesses').get()?.count)
      .toBe(1);
    const created = await agent.get('/api/business');
    expect(created.status).toBe(200);
    expect(created.body).toMatchObject({
      name: 'Synthetic Trading Co.',
      email: null,
      phone: null,
      address: null,
      currency: null
    });

    const update = await agent
      .put('/api/business')
      .set('Origin', origin)
      .set('x-csrf-token', csrf)
      .send(validBusiness);

    expect(update.status).toBe(200);
    const saved = await agent.get('/api/business');
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject(validBusiness);

    const row = db.prepare(
      'SELECT name, email, phone, address, currency FROM businesses'
    ).get();
    expect(row).toMatchObject(validBusiness);
    expect(db.prepare('SELECT COUNT(*) AS count FROM businesses').get()?.count)
      .toBe(1);
  });

  it('rejects whitespace-only names and unsupported currencies without writes', async () => {
    const { agent, csrf } = await login();
    const before = db.prepare(
      'SELECT COUNT(*) AS count FROM audit_logs'
    ).get()?.count;

    for (const input of [
      { ...validBusiness, name: '   ' },
      { ...validBusiness, currency: 'ZZZ' },
      { ...validBusiness, currency: '123' },
      { ...validBusiness, currency: '$$$' }
    ]) {
      const response = await agent.put('/api/business')
        .set('Origin', origin)
        .set('x-csrf-token', csrf)
        .send(input);
      expect(response.status).toBe(400);
    }

    expect(db.prepare(
      'SELECT COUNT(*) AS count FROM businesses'
    ).get()?.count).toBe(0);

    expect(db.prepare(
      'SELECT COUNT(*) AS count FROM audit_logs'
    ).get()?.count).toBe(before);
  });

  it('normalizes business names and supported currency codes', async () => {
    const { agent, csrf } = await login();

    for (const currency of ['usd', ' ugx ', 'sos']) {
      const response = await agent.put('/api/business')
        .set('Origin', origin)
        .set('x-csrf-token', csrf)
        .send({
          ...validBusiness,
          name: '  Synthetic Trading Co.  ',
          currency
        });

      expect(response.status).toBe(200);

      const saved = await agent.get('/api/business');
      expect(saved.status).toBe(200);
      expect(saved.body.name).toBe('Synthetic Trading Co.');
      expect(saved.body.currency).toBe(currency.trim().toUpperCase());
    }
  });

  it('denies sales business updates without changing stored data', async () => {
    const { agent, csrf } = await login();

    expect((await agent.put('/api/business')
      .set('Origin', origin)
      .set('x-csrf-token', csrf)
      .send(validBusiness)).status).toBe(200);

    const before = db.prepare('SELECT * FROM businesses').get();

    db.prepare("UPDATE users SET role = 'sales'").run();

    expect((await agent.get('/api/business')).status).toBe(200);

    expect((await agent.put('/api/business')
      .set('Origin', origin)
      .set('x-csrf-token', csrf)
      .send({ ...validBusiness, name: 'Unauthorized change' })).status).toBe(403);

    expect(db.prepare('SELECT * FROM businesses').get()).toEqual(before);
  });
});
