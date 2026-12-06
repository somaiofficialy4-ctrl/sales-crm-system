import express from 'express';
import type {
  Request,
  Response,
  NextFunction
} from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import helmet from 'helmet';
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

export function createApp(db: DatabaseSync) {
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

    if (!origin || !allowedOrigins.has(origin)) {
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
    db.prepare(`
      INSERT INTO audit_logs
        (user_id, event, created_at)
      VALUES (?, ?, ?)
    `).run(userId, event, new Date().toISOString());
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

  app.post('/api/auth/setup', authLimiter, async (req, res) => {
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
  });

  app.post('/api/auth/login', authLimiter, async (req, res) => {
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
  });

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

    if (error instanceof SyntaxError) {
      res.status(400).json({ error: 'Invalid JSON' });
      return;
    }

    res.status(500).json({ error: 'Internal server error' });
  });

  return app;
}
