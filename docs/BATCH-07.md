# Batch 07 — AI Assistant, Automation, Settings and Final Security

Baseline `ecf6f9b`, schema V8, 242 automated tests and 133 browser checks.

## Scope and acceptance

| Checkpoint | Acceptance criteria |
|---|---|
| 07A | Admin-only configuration, disabled by default, fixed on-device provider, explicit connection test, bounded requests, no credential storage or hosted API. |
| 07B | Conversational UI with tab-local history. Basic CRM aggregates are opt-in per request and scoped to the authenticated business. Responses are plain text. No tool calls or mutation interfaces. |
| 07C | Tasks reuse the activity workflow. A configurable local reminder scan records at most one execution per due date and activity. History survives restarts. Scan results and configuration changes are audited. |
| 07D | Admin settings and paginated audit search. SQLite online snapshots, schema/integrity/ownership verification, and staged restoration with original database preserved. Synthetic-only restoration tests. |
| 07E | Review auth, role and CSRF boundaries, transactional writes, prompt/data exposure, backup controls and existing financial regressions. Route-split optional frontend code and measure the build. |
| 07F | Add automated and browser regressions. Run typecheck, lint, tests, browser checks, build and diff verification. Record actual results. |

## Operating choices

- Strict Free Mode supports an operator-installed Ollama service at the fixed IPv4 loopback address. Only explicitly chosen on-device model tags are allowed. Hosted AI, credentials and externally configurable endpoints are outside this implementation. Before enabling AI, the operator must control the local service and its network egress. The CRM sends no data on a connection test.
- Every chat turn must be submitted by the user. Users can opt in to sharing only counts for their configured business with the local model. No names, identifiers, contacts, free-text CRM fields, credentials or financial amounts are included. Users should submit prompts they intend the local provider to receive. Conversation history remains in the page and is forwarded only on submission.
- Reminders are in-app. Rules are business-wide and off by default. One reminder is recorded per activity and normalized due timestamp. Completion, archive or rescheduling hides old reminders from the active inbox while keeping execution history. The scheduler runs while the API runs.
- Backups are private server-side files. Staging restoration verifies a named application backup and creates a separate copy without session records. Activating a staged copy is a separate offline operator action that preserves the original database.

## Operations and security review

- AI settings, provider tests, backups, audit history and reminder execution history require an administrator. Chat and reminder reads use the existing authenticated single-business scope. Mutating requests use the existing origin/JSON gate and session CSRF token.
- The connector fixes its loopback host, rejects redirects and rejects cloud model names and remote model metadata. It uses bounded JSON responses, a shared in-flight limit, request rate limits and a 20-second deadline. Authorization and the selected model are checked again before forwarding chat messages after the metadata probe. The assistant can return text only.
- A reminder scan uses an immediate transaction, an indexed unique execution identity, immutable history, and a system audit event in the same transaction. Enabled scans run every minute while the API is running. Each scan processes up to 250 new executions. The inbox shows up to 100 active items, and admins can page through the full history.
- The backup service uses SQLite online backup, stores private files under `data/backups`, and validates version, schema, data integrity, foreign keys, business identity and stock balances before publication. Backup and staged copies omit sessions. The backup directory is a trusted local filesystem boundary. A file cannot be uploaded or supplied as an arbitrary path through the application.
- To activate a verified staged restore, an authorized operator stops the local API, retains the original and newer files, and starts the API with `CRM_RESTORE_ID` set to the staged identifier. It opens that separate restored file. Users sign in again. Removing the variable on a later restart selects the original database. Records written after creating a snapshot stay on the original and are outside the snapshot.
- Batch 07 leaves the existing ledger, invoice, payment and expense controls in place. Existing regression coverage exercises duplicate writes, ledger mismatch, CSRF, financial rollback and reporting. The AI model receives no financial amount data and has no tools.

## Final validation

Status: **COMPLETE**. Schema V9 applies transactionally on startup.

| Check | Verified result |
|---|---|
| Automated tests | 247/247 across 20 files, including five new operations tests |
| Browser E2E | 137/137, including four new Batch 07 checks |
| Combined | 384/384 |
| Typecheck, lint, build, Git diff check | Passed |
| Main JavaScript | 287.03 kB, 88.28 kB gzip, down from 906.01 kB uncompressed |
| On-demand chart chunk | 412.49 kB, 116.74 kB gzip |

The first browser run reported a strict-mode violation because
`getByLabel('Message')` matched the textarea and consent checkbox.
The focused rerun reported `locator.waitFor: Timeout 15000ms exceeded`
on the exact reply text. The browser check now selects the exact
textbox and assistant replies have a separate text element. The
focused and full browser suites passed after the corrections.

No skipped tests were reported. Desktop, mobile and small-mobile
overflow checks passed, both themes passed, and the browser reported
no uncaught JavaScript errors. Synthetic databases and backup copies
were removed. Production data was untouched.

AI integration tests use a synthetic provider. A real model must be
installed and verified by the operator before use. Restoration tests
created, verified and opened a separate synthetic stage file. The
running API stayed on its original file. No dependencies, paid
services, commits, pushes or deployment.

## Final integrity review — 2026-12-10

- Corrected backup publication and audit failure cleanup.
- Added staged restore activation verification.
- Protected reminder history against replacement with recursive
  triggers enabled or disabled.
- Corrected restore activation to allow subsequent login sessions.
- Added reminder replacement and restore tampering regression checks.
- V7 to V9 migration passed on a private temporary database copy.
- Database integrity: OK. Foreign key violations: zero.
- Original database remains V7.
- Final automated tests: 247/247 across 20 files.
- Final browser checks: 137/137.
- Combined validation: 384/384 PASS.
- Typecheck, lint, production build and diff check passed.
- Startup verification: 1165 ms.
- Production build: 751 ms.
- No uncaught browser errors or layout overflow.
- README updated for the completed implementation.
- Additional cost: USD 0.00.

Remaining qualification limits:
- Real local AI performance is unverified.
- Full staged restore server restart is unverified.
- Backup rename failure lacks a dedicated regression test.
- Filesystem publication and SQLite auditing are not crash-atomic.
- Public deployment has not been qualified.
