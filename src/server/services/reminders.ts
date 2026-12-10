import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';

export const reminderSettings = z.object({ enabled: z.boolean(), hours: z.number().int().min(0).max(168) }).strict();
const dueExpression = "strftime('%Y-%m-%dT%H:%M:%fZ', a.due_at)";

export function readSetting<T>(db: DatabaseSync, business: string, key: string, schema: z.ZodType<T>, fallback: T): T {
  const record = db.prepare('SELECT value FROM settings WHERE business_id = ? AND key = ?').get(business, key);
  if (!record) return fallback;
  try {
    const parsed = schema.safeParse(JSON.parse(String(record.value)));
    return parsed.success ? parsed.data : fallback;
  } catch {
    return fallback;
  }
}

export function transaction<T>(db: DatabaseSync, callback: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = callback();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
}

export function scanReminders(db: DatabaseSync, business: string, now = new Date()) {
  return transaction(db, () => {
    const configured = db.prepare('SELECT id FROM businesses LIMIT 2').all();
    if (configured.length !== 1 || configured[0].id !== business) return 0;
    const rule = readSetting(db, business, 'reminders', reminderSettings, { enabled: false, hours: 24 });
    if (!rule.enabled) return 0;
    const cutoff = new Date(now.getTime() + rule.hours * 3_600_000).toISOString();
    const result = db.prepare(`
      INSERT INTO reminder_executions (business_id, activity_id, due_at, created_at)
      SELECT a.business_id, a.id, ${dueExpression}, ? FROM activities a
      WHERE a.business_id = ? AND a.archived = 0 AND a.status = 'planned' AND a.type <> 'note'
        AND ${dueExpression} <= ?
        AND NOT EXISTS (SELECT 1 FROM reminder_executions r
          WHERE r.business_id = a.business_id AND r.activity_id = a.id AND r.due_at = ${dueExpression})
      ORDER BY ${dueExpression}, a.id LIMIT 250
    `).run(now.toISOString(), business, cutoff);

    if (result.changes) {
      const audit = db.prepare("INSERT INTO audit_logs (user_id, event, created_at) VALUES (NULL, 'reminder_scan_created', ?)")
        .run(now.toISOString());
      if (audit.changes !== 1) throw new Error('Reminder scan audit write failed');
    }
    return Number(result.changes);
  });
}

export function getReminders(db: DatabaseSync, business: string) {
  return db.prepare(`
    SELECT CAST(r.id AS TEXT) AS id, r.activity_id, a.title, a.type, r.due_at, r.created_at
    FROM reminder_executions r JOIN activities a ON a.id = r.activity_id AND a.business_id = r.business_id
    WHERE r.business_id = ? AND a.status = 'planned' AND a.archived = 0 AND a.type <> 'note' AND r.due_at = ${dueExpression}
    ORDER BY r.due_at, r.id LIMIT 100
  `).all(business);
}

export function scheduleReminderScans(db: DatabaseSync) {
  const timer = setInterval(() => {
    try {
      const businesses = db.prepare('SELECT id FROM businesses LIMIT 2').all();
      if (businesses.length === 1) scanReminders(db, String(businesses[0].id));
    } catch {
      console.error('Local reminder scan failed');
    }
  }, 60_000);
  timer.unref();
  return () => clearInterval(timer);
}
