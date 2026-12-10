import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { createApp } from '../../src/server/app';
import { openDatabase } from '../../src/server/database/index';

const origin = 'http://127.0.0.1:5173';
const base = '/api/products';
const credentials = {
  email: 'products-admin@example.test',
  password: 'Synthetic-Products-Password-2026'
};

const validProduct = {
  name: 'Synthetic Laptop',
  sku: 'LAP-001',
  description: 'Test equipment',
  price_minor: 50000,
  cost_minor: 35000,
  currency: 'USD',
  low_stock_threshold: 5
};

describe('Products API', () => {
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
      expect((await agent.put('/api/business')
        .set('Origin', origin)
        .set('x-csrf-token', csrf)
        .send({
          name: 'Synthetic Products Co.',
          currency: 'USD'
        })).status).toBe(200);
    }

    const create = (data: object = validProduct) =>
      agent.post(base)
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

    const category = async (name: string) => {
      const result = await agent.post('/api/product-categories')
        .set('Origin', origin)
        .set('x-csrf-token', csrf)
        .send({ name });

      expect(result.status).toBe(201);
      return String(result.body.id);
    };

    return { agent, csrf, create, update, archive, category };
  }

  function addStock(productId: string, quantity: number) {
    const product = db.prepare(`
      SELECT business_id FROM products WHERE id = ?
    `).get(productId);

    const user = db.prepare('SELECT id FROM users LIMIT 1').get();

    db.prepare(`
      INSERT INTO inventory_movements (
        id, business_id, product_id, ledger_seq,
        movement_type, quantity_delta, quantity_before,
        quantity_after, reason, created_by, created_at
      )
      VALUES (?, ?, ?, 1, 'in', ?, 0, ?, ?, ?, ?)
    `).run(
      randomUUID(), String(product?.business_id),
      productId, quantity, quantity,
      'Synthetic stock test', String(user?.id),
      new Date().toISOString()
    );
  }

  it('requires authentication on all five endpoints', async () => {
    const id = randomUUID();

    expect((await request(app).get(base)).status).toBe(401);
    expect((await request(app).get(`${base}/${id}`)).status).toBe(401);

    expect((await request(app).post(base)
      .set('Origin', origin)
      .send(validProduct)).status).toBe(401);

    expect((await request(app).put(`${base}/${id}`)
      .set('Origin', origin)
      .send({ name: 'Forbidden' })).status).toBe(401);

    expect((await request(app).post(`${base}/${id}/archive`)
      .set('Origin', origin)
      .send({})).status).toBe(401);
  });

  it('requires a configured business', async () => {
    const { agent, create } = await login(false);

    expect((await agent.get(base)).status).toBe(400);
    expect((await create()).status).toBe(400);
  });

  it('creates products with zero stock and persisted metadata', async () => {
    const { agent, create, category } = await login();
    const categoryId = await category('Computers');

    const result = await create({
      ...validProduct,
      category_id: categoryId
    });

    expect(result.status).toBe(201);

    const detail = await agent.get(`${base}/${result.body.id}`);

    expect(detail.status).toBe(200);
    expect(detail.body).toMatchObject({
      ...validProduct,
      category_id: categoryId,
      category_name: 'Computers',
      stock_quantity: 0,
      unit: 'piece',
      archived: 0
    });
  });

  it('allows partial metadata updates without changing stock', async () => {
    const { agent, create, update } = await login();

    const result = await create();
    expect(result.status).toBe(201);

    const id = String(result.body.id);
    addStock(id, 10);

    expect((await update(id, {
      name: 'Updated Laptop',
      price_minor: 60000
    })).status).toBe(200);

    expect((await agent.get(`${base}/${id}`)).body)
      .toMatchObject({
        name: 'Updated Laptop',
        price_minor: 60000,
        cost_minor: 35000,
        stock_quantity: 10,
        sku: 'LAP-001'
      });
  });

  it('enforces roles and hides internal costs from sales users', async () => {
    const { agent, create, update, archive } = await login();

    db.exec("UPDATE users SET role = 'manager'");

    const result = await create();
    expect(result.status).toBe(201);

    const id = String(result.body.id);

    expect((await update(id, { name: 'Manager edit' })).status)
      .toBe(200);

    expect((await agent.get(`${base}/${id}`)).body.cost_minor)
      .toBe(35000);

    db.exec("UPDATE users SET role = 'sales'");

    const detail = await agent.get(`${base}/${id}`);
    expect(detail.status).toBe(200);
    expect(detail.body).not.toHaveProperty('cost_minor');
    expect(detail.body.price_minor).toBe(50000);

    const list = await agent.get(base);
    expect(list.status).toBe(200);
    expect(list.body.products[0]).not.toHaveProperty('cost_minor');

    expect((await create()).status).toBe(403);
    expect((await update(id, { name: 'Forbidden' })).status).toBe(403);
    expect((await archive(id)).status).toBe(403);

    db.exec("UPDATE users SET role = 'manager'");
    expect((await archive(id)).status).toBe(200);
  });

  it('rejects missing and invalid CSRF tokens', async () => {
    const { agent, create } = await login();
    const result = await create();
    expect(result.status).toBe(201);

    const id = String(result.body.id);

    for (const token of ['', 'invalid']) {
      expect((await agent.post(base)
        .set('Origin', origin)
        .set('x-csrf-token', token)
        .send(validProduct)).status).toBe(403);

      expect((await agent.put(`${base}/${id}`)
        .set('Origin', origin)
        .set('x-csrf-token', token)
        .send({ name: 'Forbidden' })).status).toBe(403);

      expect((await agent.post(`${base}/${id}/archive`)
        .set('Origin', origin)
        .set('x-csrf-token', token)
        .send({})).status).toBe(403);
    }
  });

  it('rejects invalid monetary values and protected fields', async () => {
    const { create, update } = await login();

    for (const invalid of [
      { name: ' ' },
      { sku: ' ' },
      { price_minor: -1 },
      { price_minor: 1.5 },
      { price_minor: '100' },
      { cost_minor: Number.MAX_SAFE_INTEGER + 1 },
      { currency: 'ZZZ' },
      { currency: 'usd' },
      { low_stock_threshold: -1 },
      { stock_quantity: 10 },
      { archived: 1 },
      { business_id: randomUUID() },
      { rowid: 100 },
      { unknown: true }
    ]) {
      expect((await create({
        ...validProduct, ...invalid
      })).status).toBe(400);
    }

    const result = await create();
    expect(result.status).toBe(201);

    const id = String(result.body.id);

    for (const invalid of [
      {},
      { stock_quantity: 20 },
      { stock_quantity: null },
      { archived: 1 },
      { business_id: randomUUID() },
      { price_minor: -10 },
      { currency: 'ZZZ' }
    ]) {
      expect((await update(id, invalid)).status).toBe(400);
    }

    expect(db.prepare(`
      SELECT stock_quantity FROM products WHERE id = ?
    `).get(id)?.stock_quantity).toBe(0);
  });

  it('requires both prices when changing currency', async () => {
    const { agent, create, update } = await login();

    const result = await create();
    expect(result.status).toBe(201);

    const id = String(result.body.id);
    const before = db.prepare(
      'SELECT * FROM products WHERE id = ?'
    ).get(id);

    const auditBefore = db.prepare(
      'SELECT COUNT(*) AS n FROM audit_logs'
    ).get()?.n;

    for (const invalid of [
      { currency: 'UGX' },
      { currency: 'UGX', price_minor: 50000 },
      { currency: 'UGX', cost_minor: 35000 }
    ]) {
      const response = await update(id, invalid);

      expect(response.status).toBe(400);
      expect(response.body.error)
        .toBe('Currency changes require both prices');

      expect(db.prepare(
        'SELECT * FROM products WHERE id = ?'
      ).get(id)).toEqual(before);

      expect(db.prepare(
        'SELECT COUNT(*) AS n FROM audit_logs'
      ).get()?.n).toBe(auditBefore);
    }

    expect((await update(id, {
      currency: 'USD'
    })).status).toBe(200);

    expect((await update(id, {
      currency: 'UGX',
      price_minor: 1500000,
      cost_minor: 1000000
    })).status).toBe(200);

    expect((await agent.get(`${base}/${id}`)).body)
      .toMatchObject({
        currency: 'UGX',
        price_minor: 1500000,
        cost_minor: 1000000,
        stock_quantity: 0
      });

    expect((await update(id, {
      currency: 'KWD',
      price_minor: 12550,
      cost_minor: 9000
    })).status).toBe(200);

    expect((await agent.get(`${base}/${id}`)).body)
      .toMatchObject({
        currency: 'KWD',
        price_minor: 12550,
        cost_minor: 9000
      });
  });

  it('rolls back product updates and archives when auditing fails', async () => {
    const { create, update, archive } = await login();

    const result = await create();
    expect(result.status).toBe(201);

    const id = String(result.body.id);

    const snapshot = () => db.prepare(
      'SELECT * FROM products WHERE id = ?'
    ).get(id);

    const before = snapshot();

    const auditBefore = db.prepare(
      'SELECT COUNT(*) AS n FROM audit_logs'
    ).get()?.n;

    db.exec(`
      CREATE TRIGGER synthetic_product_mutation_failure
      BEFORE INSERT ON audit_logs
      WHEN NEW.event IN (
        'product_updated',
        'product_archived'
      )
      BEGIN
        SELECT RAISE(ABORT, 'Synthetic audit failure');
      END;
    `);

    expect((await update(id, {
      name: 'Must roll back',
      price_minor: 99999
    })).status).toBe(500);

    expect(snapshot()).toEqual(before);

    expect((await archive(id)).status).toBe(500);
    expect(snapshot()).toEqual(before);

    expect(db.prepare(
      'SELECT COUNT(*) AS n FROM audit_logs'
    ).get()?.n).toBe(auditBefore);

    db.exec(
      'DROP TRIGGER synthetic_product_mutation_failure'
    );

    expect((await update(id, {
      name: 'Valid update'
    })).status).toBe(200);

    expect((await archive(id)).status).toBe(200);
    expect(snapshot()?.archived).toBe(1);

    expect(db.prepare(
      'PRAGMA integrity_check'
    ).get()?.integrity_check).toBe('ok');

    expect(db.prepare(
      'PRAGMA foreign_key_check'
    ).all()).toEqual([]);
  });

  it('preserves exact safe integer monetary values', async () => {
    const { agent, create } = await login();

    const result = await create({
      ...validProduct,
      price_minor: Number.MAX_SAFE_INTEGER,
      cost_minor: Number.MAX_SAFE_INTEGER - 1
    });

    expect(result.status).toBe(201);

    const detail = await agent.get(`${base}/${result.body.id}`);
    expect(detail.body.price_minor).toBe(Number.MAX_SAFE_INTEGER);
    expect(detail.body.cost_minor).toBe(Number.MAX_SAFE_INTEGER - 1);
  });

  it('rejects duplicate SKUs including archived products', async () => {
    const { create, update, archive } = await login();

    const first = await create();
    const second = await create({
      ...validProduct,
      sku: 'LAP-002'
    });

    expect(first.status).toBe(201);
    expect(second.status).toBe(201);

    expect((await create({
      ...validProduct,
      sku: 'lap-001'
    })).status).toBe(409);

    expect((await update(String(second.body.id), {
      sku: 'LAP-001'
    })).status).toBe(409);

    expect((await archive(String(first.body.id))).status).toBe(200);
    expect((await create()).status).toBe(409);
  });

  it('rejects unavailable categories and preserves historical links', async () => {
    const { agent, csrf, create, update, category } = await login();

    const categoryId = await category('Hardware');

    expect((await create({
      ...validProduct,
      category_id: randomUUID()
    })).status).toBe(409);

    const result = await create({
      ...validProduct,
      category_id: categoryId
    });

    expect(result.status).toBe(201);
    const id = String(result.body.id);

    expect((await agent.post(
      `/api/product-categories/${categoryId}/archive`
    )
      .set('Origin', origin)
      .set('x-csrf-token', csrf)
      .send({})).status).toBe(200);

    expect((await create({
      ...validProduct,
      sku: 'NEW-001',
      category_id: categoryId
    })).status).toBe(409);

    expect((await update(id, {
      name: 'Historical link retained'
    })).status).toBe(200);

    expect((await agent.get(`${base}/${id}`)).body)
      .toMatchObject({
        category_id: categoryId,
        category_archived: 1
      });

    expect((await update(id, { category_id: null })).status).toBe(200);

    expect((await update(id, {
      category_id: categoryId
    })).status).toBe(409);
  });

  it('supports search, category filters, pagination and low stock', async () => {
    const { agent, create, category } = await login();

    const categoryId = await category('Equipment');

    const first = await create({
      ...validProduct,
      category_id: categoryId
    });

    expect(first.status).toBe(201);
    addStock(String(first.body.id), 10);

    expect((await create({
      ...validProduct,
      name: '100%_Special',
      sku: 'SPECIAL-001'
    })).status).toBe(201);

    const search = await agent.get(base).query({ search: '%_' });
    expect(search.status).toBe(200);
    expect(search.body.total).toBe(1);

    const filtered = await agent.get(base).query({ categoryId });
    expect(filtered.status).toBe(200);
    expect(filtered.body.total).toBe(1);

    expect((await agent.get(`${base}?lowStock=1`)).body.total)
      .toBe(1);

    expect((await agent.get(`${base}?lowStock=0`)).body.total)
      .toBe(1);

    const page = await agent.get(`${base}?limit=1&page=99`);
    expect(page.status).toBe(200);
    expect(page.body.page).toBe(2);
    expect(page.body.pageCount).toBe(2);
    expect(page.body.products).toHaveLength(1);

    for (const query of [
      'page=0',
      'limit=101',
      'lowStock=2',
      'categoryId=invalid',
      'unknown=true'
    ]) {
      expect((await agent.get(`${base}?${query}`)).status).toBe(400);
    }
  });

  it('protects products with stock and archived records', async () => {
    const { agent, csrf, create, update, archive } = await login();

    const stocked = await create();
    expect(stocked.status).toBe(201);

    const stockedId = String(stocked.body.id);
    addStock(stockedId, 10);

    expect((await archive(stockedId)).status).toBe(409);

    expect((await agent.get(`${base}/${stockedId}`)).body)
      .toMatchObject({ archived: 0, stock_quantity: 10 });

    const empty = await create({
      ...validProduct,
      sku: 'EMPTY-001'
    });

    expect(empty.status).toBe(201);
    const id = String(empty.body.id);

    expect((await archive(id)).status).toBe(200);
    expect((await archive(id)).status).toBe(409);
    expect((await update(id, { name: 'Forbidden' })).status).toBe(409);

    expect((await agent.delete(`${base}/${id}`)
      .set('Origin', origin)
      .set('x-csrf-token', csrf)
      .send({})).status).toBe(404);

    expect((await agent.get(`${base}?archived=1`)).body.total)
      .toBe(1);
  });

  it('fails closed for ambiguous business configuration', async () => {
    const { agent, create, update, archive } = await login();

    const result = await create();
    expect(result.status).toBe(201);
    const id = String(result.body.id);

    db.prepare(`
      INSERT INTO businesses (id, name, created_at)
      VALUES (?, ?, ?)
    `).run(
      randomUUID(), 'Other business',
      new Date().toISOString()
    );

    expect((await agent.get(base)).status).toBe(500);
    expect((await agent.get(`${base}/${id}`)).status).toBe(500);
    expect((await create()).status).toBe(500);
    expect((await update(id, { name: 'Forbidden' })).status).toBe(500);
    expect((await archive(id)).status).toBe(500);

    expect(db.prepare(`
      SELECT name, archived FROM products WHERE id = ?
    `).get(id)).toEqual({
      name: validProduct.name,
      archived: 0
    });
  });

  it('allocates safe rowids around historical extreme values', async () => {
    const { create } = await login();

    const businessId = String(db.prepare(
      'SELECT id FROM businesses LIMIT 1'
    ).get()?.id);

    const now = new Date().toISOString();

    const insert = db.prepare(`
      INSERT INTO products (
        rowid, id, business_id, sku, name,
        currency, created_at, updated_at
      )
      VALUES (?, ?, ?, ?, ?, 'USD', ?, ?)
    `);

    for (const [rid, sku] of [
      [-1n, 'NEGATIVE'],
      [1n, 'FIRST'],
      [9223372036854775807n, 'MAXIMUM']
    ] as const) {
      insert.run(
        rid, randomUUID(), businessId,
        sku, sku, now, now
      );
    }

    expect((await create()).status).toBe(201);

    const statement = db.prepare(`
      SELECT rowid AS rid FROM products ORDER BY rowid
    `);

    statement.setReadBigInts(true);

    expect(statement.all().map(row => row.rid))
      .toEqual([-1n, 1n, 2n, 9223372036854775807n]);

    expect(db.prepare('PRAGMA integrity_check').get()?.integrity_check)
      .toBe('ok');

    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  });

  it('audits mutations and rolls back when auditing fails', async () => {
    const { create, update, archive } = await login();

    const result = await create();
    expect(result.status).toBe(201);
    const id = String(result.body.id);

    expect((await update(id, { name: 'Updated' })).status).toBe(200);
    expect((await archive(id)).status).toBe(200);

    const events = db.prepare(`
      SELECT event FROM audit_logs
      WHERE event IN (
        'product_created',
        'product_updated',
        'product_archived'
      )
    `).all().map(row => row.event);

    expect(events).toHaveLength(3);
    expect(events).toEqual(expect.arrayContaining([
      'product_created',
      'product_updated',
      'product_archived'
    ]));

    db.exec(`
      CREATE TRIGGER synthetic_product_audit_failure
      BEFORE INSERT ON audit_logs
      WHEN NEW.event = 'product_created'
      BEGIN
        SELECT RAISE(ABORT, 'Synthetic audit failure');
      END;
    `);

    expect((await create({
      ...validProduct,
      sku: 'ROLLBACK-001'
    })).status).toBe(500);

    expect(db.prepare(`
      SELECT COUNT(*) AS n FROM products
      WHERE sku = 'ROLLBACK-001'
    `).get()?.n).toBe(0);
  });
});
