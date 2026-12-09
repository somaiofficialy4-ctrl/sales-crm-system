# Batch 04 — Products and Inventory

Status: IN PROGRESS. 04A-1 complete in this batch. 04A-2, 04A-3, 04B, 04C,
04D pending.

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

### 04A-2 — Inventory triggers, atomic stock updates, DB security (pending)

- `BEFORE INSERT ON inventory_movements`: duplicate-id rejection, product
  ownership/active validation, stale `quantity_before` rejection, safe-integer
  and direction checks, insufficient-stock rejection.
- `AFTER INSERT ON inventory_movements`: atomic update of
  `products.stock_quantity = NEW.quantity_after`.
- `BEFORE UPDATE OF stock_quantity ON products`: require
  `NEW.stock_quantity = COALESCE(SUM(quantity_delta),0)` over the ledger.
- Immutability, archive and hard-delete triggers; `INSERT OR REPLACE` /
  `REPLACE` / `INSERT OR IGNORE` rejection.
- Initial `stock_quantity = 0` enforced on product creation.
- Full regression suite for the above.

### 04A-3 — Regression, browser E2E and documentation (pending)

Full regression sweep, browser E2E for products/categories/inventory,
Phase 4 documentation.

### 04B / 04C / 04D (pending)

Product/category API and frontend; inventory API, low-stock alerts and
dashboard; full security review and Phase 4 documentation.

## Strict constraints

- Strict Free Mode: $0.
- No new dependencies.
- No automatic commit or deployment.
- No modification of the real application database during validation.
