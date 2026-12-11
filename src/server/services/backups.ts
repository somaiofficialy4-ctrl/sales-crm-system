import { randomUUID } from 'node:crypto';
import { lstat, mkdir, open, readdir, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';

const schemaVersion = 9;
const idPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;

export function restoreFile(directory: string, id: string) {
  if (!idPattern.test(id)) throw new Error('Invalid staged backup identifier');
  return join(directory, `restore-${id}.sqlite`);
}

function fingerprint(db: DatabaseSync) {
  return JSON.stringify(db.prepare(`
    SELECT type, name, tbl_name, sql FROM sqlite_schema
    WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name
  `).all());
}

function verify(candidate: DatabaseSync, expected: DatabaseSync, business?: string) {
  if (candidate.prepare('PRAGMA user_version').get()?.user_version !== schemaVersion ||
      fingerprint(candidate) !== fingerprint(expected)) throw new Error('Backup schema does not match');
  const integrity = candidate.prepare('PRAGMA integrity_check').all();
  if (integrity.length !== 1 || integrity[0].integrity_check !== 'ok' ||
      candidate.prepare('PRAGMA foreign_key_check').all().length) {
    throw new Error('Backup integrity check failed');
  }
  const ownership = candidate.prepare('SELECT id FROM businesses LIMIT 2').all();
  if (ownership.length !== 1 || (business !== undefined && ownership[0].id !== business)) throw new Error('Backup business does not match');
  const mismatch = candidate.prepare(`
    SELECT 1 FROM products p WHERE p.stock_quantity IS NOT COALESCE((
      SELECT m.quantity_after FROM inventory_movements m WHERE m.business_id = p.business_id
        AND m.product_id = p.id ORDER BY m.ledger_seq DESC LIMIT 1
    ), 0) LIMIT 1
  `).get();
  if (mismatch) throw new Error('Backup inventory balances do not match the ledger');
}

export function verifyDatabaseSnapshot(path: string, expected: DatabaseSync, business?: string, requireNoSessions = false) {
  const candidate = new DatabaseSync(path, { readOnly: true });
  try {
    candidate.exec('PRAGMA trusted_schema = OFF');
    verify(candidate, expected, business);
    if (requireNoSessions && (
      candidate.prepare('PRAGMA journal_mode').get()?.journal_mode !== 'delete' ||
      candidate.prepare('SELECT 1 FROM sessions LIMIT 1').get()
    )) throw new Error('Restore snapshot must be standalone and contain no sessions');
  } finally {
    candidate.close();
  }
}

export function verifyStagedRestore(
  path: string,
  originalPath: string,
  options: { requireNoSessions?: boolean } = {}
) {
  const original = new DatabaseSync(originalPath, { readOnly: true });
  try {
    original.exec('PRAGMA trusted_schema = OFF');
    const businesses = original.prepare('SELECT id FROM businesses LIMIT 2').all();
    if (businesses.length !== 1) {
      throw new Error('Original business configuration is invalid');
    }

    verifyDatabaseSnapshot(path, original, String(businesses[0].id), options.requireNoSessions);
  } finally {
    original.close();
  }
}

export function backupService(db: DatabaseSync, directory: string, checkSnapshot?: (path: string) => void) {
  let busy = false;

  async function copy(source: DatabaseSync, path: string, business: string) {
    const file = await open(path, 'wx', 0o600);
    await file.close();
    try {
      await backup(source, path);
      const destination = new DatabaseSync(path);
      try {
        destination.exec('PRAGMA trusted_schema = OFF');
        verify(destination, db, business);
        destination.exec('PRAGMA journal_mode = DELETE; PRAGMA secure_delete = ON; DELETE FROM sessions;');
        if (destination.prepare('SELECT 1 FROM sessions LIMIT 1').get()) throw new Error('Backup session cleanup failed');
        verify(destination, db, business);
      } finally {
        destination.close();
      }
    } catch (error) {
      await unlink(path);
      throw error;
    }
  }

  async function publish(source: DatabaseSync, directory: string, path: string, business: string, audit: () => void) {
    const pending = join(directory, `.pending-${randomUUID()}.sqlite`);
    await copy(source, pending, business);
    let published = false;
    try {
      await rename(pending, path);
      published = true;
      audit();
    } catch (error) {
      await unlink(published ? path : pending);
      throw error;
    }
  }

  return {
    async list() {
      await mkdir(directory, { recursive: true, mode: 0o700 });
      const entries = await readdir(directory, { withFileTypes: true });
      return entries.filter(entry => entry.isFile() && entry.name.startsWith('backup-') && entry.name.endsWith('.sqlite'))
        .map(entry => entry.name.slice(7, -7)).filter(id => idPattern.test(id)).sort();
    },
    async run(action: 'create' | 'verify' | 'stage', business: string, id: string | undefined, audit: () => void) {
      if (busy) return { busy: true as const };
      busy = true;
      try {
        await mkdir(directory, { recursive: true, mode: 0o700 });
        if (action === 'create') {
          const created = randomUUID();
          await publish(db, directory, join(directory, `backup-${created}.sqlite`), business, audit);
          return { id: created };
        }
        if (!id || !idPattern.test(id)) throw new Error('Invalid backup identifier');
        const path = join(directory, `backup-${id}.sqlite`);
        if (checkSnapshot) checkSnapshot(path);
        else if (!(await lstat(path)).isFile()) throw new Error('Backup file is invalid');
        const snapshot = new DatabaseSync(path, { readOnly: true });
        try {
          snapshot.exec('PRAGMA trusted_schema = OFF');
          verify(snapshot, db, business);
          if (action === 'stage') {
            const staged = randomUUID();
            await publish(snapshot, directory, restoreFile(directory, staged), business, audit);
            return { id, staged };
          }
          audit();
          return { id };
        } finally {
          snapshot.close();
        }
      } finally {
        busy = false;
      }
    }
  };
}
