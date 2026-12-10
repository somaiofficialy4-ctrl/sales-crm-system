import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/server/app';
import { openDatabase } from '../../src/server/database';

const origin = 'http://127.0.0.1:5173';
const credentials = { email: 'finance@example.test', password: 'Synthetic finance password 2026' };

async function fixture(db: DatabaseSync) {
  const app = createApp(db);
  const agent = request.agent(app);
  expect((await agent.post('/api/auth/setup').set('Origin', origin).send(credentials)).status).toBe(201);
  const session = await agent.post('/api/auth/login').set('Origin', origin).send(credentials);
  expect(session.status).toBe(200);
  const token = String(session.body.csrfToken);
  const post = (path: string, body = {}) => agent.post(path).set('Origin', origin).set('X-CSRF-Token', token).send(body);
  const business = await agent.put('/api/business').set('Origin', origin).set('X-CSRF-Token', token).send({
    name: 'Synthetic Finance', currency: 'USD'
  });
  expect(business.status).toBe(200);
  const customer = await post('/api/customers', { type: 'company', name: 'Synthetic Buyer' });
  expect(customer.status).toBe(201);
  async function product(sku: string, stock: number, currency = 'USD', price = 1000) {
    const response = await post('/api/products', { name: sku, sku, currency, price_minor: price, cost_minor: 0 });
    expect(response.status).toBe(201);
    const id = String(response.body.id);
    if (stock) expect((await post('/api/inventory/movements', {
      product_id: id, movement_type: 'in', quantity: stock, reason: 'Synthetic opening stock'
    })).status).toBe(201);
    return id;
  }
  return { app, agent, post, product, customer: String(customer.body.id) };
}

function stock(db: DatabaseSync, id: string) {
  return db.prepare('SELECT stock_quantity FROM products WHERE id = ?').get(id)?.stock_quantity;
}

