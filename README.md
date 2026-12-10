# Sales & CRM System

A local-first, full-stack business management platform for managing
customer relationships, sales operations, inventory and financial records.

## Project status

- All seven planned implementation batches completed.
- Application database schema: V9.
- Latest full regression run: 384/384 checks passed.
- Local-first architecture with no mandatory paid APIs.

## Features

- Secure authentication and role-based authorization.
- Business profile and analytics dashboard.
- Customer and contact management.
- Lead management and Kanban sales pipeline.
- Activities, tasks and in-app reminders.
- Product categories and inventory management.
- Transactional stock movement ledger.
- Sales, invoices and printable invoice layouts.
- Payments, expenses and financial reporting.
- CSV financial report export.
- Optional local AI business assistant.
- Administrator settings and audit history.
- Verified SQLite backups and staged restoration.
- Responsive desktop and mobile interfaces.
- Light and dark themes.

## Technology stack

| Layer | Technology |
|---|---|
| Frontend | React, TypeScript, Vite |
| Styling | Tailwind CSS |
| Backend | Node.js, Express |
| Database | SQLite |
| Validation | Zod |
| Charts | Recharts |
| Testing | Vitest, Supertest, Playwright |
| Optional AI | Local Ollama |

## Architecture

Browser UI -> Express API -> SQLite database

The frontend communicates with the authenticated backend API.
Business records, financial transactions and audit events are
persisted locally.

The optional AI assistant uses a fixed loopback Ollama endpoint
and is disabled by default.

## Getting started

Requirements:

- Node.js 24
- npm
- Google Chrome for browser tests
- Ollama only if local AI is required

Install dependencies:

    npm ci

Start the local development environment:

    npm run dev

Open:

    http://127.0.0.1:5173

Complete administrator setup on the first launch.

## Validation

    npm run typecheck
    npm run lint
    npm test
    npm run build
    npm run test:e2e

Latest full regression results:

| Check | Result |
|---|---|
| Automated tests | 247/247 |
| Browser checks | 137/137 |
| Combined checks | 384/384 |
| Typecheck | PASS |
| Lint | PASS |
| Production frontend build | PASS |

## Performance

Route-level code splitting reduced the main JavaScript bundle
from 906.01 kB to 287.03 kB, approximately 68.3%.

The latest measured main bundle is 88.28 kB compressed.

## Security

- Hashed passwords and session tokens.
- Protected session cookies.
- CSRF protection and role-based authorization.
- Strict request validation.
- Business-scoped database access.
- Transactional financial and inventory operations.
- Immutable historical records where applicable.
- Audit logging.
- Backup integrity and ownership verification.
- Explicit consent for sharing CRM aggregate counts with local AI.

## Operating limitations

- Designed for local, single-business operation.
- Public internet deployment has not been qualified.
- AI integration uses synthetic provider tests; real local model
  performance has not been qualified.
- Backup staging is tested, but full server restart recovery
  has not yet been independently verified.
- The filesystem and SQLite audit log do not share a single
  crash-atomic transaction.
- A V7 to V9 migration passed on a temporary database copy.
  The original database was not migrated.

## Documentation

- [Architecture](docs/ARCHITECTURE.md)
- [Sales and invoices](docs/BATCH-05.md)
- [Payments and reports](docs/BATCH-06.md)
- [AI and operations](docs/BATCH-07.md)

## Privacy

Database files, credentials, environment secrets and private
customer records must never be committed to the repository.

Development follows a strict zero-additional-cost policy.
