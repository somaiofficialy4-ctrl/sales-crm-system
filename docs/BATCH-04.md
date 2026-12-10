# Batch 04 — Products and Inventory

Status: COMPLETE. Batches 04A through 04D are implemented and validated.

## Roadmap

### 04A-1 — Schema migration V3 -> V4 (this batch)

Tables, columns, constraints, indexes only. No triggers.

- `product_categories`: `id`, `business_id`, `name` (trim nonempty,
  <= 255), `description`, `archived`, `created_at`, `updated_at`,
  `UNIQUE (id, business_id)`, case-insensitive unique name per business.
- `products`: `id`, `business_id`, nullable `category_id` (composite FK),
  `sku` (trim nonempty, <= 100), `name` (trim nonempty, <= 255),
  `description`, `unit` (trim nonempty, <= 50, default `'piece'`),
  `price_minor` (default 0), `cost_minor` (default 0), `currency` (three
  uppercase letters), `stock_quantity` (default 0), `low_stock_threshold`
  (default 0), `archived`, `created_at`, `updated_at`,
  `UNIQUE (id, business_id)`, case-insensitive SKU unique per business
  including archived rows.
- `inventory_movements`: `id`, `business_id`, `product_id` (composite FK),
  `movement_type` in `{in, out, adjustment}`, signed `quantity_delta`
  (nonzero, safe-integer bounded, sign enforced per type),
  `quantity_before`, `quantity_after` (nonnegative safe-integer bounded,
  CHECK `quantity_after = quantity_before + quantity_delta`), `reason`
  (trim nonempty), `created_by` FK to `users(id)`, `created_at`. No archive
  column.

### 04A-2 — Inventory triggers, atomic stock updates, DB security (COMPLETE)

- `BEFORE INSERT ON inventory_movements`: duplicate-id rejection, product
  ownership/active validation, stale `quantity_before` rejection, safe-integer
  and direction checks, insufficient-stock rejection.
- `AFTER INSERT ON inventory_movements`: atomic update of
  `products.stock_quantity = NEW.quantity_after`.
- `BEFORE UPDATE OF stock_quantity ON products`: require
  stock to match the latest ledger movement's `quantity_after`, or zero.
- Immutability, archive and hard-delete triggers; `INSERT OR REPLACE` /
  `REPLACE` / `INSERT OR IGNORE` rejection.
- Initial `stock_quantity = 0` enforced on product creation.
- Full regression suite for the above.

### 04A-3 — Database hardening and regression (COMPLETE)

Schema V6 migration, exact 64-bit rowid preservation, NULL-safe stock
guards, historical V5 fixture, migration rollback and security tests.
Full automated and existing browser regression passed.
Product/category/inventory browser tests are deferred to 04B–04D.

### 04B — Products and Categories Management (COMPLETE)

- Authenticated product and category management APIs.
- Responsive directories, create/edit forms, filters and pagination.
- Role permissions, internal cost protection and archive safeguards.
- Transactional audit logging and explicit safe rowid allocation.
- Centralized fail-closed single-business validation.
- Automated tests: 204/204 PASS.
- Browser E2E: 104/104 PASS.
- See docs/BATCH-04B-RESULT.md.

### 04C — Inventory Management (COMPLETE)

- Stock movement API and immutable movement history.
- Transactional stock-in, stock-out and adjustment operations.
- Server-controlled balances, actor identity and ledger sequence.
- Inventory frontend, low-stock alerts and dashboard integration.
- Integration and browser regression tests.

### 04D — Final Security Audit (COMPLETE)

- Full Phase 4 security and consistency review.
- Regression testing and final documentation.
- See [Batch 04D results](BATCH-04D-RESULT.md).

## Strict constraints

- Strict Free Mode: $0.
- No new dependencies.
- No automatic commit or deployment.
- No modification of the real application database during validation.

### 04A-2 as-built

- `PRAGMA recursive_triggers = ON` on every `openDatabase` connection.
  Defense-in-depth: the nested `BEFORE UPDATE` also fires with
  `recursive_triggers = OFF` on this node:sqlite build (verified by a
  separate runtime probe).
- `inventory_movements` gains `ledger_seq INTEGER NOT NULL`, unique per
  `(business_id, product_id, ledger_seq)`, contiguous from 1, bounded by
  `MAX_SAFE_INTEGER`, and rejected on exhaustion.
- V4 → V5 migration uses existing V4 rowid order as the deterministic
  backfill convention (documented as a migration convention, not
  verified historical chronology), chain-validates every product's
  movement history with BigInt, and aborts and rolls back on any
  inconsistency without deleting, reordering, or repairing records. All
  migration operations run inside `BEGIN IMMEDIATE` after rechecking
  `user_version = 4`.
- Trigger set installed (see `docs/BATCH-04A-RESULT.md` for the full list):
  zero initial stock, active product in business, contiguous
  `ledger_seq`, stale `quantity_before`, insufficient stock, duplicate
  movement id, AFTER INSERT atomic stock update with postcondition,
  BEFORE UPDATE stock invariant against the latest movement's
  `quantity_after` (no SUM, no TOTAL), ledger immutability, archive
  protection, identity/business immutability, category guards, and
  explicit `BEFORE INSERT` / `BEFORE UPDATE` conflict guards for
  products and categories.
- API contract for 04C: server-side must allocate `ledger_seq` within
  the same transaction as the movement insert; client-supplied
  `ledger_seq` must be ignored. Not implemented in this batch.
- `tests/fixtures/schema-v4.sql` is the exact V1–V4 SQL extracted from
  `git show b955b6b:src/server/database/index.ts`. The V4→V5 migration
  tests read it and verify `user_version = 4`, no V5 triggers, and
  every CRM and inventory record preserved across the migration.
- Exact schema-version assertions updated from 4 to 5; unsupported range
  widened to `[-1, 6]`. Historical migration tests now assert final schema V6.
