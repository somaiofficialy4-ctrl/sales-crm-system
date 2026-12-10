# Batch 05 — Sales and Invoices

Baseline: `181edc1`, schema V6. Strict Free Mode: USD 0.00.

## Implementation plan

- **05A** adds four financial tables in transactional migration V7. Composite relationships enforce business scope, and financial snapshots and lifecycle transitions are checked in SQLite.
- **05B** adds authenticated sales reads, draft creation, finalization and cancellation. Stock out and compensating stock in use the existing ledger within the same transaction as the status change and audit events.
- **05C** adds invoice drafts from finalized sales, issue and cancellation actions, and a printable invoice using the stored snapshots.
- **05D** adds responsive Sales and Invoices pages and separate per-currency sales and invoice totals on the dashboard.
- **05E** validates role and CSRF gates, isolation, precision, rollback and concurrency, then runs all regression checks.

## Business rules

- All authenticated roles can read. Sales staff can create sales drafts. Administrators and managers finalize or cancel sales and manage invoices.
- Sales require an active customer and active products. One line per product. The server snapshots the current selling price, product identity, unit and currency. Draft corrections use cancellation and a new draft, preserving the original snapshot.
- Mixed currencies are rejected. Discounts and taxes are explicit nonnegative minor-unit amounts per line. Discounts are bounded by the pre-discount line subtotal. Tax defaults to zero and is entered manually. The application uses exact integer arithmetic and applies no exchange rates or inferred tax rules.
- Sale references derive from the draft request UUID and invoice references from a server-generated UUID. References are unique within the business. UTC timestamps record lifecycle changes. Invoice issue/due dates use date-only values, with due date on or after issue date.
- Finalizing a sale consumes stock. Cancelling a finalized sale restores stock through compensating ledger entries. A live invoice must be cancelled before reversing its sale. Reversal requires ledger-eligible products and safe stock balances.
- A sale can produce one invoice. Invoice cancellation preserves its number and snapshots. Invoice draft creation captures current business and customer contact data and copies the sale's line snapshots. Invoices do not affect stock or record payments.
- Financial records are retained. Cancelled records serve as the archive and cannot return to active states. Draft creation uses a client-generated request identifier scoped to the business and creator to guard submission retries.

## API and integrity

- `GET /api/sales` and `GET /api/invoices` accept search, status, page and limit. Sales additionally accepts `invoiceEligible=1` to select finalized sales that have never been invoiced. Append `/:id` for the record and its lines.
- `POST /api/sales` creates an immutable draft from a customer and product selections. Repeat with the same request UUID, actor and payload to retrieve the same draft. Prices, line calculations and document totals are server-controlled.
- `POST /api/sales/:id/finalize` and `POST /api/sales/:id/cancel` atomically write status, stock movements and audit events. Repeat commands targeting the current state return that state without additional stock or audit entries.
- `POST /api/invoices` copies an eligible sale into an invoice draft. `POST /api/invoices/:id/issue` and `POST /api/invoices/:id/cancel` transition that snapshot. Date, status, scope, session and CSRF checks are server-side.
- Cancelled documents remain searchable. Reversals require active products and enough room in the ledger and stock balance. A sale has one invoice record for its lifetime, including after cancellation.
- The browser print layout is verified with print media emulation. PDF output is handled by the browser. Payment recording, automatic taxes and jurisdiction-specific invoice integrations are outside this implementation.

## Final validation

Status: **COMPLETE**. Checkpoints 05A–05E implemented and validated.

| Check | Result |
|---|---|
| Finance integration tests | 4/4 passed |
| Full automated suite | 236/236 passed across 19 files |
| Browser E2E | 125/125 passed |
| Combined | 361/361 passed |
| Typecheck, lint, build and Git diff check | Passed |

The four finance regressions cover V6-to-V7 migration rollback and
preservation, stock deductions and reversals, immutable invoice
snapshots, permissions and CSRF, audit failure rollback, integer bounds,
and sales competing for stock. Five new browser checks cover multi-line
mobile draft creation, finalization, invoice issuance, print layout,
and invoice filtering with separate dashboard totals. No skips were
reported. Desktop and mobile overflow checks passed, no uncaught browser
JavaScript errors occurred, and synthetic databases were removed.

The initial typecheck caught an undefined sidebar styling identifier
(`TS2304: Cannot find name 'navLinkClass'`). The first automated run
caught a V6 expectation after the migration delivered V7. The first
browser run timed out locating the draft form's Customer label. The
navigation now uses the existing styling, migration assertions expect
V7, and finance selects use explicit labels. The final suites passed.

Production records were untouched. No dependencies, paid services,
commit, push, or deployment. Batch 06 remains pending.

## Batch 05 final integrity review — 2026-12-10

- Reviewed financial migration, API and inventory integration.
- Added sale and invoice insert postconditions.
- Added financial status update postconditions.
- Added inventory ledger balance consistency checks.
- Added two rollback regression tests using synthetic databases.
- Financial integration tests: 6/6 PASS.
- Full automated tests: 236/236 PASS across 19 files.
- Browser E2E: 125/125 PASS.
- Combined validation: 361/361 PASS.
- Typecheck, lint, production build and diff check: PASS.
- Startup verification: 1424 ms.
- Production build: 533 ms.
- No uncaught browser errors or layout overflow.
- Temporary test database removed.
- Schema remains V7.
- Ledger mismatch guard has no dedicated regression test.
- Invoice printing verified through browser print media emulation.
- Strict Free Mode: USD 0.00 additional cost.
- No Codex usage during manual integrity fixes.
- Next batch: Batch 06 — Payments, Expenses and Reports.
