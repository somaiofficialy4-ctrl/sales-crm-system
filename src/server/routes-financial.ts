import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import type { Express, Request, Response } from 'express';
import { z } from 'zod';
import { currencyCodeSet } from '../shared/currency';

type Session = { id: string; role: string; csrf_token: string };
type Stock = { productId: string; businessId: string; actor: string; delta: bigint; reason: string; now: string };
type Dependencies = {
  getSession: (req: Request) => Session | undefined;
  businessId: () => string | undefined;
  audit: (actor: string, event: string) => void;
  moveStock: (stock: Stock) => void;
};

export class FinancialError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

const max = BigInt(Number.MAX_SAFE_INTEGER);
const uuid = z.string().uuid();
const minor = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const empty = z.object({}).strict();
const day = z.iso.date();
const saleDraft = z.object({
  request_id: uuid,
  customer_id: uuid,
  items: z.array(z.object({
    product_id: uuid,
    quantity: minor.min(1),
    discount_minor: minor.default(0),
    tax_minor: minor.default(0)
  }).strict()).min(1).max(30)
}).strict().refine(value => new Set(value.items.map(item => item.product_id)).size === value.items.length);
const invoiceDraft = z.object({
  sale_id: uuid,
  issue_date: day,
  due_date: day
}).strict().refine(value => value.due_date >= value.issue_date);
const listQuery = z.object({
  search: z.string().trim().max(255).default(''),
  status: z.enum(['draft', 'finalized', 'issued', 'cancelled']).optional(),
  invoiceEligible: z.literal('1').optional(),
  page: z.string().regex(/^[1-9]\d*$/).transform(Number).pipe(minor.min(1)).default(1),
  limit: z.string().regex(/^[1-9]\d*$/).transform(Number).pipe(minor.min(1).max(100)).default(20)
}).strict();

const totals = 'subtotal_minor, discount_minor, tax_minor, total_minor';
const lineColumns = `product_id, product_name, sku, unit, quantity, price_minor, ${totals}`;
const contactColumns = 'customer_name, customer_email, customer_phone, customer_address';
const projection = `id, reference, customer_id, ${contactColumns}, currency, status,
  created_at, activated_at, cancelled_at, ${totals}`;

function validate<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) throw new FinancialError(400, 'Invalid financial request');
  return result.data;
}

function checkAmount(value: bigint) {
  if (value < 0n || value > max) throw new FinancialError(400, 'Financial amount exceeds the allowed range');
  return Number(value);
}

export function financialRoute(db: DatabaseSync, deps: Pick<Dependencies, 'getSession' | 'businessId'>) {
  function scope(req: Request, mode: 'read' | 'draft' | 'manage' | 'finance') {
    const session = deps.getSession(req);
    if (!session) throw new FinancialError(401, 'Not authenticated');
    if ((mode === 'manage' || mode === 'finance') && session.role !== 'admin' && session.role !== 'manager') {
      throw new FinancialError(403, 'Forbidden');
    }
    if ((mode === 'manage' || mode === 'draft') && req.get('x-csrf-token') !== session.csrf_token) {
      throw new FinancialError(403, 'Invalid CSRF token');
    }
    const business = deps.businessId();
    if (!business) throw new FinancialError(400, 'Business not configured');
    return { session, business };
  }

  function route(mode: 'read' | 'draft' | 'manage' | 'finance', run: (
    req: Request, res: Response, context: ReturnType<typeof scope>
  ) => { status?: number; body: unknown; csv?: string }) {
    return (req: Request, res: Response) => {
      let writing = false;
      try {
        const context = scope(req, mode);
        if (mode === 'manage' || mode === 'draft') {
          db.exec('BEGIN IMMEDIATE');
          writing = true;
          if (deps.businessId() !== context.business) throw new FinancialError(409, 'Business configuration changed');
        }
        const result = run(req, res, context);
        if (writing) {
          db.exec('COMMIT');
          writing = false;
        }
        if (result.csv !== undefined) {
          res.attachment('financial-report.csv').type('text/csv').send(result.csv);
        } else {
          res.status(result.status ?? 200).json(result.body);
        }
      } catch (error) {
        if (writing) db.exec('ROLLBACK');
        if (!(error instanceof FinancialError)) throw error;
        res.status(error.status).json({ error: error.message });
      }
    };
  }

  return route;
}

