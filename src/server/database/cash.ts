import type { DatabaseSync } from 'node:sqlite';
import { paymentMethods } from '../../shared/cash';

export function migrateCashRecords(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE expense_categories (
      id TEXT PRIMARY KEY,
      business_id TEXT NOT NULL REFERENCES businesses(id),
      name TEXT NOT NULL COLLATE NOCASE CHECK (name = trim(name) AND length(name) BETWEEN 1 AND 120),
      archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
      created_by TEXT NOT NULL REFERENCES users(id),
      created_at TEXT NOT NULL,
      UNIQUE (id, business_id),
      UNIQUE (business_id, name)
    ) STRICT, WITHOUT ROWID;

    CREATE TRIGGER expense_categories_preserve BEFORE DELETE ON expense_categories
    BEGIN SELECT RAISE(ABORT, 'Expense categories cannot be deleted'); END;

    CREATE TRIGGER expense_categories_unique BEFORE INSERT ON expense_categories
    WHEN NEW.archived <> 0 OR EXISTS (SELECT 1 FROM expense_categories
      WHERE id = NEW.id OR (business_id = NEW.business_id AND name = NEW.name))
    BEGIN SELECT RAISE(ABORT, 'Expense category already exists or is archived'); END;

    CREATE TRIGGER expense_categories_update BEFORE UPDATE ON expense_categories
    WHEN OLD.archived = 1 OR NEW.id IS NOT OLD.id OR NEW.business_id IS NOT OLD.business_id
      OR NEW.created_by IS NOT OLD.created_by OR NEW.created_at IS NOT OLD.created_at
      OR EXISTS (SELECT 1 FROM expense_categories
        WHERE id <> OLD.id AND business_id = NEW.business_id AND name = NEW.name)
    BEGIN SELECT RAISE(ABORT, 'Invalid expense category update'); END;
  `);

  for (const table of ['payments', 'expenses'] as const) {
    const payment = table === 'payments';
    const relationship = payment ? 'invoice_id' : 'category_id';
    db.exec(`
      CREATE TABLE ${table} (
        id TEXT PRIMARY KEY,
        business_id TEXT NOT NULL REFERENCES businesses(id),
        ${relationship} TEXT NOT NULL,
        ${payment ? '' : 'category_name TEXT NOT NULL,'}
        amount_minor INTEGER NOT NULL CHECK (amount_minor BETWEEN 1 AND 9007199254740991),
        currency TEXT NOT NULL CHECK (currency GLOB '[A-Z][A-Z][A-Z]'),
        entry_date TEXT NOT NULL CHECK (date(entry_date, '+0 days') IS entry_date),
        method TEXT NOT NULL CHECK (method IN (${paymentMethods.map(value => `'${value}'`).join(', ')})),
        ${payment
          ? 'reference TEXT CHECK (reference = trim(reference) AND length(reference) BETWEEN 1 AND 120), notes TEXT CHECK (length(notes) <= 2000),'
          : 'description TEXT NOT NULL CHECK (length(trim(description)) BETWEEN 1 AND 2000),'}
        request_hash TEXT NOT NULL,
        created_by TEXT NOT NULL REFERENCES users(id),
        created_at TEXT NOT NULL,
        reversed_by TEXT REFERENCES users(id),
        reversed_at TEXT,
        reversal_reason TEXT,
        CHECK ((reversed_by IS NULL AND reversed_at IS NULL AND reversal_reason IS NULL)
          OR (reversed_by IS NOT NULL AND reversed_at IS NOT NULL
            AND reversal_reason IS NOT NULL AND length(trim(reversal_reason)) BETWEEN 1 AND 500)),
        ${payment
          ? 'FOREIGN KEY (invoice_id, business_id, currency) REFERENCES invoices(id, business_id, currency)'
          : 'FOREIGN KEY (category_id, business_id) REFERENCES expense_categories(id, business_id)'}
      ) STRICT, WITHOUT ROWID;

      CREATE INDEX ${table}_directory ON ${table}(business_id, entry_date DESC, id);
      CREATE INDEX ${table}_related ON ${table}(business_id, ${relationship}, reversed_at);
      CREATE INDEX ${table}_reversals ON ${table}(business_id, reversed_at) WHERE reversed_at IS NOT NULL;

      CREATE TRIGGER ${table}_insert BEFORE INSERT ON ${table}
      WHEN NEW.reversed_at IS NOT NULL OR EXISTS (SELECT 1 FROM ${table} WHERE id = NEW.id)
      BEGIN SELECT RAISE(ABORT, 'Financial entries must start as unique posted records'); END;

      CREATE TRIGGER ${table}_immutable BEFORE UPDATE OF
        id, business_id, ${relationship}, amount_minor, currency, entry_date, method,
        ${payment ? 'reference, notes' : 'category_name, description'},
        request_hash, created_by, created_at ON ${table}
      BEGIN SELECT RAISE(ABORT, 'Posted financial entries are immutable'); END;

      CREATE TRIGGER ${table}_reverse BEFORE UPDATE ON ${table}
      WHEN OLD.reversed_at IS NOT NULL OR NEW.reversed_at IS NULL
      BEGIN SELECT RAISE(ABORT, 'Invalid financial reversal'); END;

      CREATE TRIGGER ${table}_preserve BEFORE DELETE ON ${table}
      BEGIN SELECT RAISE(ABORT, 'Posted financial entries cannot be deleted'); END;
    `);
  }

  db.exec(`
    CREATE UNIQUE INDEX payments_reference ON payments(business_id, invoice_id, method, reference)
      WHERE reference IS NOT NULL;

    CREATE TRIGGER payments_eligible BEFORE INSERT ON payments
    WHEN NOT EXISTS (
      SELECT 1 FROM invoices i WHERE i.id = NEW.invoice_id AND i.business_id = NEW.business_id
        AND i.currency = NEW.currency AND i.status = 'issued' AND NEW.entry_date >= i.issue_date
        AND NEW.amount_minor <= i.total_minor - COALESCE((
          SELECT SUM(p.amount_minor) FROM payments p
          WHERE p.invoice_id = i.id AND p.business_id = i.business_id AND p.reversed_at IS NULL
        ), 0)
    ) OR (NEW.reference IS NOT NULL AND EXISTS (
      SELECT 1 FROM payments WHERE business_id = NEW.business_id AND invoice_id = NEW.invoice_id
        AND method = NEW.method AND reference = NEW.reference
    ))
    BEGIN SELECT RAISE(ABORT, 'Payment is ineligible, duplicate or exceeds the balance'); END;

    CREATE TRIGGER expenses_active_category BEFORE INSERT ON expenses
    WHEN NOT EXISTS (SELECT 1 FROM expense_categories WHERE id = NEW.category_id
      AND business_id = NEW.business_id AND archived = 0 AND name COLLATE BINARY = NEW.category_name)
    BEGIN SELECT RAISE(ABORT, 'Expense requires an active category snapshot'); END;

    CREATE TRIGGER invoices_unreversed_payments BEFORE UPDATE OF status ON invoices
    WHEN NEW.status = 'cancelled' AND EXISTS (
      SELECT 1 FROM payments WHERE business_id = OLD.business_id AND invoice_id = OLD.id AND reversed_at IS NULL
    )
    BEGIN SELECT RAISE(ABORT, 'Reverse payments before cancelling the invoice'); END;

    CREATE VIEW invoice_balances AS
      SELECT paid.*, total_minor - paid_minor AS outstanding_minor,
        CASE WHEN paid_minor = total_minor THEN 'paid'
          WHEN paid_minor = 0 THEN 'unpaid' ELSE 'partial' END AS payment_status
      FROM (
        SELECT i.id, i.business_id, i.reference, i.customer_name, i.currency, i.issue_date, i.total_minor,
          COALESCE((SELECT SUM(p.amount_minor) FROM payments p
            WHERE p.invoice_id = i.id AND p.business_id = i.business_id AND p.reversed_at IS NULL), 0) AS paid_minor
        FROM invoices i WHERE i.status = 'issued'
      ) paid;
  `);
  if (db.prepare('PRAGMA foreign_key_check').all().length) {
    throw new Error('V8 migration: foreign key check failed');
  }
  db.exec('PRAGMA user_version = 8');
}
