# Batch 04A — Products and Inventory Database Results

Status: 04A COMPLETE.
04A-1 committed as b955b6b; 04A-2 committed as 6cef494.
No deployment or production database migration performed.

## Historical 04A-1 implementation
Baseline: HEAD 8aaaaf2, schema v3, 152 automated + 82 browser tests.

## Implemented

- Forward-only, transactional v3→v4 migration (transactional and
  concurrency-safe; same `BEGIN IMMEDIATE` pattern as previous migrations).
- `product_categories`, `products`, `inventory_movements` tables with:
  - All approved columns and confirmed field values (`unit` default
    `'piece'` max 50, `sku` max 100, `name` max 255, category `name` max 255,
    `price_minor` default 0, `cost_minor` default 0).
  - Safe-integer CHECK bounds: `0..9007199254740991` on `price_minor`,
    `cost_minor`, `stock_quantity`, `low_stock_threshold`,
    `quantity_before`, `quantity_after`. Signed bounds
    `-9007199254740991..9007199254740991` on `quantity_delta`.
  - Direction rules: positive delta for `in`, negative for `out`, nonzero
    signed for `adjustment`.
  - `CHECK (quantity_after = quantity_before + quantity_delta)`.
  - `UNIQUE (business_id, sku COLLATE NOCASE)` and
    `UNIQUE (business_id, name COLLATE NOCASE)` (categories).
  - Composite business-scoped FKs: `products(category_id, business_id)` to
    `product_categories(id, business_id)`; `inventory_movements(product_id,
    business_id)` to `products(id, business_id)`.
  - `created_by` FK to `users(id) ON DELETE RESTRICT`.
  - `UNIQUE (id, business_id)` on `product_categories`, `products`,
    `inventory_movements` as needed for the composite FKs.
  - Indexes on `business_id`, `archived`, `category_id`/`product_id`,
    `created_at`.
  - `inventory_movements` has **no `archived` column** (immutability pending 04A-2).
- Version guard widened from `version > 3` to `version > 4`.
- Exact schema-version assertions in `tests/integration/database.test.ts`
  updated from 3 to 4; unsupported-version range widened to `[-1, 5]`.


## 04A-2 addendum — Inventory triggers, atomic stock, DB security

- `PRAGMA recursive_triggers = ON` on every `openDatabase` connection.
  Defense-in-depth (the nested `BEFORE UPDATE` also fires with the pragma
  OFF on this node:sqlite build, verified by a separate runtime probe).
- `inventory_movements.ledger_seq INTEGER NOT NULL`, unique per
  `(business_id, product_id, ledger_seq)`, contiguous from 1, bounded
  by `MAX_SAFE_INTEGER`, rejected on exhaustion.
- V4 → V5 migration backfills `ledger_seq` from V4 rowid order,
  chain-validates every product's history with BigInt (first before = 0,
  contiguous, last after = stock_quantity, delta = after - before,
  movement_type sign match), aborts and rolls back on inconsistency, and
  never deletes, reorders, or repairs. All operations inside
  `BEGIN IMMEDIATE` after rechecking `user_version = 4`.
- Triggers installed: `products_initial_stock_zero`,
  `products_prevent_duplicate_id`, `products_reject_sku_conflict`,
  `products_reject_sku_conflict_update`, `products_archive_read_only`,
  `products_prevent_hard_delete`, `products_id_business_immutable`,
  `products_reject_rowid_replacement`, `products_category_active_insert`,
  `products_category_active_update`, `products_category_business_update`,
  `product_categories_prevent_duplicate_id`,
  `product_categories_reject_name_conflict`,
  `product_categories_reject_name_conflict_update`,
  `product_categories_archive_read_only`,
  `product_categories_prevent_hard_delete`,
  `product_categories_id_business_immutable`,
  `inventory_movements_immutable_update`,
  `inventory_movements_immutable_delete`,
  `inventory_movements_reject_rowid_replacement`,
  `inventory_movements_reject_duplicate_id`,
  `inventory_movements_reject_ledger_seq_exhausted`,
  `inventory_movements_ledger_seq_contiguous`,
  `inventory_movements_pre_insert_validate`,
  `inventory_movements_quantity_before_matches`,
  `inventory_movements_quantity_before_matches_stock`,
  `inventory_movements_insufficient_stock`,
  `inventory_movements_apply_stock`,
  `products_stock_requires_movement`.
- `products_stock_requires_movement` compares `NEW.stock_quantity` to
  the latest movement's `quantity_after` (ordered by `ledger_seq DESC`,
  `COALESCE(...,0)` when no movements exist). No `SUM()` or `TOTAL()` is
  used at runtime. The `0 → 5 → 0 → unauthorized 5` replay is rejected
  because the latest movement's `quantity_after` is 0, not 5.
