# Sales CRM Architecture

## Product scope

A local-first, single-business management web application
with multiple users and role-based permissions.

## Modules

1. Authentication and users
2. Dashboard
3. Customers and contacts
4. Leads and sales pipeline
5. Products and inventory
6. Sales and invoices
7. Payments and expenses
8. Reports and analytics
9. AI business assistant
10. Automation and follow-up tasks
11. Settings, audit logs and backups

## Source layout

src/client: React application
src/server: Express backend
src/server/database: SQLite and migrations
src/server/routes: REST endpoints
src/server/services: Business logic
src/server/middleware: Security middleware
src/shared: Shared types and validation
tests: Automated tests

## Database entities

- businesses
- users
- sessions
- customers
- contacts
- leads
- deals
- activities
- products
- inventory_movements
- sales
- sale_items
- invoices
- invoice_items
- payments
- expenses
- tasks
- audit_logs
- settings

Introduce entities incrementally with tested migrations.

## Roles

Admin: business settings and user management.
Manager: operational and financial management.
Sales: authorized customer and sales operations.

All permissions must be enforced by the backend.

### Batch 02 permission matrix

| Operation | Admin | Manager | Sales |
|---|---|---|---|
| Read business profile | Yes | Yes | Yes |
| Update business profile | Yes | No | No |
| Read customers and contacts | Yes | Yes | Yes |
| Create customers and contacts | Yes | Yes | Yes |
| Edit active customers and contacts | Yes | Yes | Yes |
| Archive customers and contacts | Yes | Yes | No |
| Permanent deletion | No | No | No |

Archived records are read-only. Contacts belonging to
archived customers cannot be modified or archived.
All mutations require authentication and CSRF protection.
Customer and contact access is scoped to the configured business.
Successful mutations are recorded in the audit log.


## AI integration

Disabled by default.
No real customer data sent to external AI services
without explicit approval and verified privacy controls.

## Phase 3 additions (as-built)

### Cross-record integrity

- `validateActivityConsistency` is business-scoped; resolves the deal's own
  linked lead's customer; rejects an activity whose resolved customer set
  has more than one member even when the activity supplies no
  `customer_id`.
- `PUT /api/leads/:id` refuses (409) a customer change that would leave any
  linked activity inconsistent. The guard fetches every activity that
  references this lead either directly (`activity.lead_id = lead`) or
  indirectly through a deal whose `deal.lead_id = lead`, computes the
  customer set that would exist for that activity after applying the
  proposed new customer for this lead, and refuses the update if the set
  has more than one member. Archived activities are included so historical
  relationship consistency is preserved even when the activity is
  read-only.
- `PUT /api/deals/:id` refuses (409) a customer change and a lead change
  that would leave an already-linked activity inconsistent.
- `GET /api/customers` search escapes `%`, `_`, and `\` with
  `ESCAPE '\'`, matching leads, deals, and activities.

### Timestamp handling

`due_at` is validated by `z.string().datetime()` then canonicalized on
create and update to `YYYY-MM-DDTHH:MM:SS.mmmZ`. Legacy rows written
before this change are not rewritten in storage; overdue, upcoming, and
ordering queries normalize through `strftime('%Y-%m-%dT%H:%M:%fZ', due_at)`.

### Money

Dashboard aggregation reads `CAST(amount_minor AS TEXT)` per row and parses
with `BigInt`, summing per currency. Per-currency totals <=
`Number.MAX_SAFE_INTEGER` return exact JS numbers; totals above that return
`overflow: true`, `total_minor: null`, and an exact `total_major` decimal
string. SQL `SUM()` is not used.

## Phase 4 additions (as-built so far)

### Schema v4 (Batch 04A-1) — tables and constraints only

- `product_categories`, `products`, `inventory_movements` with the columns
  and constraints listed in `docs/BATCH-04A-RESULT.md`. Safe-integer money
  and quantity bounds; direction rules on `quantity_delta`;
  `CHECK (quantity_after = quantity_before + quantity_delta)`;
  case-insensitive SKU/name uniqueness per business; composite business-scoped
  FKs; `created_by` FK with `ON DELETE RESTRICT`; no archive column on
  `inventory_movements`.

### Pending in 04A-2

- Inventory triggers: duplicate-id, stale-balance, direction, insufficient-
  stock and safe-integer enforcement at insert; atomic stock update from
  the ledger via `AFTER INSERT`; `BEFORE UPDATE OF stock_quantity` invariant
  against `SUM(quantity_delta)`; immutability and conflict-resolution
  rejection; initial `stock_quantity = 0` enforcement.

Until 04A-2 lands, this document does not claim that inventory stock/ledger
integrity is enforced by the database.

## Phase 4 additions (Batch 04A-2 — inventory triggers and ledger_seq)

### Schema v5

- `PRAGMA recursive_triggers = ON` on every `openDatabase` connection
  (defense-in-depth; probe confirmed the nested trigger works with the
  pragma OFF and ON on this node:sqlite build).
- `inventory_movements.ledger_seq INTEGER NOT NULL`, unique per
  `(business_id, product_id, ledger_seq)`, contiguous from 1, bounded
  by `MAX_SAFE_INTEGER`, rejected on exhaustion.
- V4 → V5 migration backfills from existing V4 rowid order, validates
  the whole movement chain with BigInt, and aborts and rolls back on any
  inconsistency. All operations inside `BEGIN IMMEDIATE` after rechecking
  `user_version = 4`. Never deletes, reorders, or repairs records.
