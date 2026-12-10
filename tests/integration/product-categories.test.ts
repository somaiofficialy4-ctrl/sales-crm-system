import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { createApp } from '../../src/server/app';
import { openDatabase } from '../../src/server/database/index';

const origin = 'http://127.0.0.1:5173';
const base = '/api/product-categories';
const credentials = {
  email: 'category-admin@example.test',
  password: 'Synthetic-Category-Password-2026'
};

describe('Product Categories API', () => {
  let db: DatabaseSync;
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    db = openDatabase(':memory:');
    app = createApp(db);
  });

  afterEach(() => db.close());

  async function login(configure = true) {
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

    const csrf = String(response.body.csrfToken);

    if (configure) {
      const business = await agent.put('/api/business')
        .set('Origin', origin)
        .set('x-csrf-token', csrf)
        .send({ name: 'Synthetic Inventory Co.' });
      expect(business.status).toBe(200);
    }

    const create = (data: object) => agent.post(base)
      .set('Origin', origin)
      .set('x-csrf-token', csrf)
      .send(data);

    const update = (id: string, data: object) =>
      agent.put(`${base}/${id}`)
        .set('Origin', origin)
        .set('x-csrf-token', csrf)
        .send(data);

    const archive = (id: string) =>
      agent.post(`${base}/${id}/archive`)
        .set('Origin', origin)
        .set('x-csrf-token', csrf)
        .send({});

    return { agent, csrf, create, update, archive };
  }

  it('requires authentication for every endpoint', async () => {
    const id = randomUUID();

    expect((await request(app).get(base)).status).toBe(401);
    expect((await request(app).get(`${base}/${id}`)).status).toBe(401);
    expect((await request(app).post(base)
      .set('Origin', origin)
      .send({ name: 'Hardware' })).status).toBe(401);
    expect((await request(app).put(`${base}/${id}`)
      .set('Origin', origin)
      .send({ name: 'Hardware' })).status).toBe(401);
    expect((await request(app).post(`${base}/${id}/archive`)
      .set('Origin', origin)
      .send({})).status).toBe(401);
  });

  it('requires a configured business', async () => {
    const { agent, create } = await login(false);

    expect((await agent.get(base)).status).toBe(400);
    expect((await create({ name: 'Hardware' })).status).toBe(400);
    expect(db.prepare(
      'SELECT COUNT(*) AS n FROM product_categories'
    ).get()?.n).toBe(0);
  });

  it('creates, retrieves and partially updates categories', async () => {
    const { agent, create, update } = await login();

    const created = await create({
      name: '  Hardware  ',
      description: 'Computer equipment'
    });

    expect(created.status).toBe(201);
    const id = String(created.body.id);

    const detail = await agent.get(`${base}/${id}`);
    expect(detail.status).toBe(200);
    expect(detail.body).toMatchObject({
      id,
      name: 'Hardware',
      description: 'Computer equipment',
      archived: 0
    });

    expect((await update(id, { name: 'Electronics' })).status).toBe(200);

    const updated = await agent.get(`${base}/${id}`);
    expect(updated.body).toMatchObject({
      name: 'Electronics',
      description: 'Computer equipment'
    });

    expect((await update(id, { description: null })).status).toBe(200);
    expect((await agent.get(`${base}/${id}`)).body.description).toBeNull();
  });

  it('allows manager writes but restricts sales to reads', async () => {
    const { agent, create, update, archive } = await login();

    db.exec("UPDATE users SET role = 'manager'");

    const created = await create({ name: 'Manager category' });
    expect(created.status).toBe(201);
    const id = String(created.body.id);

    expect((await update(id, { name: 'Manager updated' })).status).toBe(200);

    db.exec("UPDATE users SET role = 'sales'");

    expect((await agent.get(base)).status).toBe(200);
    expect((await agent.get(`${base}/${id}`)).status).toBe(200);
    expect((await create({ name: 'Forbidden' })).status).toBe(403);
    expect((await update(id, { name: 'Forbidden' })).status).toBe(403);
    expect((await archive(id)).status).toBe(403);

    db.exec("UPDATE users SET role = 'manager'");
    expect((await archive(id)).status).toBe(200);
  });

  it('rejects missing or invalid CSRF tokens', async () => {
    const { agent, create } = await login();
    const created = await create({ name: 'Protected' });
    expect(created.status).toBe(201);
    const id = String(created.body.id);

    for (const token of ['', 'invalid']) {
      expect((await agent.post(base)
        .set('Origin', origin)
        .set('x-csrf-token', token)
        .send({ name: 'Forbidden' })).status).toBe(403);

      expect((await agent.put(`${base}/${id}`)
        .set('Origin', origin)
        .set('x-csrf-token', token)
        .send({ name: 'Forbidden' })).status).toBe(403);

      expect((await agent.post(`${base}/${id}/archive`)
        .set('Origin', origin)
        .set('x-csrf-token', token)
        .send({})).status).toBe(403);
    }

    expect((await agent.get(`${base}/${id}`)).body)
      .toMatchObject({ name: 'Protected', archived: 0 });
  });

  it('rejects invalid input and protected fields', async () => {
    const { agent, create, update } = await login();

    for (const data of [
      {},
      { name: '   ' },
      { name: 'x'.repeat(256) },
      { name: 'Valid', description: 'x'.repeat(2001) },
      { name: 'Valid', archived: 1 },
      { name: 'Valid', business_id: randomUUID() },
      { name: 'Valid', rowid: 100 }
    ]) {
      expect((await create(data)).status).toBe(400);
    }

    const created = await create({ name: 'Valid' });
    expect(created.status).toBe(201);
    const id = String(created.body.id);

    expect((await update(id, {})).status).toBe(400);
    expect((await update(id, { archived: 1 })).status).toBe(400);
    expect((await agent.get(`${base}/invalid`)).status).toBe(400);

    for (const query of [
      'page=0', 'page=1.5', 'page=1e2',
      'limit=101', 'archived=2',
      'unknown=x', 'page=1&page=2'
    ]) {
      expect((await agent.get(`${base}?${query}`)).status).toBe(400);
    }
  });

  it('rejects duplicate names including archived categories', async () => {
    const { create, update, archive } = await login();

    const first = await create({ name: 'Hardware' });
    const second = await create({ name: 'Software' });

    expect(first.status).toBe(201);
    expect(second.status).toBe(201);

    expect((await create({ name: 'hardware' })).status).toBe(409);
    expect((await update(String(second.body.id), {
      name: 'HARDWARE'
    })).status).toBe(409);

    expect((await archive(String(first.body.id))).status).toBe(200);
    expect((await create({ name: 'Hardware' })).status).toBe(409);
  });

  it('supports literal search, stable pagination and archive filters', async () => {
    const { agent, create, archive } = await login();

    for (const name of ['Alpha', 'Beta', 'Gamma', '100%_Special']) {
      expect((await create({ name })).status).toBe(201);
    }

    const first = await agent.get(`${base}?limit=2&page=1`);
    const second = await agent.get(`${base}?limit=2&page=2`);

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(first.body.total).toBe(4);
    expect(first.body.pageCount).toBe(2);

    const ids = [
      ...first.body.categories,
      ...second.body.categories
    ].map((row: { id: string }) => row.id);

    expect(new Set(ids).size).toBe(4);

    const search = await agent.get(base).query({ search: '%_' });
    expect(search.body.total).toBe(1);
    expect(search.body.categories[0].name).toBe('100%_Special');

    const id = String(search.body.categories[0].id);
    expect((await archive(id)).status).toBe(200);
    expect((await agent.get(base)).body.total).toBe(3);
    expect((await agent.get(`${base}?archived=1`)).body.total).toBe(1);
  });

  it('makes archived categories read-only and exposes no delete endpoint', async () => {
    const { agent, csrf, create, update, archive } = await login();

    const created = await create({ name: 'Historical' });
    expect(created.status).toBe(201);
    const id = String(created.body.id);

    expect((await archive(id)).status).toBe(200);
    expect((await archive(id)).status).toBe(409);
    expect((await update(id, { name: 'Changed' })).status).toBe(409);

    expect((await agent.delete(`${base}/${id}`)
      .set('Origin', origin)
      .set('x-csrf-token', csrf)
      .send({})).status).toBe(404);

    expect((await agent.get(`${base}/${id}`)).body)
      .toMatchObject({ name: 'Historical', archived: 1 });
  });

  it('fails closed when multiple businesses exist', async () => {
    const { agent, create, update, archive } = await login();

    const otherBusiness = randomUUID();
    const otherCategory = randomUUID();
    const now = new Date().toISOString();

    db.prepare(`
      INSERT INTO businesses (id, name, created_at)
      VALUES (?, ?, ?)
    `).run(otherBusiness, 'Other business', now);

    db.prepare(`
      INSERT INTO product_categories
        (rowid, id, business_id, name, created_at, updated_at)
      VALUES (100, ?, ?, ?, ?, ?)
    `).run(otherCategory, otherBusiness, 'Private category', now, now);

    expect((await agent.get(base)).status).toBe(500);
    expect((await agent.get(`${base}/${otherCategory}`)).status).toBe(500);
    expect((await update(otherCategory, { name: 'Forbidden' })).status).toBe(500);
    expect((await archive(otherCategory)).status).toBe(500);
    expect((await create({ name: 'Private category' })).status).toBe(500);

    const rows = db.prepare(`
      SELECT id, business_id, name, archived
      FROM product_categories
    `).all();

    expect(rows).toEqual([{
      id: otherCategory,
      business_id: otherBusiness,
      name: 'Private category',
      archived: 0
    }]);

    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  });

  it('preserves historical rowids and allocates a safe explicit rowid', async () => {
    const { create } = await login();
    const businessId = String(db.prepare(
      'SELECT id FROM businesses LIMIT 1'
    ).get()?.id);

    const now = new Date().toISOString();

    const insert = db.prepare(`
      INSERT INTO product_categories
        (rowid, id, business_id, name, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `);

    insert.run(-1n, randomUUID(), businessId, 'Negative', now, now);
    insert.run(1n, randomUUID(), businessId, 'First', now, now);
    insert.run(
      9223372036854775807n, randomUUID(),
      businessId, 'Maximum', now, now
    );

    const created = await create({ name: 'New category' });
    expect(created.status).toBe(201);

    const stmt = db.prepare(`
      SELECT rowid AS rid FROM product_categories ORDER BY rowid
    `);
    stmt.setReadBigInts(true);

    expect(stmt.all().map(row => row.rid))
      .toEqual([-1n, 1n, 2n, 9223372036854775807n]);

    expect(db.prepare('PRAGMA integrity_check').get()?.integrity_check)
      .toBe('ok');
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  });

  it('writes audit events and rolls back failed audit transactions', async () => {
    const { create, update, archive } = await login();

    const created = await create({ name: 'Audited' });
    expect(created.status).toBe(201);
    const id = String(created.body.id);

    expect((await update(id, { name: 'Updated' })).status).toBe(200);
    expect((await archive(id)).status).toBe(200);

    const events = db.prepare(`
      SELECT event FROM audit_logs
      WHERE event LIKE 'product_category_%'
    `).all().map(row => row.event);

    expect(events).toHaveLength(3);
    expect(events).toEqual(expect.arrayContaining([
      'product_category_created',
      'product_category_updated',
      'product_category_archived'
    ]));

    db.exec(`
      CREATE TRIGGER synthetic_audit_failure
      BEFORE INSERT ON audit_logs
      WHEN NEW.event = 'product_category_created'
      BEGIN
        SELECT RAISE(ABORT, 'Synthetic audit failure');
      END;
    `);

    expect((await create({ name: 'Rollback category' })).status).toBe(500);

    expect(db.prepare(`
      SELECT COUNT(*) AS n FROM product_categories
      WHERE name = 'Rollback category'
    `).get()?.n).toBe(0);
  });
});
