-- Historical V5 schema from commit 6cef494.
-- Synthetic migration test fixture only.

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

CREATE TABLE audit_logs (
              id INTEGER PRIMARY KEY,
              user_id TEXT REFERENCES users(id),
              event TEXT NOT NULL,
              created_at TEXT NOT NULL
            );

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

CREATE TABLE "inventory_movements" (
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

CREATE INDEX sessions_user_idx
              ON sessions(user_id);

CREATE INDEX sessions_expiry_idx
              ON sessions(expires_at);

CREATE INDEX customers_business_idx ON customers(business_id);

CREATE INDEX customers_archived_idx ON customers(archived);

CREATE INDEX contacts_customer_idx ON contacts(customer_id);

CREATE INDEX contacts_archived_idx ON contacts(archived);

CREATE UNIQUE INDEX customers_id_business_idx ON customers(id, business_id);

CREATE UNIQUE INDEX leads_id_business_idx ON leads(id, business_id);

CREATE INDEX leads_business_idx ON leads(business_id);

CREATE INDEX leads_customer_idx ON leads(customer_id);

CREATE INDEX leads_assigned_user_idx ON leads(assigned_user_id);

CREATE INDEX leads_status_idx ON leads(status);

CREATE INDEX leads_archived_idx ON leads(archived);

CREATE INDEX deals_business_idx ON deals(business_id);

CREATE INDEX deals_customer_idx ON deals(customer_id);

CREATE INDEX deals_lead_idx ON deals(lead_id);

CREATE INDEX deals_assigned_user_idx ON deals(assigned_user_id);

CREATE INDEX deals_status_idx ON deals(status);

CREATE INDEX deals_archived_idx ON deals(archived);

CREATE INDEX activities_business_idx ON activities(business_id);

CREATE INDEX activities_customer_idx ON activities(customer_id);

CREATE INDEX activities_lead_idx ON activities(lead_id);

CREATE INDEX activities_deal_idx ON activities(deal_id);

CREATE INDEX activities_assigned_user_idx ON activities(assigned_user_id);

CREATE INDEX activities_status_idx ON activities(status);

CREATE INDEX activities_due_idx ON activities(due_at);

CREATE INDEX activities_archived_idx ON activities(archived);

CREATE UNIQUE INDEX product_categories_business_name_idx
              ON product_categories(business_id, name COLLATE NOCASE);

CREATE INDEX product_categories_business_archive_idx
              ON product_categories(business_id, archived);

CREATE INDEX product_categories_archived_idx
              ON product_categories(archived);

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

CREATE INDEX inventory_movements_business_idx
              ON inventory_movements(business_id);

CREATE INDEX inventory_movements_product_history_idx
              ON inventory_movements(business_id, product_id, created_at, id);

CREATE INDEX inventory_movements_creator_idx
              ON inventory_movements(created_by);

CREATE INDEX inventory_movements_created_at_idx
              ON inventory_movements(created_at);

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

CREATE TRIGGER products_initial_stock_zero
              BEFORE INSERT ON products
              WHEN NEW.stock_quantity <> 0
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

CREATE TRIGGER products_stock_requires_movement
              BEFORE UPDATE OF stock_quantity ON products
              WHEN NEW.stock_quantity IS NOT OLD.stock_quantity
                AND NEW.stock_quantity <> COALESCE(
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
