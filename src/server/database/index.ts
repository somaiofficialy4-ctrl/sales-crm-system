import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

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
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 5000;
      PRAGMA journal_mode = WAL;
    `);

    const row = db.prepare(
      'PRAGMA user_version'
    ).get();

    const version = Number(row?.user_version);

    if (version > 1) {
      throw new Error('Unsupported database version');
    }

    if (version === 0) {
      db.exec('BEGIN IMMEDIATE');

      try {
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

        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    }

    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
