import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { DatabaseSync } from 'node:sqlite';
import { createApp } from '../../src/server/app';
import { openDatabase } from '../../src/server/database/index';

const origin = 'http://127.0.0.1:5173';
const credentials = { email: 'dash-admin@example.test', password: 'Synthetic-Dashboard-Password-2026' };

describe('Dashboard API', () => {
  let db: DatabaseSync;
  let app: ReturnType<typeof createApp>;
  beforeEach(() => { db = openDatabase(':memory:'); app = createApp(db); });
  afterEach(() => db.close());

  async function login() {
    expect((await request(app).post('/api/auth/setup').set('Origin', origin).send(credentials)).status).toBe(201);
    const agent = request.agent(app);
    const r = await agent.post('/api/auth/login').set('Origin', origin).send(credentials);
    expect(r.status).toBe(200);
    return { agent, csrf: String(r.body.csrfToken) };
  }
  async function configure(agent: ReturnType<typeof request.agent>, csrf: string) {
    expect((await agent.put('/api/business').set('Origin', origin).set('x-csrf-token', csrf)
      .send({ name: 'Synthetic Dashboard Business' })).status).toBe(200);
  }
  async function customer(agent: ReturnType<typeof request.agent>, csrf: string, name = 'Dash Customer') {
    const r = await agent.post('/api/customers').set('Origin', origin).set('x-csrf-token', csrf).send({ type: 'individual', name });
    expect(r.status).toBe(201); return r.body.id as string;
  }
  async function contact(agent: ReturnType<typeof request.agent>, csrf: string, customer_id: string, name: string) {
    const r = await agent.post('/api/contacts').set('Origin', origin).set('x-csrf-token', csrf).send({ customer_id, name });
    expect(r.status).toBe(201); return r.body.id as string;
  }
  async function deal(agent: ReturnType<typeof request.agent>, csrf: string, body: Record<string, unknown>) {
    const r = await agent.post('/api/deals').set('Origin', origin).set('x-csrf-token', csrf).send({
      title: 'Dash deal', amount_minor: 1000, currency: 'USD', ...body
    });
    expect(r.status).toBe(201); return r.body.id as string;
  }
  async function activity(agent: ReturnType<typeof request.agent>, csrf: string, body: Record<string, unknown>) {
    const r = await agent.post('/api/activities').set('Origin', origin).set('x-csrf-token', csrf).send({
      type: 'task', title: 'Dash activity', ...body
    });
    expect(r.status).toBe(201); return r.body.id as string;
  }

  it('requires authentication', async () => {
    expect((await request(app).get('/api/dashboard')).status).toBe(401);
  });

  it('reports 400 when business is not configured', async () => {
    const { agent } = await login();
    expect((await agent.get('/api/dashboard')).status).toBe(400);
  });

  it('returns zeros on a fresh configured business', async () => {
    const { agent, csrf } = await login(); await configure(agent, csrf);
    const r = await agent.get('/api/dashboard');
    expect(r.status).toBe(200);
    expect(r.body.customers).toEqual({ active: 0, activeContacts: 0 });
    expect(r.body.leads.total).toBe(0);
    expect(r.body.deals.total).toBe(0);
    expect(r.body.pipeline.byCurrency).toEqual([]);
    expect(r.body.pipeline.wonByCurrency).toEqual([]);
    expect(r.body.activities).toEqual({ total: 0, byStatus: { planned: 0, completed: 0, cancelled: 0 }, overdue: 0 });
    expect(r.body.upcomingFollowUps).toEqual([]);
    expect(r.body.recentActivities).toEqual([]);
  });

  it('counts active customers and contacts; archived parents and archived contacts are excluded', async () => {
    const { agent, csrf } = await login(); await configure(agent, csrf);
    const c1 = await customer(agent, csrf, 'Active 1');
    const c2 = await customer(agent, csrf, 'Active 2');
    const c3 = await customer(agent, csrf, 'Archived parent');
    await contact(agent, csrf, c1, 'C1-A');
    await contact(agent, csrf, c1, 'C1-B');
    await contact(agent, csrf, c2, 'C2-A');
    const archivedOnActive = await contact(agent, csrf, c2, 'C2-Archived');
    expect((await agent.post(`/api/contacts/${archivedOnActive}/archive`).set('Origin', origin).set('x-csrf-token', csrf).send({})).status).toBe(200);
    const archivedWithArchivedParent = await contact(agent, csrf, c3, 'C3-A');
    expect((await agent.post(`/api/contacts/${archivedWithArchivedParent}/archive`).set('Origin', origin).set('x-csrf-token', csrf).send({})).status).toBe(200);
    expect((await agent.post(`/api/customers/${c3}/archive`).set('Origin', origin).set('x-csrf-token', csrf).send({})).status).toBe(200);

    const r = await agent.get('/api/dashboard');
    expect(r.status).toBe(200);
    expect(r.body.customers.active).toBe(2);
    expect(r.body.customers.activeContacts).toBe(3);
  });

  it('groups leads and deals by status correctly', async () => {
    const { agent, csrf } = await login(); await configure(agent, csrf);
    for (const status of ['new', 'new', 'contacted', 'qualified', 'converted', 'lost']) {
      expect((await agent.post('/api/leads').set('Origin', origin).set('x-csrf-token', csrf)
        .send({ title: `Lead ${status}`, status })).status).toBe(201);
    }
    await deal(agent, csrf, { title: 'Open A', status: 'open' });
    await deal(agent, csrf, { title: 'Won A', status: 'won' });
    await deal(agent, csrf, { title: 'Lost A', status: 'lost' });

    const r = await agent.get('/api/dashboard');
    expect(r.body.leads.total).toBe(6);
    expect(r.body.leads.byStatus).toEqual({ new: 2, contacted: 1, qualified: 1, converted: 1, lost: 1 });
    expect(r.body.deals.total).toBe(3);
    expect(r.body.deals.byStatus).toEqual({ open: 1, won: 1, lost: 1 });
  });

  it('aggregates open and won pipeline totals per currency and never combines currencies', async () => {
    const { agent, csrf } = await login(); await configure(agent, csrf);
    await deal(agent, csrf, { title: 'USD open 1', amount_minor: 10000, currency: 'USD', status: 'open' });
    await deal(agent, csrf, { title: 'USD open 2', amount_minor: 5000, currency: 'USD', status: 'open' });
    await deal(agent, csrf, { title: 'UGX open', amount_minor: 250000, currency: 'UGX', status: 'open' });
    await deal(agent, csrf, { title: 'USD won', amount_minor: 30000, currency: 'USD', status: 'won' });
    await deal(agent, csrf, { title: 'KWD won', amount_minor: 7500, currency: 'KWD', status: 'won' });

    const r = await agent.get('/api/dashboard');
    expect(r.status).toBe(200);
    const usdOpen = r.body.pipeline.byCurrency.find((b: { currency: string }) => b.currency === 'USD');
    const ugxOpen = r.body.pipeline.byCurrency.find((b: { currency: string }) => b.currency === 'UGX');
    expect(usdOpen).toEqual({ currency: 'USD', count: 2, total_minor: 15000, total_major: '150.00', overflow: false });
    expect(ugxOpen).toEqual({ currency: 'UGX', count: 1, total_minor: 250000, total_major: '250000', overflow: false });
    expect(r.body.pipeline.byCurrency).toHaveLength(2);

    const usdWon = r.body.pipeline.wonByCurrency.find((b: { currency: string }) => b.currency === 'USD');
    const kwdWon = r.body.pipeline.wonByCurrency.find((b: { currency: string }) => b.currency === 'KWD');
    expect(usdWon).toEqual({ currency: 'USD', count: 1, total_minor: 30000, total_major: '300.00', overflow: false });
    expect(kwdWon).toEqual({ currency: 'KWD', count: 1, total_minor: 7500, total_major: '7.500', overflow: false });
    expect(r.body.pipeline.wonByCurrency).toHaveLength(2);
  });

  it('does not silently lose precision when a combined minor-unit total exceeds Number.MAX_SAFE_INTEGER', async () => {
    const { agent, csrf } = await login(); await configure(agent, csrf);
    const maxSafe = Number.MAX_SAFE_INTEGER;
    await deal(agent, csrf, { title: 'Big USD A', amount_minor: maxSafe, currency: 'USD', status: 'open' });
    await deal(agent, csrf, { title: 'Big USD B', amount_minor: maxSafe, currency: 'USD', status: 'open' });

    const r = await agent.get('/api/dashboard');
    expect(r.status).toBe(200);
    const usd = r.body.pipeline.byCurrency.find((b: { currency: string }) => b.currency === 'USD');
    expect(usd.overflow).toBe(true);
    expect(usd.total_minor).toBeNull();
    const big = BigInt(maxSafe) * 2n;
    const whole = (big / 100n).toString();
    const frac = (big % 100n).toString().padStart(2, '0');
    expect(usd.total_major).toBe(`${whole}.${frac}`);
    expect(usd.count).toBe(2);
  });

  it('returns exact total_minor when per-currency sum equals Number.MAX_SAFE_INTEGER', async () => {
    const { agent, csrf } = await login(); await configure(agent, csrf);
    const maxSafe = Number.MAX_SAFE_INTEGER;
    await deal(agent, csrf, { title: 'Max single USD', amount_minor: maxSafe, currency: 'USD', status: 'open' });
    const r = await agent.get('/api/dashboard');
    expect(r.status).toBe(200);
    const usd = r.body.pipeline.byCurrency.find((b: { currency: string }) => b.currency === 'USD');
    expect(usd.overflow).toBe(false);
    expect(usd.total_minor).toBe(maxSafe);
    expect(usd.total_major).toBe('90071992547409.91');
    expect(usd.count).toBe(1);
  });

  it('preserves precision for a legacy row whose amount_minor exceeds Number.MAX_SAFE_INTEGER', async () => {
    const { agent, csrf } = await login(); await configure(agent, csrf);
    const businessRow = db.prepare('SELECT id FROM businesses LIMIT 1').get() as { id: string };
    const businessId = businessRow.id;
    const bigAmount = '9007199254740993';
    db.prepare(`INSERT INTO deals
      (id, business_id, title, amount_minor, currency, status, archived, created_at, updated_at)
      VALUES ('00000000-0000-4000-8000-000000000b01', ?, 'Legacy beyond-safe USD', CAST(? AS INTEGER), 'USD', 'open', 0, ?, ?)`)
      .run(businessId, bigAmount, new Date().toISOString(), new Date().toISOString());
    const r = await agent.get('/api/dashboard');
    expect(r.status).toBe(200);
    const usd = r.body.pipeline.byCurrency.find((b: { currency: string }) => b.currency === 'USD');
    expect(usd).toBeDefined();
    expect(usd.overflow).toBe(true);
    expect(usd.total_minor).toBeNull();
    expect(usd.total_major).toBe('90071992547409.93');
    expect(usd.count).toBe(1);
  });

  it('counts planned, completed, cancelled and overdue activities, and lists upcoming and recent', async () => {
    const { agent, csrf } = await login(); await configure(agent, csrf);
    const cid = await customer(agent, csrf);
    const past = new Date(Date.now() - 3_600_000).toISOString();
    const future1 = new Date(Date.now() + 3_600_000).toISOString();
    const future2 = new Date(Date.now() + 7_200_000).toISOString();

    await activity(agent, csrf, { title: 'Overdue A', customer_id: cid, due_at: past });
    await activity(agent, csrf, { title: 'Upcoming A', customer_id: cid, due_at: future1 });
    await activity(agent, csrf, { title: 'Upcoming B', customer_id: cid, due_at: future2 });
    await activity(agent, csrf, { title: 'Complete', customer_id: cid, status: 'completed' });
    await activity(agent, csrf, { title: 'Cancel', customer_id: cid, status: 'cancelled' });

    const r = await agent.get('/api/dashboard');
    expect(r.body.activities.total).toBe(5);
    expect(r.body.activities.byStatus).toEqual({ planned: 3, completed: 1, cancelled: 1 });
    expect(r.body.activities.overdue).toBe(1);

    expect(r.body.upcomingFollowUps).toHaveLength(2);
    expect(r.body.upcomingFollowUps[0].title).toBe('Upcoming A');
    expect(r.body.upcomingFollowUps[1].title).toBe('Upcoming B');

    expect(r.body.recentActivities).toHaveLength(5);
    expect(r.body.recentActivities[0].created_at >= r.body.recentActivities[4].created_at).toBe(true);
  });

  it('rejects dashboard access when business configuration is ambiguous', async () => {
    const { agent, csrf } = await login(); await configure(agent, csrf);
    const cid = await customer(agent, csrf, 'Owned customer');
    await deal(agent, csrf, { title: 'Owned deal', customer_id: cid, status: 'open', amount_minor: 100, currency: 'USD' });

    db.prepare(`INSERT INTO businesses (id, name, created_at) VALUES (?, ?, ?)`)
      .run('other-business', 'Other Synthetic', new Date().toISOString());
    const foreignCustomer = '00000000-0000-4000-8000-000000000888';
    db.prepare(`INSERT INTO customers (id, business_id, type, name, archived, created_at)
      VALUES (?, 'other-business', 'individual', 'Foreign customer', 0, ?)`)
      .run(foreignCustomer, new Date().toISOString());
    const foreignDeal = '00000000-0000-4000-8000-000000000889';
    db.prepare(`INSERT INTO deals (id, business_id, customer_id, title, amount_minor, currency, status, archived, created_at, updated_at)
      VALUES (?, 'other-business', ?, 'Foreign deal', 999999, 'USD', 'open', 0, ?, ?)`)
      .run(foreignDeal, foreignCustomer, new Date().toISOString(), new Date().toISOString());

    const r = await agent.get('/api/dashboard');
    expect(r.status).toBe(500);
    expect(r.body).toEqual({
      error: 'Invalid single-business configuration'
    });
  });

  it('returns empty inventory indicators for a fresh business', async () => {
    const { agent, csrf } = await login();
    await configure(agent, csrf);

    const response = await agent.get('/api/dashboard');

    expect(response.status).toBe(200);
    expect(response.body.inventory).toEqual({
      activeProducts: 0,
      lowStock: 0,
      outOfStock: 0,
      lowStockProducts: []
    });
  });

  it('updates inventory alerts after stock movements and excludes archived products', async () => {
    const { agent, csrf } = await login();
    await configure(agent, csrf);

    async function createProduct(sku: string) {
      const response = await agent.post('/api/products')
        .set('Origin', origin)
        .set('x-csrf-token', csrf)
        .send({
          name: `Synthetic ${sku}`,
          sku,
          price_minor: 5000,
          cost_minor: 3000,
          currency: 'USD',
          low_stock_threshold: 5
        });

      expect(response.status).toBe(201);
      return response.body.id as string;
    }

    async function move(id: string, type: string, quantity: number) {
      const response = await agent.post('/api/inventory/movements')
        .set('Origin', origin)
        .set('x-csrf-token', csrf)
        .send({
          product_id: id,
          movement_type: type,
          quantity,
          reason: 'Synthetic dashboard stock test'
        });

      expect(response.status).toBe(201);
    }

    const empty = await createProduct('DASH-EMPTY');
    const low = await createProduct('DASH-LOW');
    const healthy = await createProduct('DASH-HEALTHY');
    const archived = await createProduct('DASH-ARCHIVED');

    await move(low, 'in', 5);
    await move(healthy, 'in', 10);

    expect((await agent.post(`/api/products/${archived}/archive`)
      .set('Origin', origin)
      .set('x-csrf-token', csrf)
      .send({})).status).toBe(200);

    const first = await agent.get('/api/dashboard');

    expect(first.status).toBe(200);
    expect(first.body.inventory).toMatchObject({
      activeProducts: 3,
      lowStock: 2,
      outOfStock: 1
    });

    expect(first.body.inventory.lowStockProducts.map(
      (row: { id: string }) => row.id
    )).toEqual([empty, low]);

    await move(empty, 'in', 20);
    await move(low, 'in', 1);
    await move(healthy, 'out', 10);

    const updated = await agent.get('/api/dashboard');

    expect(updated.status).toBe(200);
    expect(updated.body.inventory).toMatchObject({
      activeProducts: 3,
      lowStock: 1,
      outOfStock: 1
    });

    expect(updated.body.inventory.lowStockProducts.map(
      (row: { id: string }) => row.id
    )).toEqual([healthy]);
  });

  it('limits alert rows without reducing totals and hides internal costs from sales', async () => {
    const { agent, csrf } = await login();
    await configure(agent, csrf);

    for (let index = 0; index < 12; index += 1) {
      const sku = `ALERT-${String(index).padStart(2, '0')}`;

      const response = await agent.post('/api/products')
        .set('Origin', origin)
        .set('x-csrf-token', csrf)
        .send({
          name: sku,
          sku,
          price_minor: 5000,
          cost_minor: 3000,
          currency: 'USD',
          low_stock_threshold: 5
        });

      expect(response.status).toBe(201);
    }

    db.exec("UPDATE users SET role = 'sales'");

    const response = await agent.get('/api/dashboard');

    expect(response.status).toBe(200);
    expect(response.body.inventory).toMatchObject({
      activeProducts: 12,
      lowStock: 12,
      outOfStock: 12
    });

    const alerts = response.body.inventory.lowStockProducts;
    expect(alerts).toHaveLength(10);

    expect(alerts.map((row: { sku: string }) => row.sku))
      .toEqual(Array.from({ length: 10 }, (_, index) =>
        `ALERT-${String(index).padStart(2, '0')}`));

    for (const alert of alerts) {
      expect(Object.keys(alert).sort()).toEqual([
        'id', 'low_stock_threshold', 'name',
        'sku', 'stock_quantity', 'unit'
      ]);
    }
  });
});
