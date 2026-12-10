import { createHash } from 'node:crypto';
import type { Express } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { currencyCodeSet } from '../shared/currency';
import { paymentMethods } from '../shared/cash';
import { FinancialError, financialRoute } from './routes-financial';
import { cashReport, reportCsv } from './reports-cash';

const uuid = z.string().uuid();
const day = z.iso.date();
const optionalText = (limit: number) => z.string().trim().max(limit).optional().transform(value => value || null);
const baseEntry = z.object({
  request_id: uuid,
  amount_minor: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  currency: z.string().refine(value => currencyCodeSet.has(value)),
  entry_date: day,
  method: z.enum(paymentMethods)
}).strict();
const paymentEntry = baseEntry.extend({ invoice_id: uuid, reference: optionalText(120), notes: optionalText(2000) });
const expenseEntry = baseEntry.extend({ category_id: uuid, description: z.string().trim().min(1).max(2000) });
const reversal = z.object({ reason: z.string().trim().min(1).max(500) }).strict();
const categoryName = z.object({ request_id: uuid, name: z.string().trim().min(1).max(120) }).strict();
const categoryUpdate = z.object({ name: z.string().trim().min(1).max(120) }).strict();
const empty = z.object({}).strict();
const positive = z.string().regex(/^[1-9]\d*$/).transform(Number).pipe(z.number().int().positive());
const pagination = z.object({
  search: z.string().trim().max(255).default(''),
  page: positive.default(1),
  limit: positive.pipe(z.number().max(100)).default(20)
}).strict();
const entryQuery = pagination.extend({
  status: z.enum(['posted', 'reversed']).optional(), currency: baseEntry.shape.currency.optional(),
  method: z.enum(paymentMethods).optional(), related_id: uuid.optional(), start: day.optional(), end: day.optional()
}).refine(value => !value.start || !value.end || value.start <= value.end);
const reportQuery = z.object({ start: day, end: day }).strict().refine(value =>
  value.start <= value.end && Date.parse(value.end) - Date.parse(value.start) < 366 * 86_400_000
);

type Dependencies = Parameters<typeof financialRoute>[1] & { audit: (id: string, event: string) => void };

function parse<T>(schema: z.ZodType<T>, value: unknown) {
  const result = schema.safeParse(value);
  if (!result.success) throw new FinancialError(400, 'Invalid financial request');
  return result.data;
}

function changed(result: { changes: number | bigint }) {
  if (result.changes !== 1) throw new Error('Financial write postcondition failed');
}

function pattern(search: string) {
  return `%${search.replace(/[\\%_]/g, '\\$&')}%`;
}

