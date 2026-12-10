import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { DatabaseSync } from 'node:sqlite';
import { createApp } from '../../src/server/app';
import { openDatabase } from '../../src/server/database/index';

const origin = 'http://127.0.0.1:5173';

const credentials = {
  email: 'security-admin@example.test',
  password: 'Synthetic-Security-Password-2026'
};

describe('Centralized single-business security', () => {
  let db: DatabaseSync;
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    db = openDatabase(':memory:');
    app = createApp(db);
  });

  afterEach(() => db.close());

  async function setup() {
    expect((await request(app).post('/api/auth/setup')
      .set('Origin', origin)
      .send(credentials)).status).toBe(201);

    const agent = request.agent(app);

    const login = await agent.post('/api/auth/login')
      .set('Origin', origin)
      .send(credentials);

    expect(login.status).toBe(200);

    const csrf = String(login.body.csrfToken);

    expect((await agent.put('/api/business')
      .set('Origin', origin)
      .set('x-csrf-token', csrf)
      .send({ name: 'Original synthetic business' })).status)
      .toBe(200);

    return { agent, csrf };
  }

  function insertSecondBusiness() {
    db.prepare(`
      INSERT INTO businesses (id, name, created_at)
      VALUES (?, ?, ?)
    `).run(
      '000-other-business',
      'Other synthetic business',
      new Date().toISOString()
    );
  }

  it('blocks every business module when multiple businesses exist', async () => {
    const { agent } = await setup();

    insertSecondBusiness();

    for (const endpoint of [
      '/api/business',
      '/api/customers',
      '/api/contacts',
      '/api/leads',
      '/api/deals',
      '/api/activities',
      '/api/dashboard',
      '/api/users/assignable',
      '/api/product-categories',
      '/api/products'
    ]) {
      const result = await agent.get(endpoint);

      expect(result.status, endpoint).toBe(500);
      expect(result.body).toEqual({
        error: 'Invalid single-business configuration'
      });
    }
  });

  it('prevents business profile mutations and audit side effects', async () => {
    const { agent, csrf } = await setup();

    insertSecondBusiness();

    const before = db.prepare(`
      SELECT * FROM businesses ORDER BY id
    `).all();

    const auditBefore = db.prepare(`
      SELECT COUNT(*) AS total FROM audit_logs
    `).get()?.total;

    const result = await agent.put('/api/business')
      .set('Origin', origin)
      .set('x-csrf-token', csrf)
      .send({ name: 'Forbidden change' });

    expect(result.status).toBe(500);

    expect(db.prepare(`
      SELECT * FROM businesses ORDER BY id
    `).all()).toEqual(before);

    expect(db.prepare(`
      SELECT COUNT(*) AS total FROM audit_logs
    `).get()?.total).toBe(auditBefore);
  });

  it('preserves authentication and health endpoints', async () => {
    const { agent, csrf } = await setup();

    insertSecondBusiness();

    expect((await agent.get('/api/health')).status).toBe(200);
    expect((await agent.get('/api/auth/status')).status).toBe(200);
    expect((await agent.get('/api/auth/me')).status).toBe(200);

    expect((await request(app).get('/api/products')).status)
      .toBe(401);

    expect((await agent.post('/api/auth/logout')
      .set('Origin', origin)
      .set('x-csrf-token', csrf)
      .send({})).status).toBe(200);

    expect((await agent.get('/api/products')).status).toBe(401);
  });

  it('allows normal operation with exactly one business', async () => {
    const { agent } = await setup();

    expect((await agent.get('/api/business')).status).toBe(200);
    expect((await agent.get('/api/customers')).status).toBe(200);
    expect((await agent.get('/api/products')).status).toBe(200);
    expect((await agent.get('/api/dashboard')).status).toBe(200);
  });
});
