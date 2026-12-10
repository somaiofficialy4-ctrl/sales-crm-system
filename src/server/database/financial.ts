import type { DatabaseSync } from 'node:sqlite';

const maximum = Number.MAX_SAFE_INTEGER;
const amounts = ['subtotal_minor', 'discount_minor', 'tax_minor', 'total_minor'];
const amountColumns = amounts.map(name =>
  `${name} INTEGER NOT NULL CHECK (${name} BETWEEN 0 AND ${maximum})`
).join(',\n');
const totalChecks = `
  CHECK (discount_minor <= subtotal_minor),
  CHECK (total_minor = subtotal_minor - discount_minor + tax_minor)
`;

export function migrateFinancialRecords(db: DatabaseSync) {
  // Table names and column names below are constants, independent of requests.
  for (const invoice of [false, true]) {
    const table = invoice ? 'invoices' : 'sales';
    const items = invoice ? 'invoice_items' : 'sale_items';
    const active = invoice ? 'issued' : 'finalized';
    const extra = invoice
      ? 'sale_id, business_name, business_email, business_phone, business_address, issue_date, due_date'
      : 'request_hash';
    db.exec(`
      CREATE TABLE ${table} (
        id TEXT PRIMARY KEY NOT NULL,
        business_id TEXT NOT NULL REFERENCES businesses(id),
        customer_id TEXT NOT NULL,
        reference TEXT NOT NULL CHECK (length(reference) BETWEEN 1 AND 48),
        customer_name TEXT NOT NULL,
        customer_email TEXT,
        customer_phone TEXT,
        customer_address TEXT,
        currency TEXT NOT NULL CHECK (currency GLOB '[A-Z][A-Z][A-Z]'),
        status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', '${active}', 'cancelled')),
        created_by TEXT NOT NULL REFERENCES users(id),
        created_at TEXT NOT NULL,
        activated_at TEXT,
        cancelled_at TEXT,
        line_count INTEGER NOT NULL CHECK (line_count BETWEEN 1 AND 30),
        ${amountColumns},
        ${invoice ? `
          sale_id TEXT NOT NULL UNIQUE,
          business_name TEXT NOT NULL,
          business_email TEXT,
          business_phone TEXT,
          business_address TEXT,
          issue_date TEXT NOT NULL CHECK (date(issue_date, '+0 days') IS issue_date),
          due_date TEXT NOT NULL CHECK (date(due_date, '+0 days') IS due_date AND due_date >= issue_date),
          FOREIGN KEY (sale_id, business_id, customer_id, currency)
            REFERENCES sales(id, business_id, customer_id, currency),
        ` : `
          request_hash TEXT NOT NULL,
          UNIQUE (id, business_id, customer_id, currency),
        `}
        UNIQUE (business_id, reference),
        UNIQUE (id, business_id, currency),
        FOREIGN KEY (customer_id, business_id) REFERENCES customers(id, business_id),
        ${totalChecks}
      ) STRICT;

      CREATE INDEX ${table}_directory ON ${table}(business_id, status, created_at DESC, id);

      CREATE TABLE ${items} (
        document_id TEXT NOT NULL,
        business_id TEXT NOT NULL,
        currency TEXT NOT NULL,
        product_id TEXT NOT NULL,
        product_name TEXT NOT NULL,
        sku TEXT NOT NULL,
        unit TEXT NOT NULL,
        quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND ${maximum}),
        price_minor INTEGER NOT NULL CHECK (price_minor BETWEEN 0 AND ${maximum}),
        ${amountColumns},
        PRIMARY KEY (document_id, product_id),
        FOREIGN KEY (document_id, business_id, currency) REFERENCES ${table}(id, business_id, currency),
        FOREIGN KEY (product_id, business_id) REFERENCES products(id, business_id),
        CHECK (subtotal_minor = quantity * price_minor),
        ${totalChecks}
      ) STRICT;

      CREATE TRIGGER ${table}_draft_insert BEFORE INSERT ON ${table}
      WHEN NEW.status <> 'draft' OR NEW.activated_at IS NOT NULL OR NEW.cancelled_at IS NOT NULL
        OR EXISTS (SELECT 1 FROM ${table} WHERE id = NEW.id OR
          (business_id = NEW.business_id AND reference = NEW.reference)${invoice ? ' OR sale_id = NEW.sale_id' : ''})
      BEGIN SELECT RAISE(ABORT, 'Financial records must start as unique drafts'); END;

      CREATE TRIGGER ${table}_immutable BEFORE UPDATE OF
        rowid, _rowid_, oid, id, business_id, customer_id, reference, customer_name, customer_email,
        customer_phone, customer_address, currency, created_by, created_at,
        line_count, ${amounts.join(', ')}, ${extra} ON ${table}
      BEGIN SELECT RAISE(ABORT, 'Financial snapshot is immutable'); END;

      CREATE TRIGGER ${table}_lifecycle BEFORE UPDATE ON ${table}
      WHEN NOT (
        (OLD.status = 'draft' AND NEW.status = '${active}'
          AND NEW.activated_at IS NOT NULL AND NEW.cancelled_at IS NULL
          AND OLD.line_count = (SELECT COUNT(*) FROM ${items} WHERE document_id = OLD.id)
          ${amounts.map(name => `AND OLD.${name} = (SELECT SUM(${name}) FROM ${items} WHERE document_id = OLD.id)`).join('\n')})
        OR (OLD.status IN ('draft', '${active}') AND NEW.status = 'cancelled'
          AND NEW.activated_at IS OLD.activated_at AND NEW.cancelled_at IS NOT NULL
          ${invoice ? '' : "AND NOT EXISTS (SELECT 1 FROM invoices WHERE sale_id = OLD.id AND status <> 'cancelled')"})
      )
      BEGIN SELECT RAISE(ABORT, 'Invalid financial status transition'); END;

      CREATE TRIGGER ${table}_preserve BEFORE DELETE ON ${table}
      BEGIN SELECT RAISE(ABORT, 'Financial records cannot be deleted'); END;

      CREATE TRIGGER ${items}_draft_insert BEFORE INSERT ON ${items}
      WHEN NOT EXISTS (
        SELECT 1 FROM ${table} d WHERE d.id = NEW.document_id AND d.status = 'draft'
          AND d.line_count > (SELECT COUNT(*) FROM ${items} WHERE document_id = d.id)
      ) OR EXISTS (SELECT 1 FROM ${items} WHERE document_id = NEW.document_id AND product_id = NEW.product_id)
      BEGIN SELECT RAISE(ABORT, 'Financial line cannot be added'); END;

      CREATE TRIGGER ${items}_immutable BEFORE UPDATE ON ${items}
      BEGIN SELECT RAISE(ABORT, 'Financial lines are immutable'); END;

      CREATE TRIGGER ${items}_preserve BEFORE DELETE ON ${items}
      BEGIN SELECT RAISE(ABORT, 'Financial lines cannot be deleted'); END;
    `);
  }

  db.exec(`
    CREATE TRIGGER invoices_eligible_sale BEFORE INSERT ON invoices
    WHEN NOT EXISTS (
      SELECT 1 FROM sales s WHERE s.id = NEW.sale_id AND s.status = 'finalized'
        AND s.line_count = NEW.line_count
        ${amounts.map(name => `AND s.${name} = NEW.${name}`).join('\n')}
    )
    BEGIN SELECT RAISE(ABORT, 'Invoice requires a matching finalized sale'); END;

    CREATE TRIGGER invoice_items_match_sale BEFORE INSERT ON invoice_items
    WHEN NOT EXISTS (
      SELECT 1 FROM invoices i JOIN sale_items s ON s.document_id = i.sale_id
      WHERE i.id = NEW.document_id AND s.product_id = NEW.product_id
        ${['product_name', 'sku', 'unit', 'quantity', 'price_minor', ...amounts]
          .map(name => `AND s.${name} = NEW.${name}`).join('\n')}
    )
    BEGIN SELECT RAISE(ABORT, 'Invoice line must match its sale snapshot'); END;
  `);

  if (db.prepare('PRAGMA foreign_key_check').all().length > 0) {
    throw new Error('V7 migration: foreign key check failed');
  }
  db.exec('PRAGMA user_version = 7');
}
