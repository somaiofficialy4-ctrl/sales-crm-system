# Batch 03F — Real CRM Dashboard

Date: 2026-12-08
Status: implementation + validation in local tree; no commit, no tag, no deploy.
Baseline: HEAD 3987005 (Batch 03E committed), schema v3, 129 automated + 74 browser tests.

## Backend

`GET /api/dashboard`:

- `customers.active`, `customers.activeContacts`.
- `leads.total`, `leads.byStatus`.
- `deals.total`, `deals.byStatus`.
- `pipeline.byCurrency` / `pipeline.wonByCurrency` — per-currency minor-unit
  totals accumulated in BigInt. SQL `SUM()` is avoided because integer
  `SUM()` raises a runtime overflow error at signed 64-bit (it does not
  promote to REAL), and floating-point would lose precision above 2^53.
  Overflow buckets return `overflow: true`, `total_minor: null`, and an
  exact `total_major` decimal string derived from the BigInt total.
- `activities.total`, `activities.byStatus`, `activities.overdue`. Archived
  activities are excluded, by design.
- `upcomingFollowUps`, `recentActivities`, `generatedAt`.

## Frontend

`src/client/pages/Dashboard.tsx`:

- The `<h2>Dashboard</h2>` heading renders in every state.
- KPI cards use `data-kpi` / `data-value`; total activities is exposed on
  `data-total-activities`.
- Charts are extracted into `src/client/pages/DashboardCharts.tsx` and loaded
  via `React.lazy` + `Suspense`.
- `vite.config.ts` gains `optimizeDeps.include: ['recharts']` so the
  dependency is pre-bundled on startup and the lazy chunk request does not
  trigger a Vite dependency re-optimization reload during browser tests.
  The insertion places the comma correctly (before `optimizeDeps`, not
  after), and the resulting file is verified by `tsc --noEmit`.
- Chart containers use `h-64 min-w-0` + `ResponsiveContainer`.
- Pipeline totals render as `data-currency` rows.
- Upcoming follow-ups and recent activity lists.
- Loading / error / retry states, request gate for stale responses.

## Tests

- `tests/integration/dashboard.test.ts` — 9 tests (unchanged):
  auth, 400 when not configured, zeros on fresh business, customer/contact
  counts, leads/deals by status, per-currency pipeline, overflow guard,
  activity counts + upcoming/recent, business isolation.

- `tests/e2e/browser-smoke.mjs` — 7 genuine `pass()` calls:
  1. route loads
  2. KPI values (data attributes, digits, minimums)
  3. per-currency pipeline buckets
  4. charts render the actual chart SVG
  5. list sections render
  6. KPI attributes equal before and after reload
  7. no horizontal overflow at 320px; viewport restored

  **Chart selector**: Recharts emits a legend that contains multiple plain
  `svg` elements (one per legend swatch). A bare `[data-chart=...] svg`
  selector matches all of them, triggering a Playwright strict-mode
  violation. The tests target the actual chart by adding
  `svg[role="application"]`, which is the Recharts root SVG for both bar and
  pie charts. No assertion is weakened; the selector is more precise.

  **Render-before-overflow**: after `page.reload()`, the test waits for the
  chart SVGs to reappear before measuring KPI equality; and after resizing to
  320px it waits for all three chart SVGs before measuring horizontal
  overflow, so the overflow assertion runs against a fully rendered layout,
  not mid-layout.

  **Precondition**: before navigating to the dashboard, the browser block
  uses the existing authenticated, CSRF-protected API to create a dedicated
  `planned` activity linked to an existing active customer, and verifies via
  `GET /api/activities?archived=0&limit=1` that the active activity count is
  at least 1. This is required because the earlier browser flow archives its
  own activity and the dashboard excludes archived activities.

## Security

- Auth required on `GET /api/dashboard`.
- Business-scoped queries only.
- Archived records excluded explicitly.
- Money returned in safe integer minor units plus a pre-formatted major
  string. Overflow is flagged, not truncated.
- Browser precondition uses the existing CSRF-protected POST
  `/api/activities`; no new endpoints or bypasses.
