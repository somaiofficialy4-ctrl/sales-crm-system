# Batch 04A-1 — Schema Migration V3 -> V4 (tables and constraints)

Status: implementation + validation in local tree; no commit, no tag, no deploy.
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

## Security

- Business-scoped via FKs to `businesses(id)`.
- Money in safe-integer minor units with explicit bounds.
- Signed safe-integer `quantity_delta` with direction rules.
- `created_by` FK uses `ON DELETE RESTRICT`.
- No archive column on `inventory_movements`.
- No trigger enforcement yet; 04A-2 will add it. The documentation above
  does not claim that inventory security is complete.