export function registerFinancialRoutes(app: Express, db: DatabaseSync, deps: Dependencies) {
  const route = financialRoute(db, deps);

  for (const invoice of [false, true]) {
    const table = invoice ? 'invoices' : 'sales';
    const lines = invoice ? 'invoice_items' : 'sale_items';
    const active = invoice ? 'issued' : 'finalized';
    const action = invoice ? 'issue' : 'finalize';
    const prefix = `/api/${table}`;
    const fields = invoice
      ? `${projection}, sale_id, business_name, business_email, business_phone, business_address, issue_date, due_date,
        (SELECT b.paid_minor FROM invoice_balances b WHERE b.id = invoices.id) AS paid_minor,
        (SELECT b.outstanding_minor FROM invoice_balances b WHERE b.id = invoices.id) AS outstanding_minor,
        (SELECT b.payment_status FROM invoice_balances b WHERE b.id = invoices.id) AS payment_status`
      : projection;

    app.get(prefix, route('read', (req, _res, { business }) => {
      const query = validate(listQuery, req.query);
      if (query.status && !['draft', active, 'cancelled'].includes(query.status)) {
        throw new FinancialError(400, 'Invalid status filter');
      }
      if (invoice && query.invoiceEligible) throw new FinancialError(400, 'Invalid invoice filter');
      const eligibility = query.invoiceEligible
        ? "AND status = 'finalized' AND NOT EXISTS (SELECT 1 FROM invoices WHERE sale_id = sales.id)"
        : '';
      const pattern = `%${query.search.replace(/[\\%_]/g, '\\$&')}%`;
      const filter = `business_id = ? AND (? IS NULL OR status = ?)
        AND (reference LIKE ? ESCAPE '\\' OR customer_name LIKE ? ESCAPE '\\') ${eligibility}`;
      const params = [business, query.status ?? null, query.status ?? null, pattern, pattern];
      const total = Number(db.prepare(`SELECT COUNT(*) AS total FROM ${table} WHERE ${filter}`).get(...params)?.total);
      const pageCount = Math.max(1, Math.ceil(total / query.limit));
      const page = Math.min(pageCount, query.page);
      const records = db.prepare(`
        SELECT ${fields} FROM ${table} WHERE ${filter}
        ORDER BY created_at DESC, id LIMIT ? OFFSET ?
      `).all(...params, query.limit, (page - 1) * query.limit);
      return { body: { records, total, page, pageCount } };
    }));

    app.get(`${prefix}/:id`, route('read', (req, _res, { business }) => {
      const id = validate(uuid, req.params.id);
      const document = db.prepare(`SELECT ${fields} FROM ${table} WHERE id = ? AND business_id = ?`).get(id, business);
      if (!document) throw new FinancialError(404, 'Record not found');
      const items = db.prepare(`SELECT ${lineColumns} FROM ${lines} WHERE document_id = ? AND business_id = ? ORDER BY sku, product_id`).all(id, business);
      return { body: { ...document, items } };
    }));

    for (const transition of [action, 'cancel']) {
      app.post(`${prefix}/:id/${transition}`, route('manage', (req, _res, { session, business }) => {
        validate(empty, req.body);
        const id = validate(uuid, req.params.id);
        const document = db.prepare(`SELECT status, reference FROM ${table} WHERE id = ? AND business_id = ?`).get(id, business);
        if (!document) throw new FinancialError(404, 'Record not found');

        const cancelling = transition === 'cancel';
        const nextStatus = cancelling ? 'cancelled' : active;
        if (document.status === nextStatus) return { body: { id, status: nextStatus } };
        if (document.status !== 'draft' && !(cancelling && document.status === active)) {
          throw new FinancialError(409, 'Invalid status transition');
        }
        if (invoice && cancelling && db.prepare(`
          SELECT 1 FROM payments WHERE invoice_id = ? AND business_id = ? AND reversed_at IS NULL
        `).get(id, business)) {
          throw new FinancialError(409, 'Reverse payments before cancelling the invoice');
        }
        if (!invoice && cancelling && db.prepare(`
          SELECT 1 FROM invoices WHERE sale_id = ? AND business_id = ? AND status <> 'cancelled'
        `).get(id, business)) {
          throw new FinancialError(409, 'Cancel the invoice before cancelling the sale');
        }

        const now = new Date().toISOString();
        if (!invoice && (!cancelling || document.status === active)) {
          const items = db.prepare('SELECT product_id, quantity FROM sale_items WHERE document_id = ? AND business_id = ?').all(id, business);
          for (const item of items) {
            deps.moveStock({
              productId: String(item.product_id), businessId: business, actor: session.id,
              delta: BigInt(Number(item.quantity)) * (cancelling ? 1n : -1n),
              reason: `Sale ${document.reference}${cancelling ? ' reversal' : ' finalization'}`,
              now
            });
            deps.audit(session.id, 'inventory_movement_created');
          }
        }
        const timestamp = cancelling ? 'cancelled_at' : 'activated_at';
        const updated = db.prepare(`UPDATE ${table} SET status = ?, ${timestamp} = ? WHERE id = ? AND business_id = ?`)
          .run(nextStatus, now, id, business);

        if (updated.changes !== 1) {
          throw new Error('Financial status update failed');
        }
        deps.audit(session.id, `${invoice ? 'invoice' : 'sale'}_${nextStatus}`);
        return { body: { id, status: nextStatus } };
      }));
    }
  }

  app.post('/api/sales', route('draft', (req, _res, { session, business }) => {
    const values = validate(saleDraft, req.body);
    const id = values.request_id;
    const hash = createHash('sha256').update(JSON.stringify(values)).digest('hex');
    const existing = db.prepare('SELECT created_by, request_hash FROM sales WHERE id = ? AND business_id = ?').get(id, business);
    if (existing) {
      if (existing.created_by !== session.id || existing.request_hash !== hash) {
        throw new FinancialError(409, 'Request identifier is already in use');
      }
      return { body: { id } };
    }

    const customer = db.prepare(`
      SELECT name, email, phone, address FROM customers WHERE id = ? AND business_id = ? AND archived = 0
    `).get(values.customer_id, business);
    if (!customer) throw new FinancialError(409, 'Select an active customer');

    const lookup = db.prepare(`
      SELECT name, sku, unit, currency, price_minor FROM products WHERE id = ? AND business_id = ? AND archived = 0
    `);
    let currency: string | undefined;
    const sums = [0n, 0n, 0n, 0n];
    const rows: SQLInputValue[][] = [];
    for (const item of values.items) {
      const product = lookup.get(item.product_id, business);
      if (!product) throw new FinancialError(409, 'Select active products');
      const productCurrency = String(product.currency);
      currency ??= productCurrency;
      if (currency !== productCurrency || !currencyCodeSet.has(currency)) {
        throw new FinancialError(400, 'All products must use the same supported currency');
      }
      const subtotal = BigInt(item.quantity) * BigInt(Number(product.price_minor));
      const discount = BigInt(item.discount_minor);
      const tax = BigInt(item.tax_minor);
      if (discount > subtotal) throw new FinancialError(400, 'Discount exceeds the line subtotal');
      const amounts = [subtotal, discount, tax, subtotal - discount + tax];
      amounts.forEach((amount, index) => { sums[index] += amount; });
      rows.push([id, business, currency, item.product_id, product.name, product.sku, product.unit,
        item.quantity, product.price_minor, ...amounts.map(checkAmount)]);
    }

    const insertedSale = db.prepare(`
      INSERT INTO sales (id, business_id, customer_id, reference, ${contactColumns},
        currency, created_by, created_at, line_count, ${totals}, request_hash)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, business, values.customer_id, `S-${id}`, customer.name, customer.email,
      customer.phone, customer.address, currency ?? null, session.id, new Date().toISOString(),
      rows.length, ...sums.map(checkAmount), hash);

    if (insertedSale.changes !== 1) {
      throw new Error('Sale insert failed');
    }

    const insert = db.prepare(`
      INSERT INTO sale_items (document_id, business_id, currency, ${lineColumns})
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const row of rows) {
      if (insert.run(...row).changes !== 1) {
        throw new Error('Sale line insert failed');
      }
    }

    deps.audit(session.id, 'sale_created');
    return { status: 201, body: { id } };
  }));

  app.post('/api/invoices', route('manage', (req, _res, { session, business }) => {
    const values = validate(invoiceDraft, req.body);
    const sale = db.prepare(`
      SELECT id, customer_id, status FROM sales WHERE id = ? AND business_id = ?
    `).get(values.sale_id, business);
    if (!sale) throw new FinancialError(404, 'Sale not found');

    const existing = db.prepare(`
      SELECT id, issue_date, due_date FROM invoices WHERE sale_id = ? AND business_id = ?
    `).get(values.sale_id, business);
    if (existing) {
      if (existing.issue_date !== values.issue_date || existing.due_date !== values.due_date) {
        throw new FinancialError(409, 'Sale already has an invoice');
      }
      return { body: { id: existing.id } };
    }
    if (sale.status !== 'finalized') throw new FinancialError(409, 'Invoice requires a finalized sale');

    const id = randomUUID();
    const insertedInvoice = db.prepare(`
      INSERT INTO invoices (id, business_id, sale_id, customer_id, reference, ${contactColumns},
        currency, created_by, created_at, line_count, ${totals},
        business_name, business_email, business_phone, business_address, issue_date, due_date)
      SELECT ?, s.business_id, s.id, s.customer_id, ?, c.name, c.email, c.phone, c.address,
        s.currency, ?, ?, s.line_count, s.subtotal_minor, s.discount_minor, s.tax_minor, s.total_minor,
        b.name, b.email, b.phone, b.address, ?, ?
      FROM sales s JOIN businesses b ON b.id = s.business_id
      JOIN customers c ON c.id = s.customer_id AND c.business_id = s.business_id
      WHERE s.id = ? AND s.business_id = ?
    `).run(id, `INV-${id}`, session.id, new Date().toISOString(), values.issue_date, values.due_date, values.sale_id, business);

    if (insertedInvoice.changes !== 1) {
      throw new Error('Invoice insert failed');
    }

    const insertedLines = db.prepare(`
      INSERT INTO invoice_items (document_id, business_id, currency, ${lineColumns})
      SELECT ?, business_id, currency, ${lineColumns}
      FROM sale_items WHERE document_id = ? AND business_id = ?
    `).run(id, values.sale_id, business);

    const expectedLines = db.prepare(`
      SELECT line_count FROM sales
      WHERE id = ? AND business_id = ?
    `).get(values.sale_id, business);

    if (!expectedLines ||
        insertedLines.changes !== Number(expectedLines.line_count)) {
      throw new Error('Invoice line insert failed');
    }

    deps.audit(session.id, 'invoice_created');
    return { status: 201, body: { id } };
  }));
}
