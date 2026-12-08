# Batch 03D — Interactive Kanban Pipeline (schema v3 baseline)

Date: 2026-12-08
Status: implementation + validation in local tree; no commit, no tag, no deploy.
Baseline: commit 0e4f525, schema v3, 120 automated + 59 browser tests.

## Summary

Adds a List/Kanban toggle to the existing Deals page. Kanban renders three
columns — open, won, lost — grouped from the same server-side deal list. Each
active card exposes explicit Move buttons to any other status, calling the
existing `PUT /api/deals/:id` with `{ status }`.

No backend route, schema, or dependency change.

## Behavior

- View mode is UI state only (`list` | `kanban`); filters, search, and
  pagination still flow through the existing list request.
- Kanban keeps pagination controls, so column contents reflect the current
  page and filters rather than the whole dataset.
- Move actions reuse the existing CSRF and error handling. A dedicated
  `moveError` banner is rendered above the board and can be dismissed.
  Errors include 401/403/404/409 and generic, matching the existing Deals
  error strings.
- While a move is in flight, the moving card's buttons, both view-mode
  buttons, and both pagination buttons are disabled and the moving card's
  button text becomes "Moving…".
- On success, the local state for the affected card is updated and the list
  is refetched so server state is authoritative.
- Archived deals are read-only in Kanban: no move buttons and the card is
  labelled Archived.
- Switching to List shows the same status the board showed, and the status
  persists across a page reload (verified by e2e).

## Tests

- Browser e2e additions in `tests/e2e/browser-smoke.mjs`:
  - Kanban board renders.
  - Create a deal, move to `won`, status message appears.
  - Reload, reopen Kanban: card still in `won` (persisted server-side).
  - Switch to list: row shows `won`.
  - Pagination controls visible in Kanban mode.

## Security

- No new mutation paths. `PUT /api/deals/:id` continues to enforce auth,
  CSRF, business isolation, archive read-only, and the role rules already in
  place.
- "Add deal" gating by role is unchanged.
- No new dependencies and no schema change; the Kanban board is a client-side
  projection of the existing list response.

## Limitations

- No drag-and-drop; explicit buttons are used for keyboard and screen-reader
  accessibility.
- Column counts reflect the current page and filters. Raising the client
  `limit` or adding a dedicated grouped endpoint would be a future change.
