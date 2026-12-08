# Batch 03E — Activities and Follow-ups

Date: 2026-12-08
Status: implementation + validation in local tree; no commit, no tag, no deploy.
Baseline: schema v3, existing Deals/Leads/Customers API unchanged.

## Backend

New authenticated, business-scoped endpoints on the existing `activities` table:

- `GET /api/activities` — filters: `search` (wildcard-escaped), `type`,
  `status`, `customerId`, `leadId`, `dealId`, `assignedUserId`,
  `overdue` (`0`/`1`), `archived` (`0`/`1`), `page`, `limit` (1–100).
- `GET /api/activities/:id`
- `POST /api/activities` — one of customer / lead / deal required.
  Cross-entity consistency validated.
- `PUT /api/activities/:id` — partial update, consistency re-validated.
  `completed_at` set on `completed` and cleared otherwise.
- `POST /api/activities/:id/archive` — admin/manager only; archived read-only.

All mutations: CSRF required, `audit(session.id, event)` (two-argument form
matching the existing project signature), inside `BEGIN IMMEDIATE`.
Relation and consistency checks run inside the transaction.

## Frontend

- `src/client/pages/Activities.tsx` — list + filters + pagination + create/edit
  + quick Complete/Cancel + role-gated Archive with confirmation dialog.
- Quick status uses a synchronous ref guard (`quickStatusRef`).
- All mutating controls disabled while any mutation is in flight.
- Form options load with visible failure and Retry.
- Historical archived relations stay selectable in edit mode.
- `App.tsx` — `/activities` route and sidebar entry.

## Tests

- `tests/integration/activities.test.ts` — **9 tests**, exactly:
  auth+CSRF, types+completed_at, validation, relationship consistency,
  filters+history, business isolation (fixture now creates a dedicated
  customer in the other business so the activities CHECK constraint is
  satisfied), archive role, audit rollback, malformed IDs.

- `tests/e2e/browser-smoke.mjs` — **10 new passes**: dedicated customer
  precondition, route load, overdue-empty, create-with-past-due,
  overdue-shows-row, persists-after-reload, complete, Escape closes dialog,
  archive confirmed, archived view.

## Security

- Auth + CSRF on every mutation.
- Business isolation on all reads and writes.
- Archive role gated to admin/manager.
- Archived activities and archived relations cannot be modified.
- Validation inside the transaction; rollback on any failure.
- Two-argument `audit()` preserved.
- No new dependencies, no migrations, no NODE_OPTIONS changes.
