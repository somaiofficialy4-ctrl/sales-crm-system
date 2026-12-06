# Sales CRM — Development Rules

## Mandatory rules

- Work only inside this project directory.
- Strict Free Mode: no paid APIs, services or subscriptions.
- Do not access external project files or personal credentials.
- Do not modify Unified AI Studio or other projects.
- Do not install additional dependencies without approval.
- Do not disable security controls.
- Never commit secrets, databases or customer records.
- Use synthetic data during development.
- Do not automatically commit changes.
- Do not deploy or expose the application publicly.

## Technology stack

- React and TypeScript
- Vite and Tailwind CSS
- Express REST API
- Native Node.js SQLite
- Zod validation
- React Router
- Recharts and Lucide icons
- Vitest, Supertest and Playwright

Do not introduce another ORM or database engine.

## Security

- Server-side authentication and authorization.
- Password hashing using Node.js crypto scrypt.
- Secure random session tokens.
- Store only hashed session tokens in the database.
- HttpOnly and SameSite cookies.
- CSRF protection for state-changing requests.
- Parameterized SQL queries.
- Validate all API input.
- Role-based permissions.
- Rate-limit authentication endpoints.
- Never log passwords or session tokens.
- Bind development servers to localhost.

## Database

- Versioned migrations.
- Enable SQLite foreign keys.
- Use transactions for financial and inventory changes.
- Store monetary values as integer minor units.
- Store timestamps consistently in UTC.
- Preserve historical sales and invoice records.
- Never silently delete financial records.

## Quality requirements

- Strict TypeScript.
- Responsive desktop and mobile layouts.
- Accessible forms and navigation.
- Loading, empty and error states.
- No fake working features.
- No hardcoded production statistics.
- Automated tests for critical behavior.
- Run typecheck, lint, tests and build.
- Do not weaken tests to make them pass.

## Workflow

Read the assigned task and existing source first.
Implement only the assigned scope.
Run relevant validation.
If the same operation fails twice, stop and report.
Summarize changed files, test results and limitations.


## Goose execution workflow

Before implementation, read docs/GOOSE-WORKFLOW.md.

Follow the context management, security, validation
and continuation requirements defined there.

Use docs/GOOSE-CHECKPOINT.md to preserve task progress.
Never resume blindly after a failed validation.
