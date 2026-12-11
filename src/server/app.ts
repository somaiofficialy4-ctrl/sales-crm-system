import { currencyCodeSet as currencyCodes } from '../shared/currency';
import { amountMinorToMajorInput } from '../shared/money';
import express from 'express';
import { registerOperations } from './routes-operations';
import type { OperationsOptions } from './routes-operations';
import type {
  Request,
  Response,
  NextFunction
} from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import helmet from 'helmet';
import { FinancialError, registerFinancialRoutes } from './routes-financial';
import { registerCashRoutes } from './routes-cash';
import { cashDashboard } from './reports-cash';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';

import {
  hashPassword,
  verifyPassword,
  randomToken,
  hashToken
} from './services/auth';

type Role = 'admin' | 'manager' | 'sales';

interface User {
  id: string;
  email: string;
  role: Role;
  password_hash: string;
  salt: string;
}

interface AuthSession {
  id: string;
  email: string;
  role: Role;
  csrf_token: string;
  token_hash: string;
}

const SESSION_MS = 24 * 60 * 60 * 1000;

const credentialsSchema = z.object({
  email: z.string().trim().email().max(254)
    .transform(value => value.toLowerCase()),
  password: z.string().min(12).max(128)
}).strict();

export function createApp(db: DatabaseSync, options: OperationsOptions & { allowOrigin?: (origin: string) => boolean } = {}) {
  const app = express();

  app.disable('x-powered-by');
  app.use(helmet());
  app.use(express.json({ limit: '16kb' }));

  app.use('/api', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  // Local HTTP development only.
  // HTTPS deployment requires a separate security review.
  const allowedOrigins = new Set([
    'http://127.0.0.1:5173',
    'http://127.0.0.1:3000',
    'http://localhost:5173',
    'http://localhost:3000'
  ]);

  app.use('/api', (req, res, next) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      next();
      return;
    }

    const origin = req.get('origin');

    if (!origin || !(options.allowOrigin ? options.allowOrigin(origin) : allowedOrigins.has(origin))) {
      res.status(403).json({ error: 'Invalid origin' });
      return;
    }

    if (!req.is('application/json')) {
      res.status(415).json({ error: 'JSON required' });
      return;
    }

    next();
  });

  const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 20,
    standardHeaders: true,
    legacyHeaders: false
  });

  function audit(userId: string, event: string) {
    const result = db.prepare(`
      INSERT INTO audit_logs
        (user_id, event, created_at)
      VALUES (?, ?, ?)
    `).run(userId, event, new Date().toISOString());
    if (result.changes !== 1) throw new Error('Audit event insert failed');
  }

  function getSession(req: Request) {
    const token = req.headers.cookie
      ?.match(/(?:^|;\s*)session=([a-f0-9]{64})(?:;|$)/)
      ?.[1];

    if (!token) return undefined;

    return db.prepare(`
      SELECT u.id, u.email, u.role,
             s.csrf_token, s.token_hash
      FROM sessions s
      JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ?
        AND s.expires_at > ?
    `).get(hashToken(token), Date.now()) as
      AuthSession | undefined;
  }

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  app.get('/api/auth/status', (_req, res) => {
    const row = db.prepare(
      'SELECT COUNT(*) AS total FROM users'
    ).get();

    res.json({
      setupRequired: Number(row?.total) === 0
    });
  });

  function trackAuth(handler: (req: Request, res: Response) => Promise<void>) {
    const track = options.trackDatabaseWork;
    return track ? (req: Request, res: Response) => track(() => handler(req, res)) : handler;
  }

  app.post('/api/auth/setup', authLimiter, trackAuth(async (req, res) => {
    const parsed = credentialsSchema.safeParse(req.body);

    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid credentials format' });
      return;
    }

    if (db.prepare('SELECT 1 FROM users LIMIT 1').get()) {
      res.status(409).json({ error: 'Setup already completed' });
      return;
    }

    const { email, password } = parsed.data;
    const { hash, salt } = await hashPassword(password);
    const id = randomUUID();

    db.exec('BEGIN IMMEDIATE');

    try {
      if (db.prepare('SELECT 1 FROM users LIMIT 1').get()) {
        db.exec('ROLLBACK');
        res.status(409).json({ error: 'Setup already completed' });
        return;
      }

      db.prepare(`
        INSERT INTO users
          (id, email, password_hash, salt, role, created_at)
        VALUES (?, ?, ?, ?, 'admin', ?)
      `).run(id, email, hash, salt, new Date().toISOString());

      audit(id, 'administrator_created');
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }

    res.status(201).json({ message: 'Administrator created' });
  }));

  app.post('/api/auth/login', authLimiter, trackAuth(async (req, res) => {
    const parsed = credentialsSchema.safeParse(req.body);

    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid credentials format' });
      return;
    }

    const { email, password } = parsed.data;

    const user = db.prepare(`
      SELECT * FROM users WHERE email = ?
    `).get(email) as User | undefined;

    const valid = await verifyPassword(
      password,
      user?.salt ?? '0'.repeat(32),
      user?.password_hash ?? '0'.repeat(128)
    );

    if (!user || !valid) {
      res.status(401).json({ error: 'Invalid credentials' });
      return;
    }

    const token = randomToken();
    const csrfToken = randomToken();
    const previous = getSession(req);

    db.exec('BEGIN IMMEDIATE');

    try {
      db.prepare(`
        DELETE FROM sessions WHERE expires_at <= ?
      `).run(Date.now());

      if (previous) {
        db.prepare(`
          DELETE FROM sessions WHERE token_hash = ?
        `).run(previous.token_hash);
      }

      db.prepare(`
        INSERT INTO sessions
          (token_hash, user_id, csrf_token, expires_at)
        VALUES (?, ?, ?, ?)
      `).run(
        hashToken(token),
        user.id,
        csrfToken,
        Date.now() + SESSION_MS
      );

      audit(user.id, 'login');
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }

    res.cookie('session', token, {
      httpOnly: true,
      sameSite: 'strict',
      secure: false,
      path: '/',
      maxAge: SESSION_MS
    });

    res.json({
      email: user.email,
      role: user.role,
      csrfToken
    });
  }));

  app.get('/api/auth/me', (req, res) => {
    const session = getSession(req);

    if (!session) {
      res.status(401).json({ error: 'Not authenticated' });
      return;
    }

    res.json({
      email: session.email,
      role: session.role,
      csrfToken: session.csrf_token
    });
  });

  app.post('/api/auth/logout', (req, res) => {
    const session = getSession(req);

    if (!session) {
      res.status(401).json({ error: 'Not authenticated' });
      return;
    }

    if (req.get('x-csrf-token') !== session.csrf_token) {
      res.status(403).json({ error: 'Invalid CSRF token' });
      return;
    }

    db.exec('BEGIN IMMEDIATE');

    try {
      db.prepare(`
        DELETE FROM sessions WHERE token_hash = ?
      `).run(session.token_hash);

      audit(session.id, 'logout');
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }

    res.clearCookie('session', {
      httpOnly: true,
      sameSite: 'strict',
      secure: false,
      path: '/'
    });

    res.json({ message: 'Logged out' });
  });

  app.get('/api/admin/status', (req, res) => {
    const session = getSession(req);

    if (!session) {
      res.status(401).json({ error: 'Not authenticated' });
      return;
    }

    if (session.role !== 'admin') {
      res.status(403).json({ error: 'Forbidden' });
      return;
    }

    res.json({ authorized: true });
  });

  // Centralized single-business protection.
  // Never select an arbitrary business from an ambiguous database.
  app.use('/api', (req, res, next) => {
    const session = getSession(req);

    if (!session) {
      next();
      return;
    }

    const businesses = db.prepare(
      'SELECT id FROM businesses LIMIT 2'
    ).all();

    if (businesses.length > 1) {
      res.status(500).json({
        error: 'Invalid single-business configuration'
      });
      return;
    }

    next();
  });

  // Business Management Endpoints

  const businessSchema = z.object({
    name: z.string().trim().min(1).max(255),
    email: z.string().trim().email().max(254).optional(),
    phone: z.string().trim().max(50).optional(),
    address: z.string().trim().max(255).optional(),
    currency: z.string().trim().max(3).transform(value => value.toUpperCase())
      .refine(value => currencyCodes.has(value), 'Invalid currency code')
      .optional()
  }).strict();

  app.get('/api/business', (req, res) => {
    const session = getSession(req);
    if (!session) { res.status(401).json({ error: 'Not authenticated' }); return; }
    const row = db.prepare('SELECT * FROM businesses LIMIT 1').get();
    if (!row) { res.status(404).json({ error: 'Business not found' }); return; }
    res.json(row);
  });

  app.put('/api/business', (req, res) => {
    const session = getSession(req);
    if (!session) { res.status(401).json({ error: 'Not authenticated' }); return; }
    if (session.role !== 'admin') { res.status(403).json({ error: 'Forbidden' }); return; }
    if (req.get('x-csrf-token') !== session.csrf_token) { res.status(403).json({ error: 'Invalid CSRF token' }); return; }
    const parsed = businessSchema.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: 'Invalid business data' }); return; }
    const { name, email, phone, address, currency } = parsed.data;
    db.exec('BEGIN IMMEDIATE');
    try {
      const existing = db.prepare('SELECT id FROM businesses LIMIT 1').get();
      if (existing) {
        db.prepare(`
          UPDATE businesses SET name = ?, email = ?, phone = ?, address = ?, currency = ? WHERE id = ?
        `).run(name, email ?? null, phone ?? null, address ?? null, currency ?? null, existing.id);
        audit(session.id, 'business_updated');
      } else {
        const id = randomUUID();
        db.prepare(`
          INSERT INTO businesses (id, name, email, phone, address, currency, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `).run(id, name, email ?? null, phone ?? null, address ?? null, currency ?? null, new Date().toISOString());
        audit(session.id, 'business_created');
      }
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    res.json({ message: 'Business saved' });
  });

  // Customer Management Endpoints
  const customerSchema = z.object({
    type: z.enum(['individual', 'company']),
    name: z.string().trim().min(1).max(255),
    email: z.string().email().optional(),
    phone: z.string().max(50).optional(),
    address: z.string().max(255).optional()
  }).strict();

  const customerListQuerySchema = z.object({
    search: z.string().max(255).default(''),
    type: z.enum(['individual', 'company']).optional(),
    archived: z.enum(['0', '1']).default('0'),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20)
  }).strict();
  const customerIdSchema = z.string().uuid();

  app.post('/api/customers', (req, res) => {
    const session = getSession(req);
    if (!session) { res.status(401).json({ error: 'Not authenticated' }); return; }
    if (req.get('x-csrf-token') !== session.csrf_token) { res.status(403).json({ error: 'Invalid CSRF token' }); return; }
    const parsed = customerSchema.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: 'Invalid customer data' }); return; }
    const { type, name, email, phone, address } = parsed.data;
    const business = db.prepare('SELECT id FROM businesses LIMIT 1').get();
    if (!business) { res.status(400).json({ error: 'Business not configured' }); return; }
    const id = randomUUID();
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare(`
        INSERT INTO customers (id, business_id, type, name, email, phone, address, archived, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)
      `).run(id, business.id, type, name, email ?? null, phone ?? null, address ?? null, new Date().toISOString());
      audit(session.id, 'customer_created');
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    res.status(201).json({ id });
  });

  app.get('/api/customers', (req, res) => {
    const session = getSession(req);
    if (!session) { res.status(401).json({ error: 'Not authenticated' }); return; }
    const parsedQuery = customerListQuerySchema.safeParse(req.query);
    if (!parsedQuery.success) {
      res.status(400).json({ error: 'Invalid customer query' });
      return;
    }
    const { search, type, archived, page, limit } = parsedQuery.data;
    const business = db.prepare('SELECT id FROM businesses LIMIT 1').get();
    if (!business) { res.status(400).json({ error: 'Business not configured' }); return; }
    const escapedSearch = search.replace(/[\\%_]/g, '\\$&');
    const filter = `business_id = ? AND archived = ? AND name LIKE ? ESCAPE '\\' AND (? IS NULL OR type = ?)`;
    const total = Number(db.prepare(`SELECT COUNT(*) AS total FROM customers WHERE ${filter}`)
      .get(business.id, archived, `%${escapedSearch}%`, type ?? null, type ?? null)?.total ?? 0);
    const pageCount = Math.max(1, Math.ceil(total / limit));
    const currentPage = Math.min(page, pageCount);
    const offset = (currentPage - 1) * limit;
    const rows = db.prepare(`
      SELECT * FROM customers
      WHERE business_id = ?
        AND archived = ?
        AND name LIKE ? ESCAPE '\\'
        AND (? IS NULL OR type = ?)
      ORDER BY created_at DESC, id DESC
      LIMIT ? OFFSET ?
    `).all(business.id, archived, `%${escapedSearch}%`, type ?? null, type ?? null, limit, offset);
    res.json({ customers: rows, page: currentPage, limit, total, pageCount });
  });

  app.get('/api/customers/:id', (req, res) => {
    const session = getSession(req);
    if (!session) { res.status(401).json({ error: 'Not authenticated' }); return; }
    if (!customerIdSchema.safeParse(req.params.id).success) {
      res.status(400).json({ error: 'Invalid customer ID' });
      return;
    }
    const row = db.prepare(`
      SELECT * FROM customers
      WHERE id = ? AND business_id = (SELECT id FROM businesses LIMIT 1)
    `).get(req.params.id);
    if (!row) { res.status(404).json({ error: 'Customer not found' }); return; }
    res.json(row);
  });

  app.put('/api/customers/:id', (req, res) => {
    const session = getSession(req);
    if (!session) { res.status(401).json({ error: 'Not authenticated' }); return; }
    if (req.get('x-csrf-token') !== session.csrf_token) { res.status(403).json({ error: 'Invalid CSRF token' }); return; }
    if (!customerIdSchema.safeParse(req.params.id).success) {
      res.status(400).json({ error: 'Invalid customer ID' });
      return;
    }
    const parsed = customerSchema.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: 'Invalid customer data' }); return; }
    const { type, name, email, phone, address } = parsed.data;
    db.exec('BEGIN IMMEDIATE');
    try {
      const existing = db.prepare(`
        SELECT archived FROM customers
        WHERE id = ? AND business_id = (SELECT id FROM businesses LIMIT 1)
      `).get(req.params.id);
      if (!existing) {
        db.exec('ROLLBACK');
        res.status(404).json({ error: 'Customer not found' });
        return;
      }
      if (existing.archived) {
        db.exec('ROLLBACK');
        res.status(409).json({ error: 'Cannot update archived customer' });
        return;
      }
      db.prepare(`
        UPDATE customers SET type = ?, name = ?, email = ?, phone = ?, address = ?
        WHERE id = ? AND business_id = (SELECT id FROM businesses LIMIT 1)
      `).run(type, name, email ?? null, phone ?? null, address ?? null, req.params.id);
      audit(session.id, 'customer_updated');
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    res.json({ message: 'Customer updated' });
  });

  app.post('/api/customers/:id/archive', (req, res) => {
    const session = getSession(req);
    if (!session) { res.status(401).json({ error: 'Not authenticated' }); return; }
    if (session.role !== 'admin' && session.role !== 'manager') {
      res.status(403).json({ error: 'Forbidden' });
      return;
    }
    if (req.get('x-csrf-token') !== session.csrf_token) { res.status(403).json({ error: 'Invalid CSRF token' }); return; }
    if (!customerIdSchema.safeParse(req.params.id).success) {
      res.status(400).json({ error: 'Invalid customer ID' });
      return;
    }
    db.exec('BEGIN IMMEDIATE');
    try {
      const existing = db.prepare(`
        SELECT archived FROM customers
        WHERE id = ? AND business_id = (SELECT id FROM businesses LIMIT 1)
      `).get(req.params.id);
      if (!existing) {
        db.exec('ROLLBACK');
        res.status(404).json({ error: 'Customer not found' });
        return;
      }
      if (existing.archived) {
        db.exec('ROLLBACK');
        res.status(409).json({ error: 'Customer already archived' });
        return;
      }
      db.prepare(`
        UPDATE customers SET archived = 1
        WHERE id = ? AND business_id = (SELECT id FROM businesses LIMIT 1)
      `).run(req.params.id);
      audit(session.id, 'customer_archived');
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    res.json({ message: 'Customer archived' });
  });

  // Contact Management Endpoints
  const contactSchema = z.object({
    customer_id: z.string().uuid(),
    name: z.string().trim().min(1).max(255),
    email: z.string().email().optional(),
    phone: z.string().max(50).optional(),
    position: z.string().max(100).optional()
  }).strict();
  const contactListQuerySchema = z.object({
    customerId: z.string().uuid().optional(),
    archived: z.enum(['0', '1']).default('0')
  }).strict();
  const contactIdSchema = z.string().uuid();

  app.post('/api/contacts', (req, res) => {
    const session = getSession(req);
    if (!session) { res.status(401).json({ error: 'Not authenticated' }); return; }
    if (req.get('x-csrf-token') !== session.csrf_token) { res.status(403).json({ error: 'Invalid CSRF token' }); return; }
    const parsed = contactSchema.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: 'Invalid contact data' }); return; }
    const { customer_id, name, email, phone, position } = parsed.data;
    const id = randomUUID();
    db.exec('BEGIN IMMEDIATE');
    try {
      const cust = db.prepare(`
        SELECT id, archived FROM customers
        WHERE id = ? AND business_id = (SELECT id FROM businesses LIMIT 1)
      `).get(customer_id);
      if (!cust) {
        db.exec('ROLLBACK');
        res.status(400).json({ error: 'Customer not found' });
        return;
      }
      if (cust.archived) {
        db.exec('ROLLBACK');
        res.status(400).json({ error: 'Cannot add contact to archived customer' });
        return;
      }
      db.prepare(`
        INSERT INTO contacts (id, customer_id, name, email, phone, position, archived, created_at)
        VALUES (?, ?, ?, ?, ?, ?, 0, ?)
      `).run(id, customer_id, name, email ?? null, phone ?? null, position ?? null, new Date().toISOString());
      audit(session.id, 'contact_created');
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    res.status(201).json({ id });
  });

  app.get('/api/contacts', (req, res) => {
    const session = getSession(req);
    if (!session) { res.status(401).json({ error: 'Not authenticated' }); return; }
    const parsedQuery = contactListQuerySchema.safeParse(req.query);
    if (!parsedQuery.success) { res.status(400).json({ error: 'Invalid contact query' }); return; }
    const { customerId, archived } = parsedQuery.data;
    const rows = customerId
      ? db.prepare(`
          SELECT contacts.* FROM contacts
          JOIN customers ON customers.id = contacts.customer_id
          WHERE contacts.customer_id = ?
            AND contacts.archived = ?
            AND customers.business_id = (SELECT id FROM businesses LIMIT 1)
        `).all(customerId, Number(archived))
      : db.prepare(`
          SELECT contacts.* FROM contacts
          JOIN customers ON customers.id = contacts.customer_id
          WHERE contacts.archived = ?
            AND customers.business_id = (SELECT id FROM businesses LIMIT 1)
        `).all(Number(archived));
    res.json({ contacts: rows });
  });

  app.get('/api/contacts/:id', (req, res) => {
    const session = getSession(req);
    if (!session) { res.status(401).json({ error: 'Not authenticated' }); return; }
    if (!contactIdSchema.safeParse(req.params.id).success) { res.status(400).json({ error: 'Invalid contact ID' }); return; }
    const row = db.prepare(`
      SELECT contacts.* FROM contacts
      JOIN customers ON customers.id = contacts.customer_id
      WHERE contacts.id = ?
        AND customers.business_id = (SELECT id FROM businesses LIMIT 1)
    `).get(req.params.id);
    if (!row) { res.status(404).json({ error: 'Contact not found' }); return; }
    res.json(row);
  });

  app.put('/api/contacts/:id', (req, res) => {
    const session = getSession(req);
    if (!session) { res.status(401).json({ error: 'Not authenticated' }); return; }
    if (req.get('x-csrf-token') !== session.csrf_token) { res.status(403).json({ error: 'Invalid CSRF token' }); return; }
    if (!contactIdSchema.safeParse(req.params.id).success) { res.status(400).json({ error: 'Invalid contact ID' }); return; }
    const parsed = contactSchema.omit({ customer_id: true }).safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: 'Invalid contact data' }); return; }
    const { name, email, phone, position } = parsed.data;
    db.exec('BEGIN IMMEDIATE');
    try {
      const current = db.prepare(`
        SELECT contacts.archived, customers.archived AS customer_archived
        FROM contacts JOIN customers ON customers.id = contacts.customer_id
        WHERE contacts.id = ?
          AND customers.business_id = (SELECT id FROM businesses LIMIT 1)
      `).get(req.params.id);
      if (!current) {
        db.exec('ROLLBACK');
        res.status(404).json({ error: 'Contact not found' });
        return;
      }
      if (current.archived || current.customer_archived) {
        db.exec('ROLLBACK');
        res.status(409).json({ error: 'Cannot update archived contact or customer' });
        return;
      }
      db.prepare(`
        UPDATE contacts SET name = ?, email = ?, phone = ?, position = ?
        WHERE id = ? AND EXISTS (
          SELECT 1 FROM customers
          WHERE customers.id = contacts.customer_id
            AND customers.business_id = (SELECT id FROM businesses LIMIT 1)
        )
      `).run(name, email ?? null, phone ?? null, position ?? null, req.params.id);
      audit(session.id, 'contact_updated');
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    res.json({ message: 'Contact updated' });
  });

  app.post('/api/contacts/:id/archive', (req, res) => {
    const session = getSession(req);
    if (!session) { res.status(401).json({ error: 'Not authenticated' }); return; }
    if (session.role !== 'admin' && session.role !== 'manager') {
      res.status(403).json({ error: 'Forbidden' });
      return;
    }
    if (req.get('x-csrf-token') !== session.csrf_token) { res.status(403).json({ error: 'Invalid CSRF token' }); return; }
    if (!contactIdSchema.safeParse(req.params.id).success) { res.status(400).json({ error: 'Invalid contact ID' }); return; }
    db.exec('BEGIN IMMEDIATE');
    try {
      const current = db.prepare(`
        SELECT contacts.archived, customers.archived AS customer_archived
        FROM contacts JOIN customers ON customers.id = contacts.customer_id
        WHERE contacts.id = ?
          AND customers.business_id = (SELECT id FROM businesses LIMIT 1)
      `).get(req.params.id);
      if (!current) {
        db.exec('ROLLBACK');
        res.status(404).json({ error: 'Contact not found' });
        return;
      }
      if (current.archived || current.customer_archived) {
        db.exec('ROLLBACK');
        res.status(409).json({ error: 'Cannot archive archived contact or customer' });
        return;
      }
      db.prepare(`
        UPDATE contacts SET archived = 1
        WHERE id = ? AND EXISTS (
          SELECT 1 FROM customers
          WHERE customers.id = contacts.customer_id
            AND customers.business_id = (SELECT id FROM businesses LIMIT 1)
        )
      `).run(req.params.id);
      audit(session.id, 'contact_archived');
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    res.json({ message: 'Contact archived' });
  });

  // Leads Management Endpoints (schema v3)
  const leadIdSchema = z.string().uuid();
  const leadStatuses = ['new', 'contacted', 'qualified', 'converted', 'lost'] as const;
  const leadCreateSchema = z.object({
    title: z.string().trim().min(1).max(255),
    customer_id: z.string().uuid().nullable().optional(),
    assigned_user_id: z.string().uuid().nullable().optional(),
    status: z.enum(leadStatuses).optional()
  }).strict();
  const leadUpdateSchema = z.object({
    title: z.string().trim().min(1).max(255).optional(),
    customer_id: z.string().uuid().nullable().optional(),
    assigned_user_id: z.string().uuid().nullable().optional(),
    status: z.enum(leadStatuses).optional()
  }).strict().refine(value => Object.keys(value).length > 0);
  const leadListQuerySchema = z.object({
    search: z.string().max(255).default(''),
    status: z.enum(leadStatuses).optional(),
    customerId: z.string().uuid().optional(),
    assignedUserId: z.string().uuid().optional(),
    archived: z.enum(['0', '1']).default('0'),
    page: z.coerce.number().int().min(1).max(1000000).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20)
  }).strict();

  app.get('/api/users/assignable', (req, res) => {
    if (!getSession(req)) { res.status(401).json({ error: 'Not authenticated' }); return; }
    const users = db.prepare(`
      SELECT id, email, role FROM users ORDER BY email COLLATE NOCASE ASC, id ASC
    `).all();
    res.json({ users });
  });

  app.post('/api/leads', (req, res) => {
    const session = getSession(req);
    if (!session) { res.status(401).json({ error: 'Not authenticated' }); return; }
    if (req.get('x-csrf-token') !== session.csrf_token) { res.status(403).json({ error: 'Invalid CSRF token' }); return; }
    const parsed = leadCreateSchema.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: 'Invalid lead data' }); return; }
    const business = db.prepare('SELECT id FROM businesses LIMIT 1').get();
    if (!business) { res.status(400).json({ error: 'Business not configured' }); return; }
    const { title, customer_id, assigned_user_id, status } = parsed.data;
    const id = randomUUID();
    const now = new Date().toISOString();
    db.exec('BEGIN IMMEDIATE');
    try {
      if (customer_id) {
        const customer = db.prepare(`SELECT archived FROM customers WHERE id = ? AND business_id = ?`).get(customer_id, business.id);
        if (!customer || customer.archived) {
          db.exec('ROLLBACK'); res.status(400).json({ error: 'Customer is unavailable' }); return;
        }
      }
      if (assigned_user_id && !db.prepare('SELECT 1 FROM users WHERE id = ?').get(assigned_user_id)) {
        db.exec('ROLLBACK'); res.status(400).json({ error: 'Assigned user not found' }); return;
      }
      db.prepare(`INSERT INTO leads
        (id, business_id, customer_id, assigned_user_id, title, status, archived, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)`)
        .run(id, business.id, customer_id ?? null, assigned_user_id ?? null, title, status ?? 'new', now, now);
      audit(session.id, 'lead_created');
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    res.status(201).json({ id });
  });

  app.get('/api/leads', (req, res) => {
    if (!getSession(req)) { res.status(401).json({ error: 'Not authenticated' }); return; }
    const parsed = leadListQuerySchema.safeParse(req.query);
    if (!parsed.success) { res.status(400).json({ error: 'Invalid lead query' }); return; }
    const business = db.prepare('SELECT id FROM businesses LIMIT 1').get();
    if (!business) { res.status(400).json({ error: 'Business not configured' }); return; }
    const { search, status, customerId, assignedUserId, archived, page, limit } = parsed.data;
    const conditions = ['business_id = ?', 'archived = ?'];
    const values: (string | number)[] = [business.id as string, Number(archived)];
    if (search) {
      conditions.push("title LIKE ? ESCAPE '\\'");
      values.push(`%${search.replace(/[\\%_]/g, '\\$&')}%`);
    }
    if (status) { conditions.push('status = ?'); values.push(status); }
    if (customerId) { conditions.push('customer_id = ?'); values.push(customerId); }
    if (assignedUserId) { conditions.push('assigned_user_id = ?'); values.push(assignedUserId); }
    const where = conditions.join(' AND ');
    const total = Number(db.prepare(`SELECT COUNT(*) AS total FROM leads WHERE ${where}`).get(...values)?.total ?? 0);
    const pageCount = Math.max(1, Math.ceil(total / limit));
    const currentPage = Math.min(page, pageCount);
    const rows = db.prepare(`SELECT * FROM leads WHERE ${where}
      ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`)
      .all(...values, limit, (currentPage - 1) * limit);
    res.json({ leads: rows, page: currentPage, limit, total, pageCount });
  });

  app.get('/api/leads/:id', (req, res) => {
    if (!getSession(req)) { res.status(401).json({ error: 'Not authenticated' }); return; }
    if (!leadIdSchema.safeParse(req.params.id).success) { res.status(400).json({ error: 'Invalid lead ID' }); return; }
    const row = db.prepare(`SELECT * FROM leads WHERE id = ? AND business_id = (SELECT id FROM businesses LIMIT 1)`)
      .get(req.params.id);
    if (!row) { res.status(404).json({ error: 'Lead not found' }); return; }
    res.json(row);
  });

  app.put('/api/leads/:id', (req, res) => {
    const session = getSession(req);
    if (!session) { res.status(401).json({ error: 'Not authenticated' }); return; }
    if (req.get('x-csrf-token') !== session.csrf_token) { res.status(403).json({ error: 'Invalid CSRF token' }); return; }
    if (!leadIdSchema.safeParse(req.params.id).success) { res.status(400).json({ error: 'Invalid lead ID' }); return; }
    const parsed = leadUpdateSchema.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: 'Invalid lead data' }); return; }
    const changes = parsed.data;
    db.exec('BEGIN IMMEDIATE');
    try {
      const current = db.prepare(`SELECT * FROM leads WHERE id = ? AND business_id = (SELECT id FROM businesses LIMIT 1)`)
        .get(req.params.id) as { archived: number; customer_id: string | null } | undefined;
      if (!current) { db.exec('ROLLBACK'); res.status(404).json({ error: 'Lead not found' }); return; }
      if (current.archived) { db.exec('ROLLBACK'); res.status(409).json({ error: 'Archived leads are read-only' }); return; }
      const nextCustomer = changes.customer_id === undefined ? current.customer_id : changes.customer_id;
      if (nextCustomer !== null && nextCustomer !== current.customer_id) {
        const customer = db.prepare(`SELECT archived FROM customers WHERE id = ? AND business_id = (SELECT id FROM businesses LIMIT 1)`).get(nextCustomer);
        if (!customer || customer.archived) {
          db.exec('ROLLBACK'); res.status(400).json({ error: 'Customer is unavailable' }); return;
        }
      }
      if (changes.assigned_user_id && !db.prepare('SELECT 1 FROM users WHERE id = ?').get(changes.assigned_user_id)) {
        db.exec('ROLLBACK'); res.status(400).json({ error: 'Assigned user not found' }); return;
      }
      // Preserve customer consistency across linked deals.
      if (nextCustomer !== null && nextCustomer !== current.customer_id) {
        const conflictingDeal = db.prepare(`
          SELECT 1 FROM deals
          WHERE lead_id = ?
            AND business_id = (SELECT id FROM businesses LIMIT 1)
            AND customer_id IS NOT NULL
            AND customer_id <> ?
          LIMIT 1
        `).get(req.params.id, nextCustomer);

        if (conflictingDeal) {
          db.exec('ROLLBACK');
          res.status(409).json({
            error: 'Customer conflicts with an existing linked deal'
          });
          return;
        }

        // Uniform affected-activity validation against the proposed
        // post-update state.
        //
        // Every activity that references this lead either directly
        // (activity.lead_id = lead) or indirectly through a deal whose
        // deal.lead_id = lead is fetched. Archived activities are
        // included: preserving historical relationship consistency
        // matters even when the activity is read-only. For each affected
        // activity, the customer that each reference would resolve to
        // *after* the update is computed using nextCustomer for this
        // lead and the pre-existing customer for the deal (or the deal's
        // own linked lead, if any). If an activity would end up with two
        // different resolved customers, the update is refused.
        const affectedActivities = db.prepare(`
          SELECT a.id, a.customer_id, a.lead_id, a.deal_id,
                 d.customer_id AS deal_customer_id,
                 d.lead_id AS deal_lead_id,
                 dl.customer_id AS deal_lead_customer_id
          FROM activities a
          LEFT JOIN deals d ON d.id = a.deal_id AND d.business_id = a.business_id
          LEFT JOIN leads dl ON dl.id = d.lead_id AND dl.business_id = d.business_id
          WHERE a.business_id = (SELECT id FROM businesses LIMIT 1)
            AND (
              a.lead_id = ?
              OR (a.lead_id IS NULL AND a.deal_id IN (
                    SELECT id FROM deals WHERE lead_id = ? AND business_id = a.business_id
                  ))
            )
        `).all(req.params.id, req.params.id) as Array<{
          id: string;
          customer_id: string | null;
          lead_id: string | null;
          deal_id: string | null;
          deal_customer_id: string | null;
          deal_lead_id: string | null;
          deal_lead_customer_id: string | null;
        }>;

        for (const activity of affectedActivities) {
          const resolved = new Set<string>();
          const explicit = activity.customer_id;
          if (explicit) resolved.add(explicit);
          if (activity.lead_id === req.params.id) {
            if (nextCustomer) resolved.add(nextCustomer);
          }
          if (activity.deal_id) {
            if (activity.deal_customer_id) {
              resolved.add(activity.deal_customer_id);
            } else if (activity.deal_lead_id) {
              if (activity.deal_lead_id === req.params.id) {
                if (nextCustomer) resolved.add(nextCustomer);
              } else if (activity.deal_lead_customer_id) {
                resolved.add(activity.deal_lead_customer_id);
              }
            }
          }
          if (resolved.size > 1) {
            db.exec('ROLLBACK');
            res.status(409).json({ error: 'Customer conflicts with an existing linked activity' });
            return;
          }
        }
      }

      // Partial updates preserve omitted keys; null explicitly clears optional relationships.
      const fields: string[] = [];
      const args: (string | null)[] = [];
      if (changes.title !== undefined) { fields.push('title = ?'); args.push(changes.title); }
      if (changes.status !== undefined) { fields.push('status = ?'); args.push(changes.status); }
      if (changes.customer_id !== undefined) { fields.push('customer_id = ?'); args.push(changes.customer_id); }
      if (changes.assigned_user_id !== undefined) { fields.push('assigned_user_id = ?'); args.push(changes.assigned_user_id); }
      fields.push('updated_at = ?'); args.push(new Date().toISOString());
      db.prepare(`UPDATE leads SET ${fields.join(', ')} WHERE id = ? AND business_id = (SELECT id FROM businesses LIMIT 1) AND archived = 0`)
        .run(...args, req.params.id);
      audit(session.id, 'lead_updated');
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    res.json({ message: 'Lead updated' });
  });

  app.post('/api/leads/:id/archive', (req, res) => {
    const session = getSession(req);
    if (!session) { res.status(401).json({ error: 'Not authenticated' }); return; }
    if (session.role !== 'admin' && session.role !== 'manager') { res.status(403).json({ error: 'Forbidden' }); return; }
    if (req.get('x-csrf-token') !== session.csrf_token) { res.status(403).json({ error: 'Invalid CSRF token' }); return; }
    if (!leadIdSchema.safeParse(req.params.id).success) { res.status(400).json({ error: 'Invalid lead ID' }); return; }
    if (!z.object({}).strict().safeParse(req.body).success) { res.status(400).json({ error: 'Invalid archive request' }); return; }
    db.exec('BEGIN IMMEDIATE');
    try {
      const row = db.prepare(`SELECT archived FROM leads WHERE id = ? AND business_id = (SELECT id FROM businesses LIMIT 1)`).get(req.params.id) as { archived: number } | undefined;
      if (!row) { db.exec('ROLLBACK'); res.status(404).json({ error: 'Lead not found' }); return; }
      if (row.archived) { db.exec('ROLLBACK'); res.status(409).json({ error: 'Lead already archived' }); return; }
      db.prepare(`UPDATE leads SET archived = 1, updated_at = ? WHERE id = ? AND business_id = (SELECT id FROM businesses LIMIT 1) AND archived = 0`)
        .run(new Date().toISOString(), req.params.id);
      audit(session.id, 'lead_archived');
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    res.json({ message: 'Lead archived' });
  });

  // Deals and Opportunities Endpoints (schema v3)
  const dealStatuses = ['open', 'won', 'lost'] as const;
  const dealCreateSchema = z.object({
    title: z.string().trim().min(1).max(255),
    amount_minor: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    currency: z.string().regex(/^[A-Z]{3}$/).refine(value => currencyCodes.has(value), 'Invalid currency code'),
    status: z.enum(dealStatuses).optional(),
    customer_id: z.string().uuid().nullable().optional(),
    lead_id: z.string().uuid().nullable().optional(),
    assigned_user_id: z.string().uuid().nullable().optional()
  }).strict();
  const dealUpdateSchema = z.object({
    title: z.string().trim().min(1).max(255).optional(),
    amount_minor: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
    currency: z.string().regex(/^[A-Z]{3}$/).refine(value => currencyCodes.has(value), 'Invalid currency code').optional(),
    status: z.enum(dealStatuses).optional(),
    customer_id: z.string().uuid().nullable().optional(),
    lead_id: z.string().uuid().nullable().optional(),
    assigned_user_id: z.string().uuid().nullable().optional()
  }).strict().refine(value => Object.keys(value).length > 0);
  const dealListQuerySchema = z.object({
    search: z.string().max(255).default(''),
    status: z.enum(dealStatuses).optional(),
    customerId: z.string().uuid().optional(),
    leadId: z.string().uuid().optional(),
    assignedUserId: z.string().uuid().optional(),
    archived: z.enum(['0', '1']).default('0'),
    page: z.coerce.number().int().min(1).max(1000000).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20)
  }).strict();
  const dealIdSchema = z.string().uuid();

  app.post('/api/deals', (req, res) => {
    const session = getSession(req);
    if (!session) { res.status(401).json({ error: 'Not authenticated' }); return; }
    if (req.get('x-csrf-token') !== session.csrf_token) { res.status(403).json({ error: 'Invalid CSRF token' }); return; }
    const parsed = dealCreateSchema.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: 'Invalid deal data' }); return; }
    const business = db.prepare('SELECT id FROM businesses LIMIT 1').get();
    if (!business) { res.status(400).json({ error: 'Business not configured' }); return; }
    const values = parsed.data;
    const id = randomUUID();
    const now = new Date().toISOString();
    db.exec('BEGIN IMMEDIATE');
    try {
      if (values.customer_id) {
        const customer = db.prepare('SELECT archived FROM customers WHERE id = ? AND business_id = ?')
          .get(values.customer_id, business.id) as { archived: number } | undefined;
        if (!customer || customer.archived) { db.exec('ROLLBACK'); res.status(400).json({ error: 'Customer is unavailable' }); return; }
      }
      let lead: { customer_id: string | null; archived: number } | undefined;
      if (values.lead_id) {
        lead = db.prepare('SELECT customer_id, archived FROM leads WHERE id = ? AND business_id = ?')
          .get(values.lead_id, business.id) as typeof lead;
        if (!lead || lead.archived) { db.exec('ROLLBACK'); res.status(400).json({ error: 'Lead is unavailable' }); return; }
      }
      if (values.customer_id && lead?.customer_id && values.customer_id !== lead.customer_id) {
        db.exec('ROLLBACK'); res.status(400).json({ error: 'Customer does not match the lead' }); return;
      }
      if (values.assigned_user_id && !db.prepare('SELECT 1 FROM users WHERE id = ?').get(values.assigned_user_id)) {
        db.exec('ROLLBACK'); res.status(400).json({ error: 'Assigned user not found' }); return;
      }
      db.prepare(`INSERT INTO deals
        (id, business_id, customer_id, lead_id, assigned_user_id, title, amount_minor, currency, status, archived, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`)
        .run(id, business.id, values.customer_id ?? null, values.lead_id ?? null,
          values.assigned_user_id ?? null, values.title, values.amount_minor, values.currency,
          values.status ?? 'open', now, now);
      audit(session.id, 'deal_created');
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    res.status(201).json({ id });
  });

  app.get('/api/deals', (req, res) => {
    if (!getSession(req)) { res.status(401).json({ error: 'Not authenticated' }); return; }
    const parsed = dealListQuerySchema.safeParse(req.query);
    if (!parsed.success) { res.status(400).json({ error: 'Invalid deal query' }); return; }
    const business = db.prepare('SELECT id FROM businesses LIMIT 1').get();
    if (!business) { res.status(400).json({ error: 'Business not configured' }); return; }
    const { search, status, customerId, leadId, assignedUserId, archived, page, limit } = parsed.data;
    const conditions = ['business_id = ?', 'archived = ?'];
    const values: (string | number)[] = [business.id as string, Number(archived)];
    if (search) { conditions.push("title LIKE ? ESCAPE '\\'"); values.push(`%${search.replace(/[\\%_]/g, '\\$&')}%`); }
    if (status) { conditions.push('status = ?'); values.push(status); }
    if (customerId) { conditions.push('customer_id = ?'); values.push(customerId); }
    if (leadId) { conditions.push('lead_id = ?'); values.push(leadId); }
    if (assignedUserId) { conditions.push('assigned_user_id = ?'); values.push(assignedUserId); }
    const where = conditions.join(' AND ');
    const total = Number(db.prepare(`SELECT COUNT(*) AS total FROM deals WHERE ${where}`).get(...values)?.total ?? 0);
    const pageCount = Math.max(1, Math.ceil(total / limit));
    const currentPage = Math.min(page, pageCount);
    const deals = db.prepare(`SELECT * FROM deals WHERE ${where}
      ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`).all(...values, limit, (currentPage - 1) * limit);
    res.json({ deals, page: currentPage, limit, total, pageCount });
  });

  app.get('/api/deals/:id', (req, res) => {
    if (!getSession(req)) { res.status(401).json({ error: 'Not authenticated' }); return; }
    if (!dealIdSchema.safeParse(req.params.id).success) { res.status(400).json({ error: 'Invalid deal ID' }); return; }
    const deal = db.prepare('SELECT * FROM deals WHERE id = ? AND business_id = (SELECT id FROM businesses LIMIT 1)')
      .get(req.params.id);
    if (!deal) { res.status(404).json({ error: 'Deal not found' }); return; }
    res.json(deal);
  });

  app.put('/api/deals/:id', (req, res) => {
    const session = getSession(req);
    if (!session) { res.status(401).json({ error: 'Not authenticated' }); return; }
    if (req.get('x-csrf-token') !== session.csrf_token) { res.status(403).json({ error: 'Invalid CSRF token' }); return; }
    if (!dealIdSchema.safeParse(req.params.id).success) { res.status(400).json({ error: 'Invalid deal ID' }); return; }
    const parsed = dealUpdateSchema.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: 'Invalid deal data' }); return; }
    const changes = parsed.data;
    db.exec('BEGIN IMMEDIATE');
    try {
      const current = db.prepare(`SELECT * FROM deals WHERE id = ? AND business_id = (SELECT id FROM businesses LIMIT 1)`)
        .get(req.params.id) as { archived: number; customer_id: string | null; lead_id: string | null } | undefined;
      if (!current) { db.exec('ROLLBACK'); res.status(404).json({ error: 'Deal not found' }); return; }
      if (current.archived) { db.exec('ROLLBACK'); res.status(409).json({ error: 'Archived deals are read-only' }); return; }
      const nextCustomer = changes.customer_id === undefined ? current.customer_id : changes.customer_id;
      const nextLead = changes.lead_id === undefined ? current.lead_id : changes.lead_id;
      if (nextCustomer !== null && nextCustomer !== current.customer_id) {
        const customer = db.prepare('SELECT archived FROM customers WHERE id = ? AND business_id = (SELECT id FROM businesses LIMIT 1)')
          .get(nextCustomer) as { archived: number } | undefined;
        if (!customer || customer.archived) { db.exec('ROLLBACK'); res.status(400).json({ error: 'Customer is unavailable' }); return; }
      }
      let lead: { customer_id: string | null; archived: number } | undefined;
      if (nextLead !== null) {
        lead = db.prepare('SELECT customer_id, archived FROM leads WHERE id = ? AND business_id = (SELECT id FROM businesses LIMIT 1)')
          .get(nextLead) as typeof lead;
        if (!lead || (nextLead !== current.lead_id && lead.archived)) {
          db.exec('ROLLBACK'); res.status(400).json({ error: 'Lead is unavailable' }); return;
        }
      }
      if (nextCustomer && lead?.customer_id && nextCustomer !== lead.customer_id) {
        db.exec('ROLLBACK'); res.status(400).json({ error: 'Customer does not match the lead' }); return;
      }

      if (nextCustomer !== current.customer_id && nextCustomer !== null) {
        const conflictingActivity = db.prepare(`
          SELECT 1 FROM activities
          WHERE business_id = (SELECT id FROM businesses LIMIT 1)
            AND deal_id = ?
            AND customer_id IS NOT NULL
            AND customer_id <> ?
          LIMIT 1
        `).get(req.params.id, nextCustomer);
        if (conflictingActivity) {
          db.exec('ROLLBACK');
          res.status(409).json({ error: 'Customer conflicts with an existing linked activity' });
          return;
        }
        const crossLeadActivity = db.prepare(`
          SELECT 1 FROM activities
          WHERE business_id = (SELECT id FROM businesses LIMIT 1)
            AND deal_id = ?
            AND customer_id IS NULL
            AND lead_id IS NOT NULL
            AND lead_id IN (
              SELECT id FROM leads WHERE customer_id IS NOT NULL AND customer_id <> ?
            )
          LIMIT 1
        `).get(req.params.id, nextCustomer);
        if (crossLeadActivity) {
          db.exec('ROLLBACK');
          res.status(409).json({ error: 'Customer conflicts with an existing linked activity' });
          return;
        }
      }

      if (nextLead !== current.lead_id && nextLead !== null) {
        const conflictingActivityLead = db.prepare(`
          SELECT 1 FROM activities
          WHERE business_id = (SELECT id FROM businesses LIMIT 1)
            AND deal_id = ?
            AND lead_id IS NOT NULL
            AND lead_id <> ?
          LIMIT 1
        `).get(req.params.id, nextLead);
        if (conflictingActivityLead) {
          db.exec('ROLLBACK');
          res.status(409).json({ error: 'Lead conflicts with an existing linked activity' });
          return;
        }
        const newLeadCustomerRow = db.prepare(
          'SELECT customer_id FROM leads WHERE id = ? AND business_id = (SELECT id FROM businesses LIMIT 1)'
        ).get(nextLead) as { customer_id: string | null } | undefined;
        const newLeadCustomerId = newLeadCustomerRow?.customer_id ?? null;
        if (newLeadCustomerId) {
          const conflictingCustomerActivity = db.prepare(`
            SELECT 1 FROM activities
            WHERE business_id = (SELECT id FROM businesses LIMIT 1)
              AND deal_id = ?
              AND lead_id IS NULL
              AND customer_id IS NOT NULL
              AND customer_id <> ?
            LIMIT 1
          `).get(req.params.id, newLeadCustomerId);
          if (conflictingCustomerActivity) {
            db.exec('ROLLBACK');
            res.status(409).json({ error: 'Lead conflicts with an existing linked activity' });
            return;
          }
        }
      }

      if (changes.assigned_user_id && !db.prepare('SELECT 1 FROM users WHERE id = ?').get(changes.assigned_user_id)) {
        db.exec('ROLLBACK'); res.status(400).json({ error: 'Assigned user not found' }); return;
      }
      const fields: string[] = [];
      const args: (string | number | null)[] = [];
      for (const key of ['title', 'amount_minor', 'currency', 'status', 'customer_id', 'lead_id', 'assigned_user_id'] as const) {
        if (changes[key] !== undefined) { fields.push(`${key} = ?`); args.push(changes[key] as string | number | null); }
      }
      fields.push('updated_at = ?'); args.push(new Date().toISOString());
      db.prepare(`UPDATE deals SET ${fields.join(', ')} WHERE id = ? AND business_id = (SELECT id FROM businesses LIMIT 1) AND archived = 0`)
        .run(...args, req.params.id);
      audit(session.id, 'deal_updated');
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    res.json({ message: 'Deal updated' });
  });

  app.post('/api/deals/:id/archive', (req, res) => {
    const session = getSession(req);
    if (!session) { res.status(401).json({ error: 'Not authenticated' }); return; }
    if (session.role !== 'admin' && session.role !== 'manager') { res.status(403).json({ error: 'Forbidden' }); return; }
    if (req.get('x-csrf-token') !== session.csrf_token) { res.status(403).json({ error: 'Invalid CSRF token' }); return; }
    if (!dealIdSchema.safeParse(req.params.id).success) { res.status(400).json({ error: 'Invalid deal ID' }); return; }
    if (!z.object({}).strict().safeParse(req.body).success) { res.status(400).json({ error: 'Invalid archive request' }); return; }
    db.exec('BEGIN IMMEDIATE');
    try {
      const deal = db.prepare('SELECT archived FROM deals WHERE id = ? AND business_id = (SELECT id FROM businesses LIMIT 1)')
        .get(req.params.id) as { archived: number } | undefined;
      if (!deal) { db.exec('ROLLBACK'); res.status(404).json({ error: 'Deal not found' }); return; }
      if (deal.archived) { db.exec('ROLLBACK'); res.status(409).json({ error: 'Deal already archived' }); return; }
      db.prepare(`UPDATE deals SET archived = 1, updated_at = ? WHERE id = ? AND business_id = (SELECT id FROM businesses LIMIT 1) AND archived = 0`)
        .run(new Date().toISOString(), req.params.id);
      audit(session.id, 'deal_archived');
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    res.json({ message: 'Deal archived' });
  });


  // Activities and Follow-ups Endpoints (schema v3)
  const activityTypes = ['call', 'email', 'meeting', 'task', 'note'] as const;
  const activityStatuses = ['planned', 'completed', 'cancelled'] as const;

  const datetimeSchema = z.string().datetime().transform((value) => {
    return new Date(value).toISOString();
  });

  const activityCreateSchema = z.object({
    type: z.enum(activityTypes),
    title: z.string().trim().min(1).max(255),
    status: z.enum(activityStatuses).optional(),
    customer_id: z.string().uuid().nullable().optional(),
    lead_id: z.string().uuid().nullable().optional(),
    deal_id: z.string().uuid().nullable().optional(),
    assigned_user_id: z.string().uuid().nullable().optional(),
    due_at: datetimeSchema.nullable().optional()
  }).strict().refine(v => v.customer_id || v.lead_id || v.deal_id, {
    message: 'An activity must link to a customer, lead, or deal'
  });

  const activityUpdateSchema = z.object({
    type: z.enum(activityTypes).optional(),
    title: z.string().trim().min(1).max(255).optional(),
    status: z.enum(activityStatuses).optional(),
    customer_id: z.string().uuid().nullable().optional(),
    lead_id: z.string().uuid().nullable().optional(),
    deal_id: z.string().uuid().nullable().optional(),
    assigned_user_id: z.string().uuid().nullable().optional(),
    due_at: datetimeSchema.nullable().optional()
  }).strict().refine(v => Object.keys(v).length > 0, {
    message: 'At least one field is required'
  });

  const activityListQuerySchema = z.object({
    search: z.string().max(255).default(''),
    type: z.enum(activityTypes).optional(),
    status: z.enum(activityStatuses).optional(),
    customerId: z.string().uuid().optional(),
    leadId: z.string().uuid().optional(),
    dealId: z.string().uuid().optional(),
    assignedUserId: z.string().uuid().optional(),
    overdue: z.enum(['0', '1']).default('0'),
    archived: z.enum(['0', '1']).default('0'),
    page: z.coerce.number().int().min(1).max(1000000).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20)
  }).strict();

  const activityIdSchema = z.string().uuid();

  type ActivityRelations = {
    customer_id?: string | null;
    lead_id?: string | null;
    deal_id?: string | null;
    assigned_user_id?: string | null;
  };

  function validateActivityRelations(
    businessId: string,
    data: ActivityRelations
  ): { error: string; status: number } | undefined {
    if (data.customer_id) {
      const row = db.prepare('SELECT archived FROM customers WHERE id = ? AND business_id = ?')
        .get(data.customer_id, businessId) as { archived: number } | undefined;
      if (!row) return { error: 'Customer not found', status: 400 };
      if (row.archived) return { error: 'Customer is archived', status: 400 };
    }
    if (data.lead_id) {
      const row = db.prepare('SELECT archived FROM leads WHERE id = ? AND business_id = ?')
        .get(data.lead_id, businessId) as { archived: number } | undefined;
      if (!row) return { error: 'Lead not found', status: 400 };
      if (row.archived) return { error: 'Lead is archived', status: 400 };
    }
    if (data.deal_id) {
      const row = db.prepare('SELECT archived FROM deals WHERE id = ? AND business_id = ?')
        .get(data.deal_id, businessId) as { archived: number } | undefined;
      if (!row) return { error: 'Deal not found', status: 400 };
      if (row.archived) return { error: 'Deal is archived', status: 400 };
    }
    if (data.assigned_user_id) {
      const row = db.prepare('SELECT 1 FROM users WHERE id = ?').get(data.assigned_user_id);
      if (!row) return { error: 'Assigned user not found', status: 400 };
    }
    return undefined;
  }

  function validateActivityConsistency(
    data: ActivityRelations
  ): { error: string; status: number } | undefined {
    const customerId = data.customer_id ?? null;
    const leadId = data.lead_id ?? null;
    const dealId = data.deal_id ?? null;
    let leadCustomerId: string | null = null;
    let dealCustomerId: string | null = null;
    let dealLeadCustomerId: string | null = null;
    if (leadId) {
      const lead = db.prepare('SELECT customer_id FROM leads WHERE id = ? AND business_id = (SELECT id FROM businesses LIMIT 1)').get(leadId) as { customer_id: string | null } | undefined;
      leadCustomerId = lead?.customer_id ?? null;
      if (leadCustomerId && customerId && leadCustomerId !== customerId) {
        return { error: 'Customer does not match the linked lead', status: 400 };
      }
    }
    if (dealId) {
      const deal = db.prepare('SELECT customer_id, lead_id FROM deals WHERE id = ? AND business_id = (SELECT id FROM businesses LIMIT 1)').get(dealId) as { customer_id: string | null; lead_id: string | null } | undefined;
      dealCustomerId = deal?.customer_id ?? null;
      const dealLeadId = deal?.lead_id ?? null;
      if (dealCustomerId && customerId && dealCustomerId !== customerId) {
        return { error: 'Customer does not match the linked deal', status: 400 };
      }
      if (dealLeadId && leadId && dealLeadId !== leadId) {
        return { error: 'Lead does not match the linked deal', status: 400 };
      }
      if (dealLeadId) {
        const dealLead = db.prepare('SELECT customer_id FROM leads WHERE id = ? AND business_id = (SELECT id FROM businesses LIMIT 1)').get(dealLeadId) as { customer_id: string | null } | undefined;
        dealLeadCustomerId = dealLead?.customer_id ?? null;
        if (dealLeadCustomerId && customerId && dealLeadCustomerId !== customerId) {
          return { error: 'Customer does not match the deal\'s linked lead', status: 400 };
        }
      }
    }
    if (!customerId) {
      const effectiveCustomers = new Set<string>();
      if (leadCustomerId) effectiveCustomers.add(leadCustomerId);
      if (dealCustomerId) effectiveCustomers.add(dealCustomerId);
      if (dealLeadCustomerId) effectiveCustomers.add(dealLeadCustomerId);
      if (effectiveCustomers.size > 1) {
        return { error: 'Linked lead and deal belong to different customers', status: 400 };
      }
    }
    return undefined;
  }

  app.post('/api/activities', (req, res) => {
    const session = getSession(req);
    if (!session) { res.status(401).json({ error: 'Not authenticated' }); return; }
    if (req.get('x-csrf-token') !== session.csrf_token) { res.status(403).json({ error: 'Invalid CSRF token' }); return; }
    const parsed = activityCreateSchema.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: 'Invalid activity data' }); return; }
    const business = db.prepare('SELECT id FROM businesses LIMIT 1').get();
    if (!business) { res.status(400).json({ error: 'Business not configured' }); return; }
    const values = parsed.data;
    const id = randomUUID();
    const now = new Date().toISOString();
    db.exec('BEGIN IMMEDIATE');
    try {
      const relErr = validateActivityRelations(business.id as string, values);
      if (relErr) { db.exec('ROLLBACK'); res.status(relErr.status).json({ error: relErr.error }); return; }
      const conErr = validateActivityConsistency(values);
      if (conErr) { db.exec('ROLLBACK'); res.status(conErr.status).json({ error: conErr.error }); return; }
      const completed_at = values.status === 'completed' ? now : null;
      db.prepare(`INSERT INTO activities
        (id, business_id, customer_id, lead_id, deal_id, assigned_user_id, type, status, title, due_at, completed_at, archived, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`)
        .run(
          id, business.id,
          values.customer_id ?? null, values.lead_id ?? null, values.deal_id ?? null,
          values.assigned_user_id ?? null, values.type, values.status ?? 'planned',
          values.title, values.due_at ?? null, completed_at, now, now
        );
      audit(session.id, 'activity_created');
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    res.status(201).json({ id });
  });

  app.get('/api/activities', (req, res) => {
    if (!getSession(req)) { res.status(401).json({ error: 'Not authenticated' }); return; }
    const parsed = activityListQuerySchema.safeParse(req.query);
    if (!parsed.success) { res.status(400).json({ error: 'Invalid activity query' }); return; }
    const business = db.prepare('SELECT id FROM businesses LIMIT 1').get();
    if (!business) { res.status(400).json({ error: 'Business not configured' }); return; }
    const { search, type, status, customerId, leadId, dealId, assignedUserId, overdue, archived, page, limit } = parsed.data;
    const conditions = ['business_id = ?', 'archived = ?'];
    const values: (string | number)[] = [business.id as string, Number(archived)];
    if (search) {
      conditions.push("title LIKE ? ESCAPE '\\'");
      values.push(`%${search.replace(/[\\%_]/g, '\\$&')}%`);
    }
    if (type) { conditions.push('type = ?'); values.push(type); }
    if (status) { conditions.push('status = ?'); values.push(status); }
    if (customerId) { conditions.push('customer_id = ?'); values.push(customerId); }
    if (leadId) { conditions.push('lead_id = ?'); values.push(leadId); }
    if (dealId) { conditions.push('deal_id = ?'); values.push(dealId); }
    if (assignedUserId) { conditions.push('assigned_user_id = ?'); values.push(assignedUserId); }
    if (overdue === '1') {
      conditions.push("status = 'planned'");
      conditions.push('due_at IS NOT NULL');
      conditions.push("strftime('%Y-%m-%dT%H:%M:%fZ', due_at) < ?");
      values.push(new Date().toISOString());
    }
    const where = conditions.join(' AND ');
    const total = Number(db.prepare(`SELECT COUNT(*) AS total FROM activities WHERE ${where}`).get(...values)?.total ?? 0);
    const pageCount = Math.max(1, Math.ceil(total / limit));
    const currentPage = Math.min(page, pageCount);
    const rows = db.prepare(`SELECT * FROM activities WHERE ${where}
      ORDER BY
        CASE WHEN status = 'planned' AND due_at IS NOT NULL THEN 0 ELSE 1 END,
        due_at IS NULL,
        strftime('%Y-%m-%dT%H:%M:%fZ', due_at) ASC,
        created_at DESC, id DESC
      LIMIT ? OFFSET ?`)
      .all(...values, limit, (currentPage - 1) * limit);
    res.json({ activities: rows, page: currentPage, limit, total, pageCount });
  });

  app.get('/api/activities/:id', (req, res) => {
    if (!getSession(req)) { res.status(401).json({ error: 'Not authenticated' }); return; }
    if (!activityIdSchema.safeParse(req.params.id).success) { res.status(400).json({ error: 'Invalid activity ID' }); return; }
    const row = db.prepare('SELECT * FROM activities WHERE id = ? AND business_id = (SELECT id FROM businesses LIMIT 1)')
      .get(req.params.id);
    if (!row) { res.status(404).json({ error: 'Activity not found' }); return; }
    res.json(row);
  });

  app.put('/api/activities/:id', (req, res) => {
    const session = getSession(req);
    if (!session) { res.status(401).json({ error: 'Not authenticated' }); return; }
    if (req.get('x-csrf-token') !== session.csrf_token) { res.status(403).json({ error: 'Invalid CSRF token' }); return; }
    if (!activityIdSchema.safeParse(req.params.id).success) { res.status(400).json({ error: 'Invalid activity ID' }); return; }
    const parsed = activityUpdateSchema.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: 'Invalid activity data' }); return; }
    const changes = parsed.data;
    db.exec('BEGIN IMMEDIATE');
    try {
      const current = db.prepare('SELECT * FROM activities WHERE id = ? AND business_id = (SELECT id FROM businesses LIMIT 1)')
        .get(req.params.id) as {
          archived: number; status: string;
          customer_id: string | null; lead_id: string | null; deal_id: string | null;
          completed_at: string | null;
        } | undefined;
      if (!current) { db.exec('ROLLBACK'); res.status(404).json({ error: 'Activity not found' }); return; }
      if (current.archived) { db.exec('ROLLBACK'); res.status(409).json({ error: 'Archived activities are read-only' }); return; }

      const relationPatch: ActivityRelations = {};
      if (changes.customer_id !== undefined && changes.customer_id !== current.customer_id) relationPatch.customer_id = changes.customer_id;
      if (changes.lead_id !== undefined && changes.lead_id !== current.lead_id) relationPatch.lead_id = changes.lead_id;
      if (changes.deal_id !== undefined && changes.deal_id !== current.deal_id) relationPatch.deal_id = changes.deal_id;
      if (changes.assigned_user_id !== undefined) relationPatch.assigned_user_id = changes.assigned_user_id;

      const businessRow = db.prepare('SELECT id FROM businesses LIMIT 1').get();
      if (!businessRow) { db.exec('ROLLBACK'); res.status(400).json({ error: 'Business not configured' }); return; }

      const relErr = validateActivityRelations(businessRow.id as string, relationPatch);
      if (relErr) { db.exec('ROLLBACK'); res.status(relErr.status).json({ error: relErr.error }); return; }

      const nextCustomer = changes.customer_id === undefined ? current.customer_id : changes.customer_id;
      const nextLead = changes.lead_id === undefined ? current.lead_id : changes.lead_id;
      const nextDeal = changes.deal_id === undefined ? current.deal_id : changes.deal_id;
      if (!nextCustomer && !nextLead && !nextDeal) {
        db.exec('ROLLBACK');
        res.status(400).json({ error: 'An activity must link to a customer, lead, or deal' });
        return;
      }

      const conErr = validateActivityConsistency({ customer_id: nextCustomer, lead_id: nextLead, deal_id: nextDeal });
      if (conErr) { db.exec('ROLLBACK'); res.status(conErr.status).json({ error: conErr.error }); return; }

      const fields: string[] = [];
      const args: (string | number | null)[] = [];
      for (const key of ['type', 'title', 'status', 'customer_id', 'lead_id', 'deal_id', 'assigned_user_id', 'due_at'] as const) {
        if (changes[key] !== undefined) { fields.push(`${key} = ?`); args.push(changes[key] as string | null); }
      }
      if (changes.status !== undefined) {
        const completedAt = changes.status === 'completed'
          ? (current.completed_at ?? new Date().toISOString())
          : null;
        fields.push('completed_at = ?'); args.push(completedAt);
      }
      fields.push('updated_at = ?'); args.push(new Date().toISOString());
      db.prepare(`UPDATE activities SET ${fields.join(', ')} WHERE id = ? AND business_id = (SELECT id FROM businesses LIMIT 1) AND archived = 0`)
        .run(...args, req.params.id);
      audit(session.id, 'activity_updated');
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    res.json({ message: 'Activity updated' });
  });

  app.post('/api/activities/:id/archive', (req, res) => {
    const session = getSession(req);
    if (!session) { res.status(401).json({ error: 'Not authenticated' }); return; }
    if (session.role !== 'admin' && session.role !== 'manager') { res.status(403).json({ error: 'Forbidden' }); return; }
    if (req.get('x-csrf-token') !== session.csrf_token) { res.status(403).json({ error: 'Invalid CSRF token' }); return; }
    if (!activityIdSchema.safeParse(req.params.id).success) { res.status(400).json({ error: 'Invalid activity ID' }); return; }
    if (!z.object({}).strict().safeParse(req.body).success) { res.status(400).json({ error: 'Invalid archive request' }); return; }
    db.exec('BEGIN IMMEDIATE');
    try {
      const row = db.prepare('SELECT archived FROM activities WHERE id = ? AND business_id = (SELECT id FROM businesses LIMIT 1)')
        .get(req.params.id) as { archived: number } | undefined;
      if (!row) { db.exec('ROLLBACK'); res.status(404).json({ error: 'Activity not found' }); return; }
      if (row.archived) { db.exec('ROLLBACK'); res.status(409).json({ error: 'Activity already archived' }); return; }
      db.prepare('UPDATE activities SET archived = 1, updated_at = ? WHERE id = ? AND business_id = (SELECT id FROM businesses LIMIT 1) AND archived = 0')
        .run(new Date().toISOString(), req.params.id);
      audit(session.id, 'activity_archived');
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    res.json({ message: 'Activity archived' });
  });


  // CRM Dashboard Endpoint (schema v3, read-only aggregation).
  //
  // Per-currency sums are accumulated in BigInt from individual
  // deals.amount_minor values. SQL SUM() is not used because integer SUM()
  // raises a runtime overflow error at the signed 64-bit limit (it does not
  // promote to REAL), and floating-point promotion would in any case lose
  // precision above 2^53. Reading per-row integers and summing in BigInt
  // avoids both failure modes.
  app.get('/api/dashboard', (req, res) => {
    const session = getSession(req);
    if (!session) { res.status(401).json({ error: 'Not authenticated' }); return; }
    const business = db.prepare('SELECT id FROM businesses LIMIT 1').get();
    if (!business) { res.status(400).json({ error: 'Business not configured' }); return; }
    const businessId = business.id as string;

    const activeCustomers = Number(db.prepare(
      'SELECT COUNT(*) AS n FROM customers WHERE business_id = ? AND archived = 0'
    ).get(businessId)?.n ?? 0);

    const activeContacts = Number(db.prepare(`
      SELECT COUNT(*) AS n FROM contacts
      JOIN customers ON customers.id = contacts.customer_id
      WHERE customers.business_id = ? AND contacts.archived = 0 AND customers.archived = 0
    `).get(businessId)?.n ?? 0);

    const leadRows = db.prepare(`
      SELECT status, COUNT(*) AS n FROM leads
      WHERE business_id = ? AND archived = 0
      GROUP BY status
    `).all(businessId) as { status: string; n: number }[];
    const leadStatuses = ['new', 'contacted', 'qualified', 'converted', 'lost'] as const;
    const leadsByStatus = Object.fromEntries(leadStatuses.map(st => [st, 0])) as Record<string, number>;
    for (const row of leadRows) if (row.status in leadsByStatus) leadsByStatus[row.status] = Number(row.n);
    const totalLeads = Number(db.prepare(
      'SELECT COUNT(*) AS n FROM leads WHERE business_id = ? AND archived = 0'
    ).get(businessId)?.n ?? 0);

    const dealRows = db.prepare(`
      SELECT status, COUNT(*) AS n FROM deals
      WHERE business_id = ? AND archived = 0
      GROUP BY status
    `).all(businessId) as { status: string; n: number }[];
    const dealStatuses = ['open', 'won', 'lost'] as const;
    const dealsByStatus = Object.fromEntries(dealStatuses.map(st => [st, 0])) as Record<string, number>;
    for (const row of dealRows) if (row.status in dealsByStatus) dealsByStatus[row.status] = Number(row.n);
    const totalDeals = Number(db.prepare(
      'SELECT COUNT(*) AS n FROM deals WHERE business_id = ? AND archived = 0'
    ).get(businessId)?.n ?? 0);

    function formatBigIntMajor(totalMinor: bigint, currency: string): string {
      const digits = new Intl.NumberFormat(undefined, { style: 'currency', currency }).resolvedOptions().maximumFractionDigits;
      if (digits === undefined) return totalMinor.toString();
      if (digits === 0) return totalMinor.toString();
      const factor = 10n ** BigInt(digits);
      const whole = totalMinor / factor;
      const fraction = totalMinor % factor;
      const fracStr = fraction.toString().padStart(digits, '0');
      return `${whole.toString()}.${fracStr}`;
    }

    type SafeBucket = {
      currency: string;
      count: number;
      total_minor: number | null;
      total_major: string;
      overflow: boolean;
    };

    function aggregatePerCurrency(rows: { currency: string; amount_minor_text: string }[]): SafeBucket[] {
      const grouped = new Map<string, { count: number; total: bigint }>();
      for (const row of rows) {
        const cur = String(row.currency);
        const current = grouped.get(cur) ?? { count: 0, total: 0n };
        current.count += 1;
        current.total += BigInt(String(row.amount_minor_text));
        grouped.set(cur, current);
      }
      const maxSafe = BigInt(Number.MAX_SAFE_INTEGER);
      const out: SafeBucket[] = [];
      for (const [currency, { count, total }] of [...grouped.entries()].sort(([a], [b]) => a.localeCompare(b))) {
        if (total < 0n || total > maxSafe) {
          out.push({
            currency,
            count,
            total_minor: null,
            total_major: formatBigIntMajor(total, currency),
            overflow: true
          });
        } else {
          const minorNumber = Number(total);
          out.push({
            currency,
            count,
            total_minor: minorNumber,
            total_major: amountMinorToMajorInput(minorNumber, currency),
            overflow: false
          });
        }
      }
      return out;
    }

    const dealAmounts = db.prepare(`
      SELECT currency, CAST(amount_minor AS TEXT) AS amount_minor_text FROM deals
      WHERE business_id = ? AND archived = 0 AND status = ?
      ORDER BY currency ASC, id ASC
    `);
    const pipelineByCurrency = aggregatePerCurrency(dealAmounts.all(businessId, 'open') as { currency: string; amount_minor_text: string }[]);
    const wonByCurrency = aggregatePerCurrency(dealAmounts.all(businessId, 'won') as { currency: string; amount_minor_text: string }[]);
    const financial = {
      sales: aggregatePerCurrency(db.prepare(`
        SELECT currency, CAST(total_minor AS TEXT) AS amount_minor_text
        FROM sales WHERE business_id = ? AND status = 'finalized'
      `).all(businessId) as { currency: string; amount_minor_text: string }[]),
      invoices: aggregatePerCurrency(db.prepare(`
        SELECT currency, CAST(total_minor AS TEXT) AS amount_minor_text
        FROM invoices WHERE business_id = ? AND status = 'issued'
      `).all(businessId) as { currency: string; amount_minor_text: string }[])
    };

    const activityStatusRows = db.prepare(`
      SELECT status, COUNT(*) AS n FROM activities
      WHERE business_id = ? AND archived = 0
      GROUP BY status
    `).all(businessId) as { status: string; n: number }[];
    const activitiesByStatus = { planned: 0, completed: 0, cancelled: 0 } as Record<string, number>;
    for (const row of activityStatusRows) if (row.status in activitiesByStatus) activitiesByStatus[row.status] = Number(row.n);
    const totalActivities = Number(db.prepare(
      'SELECT COUNT(*) AS n FROM activities WHERE business_id = ? AND archived = 0'
    ).get(businessId)?.n ?? 0);
    const nowIso = new Date().toISOString();
    const overdueActivities = Number(db.prepare(`
      SELECT COUNT(*) AS n FROM activities
      WHERE business_id = ? AND archived = 0 AND status = 'planned'
        AND due_at IS NOT NULL AND strftime('%Y-%m-%dT%H:%M:%fZ', due_at) < ?
    `).get(businessId, nowIso)?.n ?? 0);

    const upcoming = db.prepare(`
      SELECT id, type, status, title, due_at, customer_id, lead_id, deal_id, assigned_user_id
      FROM activities
      WHERE business_id = ? AND archived = 0 AND status = 'planned'
        AND due_at IS NOT NULL AND strftime('%Y-%m-%dT%H:%M:%fZ', due_at) >= ?
      ORDER BY strftime('%Y-%m-%dT%H:%M:%fZ', due_at) ASC, id ASC
      LIMIT 10
    `).all(businessId, nowIso);

    const recent = db.prepare(`
      SELECT id, type, status, title, due_at, completed_at, created_at,
             customer_id, lead_id, deal_id, assigned_user_id
      FROM activities
      WHERE business_id = ? AND archived = 0
      ORDER BY created_at DESC, id DESC
      LIMIT 10
    `).all(businessId);

    const inventoryCounts = db.prepare(`
      SELECT
        COUNT(*) AS activeProducts,
        COUNT(CASE WHEN stock_quantity <= low_stock_threshold THEN 1 END) AS lowStock,
        COUNT(CASE WHEN stock_quantity = 0 THEN 1 END) AS outOfStock
      FROM products
      WHERE business_id = ? AND archived = 0
    `).get(businessId);

    const lowStockProducts = db.prepare(`
      SELECT id, name, sku, unit, stock_quantity, low_stock_threshold
      FROM products
      WHERE business_id = ? AND archived = 0
        AND stock_quantity <= low_stock_threshold
      ORDER BY stock_quantity ASC, name COLLATE NOCASE ASC, id ASC
      LIMIT 10
    `).all(businessId);

    res.json({
      inventory: {
        activeProducts: Number(inventoryCounts?.activeProducts ?? 0),
        lowStock: Number(inventoryCounts?.lowStock ?? 0),
        outOfStock: Number(inventoryCounts?.outOfStock ?? 0),
        lowStockProducts
      },
      customers: { active: activeCustomers, activeContacts },
      leads: { total: totalLeads, byStatus: leadsByStatus },
      deals: { total: totalDeals, byStatus: dealsByStatus },
      financial: {
        ...financial,
        cash: session.role === 'sales' ? null : cashDashboard(db, businessId)
      },
      pipeline: { byCurrency: pipelineByCurrency, wonByCurrency },
      activities: {
        total: totalActivities,
        byStatus: activitiesByStatus,
        overdue: overdueActivities
      },
      upcomingFollowUps: upcoming,
      recentActivities: recent,
      generatedAt: nowIso
    });
  });


  // Product Categories Management (Batch 04B-1A)

  const categorySchema = z.object({
    name: z.string().trim().min(1).max(255),
    description: z.string().trim().max(2000).nullable().optional()
  }).strict();

  const categoryUpdateSchema = categorySchema.partial()
    .refine(value => Object.keys(value).length > 0);

  const categoryListSchema = z.object({
    search: z.string().trim().max(255).default(''),
    archived: z.enum(['0', '1']).default('0'),
    page: z.string().regex(/^[1-9]\d*$/)
      .transform(Number)
      .pipe(z.number().int().min(1).max(Number.MAX_SAFE_INTEGER))
      .optional().default(1),
    limit: z.string().regex(/^[1-9]\d*$/)
      .transform(Number)
      .pipe(z.number().int().min(1).max(100))
      .optional().default(20)
  }).strict();

  const categoryIdSchema = z.string().uuid();

  function inventoryBusinessId(): string | undefined {
    const rows = db.prepare(
      'SELECT id FROM businesses LIMIT 2'
    ).all();

    if (rows.length > 1) {
      throw new Error('Ambiguous single-business configuration');
    }

    return rows.length === 1
      ? String(rows[0]?.id)
      : undefined;
  }

  function inventoryMutationSession(req: Request, res: Response) {
    const session = getSession(req);
    if (!session) {
      res.status(401).json({ error: 'Not authenticated' });
      return undefined;
    }
    if (session.role !== 'admin' && session.role !== 'manager') {
      res.status(403).json({ error: 'Forbidden' });
      return undefined;
    }
    if (req.get('x-csrf-token') !== session.csrf_token) {
      res.status(403).json({ error: 'Invalid CSRF token' });
      return undefined;
    }
    return session;
  }

  // Called only inside BEGIN IMMEDIATE.
  // Explicit positive rowids avoid the historical -1 sentinel conflict.
  function nextInventoryRowid(table: 'product_categories' | 'products' | 'inventory_movements'): bigint {
    const statement = db.prepare(`
      SELECT rowid AS rid
      FROM ${table}
      WHERE rowid > 0
      ORDER BY rowid DESC
      LIMIT 1
    `);
    statement.setReadBigInts(true);
    const highest = statement.get()?.rid as bigint | undefined;
    const max = 9223372036854775807n;

    if (highest === undefined) return 1n;
    if (highest < max) return highest + 1n;

    // A historical maximum rowid must not cause overflow.
    const gap = db.prepare(`
      SELECT CASE
        WHEN NOT EXISTS (
          SELECT 1 FROM ${table} WHERE rowid = 1
        ) THEN 1
        ELSE (
          SELECT a.rowid + 1
          FROM ${table} a
          WHERE a.rowid >= 1
            AND a.rowid < 9223372036854775807
            AND NOT EXISTS (
              SELECT 1 FROM ${table} b
              WHERE b.rowid = a.rowid + 1
            )
          ORDER BY a.rowid
          LIMIT 1
        )
      END AS rid
    `);
    gap.setReadBigInts(true);
    const available = gap.get()?.rid;
    if (typeof available !== 'bigint' || available <= 0n) {
      throw new Error('Inventory rowid allocation exhausted');
    }
    return available;
  }

  app.get('/api/product-categories', (req, res) => {
    if (!getSession(req)) {
      res.status(401).json({ error: 'Not authenticated' });
      return;
    }

    const parsed = categoryListSchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid category query' });
      return;
    }

    const businessId = inventoryBusinessId();
    if (!businessId) {
      res.status(400).json({ error: 'Business not configured' });
      return;
    }

    const { search, archived, page, limit } = parsed.data;
    const pattern = `%${search.replace(/[\\%_]/g, '\\$&')}%`;
    const filter = `
      business_id = ? AND archived = ?
      AND (
        name LIKE ? ESCAPE '\\'
        OR COALESCE(description, '') LIKE ? ESCAPE '\\'
      )
    `;

    const total = Number(db.prepare(`
      SELECT COUNT(*) AS total
      FROM product_categories WHERE ${filter}
    `).get(businessId, archived, pattern, pattern)?.total ?? 0);

    const pageCount = Math.max(1, Math.ceil(total / limit));
    const currentPage = Math.min(page, pageCount);

    const categories = db.prepare(`
      SELECT id, business_id, name, description,
             archived, created_at, updated_at
      FROM product_categories
      WHERE ${filter}
      ORDER BY name COLLATE NOCASE ASC, id ASC
      LIMIT ? OFFSET ?
    `).all(
      businessId, archived, pattern, pattern,
      limit, (currentPage - 1) * limit
    );

    res.json({
      categories, page: currentPage, limit, total, pageCount
    });
  });

  app.get('/api/product-categories/:id', (req, res) => {
    if (!getSession(req)) {
      res.status(401).json({ error: 'Not authenticated' });
      return;
    }

    const parsedId = categoryIdSchema.safeParse(req.params.id);
    if (!parsedId.success) {
      res.status(400).json({ error: 'Invalid category ID' });
      return;
    }

    const businessId = inventoryBusinessId();
    if (!businessId) {
      res.status(400).json({ error: 'Business not configured' });
      return;
    }

    const row = db.prepare(`
      SELECT id, business_id, name, description,
             archived, created_at, updated_at
      FROM product_categories
      WHERE id = ? AND business_id = ?
    `).get(parsedId.data, businessId);

    if (!row) {
      res.status(404).json({ error: 'Category not found' });
      return;
    }
    res.json(row);
  });

  app.post('/api/product-categories', (req, res) => {
    const session = inventoryMutationSession(req, res);
    if (!session) return;

    const parsed = categorySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid category data' });
      return;
    }

    const { name, description } = parsed.data;
    const id = randomUUID();
    const now = new Date().toISOString();

    db.exec('BEGIN IMMEDIATE');
    try {
      const businessId = inventoryBusinessId();
      if (!businessId) {
        db.exec('ROLLBACK');
        res.status(400).json({ error: 'Business not configured' });
        return;
      }

      const duplicate = db.prepare(`
        SELECT id FROM product_categories
        WHERE business_id = ? AND name = ? COLLATE NOCASE
      `).get(businessId, name);

      if (duplicate) {
        db.exec('ROLLBACK');
        res.status(409).json({ error: 'Category name already exists' });
        return;
      }

      db.prepare(`
        INSERT INTO product_categories
          (rowid, id, business_id, name, description,
           archived, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, 0, ?, ?)
      `).run(
        nextInventoryRowid('product_categories'), id, businessId,
        name, description ?? null, now, now
      );

      audit(session.id, 'product_category_created');
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }

    res.status(201).json({ id });
  });

  app.put('/api/product-categories/:id', (req, res) => {
    const session = inventoryMutationSession(req, res);
    if (!session) return;

    const parsedId = categoryIdSchema.safeParse(req.params.id);
    const parsed = categoryUpdateSchema.safeParse(req.body);

    if (!parsedId.success || !parsed.success) {
      res.status(400).json({ error: 'Invalid category update' });
      return;
    }

    const id = parsedId.data;

    db.exec('BEGIN IMMEDIATE');
    try {
      const businessId = inventoryBusinessId();
      if (!businessId) {
        db.exec('ROLLBACK');
        res.status(400).json({ error: 'Business not configured' });
        return;
      }

      const existing = db.prepare(`
        SELECT name, description, archived
        FROM product_categories
        WHERE id = ? AND business_id = ?
      `).get(id, businessId);

      if (!existing) {
        db.exec('ROLLBACK');
        res.status(404).json({ error: 'Category not found' });
        return;
      }

      if (existing.archived) {
        db.exec('ROLLBACK');
        res.status(409).json({ error: 'Category is archived' });
        return;
      }

      const name = parsed.data.name ?? String(existing.name);
      const description = parsed.data.description === undefined
        ? existing.description
        : parsed.data.description;

      const duplicate = db.prepare(`
        SELECT id FROM product_categories
        WHERE business_id = ?
          AND name = ? COLLATE NOCASE
          AND id <> ?
      `).get(businessId, name, id);

      if (duplicate) {
        db.exec('ROLLBACK');
        res.status(409).json({ error: 'Category name already exists' });
        return;
      }

      db.prepare(`
        UPDATE product_categories
        SET name = ?, description = ?, updated_at = ?
        WHERE id = ? AND business_id = ?
      `).run(
        name, description, new Date().toISOString(),
        id, businessId
      );

      audit(session.id, 'product_category_updated');
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }

    res.json({ message: 'Category updated' });
  });

  app.post('/api/product-categories/:id/archive', (req, res) => {
    const session = inventoryMutationSession(req, res);
    if (!session) return;

    const parsedId = categoryIdSchema.safeParse(req.params.id);
    if (!parsedId.success ||
        !z.object({}).strict().safeParse(req.body).success) {
      res.status(400).json({ error: 'Invalid archive request' });
      return;
    }

    const id = parsedId.data;

    db.exec('BEGIN IMMEDIATE');
    try {
      const businessId = inventoryBusinessId();
      if (!businessId) {
        db.exec('ROLLBACK');
        res.status(400).json({ error: 'Business not configured' });
        return;
      }

      const existing = db.prepare(`
        SELECT archived FROM product_categories
        WHERE id = ? AND business_id = ?
      `).get(id, businessId);

      if (!existing) {
        db.exec('ROLLBACK');
        res.status(404).json({ error: 'Category not found' });
        return;
      }

      if (existing.archived) {
        db.exec('ROLLBACK');
        res.status(409).json({ error: 'Category already archived' });
        return;
      }

      db.prepare(`
        UPDATE product_categories
        SET archived = 1, updated_at = ?
        WHERE id = ? AND business_id = ?
      `).run(new Date().toISOString(), id, businessId);

      audit(session.id, 'product_category_archived');
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }

    res.json({ message: 'Category archived' });
  });


  // Products Management (Batch 04B-1B)

  const productIntegerSchema = z.number()
    .int().min(0).max(Number.MAX_SAFE_INTEGER);

  const productSchema = z.object({
    name: z.string().trim().min(1).max(255),
    sku: z.string().trim().min(1).max(100),
    description: z.string().trim().max(2000).nullable().optional(),
    category_id: z.string().uuid().nullable().optional(),
    unit: z.string().trim().min(1).max(50).optional(),
    price_minor: productIntegerSchema,
    cost_minor: productIntegerSchema,
    currency: z.string().regex(/^[A-Z]{3}$/)
      .refine(value => currencyCodes.has(value), 'Invalid currency code'),
    low_stock_threshold: productIntegerSchema.optional()
  }).strict();

  const productUpdateSchema = productSchema.partial()
    .refine(value => Object.keys(value).length > 0);

  const productListSchema = categoryListSchema.extend({
    categoryId: z.string().uuid().optional(),
    lowStock: z.enum(['0', '1']).optional()
  }).strict();

  const productIdSchema = z.string().uuid();

  function productCategoryAvailable(
    businessId: string,
    categoryId: string
  ): boolean {
    return Boolean(db.prepare(`
      SELECT id FROM product_categories
      WHERE id = ? AND business_id = ? AND archived = 0
    `).get(categoryId, businessId));
  }

  // Sales users may see selling prices, but not internal cost prices.
  function productProjection(role: Role): string {
    return `
      p.id, p.business_id, p.category_id, p.sku,
      p.name, p.description, p.unit, p.price_minor,
      ${role === 'sales' ? '' : 'p.cost_minor,'}
      p.currency, p.stock_quantity, p.low_stock_threshold,
      p.archived, p.created_at, p.updated_at,
      COALESCE((
        SELECT m.ledger_seq FROM inventory_movements m
        WHERE m.business_id = p.business_id AND m.product_id = p.id
        ORDER BY m.ledger_seq DESC LIMIT 1
      ), 0) AS stock_version,
      c.name AS category_name,
      c.archived AS category_archived
    `;
  }

  app.get('/api/products', (req, res) => {
    const session = getSession(req);
    if (!session) {
      res.status(401).json({ error: 'Not authenticated' });
      return;
    }

    const parsed = productListSchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid product query' });
      return;
    }

    const businessId = inventoryBusinessId();
    if (!businessId) {
      res.status(400).json({ error: 'Business not configured' });
      return;
    }

    const {
      search, archived, page, limit, categoryId, lowStock
    } = parsed.data;

    const pattern = `%${search.replace(/[\\%_]/g, '\\$&')}%`;

    const filter = `
      p.business_id = ?
      AND p.archived = ?
      AND (
        p.name LIKE ? ESCAPE '\\'
        OR p.sku LIKE ? ESCAPE '\\'
        OR COALESCE(p.description, '') LIKE ? ESCAPE '\\'
      )
      AND (? IS NULL OR p.category_id = ?)
      AND (
        ? IS NULL
        OR (? = '1' AND p.stock_quantity <= p.low_stock_threshold)
        OR (? = '0' AND p.stock_quantity > p.low_stock_threshold)
      )
    `;

    const params = [
      businessId, archived,
      pattern, pattern, pattern,
      categoryId ?? null, categoryId ?? null,
      lowStock ?? null, lowStock ?? null, lowStock ?? null
    ];

    const total = Number(db.prepare(`
      SELECT COUNT(*) AS total
      FROM products p WHERE ${filter}
    `).get(...params)?.total ?? 0);

    const pageCount = Math.max(1, Math.ceil(total / limit));
    const currentPage = Math.min(page, pageCount);

    const products = db.prepare(`
      SELECT ${productProjection(session.role)}
      FROM products p
      LEFT JOIN product_categories c
        ON c.id = p.category_id
        AND c.business_id = p.business_id
      WHERE ${filter}
      ORDER BY p.name COLLATE NOCASE ASC, p.id ASC
      LIMIT ? OFFSET ?
    `).all(...params, limit, (currentPage - 1) * limit);

    res.json({
      products, page: currentPage, limit, total, pageCount
    });
  });

  app.get('/api/products/:id', (req, res) => {
    const session = getSession(req);
    if (!session) {
      res.status(401).json({ error: 'Not authenticated' });
      return;
    }

    const parsedId = productIdSchema.safeParse(req.params.id);
    if (!parsedId.success) {
      res.status(400).json({ error: 'Invalid product ID' });
      return;
    }

    const businessId = inventoryBusinessId();
    if (!businessId) {
      res.status(400).json({ error: 'Business not configured' });
      return;
    }

    const product = db.prepare(`
      SELECT ${productProjection(session.role)}
      FROM products p
      LEFT JOIN product_categories c
        ON c.id = p.category_id
        AND c.business_id = p.business_id
      WHERE p.id = ? AND p.business_id = ?
    `).get(parsedId.data, businessId);

    if (!product) {
      res.status(404).json({ error: 'Product not found' });
      return;
    }

    res.json(product);
  });

  app.post('/api/products', (req, res) => {
    const session = inventoryMutationSession(req, res);
    if (!session) return;

    const parsed = productSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid product data' });
      return;
    }

    const values = parsed.data;
    const id = randomUUID();
    const now = new Date().toISOString();

    db.exec('BEGIN IMMEDIATE');
    try {
      const businessId = inventoryBusinessId();

      if (!businessId) {
        db.exec('ROLLBACK');
        res.status(400).json({ error: 'Business not configured' });
        return;
      }

      if (values.category_id &&
          !productCategoryAvailable(businessId, values.category_id)) {
        db.exec('ROLLBACK');
        res.status(409).json({ error: 'Category is unavailable' });
        return;
      }

      const duplicate = db.prepare(`
        SELECT id FROM products
        WHERE business_id = ? AND sku = ? COLLATE NOCASE
      `).get(businessId, values.sku);

      if (duplicate) {
        db.exec('ROLLBACK');
        res.status(409).json({ error: 'SKU already exists' });
        return;
      }

      db.prepare(`
        INSERT INTO products (
          rowid, id, business_id, category_id,
          sku, name, description, unit,
          price_minor, cost_minor, currency,
          stock_quantity, low_stock_threshold,
          archived, created_at, updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 0, ?, ?)
      `).run(
        nextInventoryRowid('products'),
        id, businessId, values.category_id ?? null,
        values.sku, values.name, values.description ?? null,
        values.unit ?? 'piece',
        values.price_minor, values.cost_minor, values.currency,
        values.low_stock_threshold ?? 0,
        now, now
      );

      audit(session.id, 'product_created');
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }

    res.status(201).json({ id });
  });

  app.put('/api/products/:id', (req, res) => {
    const session = inventoryMutationSession(req, res);
    if (!session) return;

    const parsedId = productIdSchema.safeParse(req.params.id);
    const parsed = productUpdateSchema.safeParse(req.body);

    if (!parsedId.success || !parsed.success) {
      res.status(400).json({ error: 'Invalid product update' });
      return;
    }

    const id = parsedId.data;
    const values = parsed.data;

    db.exec('BEGIN IMMEDIATE');
    try {
      const businessId = inventoryBusinessId();

      if (!businessId) {
        db.exec('ROLLBACK');
        res.status(400).json({ error: 'Business not configured' });
        return;
      }

      const existing = db.prepare(`
        SELECT * FROM products
        WHERE id = ? AND business_id = ?
      `).get(id, businessId);

      if (!existing) {
        db.exec('ROLLBACK');
        res.status(404).json({ error: 'Product not found' });
        return;
      }

      if (existing.archived) {
        db.exec('ROLLBACK');
        res.status(409).json({ error: 'Product is archived' });
        return;
      }

      if (values.category_id &&
          values.category_id !== existing.category_id &&
          !productCategoryAvailable(businessId, values.category_id)) {
        db.exec('ROLLBACK');
        res.status(409).json({ error: 'Category is unavailable' });
        return;
      }

      // Prevent silent reinterpretation of monetary minor units.
      if (values.currency !== undefined &&
          values.currency !== existing.currency &&
          (values.price_minor === undefined ||
           values.cost_minor === undefined)) {
        db.exec('ROLLBACK');
        res.status(400).json({
          error: 'Currency changes require both prices'
        });
        return;
      }

      const sku = values.sku ?? String(existing.sku);

      const duplicate = db.prepare(`
        SELECT id FROM products
        WHERE business_id = ?
          AND sku = ? COLLATE NOCASE
          AND id <> ?
      `).get(businessId, sku, id);

      if (duplicate) {
        db.exec('ROLLBACK');
        res.status(409).json({ error: 'SKU already exists' });
        return;
      }

      const fields = [];
      const bindings: (string | number | null)[] = [];

      // Only explicitly permitted metadata fields can be updated.
      for (const key of [
        'name', 'sku', 'description', 'category_id',
        'unit', 'price_minor', 'cost_minor',
        'currency', 'low_stock_threshold'
      ] as const) {
        const value = values[key];
        if (value !== undefined) {
          fields.push(`${key} = ?`);
          bindings.push(value);
        }
      }

      fields.push('updated_at = ?');
      bindings.push(new Date().toISOString());

      db.prepare(`
        UPDATE products
        SET ${fields.join(', ')}
        WHERE id = ? AND business_id = ? AND archived = 0
      `).run(...bindings, id, businessId);

      audit(session.id, 'product_updated');
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }

    res.json({ message: 'Product updated' });
  });

  app.post('/api/products/:id/archive', (req, res) => {
    const session = inventoryMutationSession(req, res);
    if (!session) return;

    const parsedId = productIdSchema.safeParse(req.params.id);

    if (!parsedId.success ||
        !z.object({}).strict().safeParse(req.body).success) {
      res.status(400).json({ error: 'Invalid archive request' });
      return;
    }

    const id = parsedId.data;

    db.exec('BEGIN IMMEDIATE');
    try {
      const businessId = inventoryBusinessId();

      if (!businessId) {
        db.exec('ROLLBACK');
        res.status(400).json({ error: 'Business not configured' });
        return;
      }

      const existing = db.prepare(`
        SELECT archived, stock_quantity FROM products
        WHERE id = ? AND business_id = ?
      `).get(id, businessId);

      if (!existing) {
        db.exec('ROLLBACK');
        res.status(404).json({ error: 'Product not found' });
        return;
      }

      if (existing.archived) {
        db.exec('ROLLBACK');
        res.status(409).json({ error: 'Product already archived' });
        return;
      }

      if (existing.stock_quantity !== 0) {
        db.exec('ROLLBACK');
        res.status(409).json({
          error: 'Product stock must be zero before archiving'
        });
        return;
      }

      db.prepare(`
        UPDATE products
        SET archived = 1, updated_at = ?
        WHERE id = ? AND business_id = ? AND archived = 0
      `).run(new Date().toISOString(), id, businessId);

      audit(session.id, 'product_archived');
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }

    res.json({ message: 'Product archived' });
  });


  // Batch 04C: immutable inventory movement ledger.
  const movementQuantitySchema = z.number().int()
    .min(0).max(Number.MAX_SAFE_INTEGER);

  const movementReasonSchema = z.string().trim().min(1).max(2000);

  const movementCreateSchema = z.discriminatedUnion('movement_type', [
    z.object({
      product_id: z.string().uuid(),
      movement_type: z.literal('in'),
      quantity: movementQuantitySchema.min(1),
      reason: movementReasonSchema
    }).strict(),
    z.object({
      product_id: z.string().uuid(),
      movement_type: z.literal('out'),
      quantity: movementQuantitySchema.min(1),
      reason: movementReasonSchema
    }).strict(),
    z.object({
      product_id: z.string().uuid(),
      movement_type: z.literal('adjustment'),
      quantity: movementQuantitySchema,
      expected_stock: movementQuantitySchema,
      expected_stock_version: movementQuantitySchema,
      reason: movementReasonSchema
    }).strict()
  ]);

  const movementListSchema = z.object({
    search: z.string().trim().max(255).optional().default(''),
    productId: z.string().uuid().optional(),
    movementType: z.enum(['in', 'out', 'adjustment']).optional(),
    page: z.string().regex(/^[1-9]\d*$/)
      .transform(Number)
      .pipe(z.number().int().min(1).max(Number.MAX_SAFE_INTEGER))
      .optional().default(1),
    limit: z.string().regex(/^[1-9]\d*$/)
      .transform(Number)
      .pipe(z.number().int().min(1).max(100))
      .optional().default(20)
  }).strict();

  const movementProjection = `
    m.id, m.product_id, m.ledger_seq,
    m.movement_type, m.quantity_delta,
    m.quantity_before, m.quantity_after,
    m.reason, m.created_by, m.created_at,
    p.name AS product_name,
    p.sku AS product_sku,
    p.unit AS product_unit,
    p.archived AS product_archived,
    u.email AS actor_email
  `;

  const movementJoin = `
    FROM inventory_movements m
    JOIN products p
      ON p.id = m.product_id
      AND p.business_id = m.business_id
    JOIN users u ON u.id = m.created_by
  `;

  app.get('/api/inventory/movements', (req, res) => {
    if (!getSession(req)) {
      res.status(401).json({ error: 'Not authenticated' });
      return;
    }

    const parsed = movementListSchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid movement query' });
      return;
    }

    const businessId = inventoryBusinessId();
    if (!businessId) {
      res.status(400).json({ error: 'Business not configured' });
      return;
    }

    const query = parsed.data;
    const filters = ['m.business_id = ?'];
    const params: string[] = [businessId];

    if (query.productId) {
      filters.push('m.product_id = ?');
      params.push(query.productId);
    }

    if (query.movementType) {
      filters.push('m.movement_type = ?');
      params.push(query.movementType);
    }

    if (query.search) {
      const pattern = `%${query.search.replace(/[\\%_]/g, '\\$&')}%`;

      filters.push(`(
        p.name LIKE ? ESCAPE '\\'
        OR p.sku LIKE ? ESCAPE '\\'
        OR m.reason LIKE ? ESCAPE '\\'
      )`);
      params.push(pattern, pattern, pattern);
    }

    const where = filters.join(' AND ');

    const total = Number(db.prepare(`
      SELECT COUNT(*) AS total
      ${movementJoin}
      WHERE ${where}
    `).get(...params)?.total ?? 0);

    const pageCount = Math.max(1, Math.ceil(total / query.limit));
    const page = Math.min(query.page, pageCount);

    const movements = db.prepare(`
      SELECT ${movementProjection}
      ${movementJoin}
      WHERE ${where}
      ORDER BY m.created_at DESC,
        m.product_id ASC, m.ledger_seq DESC, m.id ASC
      LIMIT ? OFFSET ?
    `).all(...params, query.limit, (page - 1) * query.limit);

    res.json({
      movements,
      page,
      limit: query.limit,
      total,
      pageCount
    });
  });

  app.get('/api/inventory/movements/:id', (req, res) => {
    if (!getSession(req)) {
      res.status(401).json({ error: 'Not authenticated' });
      return;
    }

    const parsed = z.string().uuid().safeParse(req.params.id);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid movement ID' });
      return;
    }

    const businessId = inventoryBusinessId();
    if (!businessId) {
      res.status(400).json({ error: 'Business not configured' });
      return;
    }

    const movement = db.prepare(`
      SELECT ${movementProjection}
      ${movementJoin}
      WHERE m.id = ? AND m.business_id = ?
    `).get(parsed.data, businessId);

    if (!movement) {
      res.status(404).json({ error: 'Movement not found' });
      return;
    }

    res.json(movement);
  });

  app.post('/api/inventory/movements', (req, res) => {
    const session = inventoryMutationSession(req, res);
    if (!session) return;

    const parsed = movementCreateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid movement data' });
      return;
    }

    const values = parsed.data;

    db.exec('BEGIN IMMEDIATE');
    try {
      const businessId = inventoryBusinessId();

      if (!businessId) {
        db.exec('ROLLBACK');
        res.status(400).json({ error: 'Business not configured' });
        return;
      }

      const product = db.prepare(`
        SELECT id, stock_quantity, archived
        FROM products
        WHERE id = ? AND business_id = ?
      `).get(values.product_id, businessId);

      if (!product) {
        db.exec('ROLLBACK');
        res.status(404).json({ error: 'Product not found' });
        return;
      }

      if (product.archived === 1) {
        db.exec('ROLLBACK');
        res.status(409).json({ error: 'Archived product is read-only' });
        return;
      }

      const before = BigInt(Number(product.stock_quantity));
      const quantity = BigInt(values.quantity);
      const maximum = BigInt(Number.MAX_SAFE_INTEGER);

      const previous = db.prepare(`
        SELECT ledger_seq, quantity_after
        FROM inventory_movements
        WHERE business_id = ? AND product_id = ?
        ORDER BY ledger_seq DESC
        LIMIT 1
      `).get(businessId, values.product_id);

      const previousSequence = BigInt(
        Number(previous?.ledger_seq ?? 0)
      );

      if (BigInt(Number(previous?.quantity_after ?? 0)) !== before) {
        throw new Error('Inventory ledger balance mismatch');
      }

      if (values.movement_type === 'adjustment' &&
          (BigInt(values.expected_stock) !== before ||
           BigInt(values.expected_stock_version) !== previousSequence)) {
        db.exec('ROLLBACK');
        res.status(409).json({
          error: 'Stock has changed. Refresh and try again.'
        });
        return;
      }

      const delta = values.movement_type === 'in'
        ? quantity
        : values.movement_type === 'out'
          ? -quantity
          : quantity - before;

      const after = before + delta;

      if (delta === 0n || after < 0n || after > maximum) {
        db.exec('ROLLBACK');
        res.status(409).json({
          error: delta === 0n
            ? 'Movement must change stock'
            : after < 0n
              ? 'Insufficient stock'
              : 'Stock quantity exceeds safe limit'
        });
        return;
      }

      if (previousSequence >= maximum) {
        db.exec('ROLLBACK');
        res.status(409).json({ error: 'Ledger sequence exhausted' });
        return;
      }

      const sequence = previousSequence + 1n;
      const id = randomUUID();
      const now = new Date().toISOString();

      appendInventoryMovement({
        id, businessId, productId: values.product_id, type: values.movement_type,
        sequence, before, delta, after, reason: values.reason, actor: session.id, now
      });

      audit(session.id, 'inventory_movement_created');

      db.exec('COMMIT');

      res.status(201).json({
        id,
        product_id: values.product_id,
        movement_type: values.movement_type,
        ledger_seq: Number(sequence),
        quantity_delta: Number(delta),
        quantity_before: Number(before),
        quantity_after: Number(after),
        created_at: now
      });
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  });

  function appendInventoryMovement({
    id, businessId, productId, type, sequence, before, delta, after, reason, actor, now
  }: {
    id: string; businessId: string; productId: string;
    type: 'in' | 'out' | 'adjustment'; sequence: bigint;
    before: bigint; delta: bigint; after: bigint; reason: string; actor: string; now: string;
  }) {
    const result = db.prepare(`
      INSERT INTO inventory_movements (
        rowid, id, business_id, product_id,
        ledger_seq, movement_type,
        quantity_delta, quantity_before, quantity_after,
        reason, created_by, created_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      nextInventoryRowid('inventory_movements'),
      id, businessId, productId,
      Number(sequence), type,
      Number(delta), Number(before), Number(after),
      reason, actor, now
    );

    if (result.changes !== 1) {
      throw new Error('Movement insert failed');
    }

    const updated = db.prepare(`
      SELECT stock_quantity FROM products
      WHERE id = ? AND business_id = ?
    `).get(productId, businessId);

    if (!updated || updated.stock_quantity !== Number(after)) {
      throw new Error('Inventory stock postcondition failed');
    }

  }

  registerFinancialRoutes(app, db, {
    getSession,
    businessId: inventoryBusinessId,
    audit,
    moveStock({ productId, businessId, actor, delta, reason, now }) {
      const product = db.prepare(`
        SELECT stock_quantity FROM products WHERE id = ? AND business_id = ? AND archived = 0
      `).get(productId, businessId);
      if (!product) throw new FinancialError(409, 'Stock movement requires an active product');

      const before = BigInt(Number(product.stock_quantity));
      const after = before + delta;
      const previous = db.prepare(`
        SELECT ledger_seq, quantity_after FROM inventory_movements WHERE product_id = ? AND business_id = ?
        ORDER BY ledger_seq DESC LIMIT 1
      `).get(productId, businessId);

      if (BigInt(Number(previous?.quantity_after ?? 0)) !== before) {
        throw new Error('Inventory ledger balance mismatch');
      }

      const sequence = BigInt(Number(previous?.ledger_seq ?? 0)) + 1n;
      if (after < 0n) throw new FinancialError(409, 'Insufficient stock for sale');
      if (after > BigInt(Number.MAX_SAFE_INTEGER) || sequence > BigInt(Number.MAX_SAFE_INTEGER)) {
        throw new FinancialError(409, 'Stock or ledger sequence exceeds safe limit');
      }

      appendInventoryMovement({
        id: randomUUID(), businessId, productId, type: delta > 0n ? 'in' : 'out',
        sequence, before, delta, after, reason, actor, now
      });
    }
  });

  registerCashRoutes(app, db, { getSession, businessId: inventoryBusinessId, audit });

  registerOperations(app, db, { getSession, businessId: inventoryBusinessId, audit }, options);

  // Fallback for unknown API routes
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'Endpoint not found' });
  });

  app.use((
    error: unknown,
    _req: Request,
    res: Response,
    next: NextFunction
  ) => {
    if (res.headersSent) {
      next(error);
      return;
    }

    if (typeof error === 'object' && error !== null && 'type' in error &&
        error.type === 'entity.too.large') {
      res.status(413).json({ error: 'Request body too large' });
      return;
    }

    if (error instanceof SyntaxError) {
      res.status(400).json({ error: 'Invalid JSON' });
      return;
    }

    res.status(500).json({ error: 'Internal server error' });
  });

  return app;
}
