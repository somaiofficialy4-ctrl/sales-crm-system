import type { DatabaseSync } from 'node:sqlite';
import type { Express, Request } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { aiSettings, assistantProvider, chatInput, ProviderError } from './services/assistant';
import { backupService } from './services/backups';
import { getReminders, readSetting, reminderSettings, scanReminders, transaction } from './services/reminders';
import { FinancialError } from './routes-financial';

const off = { enabled: false, model: '' };
const noReminders = { enabled: false, hours: 24 };
const empty = z.object({}).strict();
const pageNumber = z.string().regex(/^[1-9]\d{0,6}$/).transform(Number).default(1);
const auditQuery = z.object({ search: z.string().trim().max(120).default(''), page: pageNumber }).strict();
const reminderQuery = z.object({ page: pageNumber }).strict();
const configSchema = z.object({
  ai: z.union([aiSettings, z.object({ enabled: z.literal(false), model: z.literal('') }).strict()]),
  reminders: reminderSettings
}).strict();

export type TrackDatabaseWork = (run: () => Promise<void>) => Promise<void>;
export type OperationsOptions = {
  backupDirectory?: string;
  providerFetch?: typeof fetch;
  trackDatabaseWork?: TrackDatabaseWork;
  checkBackupFile?: (path: string) => void;
};
type Dependencies = {
  getSession: (req: Request) => { id: string; csrf_token: string; role: string } | undefined;
  businessId: () => string | undefined;
  audit: (user: string, event: string) => void;
};

function validate<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new FinancialError(400, 'Invalid operations request');
  return parsed.data;
}