describe('Financial records', () => {
  it('migrates V6 transactionally, preserves records and rolls back a conflicting V7 migration', () => {
    const directory = mkdtempSync(join(tmpdir(), 'sales-crm-financial-'));
    const path = join(directory, 'synthetic.sqlite');
    try {
      const legacy = new DatabaseSync(path);
      try {
        legacy.exec(readFileSync(new URL('../fixtures/schema-v5.sql', import.meta.url), 'utf8'));
        legacy.exec(`
          INSERT INTO businesses (id, name, created_at) VALUES ('synthetic', 'Preserved', '2026-12-10T00:00:00.000Z');
          CREATE TABLE invoices (marker TEXT);
        `);
      } finally {
        legacy.close();
      }
      expect(() => openDatabase(path)).toThrow('table invoices already exists');
      const after = new DatabaseSync(path);
      try {
        expect(after.prepare('PRAGMA user_version').get()?.user_version).toBe(6);
        expect(after.prepare("SELECT 1 FROM sqlite_master WHERE name = 'sales'").get()).toBeUndefined();
        after.exec('DROP TABLE invoices');
      } finally {
        after.close();
      }
      const migrated = openDatabase(path);
      try {
        expect(migrated.prepare('PRAGMA user_version').get()?.user_version).toBe(7);
        expect(migrated.prepare("SELECT name FROM businesses WHERE id = 'synthetic'").get()?.name).toBe('Preserved');
        expect(migrated.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
      } finally {
        migrated.close();
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('finalizes and reverses stock once, snapshots invoices and preserves historical rows', async () => {
    const db = openDatabase(':memory:');
    try {
      const { agent, post, product, customer } = await fixture(db);
      const first = await product('FIN-1', 8);
      const second = await product('FIN-2', 4);
      const draft = { request_id: randomUUID(), customer_id: customer, items: [
        { product_id: first, quantity: 2, discount_minor: 100, tax_minor: 40 },
        { product_id: second, quantity: 1 }
      ] };
      const created = await post('/api/sales', draft);
      expect(created.status).toBe(201);
      const sale = `/api/sales/${created.body.id}`;
      expect((await post('/api/sales', draft)).status).toBe(200);
      expect((await post('/api/sales', { ...draft, items: [{ product_id: first, quantity: 1 }] })).status).toBe(409);
      expect(stock(db, first)).toBe(8);

      const finalized = await Promise.all([post(sale + '/finalize'), post(sale + '/finalize')]);
      expect(finalized.map(response => response.status)).toEqual([200, 200]);
      expect(stock(db, first)).toBe(6);
      expect(stock(db, second)).toBe(3);

      const values = { sale_id: created.body.id, issue_date: '2026-12-10', due_date: '2026-12-31' };
      expect((await agent.get('/api/sales?invoiceEligible=1')).body.total).toBe(1);
      const invoice = await post('/api/invoices', values);
      expect(invoice.status).toBe(201);
      const path = `/api/invoices/${invoice.body.id}`;
      expect((await agent.get('/api/sales?invoiceEligible=1')).body.total).toBe(0);
      expect((await post('/api/invoices', values)).body.id).toBe(invoice.body.id);
      expect((await post('/api/invoices', { ...values, due_date: '2027-01-01' })).status).toBe(409);
      db.prepare('UPDATE products SET name = ?, price_minor = ? WHERE id = ?').run('Renamed', 9000, first);
      const details = await agent.get(path);
      expect(details.body).toMatchObject({
        status: 'draft', business_name: 'Synthetic Finance', customer_name: 'Synthetic Buyer', total_minor: 2940,
        items: [{ product_name: 'FIN-1', price_minor: 1000 }, { product_name: 'FIN-2' }]
      });
      expect((await post(path + '/issue')).status).toBe(200);
      expect((await agent.get('/api/invoices?status=issued&search=Synthetic%20Buyer')).body.total).toBe(1);
      const dashboard = await agent.get('/api/dashboard');
      expect(dashboard.body.financial).toMatchObject({
        sales: [{ currency: 'USD', total_minor: 2940 }],
        invoices: [{ currency: 'USD', total_minor: 2940 }]
      });
      expect((await post(sale + '/cancel')).status).toBe(409);
      expect((await post(path + '/cancel')).status).toBe(200);
      expect((await post(sale + '/cancel')).status).toBe(200);
      expect((await post(sale + '/cancel')).status).toBe(200);
      expect(stock(db, first)).toBe(8);
      expect(stock(db, second)).toBe(4);
      expect(() => db.exec('UPDATE sale_items SET quantity = 1')).toThrow('Financial lines are immutable');
      expect(() => db.exec('DELETE FROM invoices')).toThrow('Financial records cannot be deleted');
    } finally {
      db.close();
    }
  });

  it('rolls back all lines on stock or audit failure and enforces request and role checks', async () => {
    const db = openDatabase(':memory:');
    try {
      const { app, agent, post, product, customer } = await fixture(db);
      const first = await product('FIN-3', 8);
      const second = await product('FIN-4', 0);
      const otherCurrency = await product('FIN-5', 0, 'EUR');
      const draft = { request_id: randomUUID(), customer_id: customer, items: [
        { product_id: first, quantity: 3 }, { product_id: second, quantity: 1 }
      ] };
      expect((await request(app).get('/api/sales')).status).toBe(401);
      expect((await agent.post('/api/sales').set('Origin', origin).send(draft)).status).toBe(403);
      expect((await post('/api/sales', { ...draft, items: [...draft.items, { product_id: otherCurrency, quantity: 1 }] })).status).toBe(400);
      expect((await post('/api/sales', { ...draft, items: [{ product_id: first, quantity: Number.MAX_SAFE_INTEGER }] })).status).toBe(400);
      db.exec("UPDATE users SET role = 'sales'");
      const created = await post('/api/sales', draft);
      expect(created.status).toBe(201);
      const sale = `/api/sales/${created.body.id}`;
      expect((await post(sale + '/finalize')).status).toBe(403);
      expect((await post('/api/invoices', { sale_id: created.body.id })).status).toBe(403);
      db.exec("UPDATE users SET role = 'manager'");
      expect((await post(sale + '/finalize')).status).toBe(409);
      expect(stock(db, first)).toBe(8);
      expect((await agent.get(sale)).body.status).toBe('draft');
      expect((await post('/api/inventory/movements', {
        product_id: second, movement_type: 'in', quantity: 1, reason: 'Synthetic restock'
      })).status).toBe(201);
      db.exec(`CREATE TRIGGER fail_sale_audit BEFORE INSERT ON audit_logs
        WHEN NEW.event = 'sale_finalized' BEGIN SELECT RAISE(ABORT, 'Synthetic audit failure'); END`);
      expect((await post(sale + '/finalize')).status).toBe(500);
      expect(stock(db, first)).toBe(8);
      expect(stock(db, second)).toBe(1);
      expect((await agent.get(sale)).body.status).toBe('draft');
    } finally {
      db.close();
    }
  });


  it('rolls back ignored financial inserts without incomplete documents', async () => {
    const db = openDatabase(':memory:');
    try {
      const { post, product, customer } = await fixture(db);
      const first = await product('FIN-IGNORE-A', 8);
      const second = await product('FIN-IGNORE-B', 8);
      const draft = {
        request_id: randomUUID(),
        customer_id: customer,
        items: [
          { product_id: first, quantity: 2 },
          { product_id: second, quantity: 1 }
        ]
      };

      db.exec(`CREATE TRIGGER ignore_sale
        BEFORE INSERT ON sales
        BEGIN SELECT RAISE(IGNORE); END`);

      expect((await post('/api/sales', draft)).status).toBe(500);
      expect(db.prepare('SELECT COUNT(*) AS n FROM sales').get()?.n).toBe(0);
      db.exec('DROP TRIGGER ignore_sale');

      db.exec(`CREATE TRIGGER ignore_sale_line
        BEFORE INSERT ON sale_items
        WHEN NEW.sku = 'FIN-IGNORE-B'
        BEGIN SELECT RAISE(IGNORE); END`);

      expect((await post('/api/sales', draft)).status).toBe(500);
      expect(db.prepare('SELECT COUNT(*) AS n FROM sales').get()?.n).toBe(0);
      expect(db.prepare('SELECT COUNT(*) AS n FROM sale_items').get()?.n).toBe(0);
      db.exec('DROP TRIGGER ignore_sale_line');

      const created = await post('/api/sales', draft);
      expect(created.status).toBe(201);
      expect((await post(`/api/sales/${created.body.id}/finalize`)).status).toBe(200);

      const invoice = {
        sale_id: created.body.id,
        issue_date: '2026-12-10',
        due_date: '2026-12-31'
      };

      db.exec(`CREATE TRIGGER ignore_invoice
        BEFORE INSERT ON invoices
        BEGIN SELECT RAISE(IGNORE); END`);

      expect((await post('/api/invoices', invoice)).status).toBe(500);
      expect(db.prepare('SELECT COUNT(*) AS n FROM invoices').get()?.n).toBe(0);
      db.exec('DROP TRIGGER ignore_invoice');

      db.exec(`CREATE TRIGGER ignore_invoice_line
        BEFORE INSERT ON invoice_items
        WHEN NEW.sku = 'FIN-IGNORE-B'
        BEGIN SELECT RAISE(IGNORE); END`);

      expect((await post('/api/invoices', invoice)).status).toBe(500);
      expect(db.prepare('SELECT COUNT(*) AS n FROM invoices').get()?.n).toBe(0);
      expect(db.prepare('SELECT COUNT(*) AS n FROM invoice_items').get()?.n).toBe(0);
      db.exec('DROP TRIGGER ignore_invoice_line');

      expect((await post('/api/invoices', invoice)).status).toBe(201);
      expect(db.prepare('SELECT COUNT(*) AS n FROM invoice_items').get()?.n).toBe(2);
      expect(stock(db, first)).toBe(6);
      expect(stock(db, second)).toBe(7);
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    } finally {
      db.close();
    }
  });

  it('rolls back stock and audit events when a status update is ignored', async () => {
    const db = openDatabase(':memory:');
    try {
      const { agent, post, product, customer } = await fixture(db);
      const id = await product('FIN-STATUS-IGNORE', 8);

      const created = await post('/api/sales', {
        request_id: randomUUID(),
        customer_id: customer,
        items: [{ product_id: id, quantity: 3 }]
      });

      expect(created.status).toBe(201);
      const path = `/api/sales/${created.body.id}`;

      const movements = db.prepare('SELECT * FROM inventory_movements').all();
      const audit = db.prepare('SELECT * FROM audit_logs').all();

      db.exec(`CREATE TRIGGER ignore_sale_status
        BEFORE UPDATE OF status ON sales
        BEGIN SELECT RAISE(IGNORE); END`);

      expect((await post(path + '/finalize')).status).toBe(500);
      expect(stock(db, id)).toBe(8);
      expect((await agent.get(path)).body.status).toBe('draft');
      expect(db.prepare('SELECT * FROM inventory_movements').all()).toEqual(movements);
      expect(db.prepare('SELECT * FROM audit_logs').all()).toEqual(audit);

      db.exec('DROP TRIGGER ignore_sale_status');

      expect((await post(path + '/finalize')).status).toBe(200);
      expect(stock(db, id)).toBe(5);
      expect((await agent.get(path)).body.status).toBe('finalized');
    } finally {
      db.close();
    }
  });

  it('serializes different sales competing for stock and fails closed with multiple businesses', async () => {
    const db = openDatabase(':memory:');
    try {
      const { agent, post, product, customer } = await fixture(db);
      const id = await product('FIN-RACE', 5);
      const create = () => post('/api/sales', {
        request_id: randomUUID(), customer_id: customer, items: [{ product_id: id, quantity: 4 }]
      });
      const first = await create();
      const second = await create();
      expect(first.status).toBe(201);
      expect(second.status).toBe(201);
      const results = await Promise.all([first, second].map(result => post(`/api/sales/${result.body.id}/finalize`)));
      expect(results.map(result => result.status).sort()).toEqual([200, 409]);
      expect(stock(db, id)).toBe(1);
      expect((await agent.get('/api/sales?status=finalized')).body.total).toBe(1);

      db.prepare('INSERT INTO businesses (id, name, created_at) VALUES (?, ?, ?)').run(
        randomUUID(), 'Synthetic foreign business', new Date().toISOString()
      );
      expect((await agent.get('/api/sales')).status).toBe(500);
      expect((await agent.get('/api/invoices')).status).toBe(500);
      expect((await post(`/api/sales/${first.body.id}/cancel`)).status).toBe(500);
      expect(stock(db, id)).toBe(1);
    } finally {
      db.close();
    }
  });

});
