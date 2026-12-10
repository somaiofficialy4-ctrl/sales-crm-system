# Batch 04D — Final Security Audit

Baseline: main at `7950bb3`. Schema V6. Strict Free Mode: USD 0.00.

## Confirmed findings and fixes

| Severity | Finding and evidence | Fix |
|---|---|---|
| Medium | The adjustment handler compared only the expected balance. Opposing movements can restore a balance while advancing the ledger, invalidating an earlier count. [Movement handler](../src/server/app.ts#L2648) | Read the balance and stock version together in product list and detail responses. Require both on adjustments and validate them inside the write transaction. A stale snapshot returns 409 before the ledger or audit log changes. |
| Medium | The movement form fetched the currently active session's CSRF token at submission time. A session rotation between opening and submitting the form could bind the old operation to a different session. [Stock movement form](../src/client/pages/StockMovementForm.tsx#L66) | Use the CSRF token from the authenticated app state that rendered the form. The server rejects a submission carrying a token from an earlier session. |
| Low | The JSON parser's body-size rejection fell through to the generic HTTP 500 handler. [API error middleware](../src/server/app.ts#L2802) | Map the parser's size-limit error to a sanitized HTTP 413. The 16 KiB limit remains active. |

## Review coverage

| Area | Evidence reviewed |
|---|---|
| Authentication, roles and CSRF | Scrypt, timing-safe hash comparison, hashed expiring sessions, token rotation, logout invalidation, login/setup rate limiting, HttpOnly/SameSite cookies, origin and JSON checks, per-session CSRF, and admin/manager-only inventory writes. [Auth service](../src/server/services/auth.ts), [API middleware and auth routes](../src/server/app.ts#L44), [inventory role gate](../src/server/app.ts#L1733) |
| Business scope, products, categories and archives | Ambiguous business configuration fails closed. Product/category queries and relationships are business-scoped. Product/category writes use strict schemas, archive checks and transactional audit records. Archived product history stays readable. [Business guard](../src/server/app.ts#L318), [product and category routes](../src/server/app.ts#L1720), [business regression](../tests/integration/business-security.test.ts#L60) |
| Ledger, rollback, concurrency and precision | Immediate write transactions serialize competing mutations. The ledger allocates a contiguous sequence, checks balances, updates stock atomically and is immutable. BigInt computes stock deltas within safe integer bounds. Product money uses integer minor units and exact decimal conversion. [Ledger triggers](../src/server/database/index.ts#L1045), [movement handler](../src/server/app.ts#L2648), [money helpers](../src/shared/money.ts), [concurrency regression](../tests/integration/database.test.ts#L1782) |
| Duplicate submissions, uncertainty and request races | Inventory and directory in-flight locks prevent duplicate clicks. Inventory blocks resubmission after an uncertain outcome and refreshes on close. List, detail and category-option requests discard results after cancellation. [Movement form](../src/client/pages/StockMovementForm.tsx#L64), [inventory list](../src/client/pages/Inventory.tsx#L112), [directory requests](../src/client/pages/InventoryDirectory.tsx#L130) |
| Sensitive data, validation and API errors | Role-based product projection excludes internal cost for sales. Session responses expose the signed-in identity and CSRF token with no-store caching. API input validation and bound SQL parameters cover inventory lookups and writes. [Product projection](../src/server/app.ts#L2107), [session lookup and responses](../src/server/app.ts#L101), [movement schemas](../src/server/app.ts#L2481) |
| Migrations, cross-module and browser behavior | V4–V6 migration tests use synthetic historical fixtures and check preservation, rollback, and reopen. Cross-module and browser suites cover earlier workflows, desktop and narrow mobile layouts, and browser exceptions. [V6 migration](../src/server/database/index.ts#L1269), [preservation and rollback tests](../tests/integration/database.test.ts#L2123), [browser checks](../tests/e2e/browser-smoke.mjs) |

## Compatibility and limitations

- Product list and detail return `stock_version`, the latest ledger sequence or zero. An adjustment requires `expected_stock` and `expected_stock_version` from the same snapshot. Older API callers must refresh and send both fields. Relative movements retain their existing contract.
- Inventory has no server-side idempotency keys. Following an uncertain outcome, refresh stock and verify movement history before manually resubmitting. Direct API clients can submit valid relative movements more than once.
- Product/category metadata still uses last-write-wins editing. SQLite NOCASE provides ASCII case folding.
- Sessions are scoped to the supported localhost HTTP configuration. Business access follows the single-business model. Movement actor emails are visible to authenticated movement-history readers by design.
- The API prevents archiving nonzero stock. Direct database maintenance must preserve that invariant. The historical rowid -1 caveat remains documented in [Batch 04A](BATCH-04A-RESULT.md).
- No production database was opened or migrated. No dependencies were added.

## Final validation

- Focused authentication and inventory integration tests: 45/45 passed.
- Full automated suite: 230/230 passed across 18 files.
- Browser E2E: 120/120 passed. Desktop, mobile and small-mobile overflow checks passed. No uncaught browser JavaScript errors.
- Combined automated and browser checks: 350/350 passed. No skipped checks reported.
- Typecheck, lint, build and Git diff check passed.
- Synthetic temporary test databases were removed. Production records were untouched.
- The initial focused run was blocked by `listen EPERM: operation not permitted 127.0.0.1`. The approved localhost rerun and both full suites passed.
- Status: COMPLETE. No commit, push or deployment.
