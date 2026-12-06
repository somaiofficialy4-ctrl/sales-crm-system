import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

function enableWal(db: DatabaseSync) {
  const deadline = Date.now() + 5000;
  let delay = 10;

  while (true) {
    try {
      db.exec('PRAGMA journal_mode = WAL');
      return;
    } catch (error) {
      const code = (error as { errcode?: number }).errcode;
      if ((code !== 5 && code !== 6) || Date.now() >= deadline) {
        throw error;
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delay);
      delay = Math.min(delay * 2, 100);
    }
  }
}

export function openDatabase(path: string) {
  if (path !== ':memory:') {
    mkdirSync(dirname(path), {
      recursive: true,
      mode: 0o700
    });
  }

  const db = new DatabaseSync(path);

  try {
    db.exec(`
      PRAGMA busy_timeout = 5000;
      PRAGMA foreign_keys = ON;
    `);
    if (path !== ':memory:') enableWal(db);
    let version = Number(db.prepare('PRAGMA user_version').get()?.user_version);

    if (version < 0 || version > 2) {
      throw new Error('Unsupported database version');
    }

    if (version === 0) {
      // Existing initial schema creation (version 1)
      db.exec('BEGIN IMMEDIATE');

      try {
        version = Number(db.prepare('PRAGMA user_version').get()?.user_version);
        if (version === 0) {
          db.exec(`
            CREATE TABLE users (
              id TEXT PRIMARY KEY,
              email TEXT NOT NULL UNIQUE COLLATE NOCASE,
              password_hash TEXT NOT NULL,
              salt TEXT NOT NULL,
              role TEXT NOT NULL CHECK (
                role IN ('admin', 'manager', 'sales')
              ),
              created_at TEXT NOT NULL
            );

            CREATE TABLE sessions (
              token_hash TEXT PRIMARY KEY,
              user_id TEXT NOT NULL REFERENCES users(id)
                ON DELETE CASCADE,
              csrf_token TEXT NOT NULL,
              expires_at INTEGER NOT NULL
            );

            CREATE INDEX sessions_user_idx
              ON sessions(user_id);

            CREATE INDEX sessions_expiry_idx
              ON sessions(expires_at);

            CREATE TABLE audit_logs (
              id INTEGER PRIMARY KEY,
              user_id TEXT REFERENCES users(id),
              event TEXT NOT NULL,
              created_at TEXT NOT NULL
            );

            PRAGMA user_version = 1;
        `);
        }

        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    }

    version = Number(db.prepare('PRAGMA user_version').get()?.user_version);

    // Migration from version 1 to 2: add businesses, settings, customers, contacts
    if (version === 1) {
      db.exec('BEGIN IMMEDIATE');
      try {
        version = Number(db.prepare('PRAGMA user_version').get()?.user_version);
        if (version === 1) {
          db.exec(`
            CREATE TABLE businesses (
              id TEXT PRIMARY KEY,
              name TEXT NOT NULL,
              email TEXT,
              phone TEXT,
              address TEXT,
              currency TEXT,
              created_at TEXT NOT NULL
            );

            CREATE TABLE settings (
              business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
              key TEXT NOT NULL,
              value TEXT NOT NULL,
              PRIMARY KEY (business_id, key)
            );

            CREATE TABLE customers (
              id TEXT PRIMARY KEY,
              business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
              type TEXT NOT NULL CHECK (type IN ('individual','company')),
              name TEXT NOT NULL,
              email TEXT,
              phone TEXT,
              address TEXT,
              archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
              created_at TEXT NOT NULL
            );

            CREATE INDEX customers_business_idx ON customers(business_id);
            CREATE INDEX customers_archived_idx ON customers(archived);

            CREATE TABLE contacts (
              id TEXT PRIMARY KEY,
              customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
              name TEXT NOT NULL,
              email TEXT,
              phone TEXT,
              position TEXT,
              archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
              created_at TEXT NOT NULL
            );

            CREATE INDEX contacts_customer_idx ON contacts(customer_id);
            CREATE INDEX contacts_archived_idx ON contacts(archived);

            PRAGMA user_version = 2;
          `);
        }
        db.exec('COMMIT');
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    }

    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
