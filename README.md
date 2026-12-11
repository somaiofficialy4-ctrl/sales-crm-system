# Sales & CRM System

A local-first, full-stack business management platform for managing
customer relationships, sales pipelines, inventory, invoicing,
financial reporting and business operations.

**Developed by Yahye**

![Development](https://img.shields.io/badge/Development-Complete-success)
![Automated tests](https://img.shields.io/badge/Automated_tests-288%2F288-success)
![TypeScript](https://img.shields.io/badge/TypeScript-React-blue)
![Database](https://img.shields.io/badge/Database-SQLite-blue)

![Dashboard](docs/portfolio/screenshots/01-dashboard-light.png)

## Video Demonstration

[Watch or download the narrated Full HD demo](docs/portfolio/sales-crm-demo.mp4)

- Duration: 88 seconds
- Resolution: 1920 x 1080
- Professional English narration
- Synthetic demonstration data

## Project status

- All seven planned implementation batches completed.
- Application database schema: V9.
- P10E validation: 430/430 combined checks passed. Desktop release candidates built and inspected. Publication pending. See the [release qualification report](docs/P10E-RELEASE-QUALIFICATION.md).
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


## Application Screenshots

### Dashboard - Dark Mode

![Dashboard - Dark Mode](docs/portfolio/screenshots/02-dashboard-dark.png)

### Customer Management

![Customer Management](docs/portfolio/screenshots/03-customers.png)

### Lead Management

![Lead Management](docs/portfolio/screenshots/04-leads.png)

### Interactive Sales Pipeline

![Interactive Sales Pipeline](docs/portfolio/screenshots/05-deals-kanban.png)

### Product Catalog

![Product Catalog](docs/portfolio/screenshots/06-products.png)

### Inventory Management

![Inventory Management](docs/portfolio/screenshots/07-inventory.png)

### Invoice Management

![Invoice Management](docs/portfolio/screenshots/08-invoices.png)

### Financial Analytics

![Financial Analytics](docs/portfolio/screenshots/09-financial-reports.png)

### Tasks and Reminders

![Tasks and Reminders](docs/portfolio/screenshots/10-tasks.png)

### Administration

![Administration](docs/portfolio/screenshots/11-settings.png)

### Responsive Mobile Interface

<img src="docs/portfolio/screenshots/12-mobile-dashboard.png" alt="Responsive Mobile Interface" width="320">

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

```mermaid
flowchart TD
    A[React Interface] --> B[Express API]
    B --> C[Authentication and Authorization]
    C --> D[Business Services]
    D --> E[(SQLite Database)]
    D --> F[Financial and Inventory Operations]
    D --> G[Audit and Backup Services]
    D --> H[Optional Local AI Assistant]
    H --> I[Local Ollama Endpoint]
```

The application uses authenticated API access,
business-scoped records and transactional database operations.

Local AI is disabled by default.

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

### Desktop installer candidates

The 1.0.0 candidates are an amd64 Debian package, a Linux x86-64 AppImage and a Windows x64 NSIS installer. Verify local copies from the project root with `sha256sum -c docs/release/SHA256SUMS`. These unsigned artifacts are release candidates. The corrected AppImage launcher preserves sandboxing. Native installation qualification remains incomplete. Use the [qualification report](docs/release/P10E-initial-qualification.md#manual-qualification-and-release-gates) for approved Debian installation and native Windows verification procedures.

On Linux, the packaged database is stored under `$XDG_DATA_HOME/sales-crm-system/` or `~/.local/share/sales-crm-system/`. On Windows, it is under `%LOCALAPPDATA%\Sales CRM System\`. See the [desktop guide](docs/P10-DESKTOP.md) for restore, recovery and installer configuration.

## Validation

    npm run typecheck
    npm run lint
    npm test -- --maxWorkers=2
    npm run build
    npm run test:e2e

P10E results:

| Check | Result |
|---|---|
| Automated tests | 288/288 across 24 files |
| Browser checks | 140/140 passed |
| Packaged Linux runtime | 4/4 invocation modes and 16/16 startup cycles passed |
| Process lifecycle | 2/2 PASS |
| Combined validation | 430/430 PASS |
| Windows payload | Static inspection PASS |
| Typecheck | PASS |
| Lint | PASS |
| Production frontend build | PASS |

## Performance

Route-level code splitting reduced the main JavaScript bundle
from 906.01 kB to 284.68 kB, approximately 68.6%.

The latest measured main bundle is 88.51 kB compressed.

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
- System-wide Debian installation, native AppImage FUSE, native Windows installation and runtime, system print dialogs and physical printers remain unqualified.
- AI integration uses synthetic provider tests; real local model
  performance has not been qualified.
- Packaged Linux backup, restore and previous-generation recovery passed.
  Native Windows recovery remains unqualified.
- A dedicated backup rename failure regression test is outstanding.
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

Portfolio screenshots and video use synthetic demonstration data.

Development follows a strict zero-additional-cost policy.

**Author: Yahye**
