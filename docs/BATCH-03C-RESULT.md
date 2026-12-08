# Batch 03C — Deals and Opportunities

Status: COMPLETE
Date: 2026-12-08

## Implemented

### Backend (03C.1, 03C.2)
- Authenticated, business-scoped deal endpoints: GET /api/deals,
  GET /api/deals/:id, POST /api/deals, PUT /api/deals/:id,
  POST /api/deals/:id/archive.
- Strict Zod validation; safe integer minor units; open/won/lost statuses.
- Currency allowlist; relationship ownership and consistency checks.
- Active-on-new-association checks; historical-link preservation.
- Role-gated archive (admin/manager only); archived deals read-only.
- Transactional audit logging; parameterized SQL; deterministic ordering.
- Search escaping with ESCAPE '\'; pagination clamped.

### Frontend (03C.3A, 03C.3B, 03C.3C)
- Deals directory with search, status filter, archive view toggle, pagination.
- Exact currency-specific formatting via BigInt and formatToParts.
- Create and edit forms: title, amount_major (string parsed to minor units
  via BigInt, no parseFloat), currency dropdown, status, customer/lead/user
  dropdowns with historical option preservation.
- CSRF via user.csrfToken; role-gated Add deal button; duplicate-submit guards.
- Archive action with confirmation dialog (role=alertdialog), focus trap,
  Escape close, focus restore, CSRF, status-specific errors.
- Customer, lead, and assigned-user filters (server-side).
- Clear filters resets all filters and page=1.
- Disabled controls while saving or archiving.
- Request cancellation and stale-response protection via latestRequest gate.

## Final validation

- Typecheck: PASS
- Lint: PASS
- Automated tests: 115/115 PASS (11 files)
- Browser E2E: 59/59 PASS (44 baseline + 15 Deals - 1 skipped sales)
- Combined: 174/174 PASS
- Production build: PASS
- Git diff check: PASS
- Temporary database cleanup: PASS

## Security

- Authentication and CSRF protection preserved on all mutations.
- Parameterized SQL and strict input validation.
- Business-scoped deal operations.
- Archive restricted to admin and manager.
- Sales role archive gating test SKIPPED until user management API
  (Module 1) exists. Documented, not faked.
- No permanent deletion; archived records read-only.

## Known limitations

- Local single-business architecture.
- Currency allowlist duplicated between server and client
  (src/server/app.ts and src/client/pages/Deals.tsx); comment in place.
- Sales role archive gating not exercised end-to-end (no user management API).
- No automatic lead conversion.
- Audit events record user and event only; deal IDs not captured
  (pre-existing project-wide design gap).
