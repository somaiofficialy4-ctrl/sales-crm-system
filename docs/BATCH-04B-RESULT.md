# Batch 04B — Products and Categories Management

Date: 2026-12-10
Status: IMPLEMENTATION AND VALIDATION COMPLETE.
Baseline: b7de696 (Batch 04A-3).
Database schema: V6 unchanged.

## Implemented

### Backend

- Product and category list, detail, create, update and archive APIs.
- Strict request and query validation.
- Authenticated, business-scoped access.
- Admin and manager mutations; sales read-only access.
- Internal product cost excluded from sales API responses.
- CSRF protection and parameterized SQL.
- Literal wildcard search and deterministic pagination.
- Duplicate SKU and category-name protection, including archived records.
- Archived records remain read-only.
- Historical category associations preserved.
- Products with nonzero stock cannot be archived.
- Transactional audit events and rollback on audit failure.
- Explicit collision-safe rowid allocation for products and categories.
- Centralized fail-closed protection for ambiguous business configuration.

### Monetary integrity

- Safe integer minor-unit amounts.
- Currency allowlist validation.
- Exact decimal parsing and display.
- Currency changes through the API require both selling and cost prices.
- No automatic currency conversion.
- Stock cannot be directly modified through product metadata endpoints.

### Frontend

- Products and Categories sidebar navigation and routes.
- Shared InventoryDirectory component.
- Responsive tables and record details.
- Create and edit forms.
- Active and archived record filters.
- Category and low-stock filters.
- Server-side search and pagination.
- Loading, empty, error and retry states.
- Role-based controls and internal cost visibility.
- Duplicate submission protection.
- Archive confirmation and historical category visibility.
- Light and dark theme support.

## Validation

| Check | Result |
|---|---|
| Typecheck | PASS |
| ESLint | PASS |
| Automated tests | 204/204 PASS |
| Automated test files | 17/17 PASS |
| Automated test duration | 47.36 seconds |
| Product API tests | 17/17 PASS |
| Category API tests | 12/12 PASS |
| Business security tests | 4/4 PASS |
| Database tests | 31/31 PASS |
| Browser regression after fix, run 1 | 104/104 PASS |
| Browser regression after fix, run 2 | 104/104 PASS |
| Combined distinct validation checks | 308/308 PASS |
| Production build | PASS (513 ms) |
| Startup verification | PASS (888 ms and 887 ms) |
| Git diff check | PASS |
| Temporary test database cleanup | PASS |

## Regression issue and resolution

One full browser regression failed at category pagination after
returning from page two to page one. The assertion observed zero
matching rows instead of twenty during a loading transition.

Pagination handlers now enter loading state and clear stale rows
before changing the requested page. Browser tests wait for the
expected rows before evaluating the original count assertions.

Two consecutive full browser regressions passed after the fix.
The final automated regression also passed. This does not establish
that every possible asynchronous race has been eliminated.

## Limitations and technical decisions

- The application remains single-business, not multi-tenant.
- Ambiguous business configuration fails closed for protected
  business API access.
- Explicit rowid allocation addresses historical rowid compatibility
  for products and categories. Inventory movements remain for 04C.
- Currency defaults to USD in the product creation form.
- Currency editing is disabled in the frontend.
- Archive confirmation uses the native browser confirmation dialog.
- Concurrent metadata editing is not protected by optimistic versioning.
- SQLite NOCASE uniqueness is not full Unicode case folding.
- No stock movement API or stock mutation frontend is implemented yet.
- Low-stock directory indicators exist; dashboard integration is pending.
- Full security audit remains pending in 04D.
- No production database migration or deployment performed.
- No new dependencies, external services or paid APIs.
- Strict Free Mode: USD 0.00.

## Next action

After manual approval and commit, begin Batch 04C:
Inventory Management, Stock Movements and Low-stock Alerts.