- `tests/fixtures/schema-v4.sql` is the exact V1–V4 SQL extracted with
  `git show b955b6b:src/server/database/index.ts`. V4→V5 tests read it,
  verify `user_version = 4`, verify no V5 triggers, and verify CRM and
  inventory records are preserved through the migration.
- **API contract for 04C**: server-side must allocate `ledger_seq` inside
  the same transaction as the movement insert. Client-supplied
  `ledger_seq` must be ignored. Not implemented in this batch.

## Explicitly NOT implemented in 04A-1

- No triggers.
- No atomic stock update from the movement ledger.
- No immutability enforcement, replay rejection, stale-balance rejection,
  direct-manipulation rejection.
- No archive protection enforcement on the new tables.
- No API, frontend, or user-management changes.

These are deferred to **04A-2** and later batches. Until then, the ledger and
`stock_quantity` are only structurally constrained; direct SQL writers can
desynchronize them. No application code currently does so.

## New tests (4) in `tests/integration/database.test.ts`

1. v4 tables and product/category constraints — defaults, length limits,
   currency format, nonnegative and overflow rejection, case-insensitive SKU
   uniqueness, case-insensitive category uniqueness,
   cross-business category rejection.
2. Inventory movement row constraints (no triggers) — direction rules,
   arithmetic, nonnegativity, overflow, empty reason, unknown `created_by`
   FK, absence of `archived`.
3. Genuine v3→v4 migration — builds v3 from the original v1→v2→v3 migration
   SQL, inserts synthetic customer/lead/deal/activity records, migrates via
   `openDatabase`, verifies every record survives and integrity passes.
4. v3→v4 migration rollback — pre-creates a conflicting table, asserts
   `openDatabase` throws, verifies `user_version` stays 3, v4 tables absent,
   conflicting table preserved.

## Historical 04A-1 security scope

- Business-scoped via FKs to `businesses(id)`.
- Money in safe-integer minor units with explicit bounds.
- Signed safe-integer `quantity_delta` with direction rules.
- `created_by` FK uses `ON DELETE RESTRICT`.
- No archive column on `inventory_movements`.
- No trigger enforcement yet; 04A-2 will add it. The documentation above
  does not claim that inventory security is complete.


## 04A-3 — Final database hardening (Schema V6)

Date: 2026-12-10
Status: implementation and validation complete.

### Implemented

- Transactional V5 to V6 migration with version recheck under
  BEGIN IMMEDIATE.
- Integrity, foreign-key, ledger sequence, movement chain and
  final stock consistency checks.
- Migration aborts and rolls back on inconsistent historical data.
- Exact signed 64-bit rowid preservation during V4 to V5 migration.
- BigInt reads prevent JavaScript integer precision loss.
- NULL-safe initial stock and stock-update triggers.
- Genuine historical V5 fixture generated from commit 6cef494:
  tests/fixtures/schema-v5.sql (104 schema objects).
- Regression tests for NULL conflict-policy bypasses, historical
  migration preservation and rollback, and explicit rowid replacement.
- Rowid replacement tests cover recursive triggers ON and OFF.
- All 2,200 intermediate stock balances verified.
- Supported schema versions: 0 through 6.

### Final validation

| Check | Result |
|---|---|
| Database tests | 31/31 PASS |
| Full automated tests | 171/171 PASS |
| Automated test files | 14/14 PASS |
| Existing browser E2E | 82/82 PASS |
| Combined tests | 253/253 PASS |
| Typecheck | PASS |
| Lint | PASS |
| Production build | PASS (562 ms) |
| Startup verification | PASS (1146 ms) |
| Git diff check | PASS |
| Temporary test database cleanup | PASS |

### Limitations and next-phase requirements

- No production database migration was performed.
- No product/category/inventory API or frontend implemented yet.
- Existing browser tests validate previously implemented modules.
  New inventory-specific browser coverage belongs to 04B–04D.
- SQLite may expose NEW.rowid = -1 before automatic rowid allocation.
  A historical row with rowid -1 may therefore block an implicit insert.
  Preserve historical rowids and retain replacement guards. Evaluate
  explicit collision-safe rowid allocation inside a write transaction
  when implementing 04B and 04C.
- Server must allocate ledger_seq transactionally in 04C.
  Never trust a client-supplied ledger sequence or stock balance.
- Database triggers do not protect against arbitrary privileged
  writers that remove triggers or disable database constraints.
- No new dependencies, external services, or paid APIs.
- Strict Free Mode: USD 0.00.

### Next action

Begin 04B:
Products and Categories Management.