- Trigger set enforcing: zero initial stock, active product in business,
  contiguous `ledger_seq`, stale `quantity_before` rejection, insufficient
  stock rejection, duplicate id rejection, AFTER INSERT atomic stock
  update with postcondition, BEFORE UPDATE stock invariant against the
  latest movement's `quantity_after` (no SUM, no TOTAL), ledger
  immutability, archive protection, identity/business immutability,
  category guards, and explicit conflict-resolution guards for products
  and categories.
- `0 → 5 → 0` replay-to-5 is rejected because the latest movement's
  `quantity_after` is 0.
- **API contract for 04C**: server-side must allocate `ledger_seq` inside
  the same transaction as the movement insert; client-supplied
  `ledger_seq` must be ignored. Not implemented in this batch.

## Design

Professional white and blue interface.
Responsive sidebar navigation.
Dashboard cards, charts, searchable tables and forms.
Support light and dark themes.


## Phase 4 additions — Schema V6 (Batch 04A-3)

- Transactional historical V5 to V6 migration.
- Integrity, foreign-key, ledger continuity and stock checks.
- NULL-safe stock triggers.
- Exact signed 64-bit historical rowid preservation.
- Latest ledger quantity_after is the stock invariant; no SUM or TOTAL.
- Products, categories and inventory ledger database foundation complete.
- API and frontend implementation deferred to 04B and 04C.
- Historical rowid -1 compatibility must be considered by future
  transactional insert operations.
- See docs/BATCH-04A-RESULT.md for validation and limitations.


## Phase 4 additions — Batch 04B

- Product and category APIs provide authenticated list, detail,
  create, partial update and archive operations.
- Admin and manager users manage products and categories.
  Sales users have read-only access without internal product costs.
- Business API access fails closed when multiple businesses exist.
- Inventory metadata mutations use transactional audit logging
  and explicit safe rowid allocation.
- Monetary values use safe integer minor units and supported currencies.
  Changing currency requires both prices; no conversion is performed.
- Product metadata endpoints cannot directly mutate stock.
- Archived records remain read-only; products with nonzero stock
  cannot be archived.
- Products and Categories pages share InventoryDirectory with
  responsive forms, search, filters, pagination and retry states.
- Schema V6 remains unchanged.
- Inventory movement APIs, ledger sequence allocation, inventory
  frontend and dashboard alerts are pending Batch 04C.
- See [Batch 04D results](BATCH-04D-RESULT.md) for the final Phase 4 security audit.
- See docs/BATCH-04B-RESULT.md.

## Inventory management — Batch 04C

Inventory uses an authenticated, business-scoped movement ledger.
Administrators and managers record stock movements; sales users
have read-only access. Stock changes and audit events are atomic.
Adjustments require the expected balance and ledger sequence from the
same product snapshot. The write transaction rejects a stale snapshot
even if later movements restored the balance. Product reads expose the
sequence as `stock_version` (zero for an empty ledger). Inventory history
is immutable. Dashboard alerts show
active, low-stock and out-of-stock product counts.

The frontend provides stock overview, movement history, search,
filters, pagination and explicit recovery for uncertain mutations.
No automatic mutation retry is performed.

## Batch 05 — Sales and invoices

Schema V7 adds sales, sale items, invoices and invoice items. Composite
foreign keys bind documents and line items to the configured business.
Triggers preserve financial snapshots and prevent destructive changes.
A transaction checks and applies each status transition with its audit
events. Sales finalization and reversal write to the same inventory
ledger as manual movements, with all stock changes in the same
transaction. A live invoice blocks cancellation of its source sale.

Sales drafts capture the product selling price and currency, and invoice
drafts copy the underlying sale lines and capture billing contact data.
The API validates amounts and computes totals using BigInt before
storing safe integer minor units. Draft retries and repeated lifecycle
commands are idempotent. A sale has at most one invoice, including its
cancelled history.

Sales staff can read invoices and create sales drafts. Administrators
and managers control financial lifecycle changes and invoice creation.
The dashboard reports finalized sales and issued invoices separately
by currency. Invoices have a print stylesheet and use the browser's
print dialog for printing or saving a PDF. Payment management remains
outside this batch. See [Batch 05](BATCH-05.md) for the API and decisions.

## Batch 06 — Payments, expenses and reports

The V8 implementation adds payments, expense categories
and expenses. Posted amounts and their historical associations are
immutable. Reversal records preserve the original rows. SQLite
checks payment eligibility against issued invoices and their current
unreversed balance. An invoice with active receipts cannot be
cancelled. Existing sale cancellation rules continue to apply.

The new financial registers and reports use administrator and manager
permissions. Issued invoice readers can see aggregate paid and
outstanding values. Reports keep each currency separate and show
receipts, expenses and reversals on their recorded UTC dates. Cash
flow is computed from recorded cash movements.

Implementation status and final validation are in [Batch 06](BATCH-06.md).

## Batch 07 — Local assistant and operations

Schema V9 adds immutable reminder execution history and an audit
history index. Tasks are a filtered view of activities and reuse
activity validation and status changes. The API posts in-app reminders
against normalized due timestamps with one execution per activity
and timestamp. Completed, rescheduled and archived activities leave
the active inbox while execution history is retained.

Settings is admin-only. AI is disabled by default. Its provider is a
fixed loopback Ollama service with an operator-installed local model.
Chat is read-only and scoped to authenticated users. Sharing CRM counts
requires per-message consent. Provider responses are rendered as text.
Prompts and conversation history are kept out of the database.

Admin backup operations use SQLite snapshots and verified staging.
Staged copies exclude sessions and are activated only through a local
operator restart. The original file remains available. Authenticated
routes and chart libraries are loaded on demand. See [Batch 07](BATCH-07.md)
for acceptance criteria and operating details.
