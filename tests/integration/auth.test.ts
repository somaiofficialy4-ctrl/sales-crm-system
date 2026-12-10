import {
  describe,
  it,
  expect,
  beforeEach,
  afterEach
} from 'vitest';

import request from 'supertest';
import type { DatabaseSync } from 'node:sqlite';
import { createApp } from '../../src/server/app';
import { openDatabase } from '../../src/server/database/index';

const origin = 'http://127.0.0.1:5173';

const credentials = {
  email: 'admin@example.test',
  password: 'Synthetic-Test-Password-2026'
};

describe('Authentication security', () => {
  let db: DatabaseSync;
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    db = openDatabase(':memory:');
    app = createApp(db);
  });

  afterEach(() => {
    db.close();
  });

  async function setup() {
    const response = await request(app)
      .post('/api/auth/setup')
      .set('Origin', origin)
      .send(credentials);

    expect(response.status).toBe(201);
  }

  async function login() {
    const agent = request.agent(app);

    const response = await agent
      .post('/api/auth/login')
      .set('Origin', origin)
      .send(credentials);

    expect(response.status).toBe(200);

    return {
      agent,
      response,
      csrf: String(response.body.csrfToken)
    };
  }

  it('requires initial administrator setup', async () => {
    const response = await request(app)
      .get('/api/auth/status');

    expect(response.body.setupRequired).toBe(true);
  });

  it('creates administrator with hashed password', async () => {
    await setup();

    const user = db.prepare(
      'SELECT * FROM users'
    ).get();

    expect(user?.role).toBe('admin');
    expect(user?.password_hash).not.toBe(credentials.password);
    expect(String(user?.password_hash)).toMatch(/^[a-f0-9]{128}$/);
    expect(String(user?.salt)).toMatch(/^[a-f0-9]{32}$/);
  });

  it('reports setup completed', async () => {
    await setup();

    const response = await request(app)
      .get('/api/auth/status');

    expect(response.body.setupRequired).toBe(false);
  });

  it('rejects duplicate administrator setup', async () => {
    await setup();

    const response = await request(app)
      .post('/api/auth/setup')
      .set('Origin', origin)
      .send(credentials);

    expect(response.status).toBe(409);
  });

  it('prevents concurrent administrator creation', async () => {
    const results = await Promise.all([
      request(app)
        .post('/api/auth/setup')
        .set('Origin', origin)
        .send(credentials),
      request(app)
        .post('/api/auth/setup')
        .set('Origin', origin)
        .send({
          ...credentials,
          email: 'second@example.test'
        })
    ]);

    expect(results.map(r => r.status).sort())
      .toEqual([201, 409]);

    const row = db.prepare(
      'SELECT COUNT(*) AS total FROM users'
    ).get();

    expect(row?.total).toBe(1);
  });

  it('returns a sanitized 413 for an oversized JSON body', async () => {
    const response = await request(app)
      .post('/api/auth/setup')
      .set('Origin', origin)
      .send({ ...credentials, password: 'x'.repeat(17 * 1024) });

    expect(response.status).toBe(413);
    expect(response.body).toEqual({ error: 'Request body too large' });
    expect(db.prepare('SELECT COUNT(*) AS total FROM users').get()?.total).toBe(0);
  });

  it('rejects weak passwords', async () => {
    const response = await request(app)
      .post('/api/auth/setup')
      .set('Origin', origin)
      .send({
        ...credentials,
        password: 'weak'
      });

    expect(response.status).toBe(400);
  });

  it('rejects invalid email addresses', async () => {
    const response = await request(app)
      .post('/api/auth/setup')
      .set('Origin', origin)
      .send({
        ...credentials,
        email: 'invalid-email'
      });

    expect(response.status).toBe(400);
  });

  it('rejects unauthorized origins', async () => {
    const response = await request(app)
      .post('/api/auth/setup')
      .set('Origin', 'https://untrusted.example')
      .send(credentials);

    expect(response.status).toBe(403);
  });

  it('rejects missing origin', async () => {
    const response = await request(app)
      .post('/api/auth/setup')
      .send(credentials);

    expect(response.status).toBe(403);
  });

  it('rejects unauthenticated session access', async () => {
    const response = await request(app)
      .get('/api/auth/me');

    expect(response.status).toBe(401);
  });

  it('rejects incorrect passwords', async () => {
    await setup();

    const response = await request(app)
      .post('/api/auth/login')
      .set('Origin', origin)
      .send({
        ...credentials,
        password: 'Incorrect-Password-2026'
      });

    expect(response.status).toBe(401);
  });

  it('creates protected session cookie', async () => {
    await setup();

    const { response } = await login();
    const cookie = String(response.headers['set-cookie']);

    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Strict');
    expect(response.body).not.toHaveProperty('password_hash');
    expect(response.body).not.toHaveProperty('salt');
  });

  it('stores hashed session tokens only', async () => {
    await setup();

    const { response } = await login();

    const cookie = String(response.headers['set-cookie']);
    const rawToken = cookie.match(/session=([a-f0-9]{64})/)?.[1];

    expect(rawToken).toBeDefined();

    const session = db.prepare(
      'SELECT token_hash FROM sessions'
    ).get();

    expect(session?.token_hash).not.toBe(rawToken);
    expect(String(session?.token_hash))
      .toMatch(/^[a-f0-9]{64}$/);
  });

  it('returns authenticated user identity', async () => {
    await setup();

    const { agent } = await login();

    const response = await agent.get('/api/auth/me');

    expect(response.status).toBe(200);
    expect(response.body.email).toBe(credentials.email);
    expect(response.body.role).toBe('admin');
  });

  it('rejects expired sessions', async () => {
    await setup();

    const { agent } = await login();

    db.prepare(
      'UPDATE sessions SET expires_at = ?'
    ).run(Date.now() - 1000);

    const response = await agent.get('/api/auth/me');

    expect(response.status).toBe(401);
  });

  it('rejects logout without CSRF token', async () => {
    await setup();

    const { agent } = await login();

    const response = await agent
      .post('/api/auth/logout')
      .set('Origin', origin)
      .send({});

    expect(response.status).toBe(403);
  });

  it('rejects incorrect CSRF token', async () => {
    await setup();

    const { agent } = await login();

    const response = await agent
      .post('/api/auth/logout')
      .set('Origin', origin)
      .set('X-CSRF-Token', 'invalid-token')
      .send({});

    expect(response.status).toBe(403);
  });

  it('invalidates session after logout', async () => {
    await setup();

    const { agent, csrf, response } = await login();

    const oldCookie = String(
      response.headers['set-cookie']
    ).split(';')[0];

    const result = await agent
      .post('/api/auth/logout')
      .set('Origin', origin)
      .set('X-CSRF-Token', csrf)
      .send({});

    expect(result.status).toBe(200);

    const replay = await request(app)
      .get('/api/auth/me')
      .set('Cookie', oldCookie);

    expect(replay.status).toBe(401);
  });

  it('allows administrator endpoint access', async () => {
    await setup();

    const { agent } = await login();

    const response = await agent.get('/api/admin/status');

    expect(response.status).toBe(200);
  });

  it('rejects manager and sales access to admin endpoint', async () => {
    await setup();

    const { agent } = await login();

    for (const role of ['manager', 'sales']) {
      db.prepare(
        'UPDATE users SET role = ?'
      ).run(role);

      const response = await agent.get('/api/admin/status');

      expect(response.status).toBe(403);
    }
  });

  it('rejects SQL injection credentials', async () => {
    await setup();

    const response = await request(app)
      .post('/api/auth/login')
      .set('Origin', origin)
      .send({
        email: credentials.email,
        password: "' OR 1=1; --"
      });

    expect(response.status).toBe(401);
  });

  it('records authentication audit events', async () => {
    await setup();

    const { agent, csrf } = await login();

    const response = await agent
      .post('/api/auth/logout')
      .set('Origin', origin)
      .set('X-CSRF-Token', csrf)
      .send({});

    expect(response.status).toBe(200);

    const events = db.prepare(
      'SELECT event FROM audit_logs ORDER BY id'
    ).all().map(row => row.event);

    expect(events).toEqual([
      'administrator_created',
      'login',
      'logout'
    ]);
  });
});
