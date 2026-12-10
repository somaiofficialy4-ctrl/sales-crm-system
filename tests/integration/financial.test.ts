import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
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

async function issuedInvoice(context: Awaited<ReturnType<typeof fixture>>, date = '2020-01-15') {
  const product = await context.product('CASH-' + randomUUID(), 2);
  const sale = await context.post('/api/sales', {
    request_id: randomUUID(), customer_id: context.customer, items: [{ product_id: product, quantity: 1 }]
  });
  expect(sale.status).toBe(201);
  expect((await context.post(`/api/sales/${sale.body.id}/finalize`)).status).toBe(200);
  const invoice = await context.post('/api/invoices', { sale_id: sale.body.id, issue_date: date, due_date: date });
  expect(invoice.status).toBe(201);
  expect((await context.post(`/api/invoices/${invoice.body.id}/issue`)).status).toBe(200);
  return { invoice: String(invoice.body.id), sale: String(sale.body.id) };
}

const today = () => new Date().toISOString().slice(0, 10);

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
        expect(migrated.prepare('PRAGMA user_version').get()?.user_version).toBe(8);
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

describe('Payments, expenses and reports', () => {
  it('rolls back V8 on a conflicting table and preserves a real V7 sale and invoice on retry', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'sales-crm-cash-'));
    const path = join(directory, 'synthetic.sqlite');
    try {
      const legacy = new DatabaseSync(path);
      legacy.exec(readFileSync(new URL('../fixtures/schema-v5.sql', import.meta.url), 'utf8'));
      legacy.exec('CREATE TABLE expenses (marker TEXT)');
      legacy.close();

      expect(() => openDatabase(path)).toThrow('table expenses already exists');
      const after = new DatabaseSync(path);
      let keys: Awaited<ReturnType<typeof issuedInvoice>>;
      try {
        after.exec('PRAGMA foreign_keys = ON; PRAGMA recursive_triggers = ON');
        expect(after.prepare('PRAGMA user_version').get()?.user_version).toBe(7);
        expect(after.prepare("SELECT 1 FROM sqlite_master WHERE name = 'payments'").get()).toBeUndefined();
        keys = await issuedInvoice(await fixture(after));
        after.exec('DROP TABLE expenses');
      } finally {
        after.close();
      }
      const migrated = openDatabase(path);
      try {
        expect(migrated.prepare('PRAGMA user_version').get()?.user_version).toBe(8);
        expect(migrated.prepare('SELECT status FROM sales WHERE id = ?').get(keys.sale)?.status).toBe('finalized');
        expect(migrated.prepare('SELECT status FROM invoices WHERE id = ?').get(keys.invoice)?.status).toBe('issued');
        expect(migrated.prepare('SELECT outstanding_minor FROM invoice_balances WHERE id = ?').get(keys.invoice)?.outstanding_minor).toBe(1000);
        expect(migrated.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
      } finally {
        migrated.close();
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('enforces exact payment balances, concurrent payments, idempotency and cancellation restrictions', async () => {
    const db = openDatabase(':memory:');
    try {
      const context = await fixture(db);
      const { app, agent, post } = context;
      const { invoice, sale } = await issuedInvoice(context);
      const payment = { request_id: randomUUID(), invoice_id: invoice, amount_minor: 400,
        currency: 'USD', entry_date: '2020-01-15', method: 'cash', reference: 'TEST-RECEIPT' };
      const invoicePath = '/api/invoices/' + invoice;
      const state = async () => (await agent.get(invoicePath)).body;
      expect(await state()).toMatchObject({ payment_status: 'unpaid', outstanding_minor: 1000 });
      expect((await request(app).get('/api/payments')).status).toBe(401);
      expect((await agent.post('/api/payments').set('Origin', origin).send(payment)).status).toBe(403);
      expect((await post('/api/payments', { ...payment, currency: 'EUR' })).status).toBe(400);
      expect((await post('/api/payments', { ...payment, amount_minor: Number.MAX_SAFE_INTEGER + 1 })).status).toBe(400);
      expect((await post('/api/payments', { ...payment, entry_date: '2020-01-14' })).status).toBe(400);

      const first = await post('/api/payments', payment);
      expect(first.status).toBe(201);
      expect((await post('/api/payments', payment)).body.id).toBe(first.body.id);
      expect((await post('/api/payments', { ...payment, amount_minor: 401 })).status).toBe(409);
      expect((await post('/api/payments', { ...payment, request_id: randomUUID() })).status).toBe(409);
      expect(await state()).toMatchObject({ payment_status: 'partial', paid_minor: 400, outstanding_minor: 600 });

      const competing = await Promise.all(['ONE', 'TWO'].map(reference => post('/api/payments', {
        ...payment, request_id: randomUUID(), amount_minor: 600, reference
      })));
      expect(competing.map(response => response.status).sort()).toEqual([201, 409]);
      expect(await state()).toMatchObject({ payment_status: 'paid', paid_minor: 1000, outstanding_minor: 0 });
      expect((await agent.get('/api/payments?search=TEST-RECEIPT&status=posted&limit=1')).body.total).toBe(1);
      expect((await post(invoicePath + '/cancel')).status).toBe(409);
      expect((await post(`/api/sales/${sale}/cancel`)).status).toBe(409);
      const reason = { reason: 'Synthetic correction' };
      const reversal = '/api/payments/' + first.body.id + '/reverse';
      expect((await post(reversal, reason)).status).toBe(200);
      expect((await post(reversal, reason)).status).toBe(200);
      expect((await post(reversal, { reason: 'Different reason' })).status).toBe(409);
      expect(await state()).toMatchObject({ payment_status: 'partial', outstanding_minor: 400 });

      const other = competing.find(response => response.status === 201);
      expect((await post('/api/payments/' + other?.body.id + '/reverse', reason)).status).toBe(200);
      expect((await post(invoicePath + '/cancel')).status).toBe(200);
      expect((await post(`/api/sales/${sale}/cancel`)).status).toBe(200);
      expect((await agent.get('/api/payments?status=reversed')).body.total).toBe(2);
      expect(() => db.exec('DELETE FROM payments')).toThrow('Posted financial entries cannot be deleted');
    } finally {
      db.close();
    }
  });

  it('rolls back ignored payment writes and ignored or failed audit events', async () => {
    const db = openDatabase(':memory:');
    try {
      const context = await fixture(db);
      const { agent, post } = context;
      const { invoice } = await issuedInvoice(context);
      const draft = { request_id: randomUUID(), invoice_id: invoice, amount_minor: 100,
        currency: 'USD', entry_date: today(), method: 'bank_transfer' };
      db.exec('CREATE TRIGGER ignore_cash BEFORE INSERT ON payments BEGIN SELECT RAISE(IGNORE); END');
      expect((await post('/api/payments', draft)).status).toBe(500);
      db.exec(`DROP TRIGGER ignore_cash;
        CREATE TRIGGER ignore_cash_audit BEFORE INSERT ON audit_logs
        WHEN NEW.event = 'payment_recorded' BEGIN SELECT RAISE(IGNORE); END`);
      expect((await post('/api/payments', draft)).status).toBe(500);
      expect((await agent.get('/api/payments')).body.total).toBe(0);
      expect((await agent.get('/api/invoices/' + invoice)).body.outstanding_minor).toBe(1000);
      db.exec('DROP TRIGGER ignore_cash_audit');
      expect((await post('/api/payments', draft)).status).toBe(201);

      const reverse = `/api/payments/${draft.request_id}/reverse`;
      const reason = { reason: 'Synthetic correction' };
      db.exec('CREATE TRIGGER ignore_reversal BEFORE UPDATE ON payments BEGIN SELECT RAISE(IGNORE); END');
      expect((await post(reverse, reason)).status).toBe(500);
      db.exec(`DROP TRIGGER ignore_reversal;
        CREATE TRIGGER fail_reversal_audit BEFORE INSERT ON audit_logs
        WHEN NEW.event = 'payment_reversed' BEGIN SELECT RAISE(ABORT, 'Synthetic audit failure'); END`);
      expect((await post(reverse, reason)).status).toBe(500);
      expect((await agent.get('/api/payments/' + draft.request_id)).body.reversed_at).toBeNull();
      expect((await agent.get('/api/invoices/' + invoice)).body.outstanding_minor).toBe(900);
    } finally {
      db.close();
    }
  });

  it('preserves expense snapshots, separates currencies and reversal dates, and sanitizes CSV', async () => {
    const db = openDatabase(':memory:');
    try {
      const context = await fixture(db);
      const { agent, post } = context;
      const date = '2020-01-15';
      const { invoice } = await issuedInvoice(context, date);
      const category = await post('/api/expense-categories', { request_id: randomUUID(), name: '=1+1' });
      expect(category.status).toBe(201);
      const categoryId = category.body.id;
      const expense = { request_id: randomUUID(), category_id: categoryId, currency: 'USD',
        amount_minor: 250, entry_date: date, method: 'cash', description: 'Synthetic supplies' };
      expect((await post('/api/expenses', expense)).status).toBe(201);
      expect((await post('/api/expenses', expense)).status).toBe(200);
      expect((await post('/api/expenses', { ...expense, request_id: randomUUID(),
        amount_minor: Number.MAX_SAFE_INTEGER, currency: 'EUR' })).status).toBe(201);
      expect((await post('/api/expenses', { ...expense, request_id: randomUUID(),
        amount_minor: Number.MAX_SAFE_INTEGER, currency: 'EUR' })).status).toBe(201);
      expect((await post('/api/payments', { request_id: randomUUID(), invoice_id: invoice,
        amount_minor: 600, currency: 'USD', method: 'cash', entry_date: date })).status).toBe(201);

      const token = (await agent.get('/api/auth/me')).body.csrfToken;
      expect((await agent.put('/api/expense-categories/' + categoryId).set('Origin', origin)
        .set('X-CSRF-Token', token).send({ name: 'Renamed supplies' })).status).toBe(200);
      expect((await post('/api/expense-categories/' + categoryId + '/archive')).status).toBe(200);
      expect((await post('/api/expenses', { ...expense, request_id: randomUUID() })).status).toBe(409);
      expect((await agent.get('/api/expenses/' + expense.request_id)).body.category_name).toBe('=1+1');
      expect((await post(`/api/expenses/${expense.request_id}/reverse`, { reason: 'Correction after posting' })).status).toBe(200);

      const query = `?start=${date}&end=${date}`;
      const report = await agent.get('/api/reports' + query);
      expect(report.status).toBe(200);
      expect(report.body.currencies).toMatchObject([
        { currency: 'EUR', totals: { expenses: (2n * BigInt(Number.MAX_SAFE_INTEGER)).toString() } },
        { currency: 'USD', totals: { invoices: '1000', received: '600', outstanding: '400',
          expenses: '250', expense_reversals: '0', cash_flow: '350' } }
      ]);
      const current = await agent.get(`/api/reports?start=${today()}&end=${today()}`);
      expect(current.body.currencies.find((row: { currency: string }) => row.currency === 'USD').totals)
        .toMatchObject({ sales: '1000', expenses: '0', expense_reversals: '250', cash_flow: '250' });
      const csv = await agent.get('/api/reports/export' + query);
      expect(csv.status).toBe(200);
      expect(csv.headers['content-disposition']).toContain('financial-report.csv');
      expect(csv.text).toContain(`"'=1+1"`);
      expect(csv.text).not.toContain(',"=1+1",');
      expect(csv.text).toContain('"Net recorded cash flow",3.50');
      expect((await agent.get('/api/reports?start=2020-01-01&end=2024-01-01')).status).toBe(400);
    } finally {
      db.close();
    }
  });

  it('restricts cash registers and reports by role and fails closed on ambiguous businesses', async () => {
    const db = openDatabase(':memory:');
    try {
      const { agent, post } = await fixture(db);
      const report = `/api/reports?start=${today()}&end=${today()}`;
      db.exec("UPDATE users SET role = 'sales'");
      for (const path of ['/api/payments', '/api/expenses', '/api/expense-categories', report]) {
        expect((await agent.get(path)).status).toBe(403);
      }
      expect((await post('/api/payments', {})).status).toBe(403);
      expect((await post('/api/expenses', {})).status).toBe(403);
      expect((await agent.get('/api/dashboard')).body.financial.cash).toBeNull();
      db.exec("UPDATE users SET role = 'manager'");
      expect((await agent.get(report)).status).toBe(200);
      db.prepare('INSERT INTO businesses (id, name, created_at) VALUES (?, ?, ?)')
        .run(randomUUID(), 'Other synthetic business', new Date().toISOString());
      expect((await agent.get(report)).status).toBe(500);
      expect((await post('/api/expenses', {})).status).toBe(500);
    } finally {
      db.close();
    }
  });

  it('keeps stock and the sale draft intact when the inventory ledger balance is inconsistent', async () => {
    const db = openDatabase(':memory:');
    try {
      const { agent, post, product, customer } = await fixture(db);
      const id = await product('MISMATCH', 3);
      const sale = await post('/api/sales', { request_id: randomUUID(), customer_id: customer,
        items: [{ product_id: id, quantity: 1 }] });
      expect(sale.status).toBe(201);
      const path = '/api/sales/' + sale.body.id;
      const prepare = db.prepare.bind(db);
      const spy = vi.spyOn(db, 'prepare').mockImplementation(sql => {
        const statement = prepare(sql);
        if (sql.includes('SELECT ledger_seq, quantity_after FROM inventory_movements')) {
          vi.spyOn(statement, 'get').mockReturnValue({ ledger_seq: 1, quantity_after: 2 });
        }
        return statement;
      });
      try {
        expect((await post(path + '/finalize')).status).toBe(500);
      } finally {
        spy.mockRestore();
      }
      expect(stock(db, id)).toBe(3);
      expect(db.prepare('SELECT COUNT(*) AS total FROM inventory_movements').get()?.total).toBe(1);
      expect((await agent.get(path)).body.status).toBe('draft');
    } finally {
      db.close();
    }
  });
});
