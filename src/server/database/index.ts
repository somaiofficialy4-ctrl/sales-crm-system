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

    if (version < 0 || version > 3) {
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

    version = Number(db.prepare('PRAGMA user_version').get()?.user_version);

    // Migration from version 2 to 3: CRM leads, deals and activities.
    if (version === 2) {
      db.exec('BEGIN IMMEDIATE');
      try {
        version = Number(db.prepare('PRAGMA user_version').get()?.user_version);
        if (version === 2) {
          db.exec(`
            CREATE UNIQUE INDEX customers_id_business_idx ON customers(id, business_id);
            CREATE TABLE leads (
              id TEXT PRIMARY KEY,
              business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
              customer_id TEXT,
              assigned_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
              title TEXT NOT NULL CHECK (length(trim(title)) > 0),
              status TEXT NOT NULL DEFAULT 'new'
                CHECK (status IN ('new', 'contacted', 'qualified', 'converted', 'lost')),
              archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
              created_at TEXT NOT NULL,
              updated_at TEXT NOT NULL,
              FOREIGN KEY (customer_id, business_id)
                REFERENCES customers(id, business_id) ON DELETE RESTRICT
            );
            CREATE UNIQUE INDEX leads_id_business_idx ON leads(id, business_id);
            CREATE INDEX leads_business_idx ON leads(business_id);
            CREATE INDEX leads_customer_idx ON leads(customer_id);
            CREATE INDEX leads_assigned_user_idx ON leads(assigned_user_id);
            CREATE INDEX leads_status_idx ON leads(status);
            CREATE INDEX leads_archived_idx ON leads(archived);

            CREATE TABLE deals (
              id TEXT PRIMARY KEY,
              business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
              customer_id TEXT,
              lead_id TEXT,
              assigned_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
              title TEXT NOT NULL CHECK (length(trim(title)) > 0),
              amount_minor INTEGER NOT NULL CHECK (
                amount_minor >= 0 AND typeof(amount_minor) = 'integer'
              ),
              currency TEXT NOT NULL CHECK (currency GLOB '[A-Z][A-Z][A-Z]'),
              status TEXT NOT NULL DEFAULT 'open'
                CHECK (status IN ('open', 'won', 'lost')),
              archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
              created_at TEXT NOT NULL,
              updated_at TEXT NOT NULL,
              UNIQUE (id, business_id),
              FOREIGN KEY (customer_id, business_id)
                REFERENCES customers(id, business_id) ON DELETE RESTRICT,
              FOREIGN KEY (lead_id, business_id)
                REFERENCES leads(id, business_id) ON DELETE RESTRICT
            );
            CREATE INDEX deals_business_idx ON deals(business_id);
            CREATE INDEX deals_customer_idx ON deals(customer_id);
            CREATE INDEX deals_lead_idx ON deals(lead_id);
            CREATE INDEX deals_assigned_user_idx ON deals(assigned_user_id);
            CREATE INDEX deals_status_idx ON deals(status);
            CREATE INDEX deals_archived_idx ON deals(archived);

            CREATE TABLE activities (
              id TEXT PRIMARY KEY,
              business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
              customer_id TEXT,
              lead_id TEXT,
              deal_id TEXT,
              assigned_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
              type TEXT NOT NULL CHECK (type IN ('call', 'email', 'meeting', 'task', 'note')),
              status TEXT NOT NULL DEFAULT 'planned'
                CHECK (status IN ('planned', 'completed', 'cancelled')),
              title TEXT NOT NULL CHECK (length(trim(title)) > 0),
              due_at TEXT,
              completed_at TEXT,
              archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
              created_at TEXT NOT NULL,
              updated_at TEXT NOT NULL,
              FOREIGN KEY (customer_id, business_id)
                REFERENCES customers(id, business_id) ON DELETE RESTRICT,
              FOREIGN KEY (lead_id, business_id)
                REFERENCES leads(id, business_id) ON DELETE RESTRICT,
              FOREIGN KEY (deal_id, business_id)
                REFERENCES deals(id, business_id) ON DELETE RESTRICT,
              UNIQUE (id, business_id),
              CHECK (customer_id IS NOT NULL OR lead_id IS NOT NULL OR deal_id IS NOT NULL)
            );
            CREATE INDEX activities_business_idx ON activities(business_id);
            CREATE INDEX activities_customer_idx ON activities(customer_id);
            CREATE INDEX activities_lead_idx ON activities(lead_id);
            CREATE INDEX activities_deal_idx ON activities(deal_id);
            CREATE INDEX activities_assigned_user_idx ON activities(assigned_user_id);
            CREATE INDEX activities_status_idx ON activities(status);
            CREATE INDEX activities_due_idx ON activities(due_at);
            CREATE INDEX activities_archived_idx ON activities(archived);

            CREATE TRIGGER leads_archive_read_only
              BEFORE UPDATE ON leads
              WHEN OLD.archived = 1
              BEGIN
                SELECT RAISE(ABORT, 'Archived leads are read-only');
              END;

            CREATE TRIGGER deals_archive_read_only
              BEFORE UPDATE ON deals
              WHEN OLD.archived = 1
              BEGIN
                SELECT RAISE(ABORT, 'Archived deals are read-only');
              END;

            CREATE TRIGGER activities_archive_read_only
              BEFORE UPDATE ON activities
              WHEN OLD.archived = 1
              BEGIN
                SELECT RAISE(ABORT, 'Archived activities are read-only');
              END;

            CREATE TRIGGER leads_prevent_hard_delete
              BEFORE DELETE ON leads
              BEGIN
                SELECT RAISE(ABORT, 'Permanent deletion of leads is prohibited');
              END;

            CREATE TRIGGER deals_prevent_hard_delete
              BEFORE DELETE ON deals
              BEGIN
                SELECT RAISE(ABORT, 'Permanent deletion of deals is prohibited');
              END;

            CREATE TRIGGER activities_prevent_hard_delete
              BEFORE DELETE ON activities
              BEGIN
                SELECT RAISE(ABORT, 'Permanent deletion of activities is prohibited');
              END;


            CREATE TRIGGER leads_customer_active_insert
              BEFORE INSERT ON leads
              WHEN NEW.customer_id IS NOT NULL
                AND EXISTS (
                  SELECT 1 FROM customers
                  WHERE id = NEW.customer_id
                    AND business_id = NEW.business_id
                    AND archived = 1
                )
              BEGIN
                SELECT RAISE(ABORT, 'Cannot link archived customer');
              END;


            CREATE TRIGGER leads_customer_active_update
              BEFORE UPDATE OF customer_id, business_id ON leads
              WHEN NEW.customer_id IS NOT NULL
                AND (
                  NEW.customer_id IS NOT OLD.customer_id
                  OR NEW.business_id IS NOT OLD.business_id
                )
                AND EXISTS (
                  SELECT 1 FROM customers
                  WHERE id = NEW.customer_id
                    AND business_id = NEW.business_id
                    AND archived = 1
                )
              BEGIN
                SELECT RAISE(ABORT, 'Cannot link archived customer');
              END;


            CREATE TRIGGER deals_customer_active_insert
              BEFORE INSERT ON deals
              WHEN NEW.customer_id IS NOT NULL
                AND EXISTS (
                  SELECT 1 FROM customers
                  WHERE id = NEW.customer_id
                    AND business_id = NEW.business_id
                    AND archived = 1
                )
              BEGIN
                SELECT RAISE(ABORT, 'Cannot link archived customer');
              END;


            CREATE TRIGGER deals_customer_active_update
              BEFORE UPDATE OF customer_id, business_id ON deals
              WHEN NEW.customer_id IS NOT NULL
                AND (
                  NEW.customer_id IS NOT OLD.customer_id
                  OR NEW.business_id IS NOT OLD.business_id
                )
                AND EXISTS (
                  SELECT 1 FROM customers
                  WHERE id = NEW.customer_id
                    AND business_id = NEW.business_id
                    AND archived = 1
                )
              BEGIN
                SELECT RAISE(ABORT, 'Cannot link archived customer');
              END;


            CREATE TRIGGER deals_lead_active_insert
              BEFORE INSERT ON deals
              WHEN NEW.lead_id IS NOT NULL
                AND EXISTS (
                  SELECT 1 FROM leads
                  WHERE id = NEW.lead_id
                    AND business_id = NEW.business_id
                    AND archived = 1
                )
              BEGIN
                SELECT RAISE(ABORT, 'Cannot link archived lead');
              END;


            CREATE TRIGGER deals_lead_active_update
              BEFORE UPDATE OF lead_id, business_id ON deals
              WHEN NEW.lead_id IS NOT NULL
                AND (
                  NEW.lead_id IS NOT OLD.lead_id
                  OR NEW.business_id IS NOT OLD.business_id
                )
                AND EXISTS (
                  SELECT 1 FROM leads
                  WHERE id = NEW.lead_id
                    AND business_id = NEW.business_id
                    AND archived = 1
                )
              BEGIN
                SELECT RAISE(ABORT, 'Cannot link archived lead');
              END;


            CREATE TRIGGER activities_customer_active_insert
              BEFORE INSERT ON activities
              WHEN NEW.customer_id IS NOT NULL
                AND EXISTS (
                  SELECT 1 FROM customers
                  WHERE id = NEW.customer_id
                    AND business_id = NEW.business_id
                    AND archived = 1
                )
              BEGIN
                SELECT RAISE(ABORT, 'Cannot link archived customer');
              END;


            CREATE TRIGGER activities_customer_active_update
              BEFORE UPDATE OF customer_id, business_id ON activities
              WHEN NEW.customer_id IS NOT NULL
                AND (
                  NEW.customer_id IS NOT OLD.customer_id
                  OR NEW.business_id IS NOT OLD.business_id
                )
                AND EXISTS (
                  SELECT 1 FROM customers
                  WHERE id = NEW.customer_id
                    AND business_id = NEW.business_id
                    AND archived = 1
                )
              BEGIN
                SELECT RAISE(ABORT, 'Cannot link archived customer');
              END;


            CREATE TRIGGER activities_lead_active_insert
              BEFORE INSERT ON activities
              WHEN NEW.lead_id IS NOT NULL
                AND EXISTS (
                  SELECT 1 FROM leads
                  WHERE id = NEW.lead_id
                    AND business_id = NEW.business_id
                    AND archived = 1
                )
              BEGIN
                SELECT RAISE(ABORT, 'Cannot link archived lead');
              END;


            CREATE TRIGGER activities_lead_active_update
              BEFORE UPDATE OF lead_id, business_id ON activities
              WHEN NEW.lead_id IS NOT NULL
                AND (
                  NEW.lead_id IS NOT OLD.lead_id
                  OR NEW.business_id IS NOT OLD.business_id
                )
                AND EXISTS (
                  SELECT 1 FROM leads
                  WHERE id = NEW.lead_id
                    AND business_id = NEW.business_id
                    AND archived = 1
                )
              BEGIN
                SELECT RAISE(ABORT, 'Cannot link archived lead');
              END;


            CREATE TRIGGER activities_deal_active_insert
              BEFORE INSERT ON activities
              WHEN NEW.deal_id IS NOT NULL
                AND EXISTS (
                  SELECT 1 FROM deals
                  WHERE id = NEW.deal_id
                    AND business_id = NEW.business_id
                    AND archived = 1
                )
              BEGIN
                SELECT RAISE(ABORT, 'Cannot link archived deal');
              END;


            CREATE TRIGGER activities_deal_active_update
              BEFORE UPDATE OF deal_id, business_id ON activities
              WHEN NEW.deal_id IS NOT NULL
                AND (
                  NEW.deal_id IS NOT OLD.deal_id
                  OR NEW.business_id IS NOT OLD.business_id
                )
                AND EXISTS (
                  SELECT 1 FROM deals
                  WHERE id = NEW.deal_id
                    AND business_id = NEW.business_id
                    AND archived = 1
                )
              BEGIN
                SELECT RAISE(ABORT, 'Cannot link archived deal');
              END;

            PRAGMA user_version = 3;
          `);
        }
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
