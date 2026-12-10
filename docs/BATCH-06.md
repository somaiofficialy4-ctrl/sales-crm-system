# Batch 06 — Payments, Expenses and Reports

Baseline `53c641c`, SQLite V7, Strict Free Mode USD 0.00.

## Plan and acceptance criteria

| Checkpoint | Deliverable and acceptance |
|---|---|
| 06A | V8 migrates atomically, preserves V7 data, and enforces business scope, retention, amount bounds and lifecycle rules. Test rollback and concurrent opens. |
| 06B | Record and reverse invoice payments once, with exact balances and audit events. Test partial/full, simultaneous payments, overpayment, cash reversal and invoice/sale cancellation guards. |
| 06C | Manage expense categories and record/reverse categorized expenses with immutable snapshots and searchable history. |
| 06D | Show separate sales, invoices, receipts, outstanding balances, expenses and cash flow by currency. Verify date-bound trends and formula-safe CSV. |
| 06E | Replace three placeholders, add dashboard indicators and invoice balances, and verify mobile layout and recoverable form states. |
| 06F | Verify role and CSRF checks, transaction postconditions, audit rollback, history, stock guard and full regressions. |

## Business rules

- Administrators and managers manage and read the new financial registers and reports. Existing invoice readers can see aggregate balances and payment states for issued invoices.
- Amounts are positive integer minor units in an explicitly supported currency. Payments require an issued invoice and its currency. Payment amounts cannot exceed the current balance. Zero-value invoices are settled without a receipt. Recording a payment is a manual bookkeeping operation.
- Payment and expense dates are UTC calendar dates through today. Payments must be dated on or after the invoice issue date. Methods are cash, bank transfer, card, mobile money and other. References and notes are optional. Payment references are unique per invoice and method when supplied. Draft request UUIDs support deliberate, unchanged retry by the same actor.
- Reversal is whole-record, timestamped, reasoned and irreversible. It preserves the original entry and makes its effect opposite on the UTC reversal date. Reverse all active receipts before cancelling their invoice, then use the existing sale cancellation workflow. Expenses preserve the category name at posting. Categories can be renamed or archived and archived categories cannot receive new expenses.
- Reports use inclusive date filters covering up to 366 days. Sales use finalization date and invoices use issue date. Sales and invoice figures show currently finalized and issued records in the range. Outstanding is the current balance for invoices in that issue-date cohort. Receipts and expenses use entry dates, with reversals shown separately on their posting dates. Net recorded cash flow is receipts minus payment reversals minus expenses plus expense reversals. No currency conversion, profit calculation, tax filing or payment gateway.

## Verification checkpoint — stopped

- 06A–06E source changes are present. A synthetic in-memory smoke check opened schema V8. No production database was opened.
- Six 06F integration cases were authored, including targeted coverage of the Batch 05 inventory ledger mismatch guard. The tests have compiled, with execution still pending. Batch 06 browser cases remain to be written.
- Last successful validation: `npm run typecheck` passed after the integration tests were added.
- ESLint failed on two invocations at `src/server/reports-cash.ts` in `csvCell`: `Unexpected control character(s) in regular expression: \x00, \x1f (no-control-regex)`. The second invocation was already started before the first result was reviewed. The rule and the CSV protection remain in place.
- The two-failure stop rule applies. Manual next action: preserve the CSV neutralization behavior by checking leading control characters by code point, then run focused finance tests, add browser regression cases, and perform the requested final validation.
- Full automated and browser counts, lint, build, diff check, V8 rollback and concurrent migration results remain unverified for Batch 06. No commit, push, deployment, Batch 07 work, dependency additions or spending.


## Final validation — 2026-12-10

- Status: Implementation and validation complete.
- SQLite schema: V8.
- CSV lint blocker resolved without disabling formula protection.
- Browser regex and dashboard regression assertions corrected.
- Typecheck: PASS.
- ESLint: PASS.
- Automated tests: 242/242 PASS across 19 files.
- Browser checks: 133/133 PASS.
- Combined validation: 375/375 PASS.
- Production build: PASS (604 ms).
- Browser startup verification: 896 ms.
- Temporary browser database removed.
- Build warning: main JavaScript bundle is 906.01 KB.
- Code splitting remains a future optimization.
- Production database migration and deployment not performed.
- Strict Free Mode: USD 0.00 additional cost.
- Next: Batch 07 after checkpoint commit.
