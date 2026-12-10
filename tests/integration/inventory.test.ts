import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { createApp } from '../../src/server/app';
import { openDatabase } from '../../src/server/database/index';

const origin = 'http://127.0.0.1:5173';
const base = '/api/inventory/movements';
const credentials = {
  email: 'inventory-admin@example.test',
  password: 'Synthetic-Inventory-Password-2026'
};

describe('Inventory movement API', () => {
  let db: DatabaseSync;
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    db = openDatabase(':memory:');
    app = createApp(db);
  });

  afterEach(() => db.close());

  async function login(configure = true) {
    expect((await request(app)
      .post('/api/auth/setup')
      .set('Origin', origin)
      .send(credentials)).status).toBe(201);

    const agent = request.agent(app);
    const response = await agent.post('/api/auth/login')
      .set('Origin', origin)
      .send(credentials);

    expect(response.status).toBe(200);
    const csrf = String(response.body.csrfToken);

    if (configure) {
      expect((await agent.put('/api/business')
        .set('Origin', origin)
        .set('x-csrf-token', csrf)
        .send({
          name: 'Synthetic Inventory Co.',
          currency: 'USD'
        })).status).toBe(200);
    }

    async function product() {
      const result = await agent.post('/api/products')
        .set('Origin', origin)
        .set('x-csrf-token', csrf)
        .send({
          name: 'Synthetic Inventory Product',
          sku: randomUUID(),
          price_minor: 5000,
          cost_minor: 3000,
          currency: 'USD',
          low_stock_threshold: 5
        });

      expect(result.status).toBe(201);
      return String(result.body.id);
    }

    function move(
      productId: string,
      type: string,
      quantity: number,
      extra: object = {}
    ) {
      return agent.post(base)
        .set('Origin', origin)
        .set('x-csrf-token', csrf)
        .send({
          product_id: productId,
          movement_type: type,
          quantity,
          reason: 'Synthetic inventory test',
          ...extra
        });
    }

    return { agent, csrf, product, move };
  }

  function stock(id: string) {
    return db.prepare(
      'SELECT stock_quantity FROM products WHERE id = ?'
    ).get(id)?.stock_quantity;
  }

  function count() {
    return db.prepare(
      'SELECT COUNT(*) AS total FROM inventory_movements'
    ).get()?.total;
  }

  it('requires authentication on all inventory endpoints', async () => {
    expect((await request(app).get(base)).status).toBe(401);
    expect((await request(app)
      .get(`${base}/${randomUUID()}`)).status).toBe(401);
    expect((await request(app).post(base)
      .set('Origin', origin).send({})).status).toBe(401);
  });

  it('requires a configured business', async () => {
    const { agent, move } = await login(false);
    expect((await agent.get(base)).status).toBe(400);
    expect((await move(randomUUID(), 'in', 5)).status).toBe(400);
    expect(count()).toBe(0);
  });

  it('creates stock in with server-controlled actor and balances', async () => {
    const { product, move } = await login();
    const id = await product();
    const result = await move(id, 'in', 10);

    expect(result.status).toBe(201);
    expect(result.body).toMatchObject({
      product_id: id,
      ledger_seq: 1,
      quantity_before: 0,
      quantity_delta: 10,
      quantity_after: 10
    });
    expect(stock(id)).toBe(10);

    const movement = db.prepare(
      'SELECT * FROM inventory_movements WHERE id = ?'
    ).get(result.body.id);

    const user = db.prepare(
      'SELECT id FROM users WHERE email = ?'
    ).get(credentials.email);

    expect(movement?.created_by).toBe(user?.id);
    expect(count()).toBe(1);
  });

  it('creates stock out with a negative delta', async () => {
    const { product, move } = await login();
    const id = await product();

    expect((await move(id, 'in', 10)).status).toBe(201);

    const result = await move(id, 'out', 4);
    expect(result.status).toBe(201);
    expect(result.body).toMatchObject({
      ledger_seq: 2,
      quantity_before: 10,
      quantity_delta: -4,
      quantity_after: 6
    });
    expect(stock(id)).toBe(6);
  });

  it('supports positive and negative absolute adjustments', async () => {
    const { product, move } = await login();
    const id = await product();

    const increase = await move(id, 'adjustment', 12, {
      expected_stock: 0,
      expected_stock_version: 0
    });

    expect(increase.status).toBe(201);
    expect(increase.body.quantity_delta).toBe(12);

    const decrease = await move(id, 'adjustment', 3, {
      expected_stock: 12,
      expected_stock_version: 1
    });

    expect(decrease.status).toBe(201);
    expect(decrease.body.quantity_delta).toBe(-9);
    expect(stock(id)).toBe(3);
  });

  it('rejects stale and unchanged stock adjustments', async () => {
    const { product, move } = await login();
    const id = await product();

    expect((await move(id, 'in', 5)).status).toBe(201);

    expect((await move(id, 'adjustment', 8, {
      expected_stock: 0,
      expected_stock_version: 0
    })).status).toBe(409);

    expect((await move(id, 'adjustment', 5, {
      expected_stock: 5,
      expected_stock_version: 1
    })).status).toBe(409);

    expect(stock(id)).toBe(5);
    expect(count()).toBe(1);
  });

  it('requires an adjustment snapshot to match the latest stock version', async () => {
    const { agent, product, move } = await login();
    const id = await product();
    const snapshot = await agent.get(`/api/products/${id}`);
    expect(snapshot.status).toBe(200);
    expect(snapshot.body).toMatchObject({ stock_quantity: 0, stock_version: 0 });

    expect((await move(id, 'in', 5)).status).toBe(201);
    expect((await move(id, 'out', 5)).status).toBe(201);

    const page = await agent.get('/api/products');
    expect(page.body.products[0]).toMatchObject({
      id, stock_quantity: 0, stock_version: 2
    });
    expect((await move(id, 'adjustment', 3, {
      expected_stock: 0
    })).status).toBe(400);
    expect((await move(id, 'adjustment', 3, {
      expected_stock: 0,
      expected_stock_version: snapshot.body.stock_version
    })).status).toBe(409);
    expect(stock(id)).toBe(0);
    expect(count()).toBe(2);

    expect((await move(id, 'adjustment', 3, {
      expected_stock: 0,
      expected_stock_version: page.body.products[0].stock_version
    })).status).toBe(201);
    expect(stock(id)).toBe(3);
  });

  it('rejects insufficient stock without writing a movement', async () => {
    const { product, move } = await login();
    const id = await product();

    expect((await move(id, 'out', 1)).status).toBe(409);
    expect(stock(id)).toBe(0);
    expect(count()).toBe(0);
  });

  it('rejects invalid quantities, types and reasons', async () => {
    const { product, move } = await login();
    const id = await product();

    for (const quantity of [
      0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1
    ]) {
      expect((await move(id, 'in', quantity)).status).toBe(400);
    }

    expect((await move(id, 'invalid', 1)).status).toBe(400);
    expect((await move(id, 'in', 1, {
      reason: '   '
    })).status).toBe(400);

    expect(count()).toBe(0);
    expect(stock(id)).toBe(0);
  });

  it('rejects client-controlled protected fields', async () => {
    const { product, move } = await login();
    const id = await product();

    for (const field of [
      'id', 'rowid', 'business_id', 'created_by',
      'ledger_seq', 'quantity_before', 'quantity_after',
      'quantity_delta', 'created_at'
    ]) {
      expect((await move(id, 'in', 1, {
        [field]: 1
      })).status).toBe(400);
    }

    expect(count()).toBe(0);
  });

  it('requires valid CSRF tokens', async () => {
    const { agent, product } = await login();
    const id = await product();

    const payload = {
      product_id: id,
      movement_type: 'in',
      quantity: 5,
      reason: 'Synthetic CSRF test'
    };

    expect((await agent.post(base)
      .set('Origin', origin)
      .send(payload)).status).toBe(403);

    expect((await agent.post(base)
      .set('Origin', origin)
      .set('x-csrf-token', 'invalid')
      .send(payload)).status).toBe(403);

    expect(count()).toBe(0);
  });

  it('preserves exact maximum safe stock and rejects overflow', async () => {
    const { product, move } = await login();
    const id = await product();
    const max = Number.MAX_SAFE_INTEGER;

    expect((await move(id, 'in', max)).status).toBe(201);
    expect(stock(id)).toBe(max);

    expect((await move(id, 'in', 1)).status).toBe(409);
    expect(stock(id)).toBe(max);

    expect((await move(id, 'out', max)).status).toBe(201);
    expect(stock(id)).toBe(0);
    expect(count()).toBe(2);
  });

  it('rejects missing and archived products', async () => {
    const { agent, csrf, product, move } = await login();
    const id = await product();

    expect((await move(randomUUID(), 'in', 1)).status).toBe(404);

    expect((await agent.post(`/api/products/${id}/archive`)
      .set('Origin', origin)
      .set('x-csrf-token', csrf)
      .send({})).status).toBe(200);

    expect((await move(id, 'in', 1)).status).toBe(409);
    expect(count()).toBe(0);
  });

  it('lists and retrieves movements with strict filters', async () => {
    const { agent, product, move } = await login();
    const id = await product();

    const first = await move(id, 'in', 10);
    expect(first.status).toBe(201);
    expect((await move(id, 'out', 2)).status).toBe(201);

    const list = await agent.get(base)
      .query({ productId: id, limit: 1, page: 2 });

    expect(list.status).toBe(200);
    expect(list.body.total).toBe(2);
    expect(list.body.pageCount).toBe(2);
    expect(list.body.movements).toHaveLength(1);

    const filtered = await agent.get(base)
      .query({ movementType: 'out' });

    expect(filtered.status).toBe(200);
    expect(filtered.body.total).toBe(1);
    expect(filtered.body.movements[0].quantity_delta).toBe(-2);

    const detail = await agent.get(`${base}/${first.body.id}`);
    expect(detail.status).toBe(200);
    expect(detail.body.quantity_after).toBe(10);
    expect(detail.body).not.toHaveProperty('cost_minor');

    expect((await agent.get(base)
      .query({ unexpected: '1' })).status).toBe(400);

    expect((await agent.get(`${base}/invalid`)).status).toBe(400);
    expect((await agent.get(`${base}/${randomUUID()}`)).status).toBe(404);
  });

  it('preserves archived product history and immutable movements', async () => {
    const { agent, csrf, product, move } = await login();
    const id = await product();

    const first = await move(id, 'in', 5);
    expect(first.status).toBe(201);
    expect((await move(id, 'out', 5)).status).toBe(201);

    expect((await agent.post(`/api/products/${id}/archive`)
      .set('Origin', origin)
      .set('x-csrf-token', csrf)
      .send({})).status).toBe(200);

    const history = await agent.get(base).query({ productId: id });
    expect(history.status).toBe(200);
    expect(history.body.total).toBe(2);

    expect(() => db.prepare(
      'UPDATE inventory_movements SET reason = ? WHERE id = ?'
    ).run('Changed', first.body.id)).toThrow();

    expect(() => db.prepare(
      'DELETE FROM inventory_movements WHERE id = ?'
    ).run(first.body.id)).toThrow();

    expect(count()).toBe(2);
  });

  it('serializes competing stock requests and preserves integrity', async () => {
    const { product, move } = await login();
    const id = await product();

    expect((await move(id, 'in', 10)).status).toBe(201);

    const results = await Promise.all([
      move(id, 'out', 7),
      move(id, 'out', 7)
    ]);

    expect(results.map(result => result.status).sort())
      .toEqual([201, 409]);

    expect(stock(id)).toBe(3);
    expect(count()).toBe(2);

    const ledger = db.prepare(`
      SELECT ledger_seq, quantity_before, quantity_after
      FROM inventory_movements
      WHERE product_id = ?
      ORDER BY ledger_seq
    `).all(id);

    expect(ledger).toEqual([
      { ledger_seq: 1, quantity_before: 0, quantity_after: 10 },
      { ledger_seq: 2, quantity_before: 10, quantity_after: 3 }
    ]);

    expect(db.prepare('PRAGMA integrity_check').get())
      .toEqual({ integrity_check: 'ok' });

    expect(db.prepare('PRAGMA foreign_key_check').all())
      .toHaveLength(0);

    expect(db.prepare('PRAGMA user_version').get())
      .toEqual({ user_version: 7 });
  });

  it('allows manager writes and restricts sales to read-only access', async () => {
    const { agent, product, move } = await login();
    const id = await product();

    db.exec("UPDATE users SET role = 'manager'");

    const result = await move(id, 'in', 10);
    expect(result.status).toBe(201);

    db.exec("UPDATE users SET role = 'sales'");

    const list = await agent.get(base);
    expect(list.status).toBe(200);
    expect(list.body.total).toBe(1);
    expect(list.body.movements[0]).not.toHaveProperty('cost_minor');

    const detail = await agent.get(`${base}/${result.body.id}`);
    expect(detail.status).toBe(200);
    expect(detail.body).not.toHaveProperty('cost_minor');
    expect(detail.body).not.toHaveProperty('password_hash');

    expect((await move(id, 'in', 1)).status).toBe(403);
    expect((await move(id, 'out', 1)).status).toBe(403);
    expect((await move(id, 'adjustment', 2, {
      expected_stock: 10,
      expected_stock_version: 1
    })).status).toBe(403);

    expect(stock(id)).toBe(10);
    expect(count()).toBe(1);
  });

  it('audits successful movements and rolls back failed audit transactions', async () => {
    const { product, move } = await login();
    const id = await product();

    const events = () => db.prepare(`
      SELECT COUNT(*) AS total FROM audit_logs
      WHERE event = 'inventory_movement_created'
    `).get()?.total;

    expect(events()).toBe(0);

    expect((await move(id, 'in', 10)).status).toBe(201);
    expect(events()).toBe(1);

    expect((await move(id, 'out', 20)).status).toBe(409);
    expect(events()).toBe(1);

    db.exec(`
      CREATE TRIGGER synthetic_inventory_audit_failure
      BEFORE INSERT ON audit_logs
      WHEN NEW.event = 'inventory_movement_created'
      BEGIN
        SELECT RAISE(ABORT, 'Synthetic audit failure');
      END;
    `);

    expect((await move(id, 'out', 3)).status).toBe(500);

    expect(stock(id)).toBe(10);
    expect(count()).toBe(1);
    expect(events()).toBe(1);

    db.exec('DROP TRIGGER synthetic_inventory_audit_failure');

    const retry = await move(id, 'out', 3);
    expect(retry.status).toBe(201);
    expect(retry.body.ledger_seq).toBe(2);
    expect(stock(id)).toBe(7);
    expect(count()).toBe(2);
    expect(events()).toBe(2);
  });

  it('fails closed for ambiguous business configuration', async () => {
    const { agent, product, move } = await login();
    const id = await product();

    const first = await move(id, 'in', 10);
    expect(first.status).toBe(201);

    const auditBefore = db.prepare(`
      SELECT COUNT(*) AS total FROM audit_logs
      WHERE event = 'inventory_movement_created'
    `).get()?.total;

    db.prepare(`
      INSERT INTO businesses (id, name, created_at)
      VALUES (?, ?, ?)
    `).run(
      randomUUID(), 'Synthetic second business',
      new Date().toISOString()
    );

    const list = await agent.get(base);
    expect(list.status).toBe(500);
    expect(list.body.error).toBe(
      'Invalid single-business configuration'
    );

    expect((await agent.get(
      `${base}/${first.body.id}`
    )).status).toBe(500);

    expect((await move(id, 'in', 5)).status).toBe(500);
    expect(stock(id)).toBe(10);
    expect(count()).toBe(1);

    expect(db.prepare(`
      SELECT COUNT(*) AS total FROM audit_logs
      WHERE event = 'inventory_movement_created'
    `).get()?.total).toBe(auditBefore);
  });

  it('allocates exact movement rowids around historical extreme values', async () => {
    const { product, move } = await login();

    const businessId = String(db.prepare(
      'SELECT id FROM businesses LIMIT 1'
    ).get()?.id);

    const userId = String(db.prepare(
      'SELECT id FROM users LIMIT 1'
    ).get()?.id);

    const insert = db.prepare(`
      INSERT INTO inventory_movements (
        rowid, id, business_id, product_id,
        ledger_seq, movement_type,
        quantity_delta, quantity_before, quantity_after,
        reason, created_by, created_at
      )
      VALUES (?, ?, ?, ?, 1, 'in', 1, 0, 1, ?, ?, ?)
    `);

    for (const rid of [
      -1n, 1n, 9007199254740992n,
      9007199254740993n, 9223372036854775807n
    ]) {
      const id = await product();

      insert.run(
        rid, randomUUID(), businessId, id,
        'Synthetic historical movement',
        userId, new Date().toISOString()
      );

      expect(stock(id)).toBe(1);
    }

    const id = await product();
    expect((await move(id, 'in', 5)).status).toBe(201);

    const statement = db.prepare(`
      SELECT rowid AS rid FROM inventory_movements
      ORDER BY rowid
    `);

    statement.setReadBigInts(true);

    expect(statement.all().map(row => row.rid)).toEqual([
      -1n, 1n, 2n, 9007199254740992n,
      9007199254740993n, 9223372036854775807n
    ]);

    expect(stock(id)).toBe(5);
    expect(db.prepare('PRAGMA integrity_check').get())
      .toEqual({ integrity_check: 'ok' });
    expect(db.prepare('PRAGMA foreign_key_check').all())
      .toEqual([]);
  });

  it('treats search wildcards literally and clamps pagination', async () => {
    const { agent, product, move } = await login();
    const id = await product();

    expect((await move(id, 'in', 1, {
      reason: 'Literal % marker'
    })).status).toBe(201);

    expect((await move(id, 'in', 1, {
      reason: 'Literal _ marker'
    })).status).toBe(201);

    expect((await move(id, 'in', 1, {
      reason: 'Literal \\ marker'
    })).status).toBe(201);

    expect((await move(id, 'in', 1, {
      reason: 'Ordinary marker'
    })).status).toBe(201);

    for (const search of ['%', '_', '\\']) {
      const result = await agent.get(base).query({ search });

      expect(result.status).toBe(200);
      expect(result.body.total).toBe(1);
      expect(result.body.movements[0].reason).toContain(search);
    }

    const page = await agent.get(base)
      .query({ page: 999, limit: 2 });

    expect(page.status).toBe(200);
    expect(page.body.page).toBe(2);
    expect(page.body.pageCount).toBe(2);
    expect(page.body.movements).toHaveLength(2);

    for (const query of [
      { page: '0' },
      { limit: '101' },
      { productId: 'invalid' },
      { movementType: 'invalid' }
    ]) {
      expect((await agent.get(base).query(query)).status)
        .toBe(400);
    }
  });

  it('exposes no movement update or delete API and rejects foreign origins', async () => {
    const { agent, csrf, product, move } = await login();
    const id = await product();

    const result = await move(id, 'in', 10);
    expect(result.status).toBe(201);

    const movementId = result.body.id;

    expect((await agent.put(`${base}/${movementId}`)
      .set('Origin', origin)
      .set('x-csrf-token', csrf)
      .send({ reason: 'Forbidden edit' })).status).toBe(404);

    expect((await agent.delete(`${base}/${movementId}`)
      .set('Origin', origin)
      .set('x-csrf-token', csrf)
      .send({})).status).toBe(404);

    expect((await agent.post(base)
      .set('Origin', 'https://foreign.example.test')
      .set('x-csrf-token', csrf)
      .send({
        product_id: id,
        movement_type: 'in',
        quantity: 5,
        reason: 'Foreign origin'
      })).status).toBe(403);

    expect(stock(id)).toBe(10);
    expect(count()).toBe(1);
  });
});
