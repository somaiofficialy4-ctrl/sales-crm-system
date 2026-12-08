# Batch 03C.1 — Deals and Opportunities Backend

## Scope and API

Implemented authenticated, business-scoped deal endpoints using the existing schema-v3 table; no migration or frontend changes.

- `GET /api/deals` — paginated list; filters: `search`, `status` (`open`, `won`, `lost`), `customerId`, `leadId`, `assignedUserId`, `archived` (`0`/`1`), `page`, `limit` (1–100). Default page size is 20; deterministic ordering is `created_at DESC, id DESC`.
- `GET /api/deals/:id` — deal detail.
- `POST /api/deals` — create with `title`, `amount_minor`, `currency`; optional `status`, `customer_id`, `lead_id`, `assigned_user_id`.
- `PUT /api/deals/:id` — partial update of the same fields. Send `null` to clear an optional relationship; omitted fields remain unchanged.
- `POST /api/deals/:id/archive` — archive (admin and manager only).

Requests reject unknown keys. Amounts are nonnegative safe integers in minor currency units; currency is three uppercase ASCII letters. Mutations require the existing valid Origin/JSON and CSRF controls, and write audit events in the same SQLite transaction as the change. Customer and lead links must belong to the configured business. Newly attached customers/leads must be active, while unchanged historical associations remain valid if the related record is subsequently archived. Where both deal and lead customer IDs are present, they must agree. Assigned users must exist in the users table (schema v3 does not provide business membership for users). Archived deals are read-only, no permanent deletion is provided, and no lead conversion is performed.

## Focused coverage

`tests/integration/deals.test.ts` covers authentication/CSRF, create/detail/update, statuses, monetary and strict validation, list filtering/pagination, relationship ownership/coherence, archived historical links, archive role permissions/read-only behavior, audit events, and isolation.

## Manual review and hardening

- Reused the existing currency allowlist.
- Prevented conflicting lead customer changes across linked deals.
- Preserved active and archived deal relationships.
- Added currency and relationship regression tests.
- Added missing/invalid CSRF tests for all deal mutations.
- Verified transactional rollback on audit logging failure.
- Focused deal tests: 10/10 PASS.
- Full automated tests: 96/96 PASS.
- Browser regression: 44/44 PASS.
- Combined: 140/140 PASS.
- Typecheck, lint, build and diff check: PASS.
- Startup: 879 ms.
- Build: 290 ms.

Existing limitations: local single-business architecture,
currency allowlist maintenance, and no automatic lead conversion.