export function registerOperations(app: Express, db: DatabaseSync, deps: Dependencies, options: OperationsOptions) {
  const provider = assistantProvider(options.providerFetch);
  const backups = options.backupDirectory ? backupService(db, options.backupDirectory, options.checkBackupFile) : undefined;
  const limiter = rateLimit({ windowMs: 60_000, limit: 12, standardHeaders: true, legacyHeaders: false,
    message: { error: 'Too many local provider requests' } });
  const admin = '/api/admin/operations';

  function scope(req: Request, administrator: boolean) {
    const session = deps.getSession(req);
    if (!session) throw new FinancialError(401, 'Not authenticated');
    if (administrator && session.role !== 'admin') throw new FinancialError(403, 'Forbidden');
    if (req.method !== 'GET' && req.method !== 'HEAD' &&
        req.get('x-csrf-token') !== session.csrf_token) {
      throw new FinancialError(403, 'Invalid CSRF token');
    }
    const business = deps.businessId();
    if (!business) throw new FinancialError(400, 'Business not configured');
    return { session, business };
  }

  function route(administrator: boolean, run: (req: Request, context: ReturnType<typeof scope>) => unknown) {
    async function handler(req: Request, res: import('express').Response) {
      try {
        const result = await run(req, scope(req, administrator));
        res.json(result);
      } catch (error) {
        if (!(error instanceof FinancialError) && !(error instanceof ProviderError)) throw error;
        res.status(error.status).json({ error: error.message });
      }
    }
    const track = options.trackDatabaseWork;
    return track ? (req: Request, res: import('express').Response) => track(() => handler(req, res)) : handler;
  }

  function config(business: string) {
    return {
      ai: readSetting(db, business, 'assistant', configSchema.shape.ai, off),
      reminders: readSetting(db, business, 'reminders', reminderSettings, noReminders)
    };
  }

  app.get(admin + '/settings', route(true, (_req, { business }) => ({ ...config(business), backups: Boolean(backups) })));
  app.put(admin + '/settings', route(true, (req, { session, business }) => {
    const values = validate(configSchema, req.body);
    return transaction(db, () => {
      if (deps.businessId() !== business) throw new FinancialError(409, 'Business configuration changed');
      const save = db.prepare(`
        INSERT INTO settings (business_id, key, value) VALUES (?, ?, ?)
        ON CONFLICT (business_id, key) DO UPDATE SET value = excluded.value
      `);
      for (const [key, value] of [['assistant', values.ai], ['reminders', values.reminders]] as const) {
        if (save.run(business, key, JSON.stringify(value)).changes !== 1) throw new Error('Settings write failed');
      }
      deps.audit(session.id, 'operations_settings_updated');
      return { ...values, backups: Boolean(backups) };
    });
  }));

  app.post(admin + '/test-provider', limiter, route(true, async (req) => {
    const { model } = validate(aiSettings, req.body);
    await provider(model);
    return { reachable: true };
  }));

  app.get('/api/assistant', route(false, (_req, { business }) => ({ enabled: config(business).ai.enabled })));
  app.post('/api/assistant/chat', limiter, route(false, async (req, { business, session }) => {
    const values = validate(chatInput, req.body);
    const settings = config(business).ai;
    if (!settings.enabled) throw new FinancialError(409, 'The AI assistant is disabled');
    const instructions = ['You are a read-only CRM assistant. Give concise guidance and state when you lack data.'];
    if (values.shareSummary) {
      const summary = db.prepare(`SELECT
        (SELECT COUNT(*) FROM customers WHERE business_id = ? AND archived = 0) AS active_customers,
        (SELECT COUNT(*) FROM leads WHERE business_id = ? AND archived = 0) AS active_leads,
        (SELECT COUNT(*) FROM activities WHERE business_id = ? AND archived = 0 AND status = 'planned') AS planned_activities,
        (SELECT COUNT(*) FROM products WHERE business_id = ? AND archived = 0
          AND stock_quantity <= low_stock_threshold) AS low_stock_products,
        (SELECT COUNT(*) FROM sales WHERE business_id = ? AND status = 'finalized') AS finalized_sales`
      ).get(business, business, business, business, business);
      instructions.push('User approved sharing these business counts: ' + JSON.stringify(summary));
    }
    function assertAccess() {
      const current = deps.getSession(req);
      const updated = config(business).ai;
      if (current?.id !== session.id || deps.businessId() !== business || !updated.enabled || updated.model !== settings.model) {
        throw new ProviderError(409, 'Assistant access changed during this request');
      }
    }
    const reply = await provider(settings.model, [{ role: 'system', content: instructions.join('\n') }, ...values.history], assertAccess);
    assertAccess();
    return { reply };
  }));

  app.get('/api/reminders', route(false, (_req, { business }) => ({ records: getReminders(db, business) })));
  app.post(admin + '/scan-reminders', route(true, (req, { business }) => {
    validate(empty, req.body);
    return { created: scanReminders(db, business) };
  }));

  function paginate(total: number, requested: number) {
    const pageCount = Math.max(1, Math.ceil(total / 20));
    const page = Math.min(pageCount, requested);
    return { pageCount, page, offset: (page - 1) * 20 };
  }

  app.get(admin + '/reminder-history', route(true, (req, { business }) => {
    const query = validate(reminderQuery, req.query);
    const total = Number(db.prepare('SELECT COUNT(*) AS total FROM reminder_executions WHERE business_id = ?').get(business)?.total);
    const { page, pageCount, offset } = paginate(total, query.page);
    const records = db.prepare(`
      SELECT CAST(r.id AS TEXT) AS id, a.title, r.due_at, r.created_at
      FROM reminder_executions r JOIN activities a ON a.id = r.activity_id AND a.business_id = r.business_id
      WHERE r.business_id = ? ORDER BY r.id DESC LIMIT 20 OFFSET ?
    `).all(business, offset);
    return { page, pageCount, total, records };
  }));

  app.get(admin + '/audit', route(true, req => {
    const query = validate(auditQuery, req.query);
    const pattern = `%${query.search.replace(/[\\%_]/g, '\\$&')}%`;
    const filter = `FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id
      WHERE a.event LIKE ? ESCAPE '\\' OR u.email LIKE ? ESCAPE '\\'`;
    const total = Number(db.prepare('SELECT COUNT(*) AS total ' + filter).get(pattern, pattern)?.total);
    const { page, pageCount, offset } = paginate(total, query.page);
    const records = db.prepare(`
      SELECT CAST(a.id AS TEXT) AS id, a.event, a.created_at, u.email AS actor ${filter}
      ORDER BY a.created_at DESC, a.id DESC LIMIT 20 OFFSET ?
    `).all(pattern, pattern, offset);
    return { page, pageCount, total, records };
  }));

  app.get(admin + '/backups', route(true, async () => ({ ids: backups ? await backups.list() : [] })));
  for (const action of ['create', 'verify', 'stage'] as const) {
    app.post(admin + '/backups/' + action, route(true, async (req, { session, business }) => {
      if (action === 'create') validate(empty, req.body);
      const id = action === 'create' ? undefined
        : validate(z.object({ id: z.string().uuidv4() }).strict(), req.body).id;
      if (!backups) throw new FinancialError(503, 'Private backup storage is unavailable');
      try {
        const result = await backups.run(action, business, id, () => {
          const current = scope(req, true);
          if (current.business !== business || current.session.id !== session.id) {
            throw new FinancialError(409, 'Backup access changed during this request');
          }
          deps.audit(session.id, { create: 'backup_created', verify: 'backup_verified', stage: 'backup_restore_staged' }[action]);
        });
        if (result.busy) throw new FinancialError(409, 'A backup operation is already running');
        return result;
      } catch (error) {
        if (error instanceof FinancialError) throw error;
        throw new FinancialError(409, 'Backup operation failed verification or could not be completed');
      }
    }));
  }
}