export function registerCashRoutes(app: Express, db: DatabaseSync, deps: Dependencies) {
  const route = financialRoute(db, deps);

  function pageRows(query: { page: number; limit: number }, projection: string, from: string,
    order: string, args: (string | null)[]) {
    const total = Number(db.prepare(`SELECT COUNT(*) AS total ${from}`).get(...args)?.total ?? 0);
    const pageCount = Math.max(1, Math.ceil(total / query.limit));
    const page = Math.min(query.page, pageCount);
    const records = db.prepare(`SELECT ${projection} ${from} ORDER BY ${order} LIMIT ? OFFSET ?`)
      .all(...args, query.limit, (page - 1) * query.limit);
    return { body: { records, total, pageCount, page } };
  }

  app.get('/api/payments/invoices', route('finance', (req, _res, { business }) => {
    const query = parse(pagination.extend({ payable: z.literal('1').optional() }), req.query);
    const search = pattern(query.search);
    return pageRows(query, 'id, reference, customer_name, currency, issue_date, total_minor, paid_minor, outstanding_minor, payment_status',
      `FROM invoice_balances WHERE business_id = ? AND (? IS NULL OR outstanding_minor > 0)
      AND (reference LIKE ? ESCAPE '\\' OR customer_name LIKE ? ESCAPE '\\')`,
      'issue_date DESC, id', [business, query.payable ?? null, search, search]);
  }));

  app.get('/api/expense-categories', route('finance', (req, _res, { business }) => {
    const query = parse(pagination.extend({ archived: z.enum(['0', '1']).optional() }), req.query);
    return pageRows(query, 'id, name, archived',
      `FROM expense_categories WHERE business_id = ? AND (? IS NULL OR archived = CAST(? AS INTEGER))
      AND name LIKE ? ESCAPE '\\'`, 'name, id', [business, query.archived ?? null, query.archived ?? null, pattern(query.search)]);
  }));

  app.post('/api/expense-categories', route('manage', (req, _res, { session, business }) => {
    const { name, request_id: id } = parse(categoryName, req.body);
    const existing = db.prepare('SELECT name, created_by FROM expense_categories WHERE id = ? AND business_id = ?').get(id, business);
    if (existing) {
      if (existing.created_by !== session.id || existing.name !== name) throw new FinancialError(409, 'Request identifier is already in use');
      return { body: { id } };
    }
    const duplicate = db.prepare('SELECT 1 FROM expense_categories WHERE business_id = ? AND name = ?').get(business, name);
    if (duplicate) throw new FinancialError(409, 'Category name already exists');
    changed(db.prepare('INSERT INTO expense_categories (id, business_id, name, created_by, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(id, business, name, session.id, new Date().toISOString()));
    deps.audit(session.id, 'expense_category_created');
    return { status: 201, body: { id } };
  }));

  for (const archiving of [false, true]) {
    const path = '/api/expense-categories/:id';
    const handler = route('manage', (req, _res, { session, business }) => {
      const id = parse(uuid, req.params.id);
      if (archiving) parse(empty, req.body);
      const name = archiving ? null : parse(categoryUpdate, req.body).name;
      const category = db.prepare('SELECT name, archived FROM expense_categories WHERE id = ? AND business_id = ?').get(id, business);
      if (!category) throw new FinancialError(404, 'Category not found');
      if (category.archived === 1) {
        if (archiving) return { body: { id } };
        throw new FinancialError(409, 'Archived category is read-only');
      }
      if (name === category.name) return { body: { id } };
      if (name && db.prepare('SELECT 1 FROM expense_categories WHERE business_id = ? AND name = ? AND id <> ?')
        .get(business, name, id)) throw new FinancialError(409, 'Category name already exists');
      changed(db.prepare('UPDATE expense_categories SET name = COALESCE(?, name), archived = ? WHERE id = ? AND business_id = ?')
        .run(name, archiving ? 1 : 0, id, business));
      deps.audit(session.id, archiving ? 'expense_category_archived' : 'expense_category_renamed');
      return { body: { id } };
    });
    if (archiving) app.post(path + '/archive', handler);
    else app.put(path, handler);
  }

  for (const table of ['payments', 'expenses'] as const) {
    const payment = table === 'payments';
    const type = payment ? 'payment' : 'expense';
    const related = payment ? 'invoice_id' : 'category_id';
    const prefix = `/api/${table}`;
    const fields = `e.id, e.${related}, e.amount_minor, e.currency, e.entry_date, e.method,
      e.created_at, e.reversed_at, e.reversal_reason,
      ${payment ? 'i.reference AS invoice_reference, i.customer_name, e.reference, e.notes' : 'e.category_name, e.description'}`;
    const join = `FROM ${table} e ${payment ? 'JOIN invoices i ON i.id = e.invoice_id AND i.business_id = e.business_id' : ''}`;
    const text = payment ? "i.reference || ' ' || i.customer_name || ' ' || COALESCE(e.reference, '') || ' ' || COALESCE(e.notes, '')"
      : "e.category_name || ' ' || e.description";

    app.get(prefix, route('finance', (req, _res, { business }) => {
      const query = parse(entryQuery, req.query);
      return pageRows(query, fields, `${join} WHERE e.business_id = ? AND (${text}) LIKE ? ESCAPE '\\'
        AND (? IS NULL OR e.${related} = ?) AND (? IS NULL OR e.currency = ?) AND (? IS NULL OR e.method = ?)
        AND (? IS NULL OR e.entry_date >= ?) AND (? IS NULL OR e.entry_date <= ?)
        AND (? IS NULL OR (e.reversed_at IS NULL AND ? = 'posted') OR (e.reversed_at IS NOT NULL AND ? = 'reversed'))`,
        'e.entry_date DESC, e.created_at DESC, e.id', [
          business, pattern(query.search), query.related_id ?? null, query.related_id ?? null,
          query.currency ?? null, query.currency ?? null, query.method ?? null, query.method ?? null,
          query.start ?? null, query.start ?? null, query.end ?? null, query.end ?? null,
          query.status ?? null, query.status ?? null, query.status ?? null
        ]);
    }));

    app.get(prefix + '/:id', route('finance', (req, _res, { business }) => {
      const id = parse(uuid, req.params.id);
      const row = db.prepare(`SELECT ${fields} ${join} WHERE e.business_id = ? AND e.id = ?`).get(business, id);
      if (!row) throw new FinancialError(404, 'Entry not found');
      return { body: row };
    }));

    app.post(prefix, route('manage', (req, _res, { session, business }) => {
      const values = payment ? parse(paymentEntry, req.body) : parse(expenseEntry, req.body);
      const id = values.request_id;
      const hash = createHash('sha256').update(JSON.stringify(values)).digest('hex');
      const current = db.prepare(`SELECT created_by, request_hash FROM ${table} WHERE business_id = ? AND id = ?`).get(business, id);
      if (current) {
        if (current.created_by !== session.id || current.request_hash !== hash) throw new FinancialError(409, 'Request identifier is already in use');
        return { body: { id } };
      }
      const now = new Date().toISOString();
      if (values.entry_date > now.slice(0, 10)) throw new FinancialError(400, 'Entry dates cannot be in the future');
      const common = [id, business, values.amount_minor, values.currency, values.entry_date, values.method, hash, session.id, now] as const;
      const columns = 'id, business_id, amount_minor, currency, entry_date, method, request_hash, created_by, created_at';
      if ('invoice_id' in values) {
        const invoice = db.prepare(`
          SELECT currency, outstanding_minor, issue_date FROM invoice_balances WHERE id = ? AND business_id = ?
        `).get(values.invoice_id, business);
        if (!invoice) throw new FinancialError(409, 'Payment requires an issued invoice');
        if (values.entry_date < String(invoice.issue_date)) throw new FinancialError(400, 'Payment date precedes invoice issue date');
        if (invoice.currency !== values.currency) throw new FinancialError(400, 'Payment currency must match the invoice');
        if (values.amount_minor > Number(invoice.outstanding_minor)) throw new FinancialError(409, 'Payment exceeds outstanding balance');
        if (values.reference && db.prepare(`
          SELECT 1 FROM payments WHERE business_id = ? AND invoice_id = ? AND method = ? AND reference = ?
        `).get(business, values.invoice_id, values.method, values.reference)) {
          throw new FinancialError(409, 'Payment reference already recorded');
        }
        changed(db.prepare(`INSERT INTO payments (${columns}, invoice_id, reference, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
          .run(...common, values.invoice_id, values.reference, values.notes));
        const balance = db.prepare('SELECT outstanding_minor FROM invoice_balances WHERE id = ? AND business_id = ?')
          .get(values.invoice_id, business);
        if (balance?.outstanding_minor !== Number(invoice.outstanding_minor) - values.amount_minor) {
          throw new Error('Payment balance postcondition failed');
        }
      } else {
        const category = db.prepare('SELECT name FROM expense_categories WHERE id = ? AND business_id = ? AND archived = 0')
          .get(values.category_id, business);
        if (!category) throw new FinancialError(409, 'Select an active expense category');
        changed(db.prepare(`INSERT INTO expenses (${columns}, category_id, category_name, description) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
          .run(...common, values.category_id, category.name, values.description));
      }
      deps.audit(session.id, `${type}_recorded`);
      return { status: 201, body: { id } };
    }));

    app.post(prefix + '/:id/reverse', route('manage', (req, _res, { session, business }) => {
      const id = parse(uuid, req.params.id);
      const { reason } = parse(reversal, req.body);
      const row = db.prepare(`SELECT reversed_at, reversal_reason FROM ${table} WHERE id = ? AND business_id = ?`).get(id, business);
      if (!row) throw new FinancialError(404, 'Entry not found');
      if (row.reversed_at) {
        if (row.reversal_reason !== reason) throw new FinancialError(409, 'Entry has already been reversed');
        return { body: { id } };
      }
      const now = new Date().toISOString();
      changed(db.prepare(`UPDATE ${table} SET reversed_by = ?, reversed_at = ?, reversal_reason = ? WHERE id = ? AND business_id = ?`)
        .run(session.id, now, reason, id, business));
      const after = db.prepare(`SELECT reversed_by, reversed_at, reversal_reason FROM ${table} WHERE id = ? AND business_id = ?`).get(id, business);
      if (after?.reversed_at !== now || after.reversed_by !== session.id || after.reversal_reason !== reason) {
        throw new Error('Financial reversal postcondition failed');
      }
      deps.audit(session.id, `${type}_reversed`);
      return { body: { id } };
    }));
  }

  for (const csv of [false, true]) {
    app.get(csv ? '/api/reports/export' : '/api/reports', route('finance', (req, _res, { business }) => {
      const { start, end } = parse(reportQuery, req.query);
      db.exec('BEGIN');
      try {
        const report = cashReport(db, business, start, end);
        db.exec('COMMIT');
        return csv ? { body: null, csv: reportCsv(report) } : { body: report };
      } catch (error) {
        if (db.isTransaction) db.exec('ROLLBACK');
        throw error;
      }
    }));
  }
}
