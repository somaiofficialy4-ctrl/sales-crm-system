import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { migrateFinancialRecords } from './financial';
import { migrateCashRecords } from './cash';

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
      -- Defense-in-depth. The nested BEFORE UPDATE trigger also fires
      -- with recursive_triggers = OFF on this node:sqlite build (verified
      -- by a separate runtime probe). Enabled here as additional safety.
      PRAGMA recursive_triggers = ON;
    `);
    if (path !== ':memory:') enableWal(db);
    let version = Number(db.prepare('PRAGMA user_version').get()?.user_version);

    if (version < 0 || version > 9) {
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

    version = Number(db.prepare('PRAGMA user_version').get()?.user_version);

    // Migration from version 3 to 4: products, categories, inventory ledger.
    // Scope of 04A-1: tables, columns, constraints, indexes only. Inventory
    // trigger protection (atomic stock updates, immutable ledger
    // enforcement, replay rejection and direct-manipulation rejection) is
    // implemented in 04A-2.
    if (version === 3) {
      db.exec('BEGIN IMMEDIATE');
      try {
        version = Number(db.prepare('PRAGMA user_version').get()?.user_version);
        if (version === 3) {
          db.exec(`
            CREATE TABLE product_categories (
              id TEXT PRIMARY KEY NOT NULL,
              business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE RESTRICT,
              name TEXT NOT NULL CHECK (name = trim(name) AND length(name) > 0 AND length(name) <= 255),
              description TEXT,
              archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
              created_at TEXT NOT NULL,
              updated_at TEXT NOT NULL,
              UNIQUE (id, business_id)
            );
            CREATE UNIQUE INDEX product_categories_business_name_idx
              ON product_categories(business_id, name COLLATE NOCASE);
            CREATE INDEX product_categories_business_archive_idx
              ON product_categories(business_id, archived);
            CREATE INDEX product_categories_archived_idx
              ON product_categories(archived);

            CREATE TABLE products (
              id TEXT PRIMARY KEY NOT NULL,
              business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE RESTRICT,
              category_id TEXT,
              sku TEXT NOT NULL CHECK (sku = trim(sku) AND length(sku) > 0 AND length(sku) <= 100),
              name TEXT NOT NULL CHECK (name = trim(name) AND length(name) > 0 AND length(name) <= 255),
              description TEXT,
              unit TEXT NOT NULL DEFAULT 'piece'
                CHECK (unit = trim(unit) AND length(unit) > 0 AND length(unit) <= 50),
              price_minor INTEGER NOT NULL DEFAULT 0
                CHECK (
                  price_minor >= 0
                  AND price_minor <= 9007199254740991
                  AND typeof(price_minor) = 'integer'
                ),
              cost_minor INTEGER NOT NULL DEFAULT 0
                CHECK (
                  cost_minor >= 0
                  AND cost_minor <= 9007199254740991
                  AND typeof(cost_minor) = 'integer'
                ),
              currency TEXT NOT NULL CHECK (currency GLOB '[A-Z][A-Z][A-Z]'),
              stock_quantity INTEGER NOT NULL DEFAULT 0
                CHECK (
                  stock_quantity >= 0
                  AND stock_quantity <= 9007199254740991
                  AND typeof(stock_quantity) = 'integer'
                ),
              low_stock_threshold INTEGER NOT NULL DEFAULT 0
                CHECK (
                  low_stock_threshold >= 0
                  AND low_stock_threshold <= 9007199254740991
                  AND typeof(low_stock_threshold) = 'integer'
                ),
              archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
              created_at TEXT NOT NULL,
              updated_at TEXT NOT NULL,
              UNIQUE (id, business_id),
              FOREIGN KEY (category_id, business_id)
                REFERENCES product_categories(id, business_id) ON DELETE RESTRICT
            );
            CREATE UNIQUE INDEX products_business_sku_idx
              ON products(business_id, sku COLLATE NOCASE);
            CREATE INDEX products_business_archive_idx
              ON products(business_id, archived);
            CREATE INDEX products_low_stock_idx
              ON products(business_id, stock_quantity)
              WHERE archived = 0
                AND stock_quantity <= low_stock_threshold;
            CREATE INDEX products_category_idx ON products(category_id);
            CREATE INDEX products_archived_idx ON products(archived);

            CREATE TABLE inventory_movements (
              id TEXT PRIMARY KEY NOT NULL,
              business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE RESTRICT,
              product_id TEXT NOT NULL,
              movement_type TEXT NOT NULL CHECK (
                movement_type IN ('in', 'out', 'adjustment')
              ),
              quantity_delta INTEGER NOT NULL CHECK (
                typeof(quantity_delta) = 'integer'
                AND quantity_delta <> 0
                AND quantity_delta >= -9007199254740991
                AND quantity_delta <= 9007199254740991
                AND (
                  (movement_type = 'in' AND quantity_delta > 0)
                  OR (movement_type = 'out' AND quantity_delta < 0)
                  OR (movement_type = 'adjustment' AND quantity_delta <> 0)
                )
              ),
              quantity_before INTEGER NOT NULL CHECK (
                typeof(quantity_before) = 'integer'
                AND quantity_before >= 0
                AND quantity_before <= 9007199254740991
              ),
              quantity_after INTEGER NOT NULL CHECK (
                typeof(quantity_after) = 'integer'
                AND quantity_after >= 0
                AND quantity_after <= 9007199254740991
              ),
              reason TEXT NOT NULL CHECK (reason = trim(reason) AND length(reason) > 0),
              created_by TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
              created_at TEXT NOT NULL,
              UNIQUE (id, business_id),
              FOREIGN KEY (product_id, business_id)
                REFERENCES products(id, business_id) ON DELETE RESTRICT,
              CHECK (quantity_after = quantity_before + quantity_delta)
            );
            CREATE INDEX inventory_movements_business_idx
              ON inventory_movements(business_id);
            CREATE INDEX inventory_movements_product_history_idx
              ON inventory_movements(business_id, product_id, created_at, id);
            CREATE INDEX inventory_movements_creator_idx
              ON inventory_movements(created_by);
            CREATE INDEX inventory_movements_created_at_idx
              ON inventory_movements(created_at);

            PRAGMA user_version = 4;
          `);
        }
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    }

    version = Number(db.prepare('PRAGMA user_version').get()?.user_version);

    // Migration from version 4 to 5.
    //
    // Adds ledger_seq to inventory_movements, backfilled by rowid order,
    // chain-validated (first before = 0, each before = previous after,
    // last after = stock_quantity, delta = after - before, movement_type
    // sign matches). Aborts and rolls back on inconsistency without
    // deleting, reordering, or repairing historical records.
    //
    // Installs the trigger set enforcing zero initial stock, active
    // product in business, contiguous ledger_seq per product, stale
    // quantity_before rejection, insufficient stock rejection, duplicate
    // id rejection, AFTER INSERT atomic stock update with postcondition,
    // BEFORE UPDATE stock invariant against the latest movement's
    // quantity_after (no SUM, no TOTAL), ledger immutability, archive
    // protection, identity/business immutability, category guards, and
    // explicit conflict-resolution guards for products and categories.
    //
    // API contract for 04C: server-side must allocate ledger_seq within
    // the same transaction as the movement insert; client-supplied
    // ledger_seq must be ignored. Do not implement the API here.
    //
    // Note: migration uses existing V4 rowid ordering as the deterministic
    // backfill convention. That is a migration convention, not an
    // independently verified historical chronology.
    if (version === 4) {
      db.exec('BEGIN IMMEDIATE');
      try {
        version = Number(db.prepare('PRAGMA user_version').get()?.user_version);
        if (version === 4) {
          // Recheck foreign keys inside the transaction before touching
          // schema (V4 might have been seeded by a bypassing writer).
          const integrity = db.prepare('PRAGMA integrity_check').all();
          if (integrity.length !== 1 || integrity[0]?.integrity_check !== 'ok') {
            throw new Error('Inventory pre-migration check failed: database integrity');
          }

          const fkViolations = db.prepare('PRAGMA foreign_key_check').all();
          if (fkViolations.length > 0) {
            throw new Error(
              'Inventory pre-migration check failed: foreign key violations exist'
            );
          }

          // Fetch existing movements grouped per product ordered by rowid.
          const existingStmt = db.prepare(`
            SELECT rowid AS rid,
                   business_id, product_id, movement_type,
                   quantity_delta, quantity_before, quantity_after
            FROM inventory_movements
            ORDER BY business_id, product_id, rowid
          `);
          existingStmt.setReadBigInts(true);
          const existing = existingStmt.all() as Array<{
            rid: bigint;
            business_id: string;
            product_id: string;
            movement_type: string;
            quantity_delta: bigint;
            quantity_before: bigint;
            quantity_after: bigint;
          }>;

          // Fetch products for cross-reference.
          const products = db.prepare(`
            SELECT id, business_id, stock_quantity FROM products
          `).all() as Array<{
            id: string;
            business_id: string;
            stock_quantity: number;
          }>;
          const productMap = new Map<string, { business_id: string; stock_quantity: number }>();
          for (const p of products) productMap.set(p.id, { business_id: p.business_id, stock_quantity: p.stock_quantity });

          // Walk the chain per product using BigInt for exact arithmetic.
          const byProduct = new Map<string, typeof existing>();
          for (const m of existing) {
            const k = JSON.stringify([m.business_id, m.product_id]);
            const list = byProduct.get(k) ?? [];
            list.push(m);
            byProduct.set(k, list);
          }
          const ledgerSeqByRowid = new Map<bigint, number>();
          for (const [k, list] of byProduct.entries()) {
            const [biz, prod] = JSON.parse(k) as [string, string];
            const productInfo = productMap.get(prod);
            if (!productInfo || productInfo.business_id !== biz) {
              throw new Error(
                'Inventory pre-migration check failed: movement for product ' +
                prod + ' not in business ' + biz
              );
            }
            let prevAfter = 0n;
            let seq = 0n;
            for (const m of list) {
              const delta = BigInt(m.quantity_delta);
              const before = BigInt(m.quantity_before);
              const after = BigInt(m.quantity_after);
              if (before !== prevAfter) {
                throw new Error(
                  'Inventory pre-migration check failed: broken chain for product ' +
                  prod + ' at rowid ' + m.rid + ' (before=' + m.quantity_before +
                  ', expected=' + prevAfter.toString() + ')'
                );
              }
              if (after !== before + delta) {
                throw new Error(
                  'Inventory pre-migration check failed: arithmetic mismatch at rowid ' + m.rid
                );
              }
              if (after < 0n || after > 9007199254740991n) {
                throw new Error(
                  'Inventory pre-migration check failed: quantity_after out of range at rowid ' + m.rid
                );
              }
              const sign = m.movement_type;
              if (sign === 'in' && delta <= 0n) throw new Error('Inventory pre-migration check failed: in with nonpositive delta at rowid ' + m.rid);
              if (sign === 'out' && delta >= 0n) throw new Error('Inventory pre-migration check failed: out with nonnegative delta at rowid ' + m.rid);
              if (sign === 'adjustment' && delta === 0n) throw new Error('Inventory pre-migration check failed: adjustment with zero delta at rowid ' + m.rid);
              seq += 1n;
              if (seq > 9007199254740991n) throw new Error('Inventory pre-migration check failed: ledger_seq exhausted');
              ledgerSeqByRowid.set(m.rid, Number(seq));
              prevAfter = after;
            }
            if (prevAfter !== BigInt(productInfo.stock_quantity)) {
              throw new Error(
                'Inventory pre-migration check failed: product ' + prod +
                ' stock_quantity=' + productInfo.stock_quantity +
                ' but ledger ends at ' + prevAfter.toString()
              );
            }
          }

          // Products with no movements must have stock_quantity = 0.
          for (const p of products) {
            const k = JSON.stringify([p.business_id, p.id]);
            if (!byProduct.has(k) && p.stock_quantity !== 0) {
              throw new Error(
                'Inventory pre-migration check failed: product ' + p.id +
                ' has stock_quantity=' + p.stock_quantity + ' but no ledger'
              );
            }
          }

          // Rebuild inventory_movements with ledger_seq. Move rows out, drop,
          // recreate with the new column, reinsert with computed ledger_seq.
          db.exec(`
            CREATE TABLE inventory_movements_v5 (
              id TEXT PRIMARY KEY NOT NULL,
              business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE RESTRICT,
              product_id TEXT NOT NULL,
              ledger_seq INTEGER NOT NULL CHECK (
                typeof(ledger_seq) = 'integer'
                AND ledger_seq >= 1
                AND ledger_seq <= 9007199254740991
              ),
              movement_type TEXT NOT NULL CHECK (
                movement_type IN ('in', 'out', 'adjustment')
              ),
              quantity_delta INTEGER NOT NULL CHECK (
                typeof(quantity_delta) = 'integer'
                AND quantity_delta <> 0
                AND quantity_delta >= -9007199254740991
                AND quantity_delta <= 9007199254740991
                AND (
                  (movement_type = 'in' AND quantity_delta > 0)
                  OR (movement_type = 'out' AND quantity_delta < 0)
                  OR (movement_type = 'adjustment' AND quantity_delta <> 0)
                )
              ),
              quantity_before INTEGER NOT NULL CHECK (
                typeof(quantity_before) = 'integer'
                AND quantity_before >= 0
                AND quantity_before <= 9007199254740991
              ),
              quantity_after INTEGER NOT NULL CHECK (
                typeof(quantity_after) = 'integer'
                AND quantity_after >= 0
                AND quantity_after <= 9007199254740991
              ),
              reason TEXT NOT NULL CHECK (reason = trim(reason) AND length(reason) > 0),
              created_by TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
              created_at TEXT NOT NULL,
              UNIQUE (id, business_id),
              UNIQUE (business_id, product_id, ledger_seq),
              FOREIGN KEY (product_id, business_id)
                REFERENCES products(id, business_id) ON DELETE RESTRICT,
              CHECK (quantity_after = quantity_before + quantity_delta)
            );
          `);

          const insertV5 = db.prepare(`
            INSERT INTO inventory_movements_v5
              (rowid, id, business_id, product_id, ledger_seq, movement_type,
               quantity_delta, quantity_before, quantity_after,
               reason, created_by, created_at)
            SELECT rowid, id, business_id, product_id, ?, movement_type,
                   quantity_delta, quantity_before, quantity_after,
                   reason, created_by, created_at
            FROM inventory_movements
            WHERE rowid = ?
          `);
          for (const m of existing) {
            const ledgerSeq = ledgerSeqByRowid.get(m.rid);
            if (ledgerSeq === undefined) {
              throw new Error('Inventory migration: missing ledger sequence');
            }
            const result = insertV5.run(ledgerSeq, m.rid);
            if (result.changes !== 1) {
              throw new Error('Inventory migration: movement copy failed');
            }
          }
          db.exec('DROP TABLE inventory_movements');
          db.exec('ALTER TABLE inventory_movements_v5 RENAME TO inventory_movements');

          db.exec(`
            CREATE INDEX inventory_movements_business_idx
              ON inventory_movements(business_id);
            CREATE INDEX inventory_movements_product_history_idx
              ON inventory_movements(business_id, product_id, created_at, id);
            CREATE INDEX inventory_movements_creator_idx
              ON inventory_movements(created_by);
            CREATE INDEX inventory_movements_created_at_idx
              ON inventory_movements(created_at);

            -- ============================================================
            -- Products: zero initial stock, archive protection, identity,
            -- and explicit conflict-resolution guards.
            -- ============================================================
            CREATE TRIGGER products_initial_stock_zero
              BEFORE INSERT ON products
              WHEN NEW.stock_quantity IS NOT 0
              BEGIN
                SELECT RAISE(ABORT, 'New products must start with stock_quantity = 0');
              END;

            CREATE TRIGGER products_prevent_duplicate_id
              BEFORE INSERT ON products
              WHEN EXISTS (SELECT 1 FROM products WHERE id = NEW.id)
              BEGIN
                SELECT RAISE(ABORT, 'Duplicate product id');
              END;

            CREATE TRIGGER products_reject_sku_conflict
              BEFORE INSERT ON products
              WHEN EXISTS (
                SELECT 1 FROM products
                WHERE business_id = NEW.business_id
                  AND sku = NEW.sku COLLATE NOCASE
              )
              BEGIN
                SELECT RAISE(ABORT, 'Duplicate SKU in business');
              END;

            CREATE TRIGGER products_reject_sku_conflict_update
              BEFORE UPDATE OF sku, business_id ON products
              WHEN (
                  NEW.sku IS NOT OLD.sku
                  OR NEW.business_id IS NOT OLD.business_id
                )
                AND EXISTS (
                  SELECT 1 FROM products
                  WHERE business_id = NEW.business_id
                    AND sku = NEW.sku COLLATE NOCASE
                    AND id <> OLD.id
                )
              BEGIN
                SELECT RAISE(ABORT, 'Duplicate SKU in business');
              END;

            CREATE TRIGGER products_archive_read_only
              BEFORE UPDATE ON products
              WHEN OLD.archived = 1
              BEGIN
                SELECT RAISE(ABORT, 'Archived products are read-only');
              END;

            CREATE TRIGGER products_prevent_hard_delete
              BEFORE DELETE ON products
              BEGIN
                SELECT RAISE(ABORT, 'Permanent deletion of products is prohibited');
              END;

            CREATE TRIGGER products_id_business_immutable
              BEFORE UPDATE OF id, business_id ON products
              WHEN NEW.id IS NOT OLD.id OR NEW.business_id IS NOT OLD.business_id
              BEGIN
                SELECT RAISE(ABORT, 'Product identity and business ownership are immutable');
              END;

            CREATE TRIGGER products_reject_rowid_replacement
              BEFORE UPDATE ON products
              WHEN NEW.rowid IS NOT OLD.rowid
              BEGIN
                SELECT RAISE(ABORT, 'Product rowid is immutable');
              END;

            CREATE TRIGGER products_category_active_insert
              BEFORE INSERT ON products
              WHEN NEW.category_id IS NOT NULL
                AND EXISTS (
                  SELECT 1 FROM product_categories
                  WHERE id = NEW.category_id
                    AND business_id = NEW.business_id
                    AND archived = 1
                )
              BEGIN
                SELECT RAISE(ABORT, 'Cannot link archived product category');
              END;

            CREATE TRIGGER products_category_active_update
              BEFORE UPDATE OF category_id, business_id ON products
              WHEN NEW.category_id IS NOT NULL
                AND (
                  NEW.category_id IS NOT OLD.category_id
                  OR NEW.business_id IS NOT OLD.business_id
                )
                AND EXISTS (
                  SELECT 1 FROM product_categories
                  WHERE id = NEW.category_id
                    AND business_id = NEW.business_id
                    AND archived = 1
                )
              BEGIN
                SELECT RAISE(ABORT, 'Cannot link archived product category');
              END;

            CREATE TRIGGER products_category_business_update
              BEFORE UPDATE OF category_id, business_id ON products
              WHEN NEW.category_id IS NOT NULL
                AND (
                  NEW.category_id IS NOT OLD.category_id
                  OR NEW.business_id IS NOT OLD.business_id
                )
                AND NOT EXISTS (
                  SELECT 1 FROM product_categories
                  WHERE id = NEW.category_id
                    AND business_id = NEW.business_id
                )
              BEGIN
                SELECT RAISE(ABORT, 'Category belongs to a different business');
              END;

            -- ============================================================
            -- Categories: archive protection, identity, conflict guards.
            -- ============================================================
            CREATE TRIGGER product_categories_prevent_duplicate_id
              BEFORE INSERT ON product_categories
              WHEN EXISTS (SELECT 1 FROM product_categories WHERE id = NEW.id)
              BEGIN
                SELECT RAISE(ABORT, 'Duplicate category id');
              END;

            CREATE TRIGGER product_categories_reject_name_conflict
              BEFORE INSERT ON product_categories
              WHEN EXISTS (
                SELECT 1 FROM product_categories
                WHERE business_id = NEW.business_id
                  AND name = NEW.name COLLATE NOCASE
              )
              BEGIN
                SELECT RAISE(ABORT, 'Duplicate category name in business');
              END;

            CREATE TRIGGER product_categories_reject_name_conflict_update
              BEFORE UPDATE OF name, business_id ON product_categories
              WHEN (
                  NEW.name IS NOT OLD.name
                  OR NEW.business_id IS NOT OLD.business_id
                )
                AND EXISTS (
                  SELECT 1 FROM product_categories
                  WHERE business_id = NEW.business_id
                    AND name = NEW.name COLLATE NOCASE
                    AND id <> OLD.id
                )
              BEGIN
                SELECT RAISE(ABORT, 'Duplicate category name in business');
              END;

            CREATE TRIGGER product_categories_archive_read_only
              BEFORE UPDATE ON product_categories
              WHEN OLD.archived = 1
              BEGIN
                SELECT RAISE(ABORT, 'Archived product categories are read-only');
              END;

            CREATE TRIGGER product_categories_prevent_hard_delete
              BEFORE DELETE ON product_categories
              BEGIN
                SELECT RAISE(ABORT, 'Permanent deletion of product categories is prohibited');
              END;

            CREATE TRIGGER product_categories_id_business_immutable
              BEFORE UPDATE OF id, business_id ON product_categories
              WHEN NEW.id IS NOT OLD.id OR NEW.business_id IS NOT OLD.business_id
              BEGIN
                SELECT RAISE(ABORT, 'Category identity and business ownership are immutable');
              END;

            -- ============================================================
            -- Inventory movements: immutable, contiguous ledger_seq,
            -- active product in business, stale quantity_before rejection,
            -- insufficient stock rejection, atomic stock update,
            -- duplicate id rejection, explicit conflict-guard for OR IGNORE.
            -- ============================================================
            CREATE TRIGGER inventory_movements_immutable_update
              BEFORE UPDATE ON inventory_movements
              BEGIN
                SELECT RAISE(ABORT, 'Inventory movements are immutable');
              END;

            CREATE TRIGGER inventory_movements_immutable_delete
              BEFORE DELETE ON inventory_movements
              BEGIN
                SELECT RAISE(ABORT, 'Permanent deletion of inventory movements is prohibited');
              END;

            CREATE TRIGGER inventory_movements_reject_rowid_replacement
              BEFORE UPDATE OF rowid ON inventory_movements
              BEGIN
                SELECT RAISE(ABORT, 'Movement rowid is immutable');
              END;

            CREATE TRIGGER inventory_movements_reject_duplicate_id
              BEFORE INSERT ON inventory_movements
              WHEN EXISTS (SELECT 1 FROM inventory_movements WHERE id = NEW.id)
              BEGIN
                SELECT RAISE(ABORT, 'Duplicate inventory movement id');
              END;

            CREATE TRIGGER inventory_movements_reject_ledger_seq_exhausted
              BEFORE INSERT ON inventory_movements
              WHEN (
                SELECT COALESCE(MAX(ledger_seq), 0) FROM inventory_movements
                WHERE product_id = NEW.product_id AND business_id = NEW.business_id
              ) >= 9007199254740991
              BEGIN
                SELECT RAISE(ABORT, 'ledger_seq exhausted for product');
              END;

            CREATE TRIGGER inventory_movements_ledger_seq_contiguous
              BEFORE INSERT ON inventory_movements
              WHEN NEW.ledger_seq IS NULL
                OR typeof(NEW.ledger_seq) <> 'integer'
                OR NEW.ledger_seq < 1
                OR NEW.ledger_seq > 9007199254740991
                OR NEW.ledger_seq <> (
                  COALESCE(
                    (SELECT MAX(ledger_seq) FROM inventory_movements
                     WHERE product_id = NEW.product_id AND business_id = NEW.business_id),
                    0
                  ) + 1
                )
              BEGIN
                SELECT RAISE(ABORT, 'ledger_seq must be contiguous and start at 1');
              END;

            CREATE TRIGGER inventory_movements_pre_insert_validate
              BEFORE INSERT ON inventory_movements
              WHEN NOT EXISTS (
                SELECT 1 FROM products
                WHERE id = NEW.product_id
                  AND business_id = NEW.business_id
                  AND archived = 0
              )
              BEGIN
                SELECT RAISE(ABORT, 'Movement requires an active product in the same business');
              END;

            CREATE TRIGGER inventory_movements_quantity_before_matches
              BEFORE INSERT ON inventory_movements
              WHEN NEW.quantity_before <> (
                SELECT COALESCE(
                  (SELECT quantity_after FROM inventory_movements
                   WHERE product_id = NEW.product_id AND business_id = NEW.business_id
                   ORDER BY ledger_seq DESC LIMIT 1),
                  0
                )
              )
              BEGIN
                SELECT RAISE(ABORT, 'quantity_before does not match the previous ledger balance');
              END;

            CREATE TRIGGER inventory_movements_quantity_before_matches_stock
              BEFORE INSERT ON inventory_movements
              WHEN NEW.quantity_before <> (
                SELECT stock_quantity FROM products
                WHERE id = NEW.product_id AND business_id = NEW.business_id
              )
              BEGIN
                SELECT RAISE(ABORT, 'quantity_before does not match the current product balance');
              END;

            CREATE TRIGGER inventory_movements_insufficient_stock
              BEFORE INSERT ON inventory_movements
              WHEN NEW.movement_type = 'out'
                AND (
                  NEW.quantity_delta >= 0
                  OR (NEW.quantity_before + NEW.quantity_delta) < 0
                )
              BEGIN
                SELECT RAISE(ABORT, 'Insufficient stock for out movement');
              END;

            CREATE TRIGGER inventory_movements_apply_stock
              AFTER INSERT ON inventory_movements
              BEGIN
                UPDATE products
                  SET stock_quantity = NEW.quantity_after
                  WHERE id = NEW.product_id
                    AND business_id = NEW.business_id;

                SELECT RAISE(ABORT, 'Automatic stock update failed')
                WHERE NOT EXISTS (
                  SELECT 1 FROM products
                  WHERE id = NEW.product_id
                    AND business_id = NEW.business_id
                    AND stock_quantity = NEW.quantity_after
                );
              END;

            -- Stock invariant: the new stock must equal the latest
            -- movement's quantity_after for the same product (or 0 when
            -- the product has no movements). This is exact, bounded, and
            -- rejects the 0 -> 5 -> 0 replay-to-5 attack.
            CREATE TRIGGER products_stock_requires_movement
              BEFORE UPDATE OF stock_quantity ON products
              WHEN NEW.stock_quantity IS NOT OLD.stock_quantity
                AND NEW.stock_quantity IS NOT COALESCE(
                  (SELECT quantity_after FROM inventory_movements
                   WHERE product_id = NEW.id AND business_id = NEW.business_id
                   ORDER BY ledger_seq DESC LIMIT 1),
                  0
                )
              BEGIN
                SELECT RAISE(ABORT, 'Direct stock changes are prohibited; use inventory movements');
              END;


            CREATE TRIGGER products_reject_rowid_insert_conflict
              BEFORE INSERT ON products
              WHEN EXISTS (
                SELECT 1 FROM products
                WHERE rowid = NEW.rowid
              )
              BEGIN
                SELECT RAISE(ABORT, 'Existing rowid cannot be replaced');
              END;

            CREATE TRIGGER product_categories_reject_rowid_insert_conflict
              BEFORE INSERT ON product_categories
              WHEN EXISTS (
                SELECT 1 FROM product_categories
                WHERE rowid = NEW.rowid
              )
              BEGIN
                SELECT RAISE(ABORT, 'Existing rowid cannot be replaced');
              END;

            CREATE TRIGGER inventory_movements_reject_rowid_insert_conflict
              BEFORE INSERT ON inventory_movements
              WHEN EXISTS (
                SELECT 1 FROM inventory_movements
                WHERE rowid = NEW.rowid
              )
              BEGIN
                SELECT RAISE(ABORT, 'Existing rowid cannot be replaced');
              END;

            CREATE TRIGGER product_categories_rowid_immutable
              BEFORE UPDATE ON product_categories
              WHEN NEW.rowid IS NOT OLD.rowid
              BEGIN
                SELECT RAISE(ABORT, 'Category rowid is immutable');
              END;


            CREATE TRIGGER inventory_movements_validate_fields
              BEFORE INSERT ON inventory_movements
              WHEN NEW.id IS NULL
                OR NEW.business_id IS NULL
                OR NEW.product_id IS NULL
                OR NEW.movement_type IS NULL
                OR NEW.movement_type NOT IN ('in', 'out', 'adjustment')
                OR typeof(NEW.quantity_delta) <> 'integer'
                OR NEW.quantity_delta = 0
                OR NEW.quantity_delta < -9007199254740991
                OR NEW.quantity_delta > 9007199254740991
                OR typeof(NEW.quantity_before) <> 'integer'
                OR NEW.quantity_before < 0
                OR NEW.quantity_before > 9007199254740991
                OR typeof(NEW.quantity_after) <> 'integer'
                OR NEW.quantity_after < 0
                OR NEW.quantity_after > 9007199254740991
                OR NEW.quantity_after <> NEW.quantity_before + NEW.quantity_delta
                OR (NEW.movement_type = 'in' AND NEW.quantity_delta <= 0)
                OR (NEW.movement_type = 'out' AND NEW.quantity_delta >= 0)
                OR NEW.reason IS NULL
                OR length(trim(NEW.reason)) = 0
                OR NEW.reason <> trim(NEW.reason)
                OR NEW.created_at IS NULL
                OR NEW.created_by IS NULL
                OR NOT EXISTS (
                  SELECT 1 FROM users WHERE id = NEW.created_by
                )
              BEGIN
                SELECT RAISE(ABORT, 'Invalid inventory movement fields');
              END;

            PRAGMA user_version = 5;
          `);

          const finalIntegrity = db.prepare('PRAGMA integrity_check').all();
          if (finalIntegrity.length !== 1 || finalIntegrity[0]?.integrity_check !== 'ok') {
            throw new Error('Inventory migration: database integrity check failed');
          }

          if (db.prepare('PRAGMA foreign_key_check').all().length !== 0) {
            throw new Error('Inventory migration: foreign key check failed');
          }
        }
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    }


    version = Number(db.prepare('PRAGMA user_version').get()?.user_version);

    // Migration from V5 to V6: NULL-safe inventory stock guards.
    // Preserve existing rows and reject inconsistent inventory.
    if (version === 5) {
      db.exec('BEGIN IMMEDIATE');
      try {
        version = Number(db.prepare('PRAGMA user_version').get()?.user_version);

        if (version === 5) {
          const integrity = db.prepare('PRAGMA integrity_check').all();
          if (integrity.length !== 1 || integrity[0]?.integrity_check !== 'ok') {
            throw new Error('V6 migration: database integrity check failed');
          }

          if (db.prepare('PRAGMA foreign_key_check').all().length !== 0) {
            throw new Error('V6 migration: foreign key check failed');
          }

          const invalidChain = db.prepare(`
            WITH ordered AS (
              SELECT ledger_seq, quantity_before,
                     ROW_NUMBER() OVER (
                       PARTITION BY business_id, product_id
                       ORDER BY ledger_seq
                     ) AS expected_seq,
                     LAG(quantity_after, 1, 0) OVER (
                       PARTITION BY business_id, product_id
                       ORDER BY ledger_seq
                     ) AS expected_before
              FROM inventory_movements
            )
            SELECT 1 FROM ordered
            WHERE ledger_seq IS NOT expected_seq
               OR quantity_before IS NOT expected_before
            LIMIT 1
          `).get();

          if (invalidChain) {
            throw new Error('V6 migration: inconsistent inventory chain');
          }

          const invalidStock = db.prepare(`
            SELECT 1 FROM products AS p
            WHERE p.stock_quantity IS NOT COALESCE(
              (SELECT m.quantity_after
               FROM inventory_movements AS m
               WHERE m.product_id = p.id
                 AND m.business_id = p.business_id
               ORDER BY m.ledger_seq DESC LIMIT 1),
              0
            )
            LIMIT 1
          `).get();

          if (invalidStock) {
            throw new Error('V6 migration: inconsistent product stock');
          }

          db.exec(`
            DROP TRIGGER products_initial_stock_zero;
            DROP TRIGGER products_stock_requires_movement;

            CREATE TRIGGER products_initial_stock_zero
              BEFORE INSERT ON products
              WHEN typeof(NEW.stock_quantity) <> 'integer'
                OR NEW.stock_quantity IS NOT 0
              BEGIN
                SELECT RAISE(ABORT, 'New products must start with stock_quantity = 0');
              END;

            CREATE TRIGGER products_stock_requires_movement
              BEFORE UPDATE OF stock_quantity ON products
              WHEN typeof(NEW.stock_quantity) <> 'integer'
                OR NEW.stock_quantity IS NOT COALESCE(
                  (SELECT quantity_after FROM inventory_movements
                   WHERE product_id = NEW.id
                     AND business_id = NEW.business_id
                   ORDER BY ledger_seq DESC LIMIT 1),
                  0
                )
              BEGIN
                SELECT RAISE(ABORT, 'Direct stock changes are prohibited; use inventory movements');
              END;
          `);

          const finalIntegrity = db.prepare('PRAGMA integrity_check').all();
          if (finalIntegrity.length !== 1 || finalIntegrity[0]?.integrity_check !== 'ok') {
            throw new Error('V6 migration: final integrity check failed');
          }

          if (db.prepare('PRAGMA foreign_key_check').all().length !== 0) {
            throw new Error('V6 migration: final foreign key check failed');
          }

          db.exec('PRAGMA user_version = 6');
        }

        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    }

    version = Number(db.prepare('PRAGMA user_version').get()?.user_version);
    if (version === 6) {
      db.exec('BEGIN IMMEDIATE');
      try {
        version = Number(db.prepare('PRAGMA user_version').get()?.user_version);
        if (version === 6) migrateFinancialRecords(db);
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    }

    version = Number(db.prepare('PRAGMA user_version').get()?.user_version);
    if (version === 7) {
      db.exec('BEGIN IMMEDIATE');
      try {
        version = Number(db.prepare('PRAGMA user_version').get()?.user_version);
        if (version === 7) migrateCashRecords(db);
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    }

    version = Number(db.prepare('PRAGMA user_version').get()?.user_version);
    if (version === 8) {
      db.exec('BEGIN IMMEDIATE');
      try {
        version = Number(db.prepare('PRAGMA user_version').get()?.user_version);
        if (version === 8) db.exec(`
          CREATE TABLE reminder_executions (
            id INTEGER PRIMARY KEY,
            business_id TEXT NOT NULL,
            activity_id TEXT NOT NULL,
            due_at TEXT NOT NULL,
            created_at TEXT NOT NULL,
            UNIQUE (business_id, activity_id, due_at),
            FOREIGN KEY (activity_id, business_id) REFERENCES activities(id, business_id)
          ) STRICT;
          CREATE INDEX reminder_history ON reminder_executions(business_id, id DESC);
          CREATE TRIGGER reminder_executions_no_replace
          BEFORE INSERT ON reminder_executions
          WHEN EXISTS (
            SELECT 1 FROM reminder_executions
            WHERE id = NEW.id OR (
              business_id = NEW.business_id
              AND activity_id = NEW.activity_id
              AND due_at = NEW.due_at
            )
          )
          BEGIN
            SELECT RAISE(ABORT, 'Reminder history is immutable');
          END;
          CREATE TRIGGER reminder_executions_immutable BEFORE UPDATE ON reminder_executions
            BEGIN SELECT RAISE(ABORT, 'Reminder history is immutable'); END;
          CREATE TRIGGER reminder_executions_preserved BEFORE DELETE ON reminder_executions
            BEGIN SELECT RAISE(ABORT, 'Reminder history is immutable'); END;
          CREATE INDEX audit_history ON audit_logs(created_at DESC, id DESC);
          PRAGMA user_version = 9;
        `);
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    }

    version = Number(db.prepare('PRAGMA user_version').get()?.user_version);
    if (version !== 9) {
      throw new Error('Unsupported database version after migration');
    }

    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
