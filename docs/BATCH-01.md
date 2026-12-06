# Batch 01 — Working Application Foundation

Read AGENTS.md, docs/ARCHITECTURE.md and package.json.

Implement a working full-stack application using the
existing installed dependencies.

## Deliverables

1. Project configuration
   - Strict TypeScript configuration.
   - Vite, React and Tailwind CSS.
   - ESLint configuration.
   - Development, typecheck, lint, test and build scripts.

2. Express backend
   - Bind to localhost only.
   - Health endpoint.
   - Helmet security headers.
   - Request validation and safe error handling.
   - Native Node.js SQLite database.
   - Versioned database migrations.

3. Authentication
   - First-run administrator setup.
   - Login, logout and current-user endpoints.
   - Scrypt password hashing with random salts.
   - Hashed session tokens and expiration.
   - HttpOnly and SameSite cookies.
   - CSRF protection.
   - Authentication rate limiting.
   - Server-side role authorization.
   - No default passwords.

4. Frontend
   - Professional white and blue design.
   - Responsive sidebar and top navigation.
   - Administrator setup and login pages.
   - Protected dashboard.
   - Light and dark theme.
   - Navigation for future modules.
   - Clearly identify unfinished modules.
   - No fabricated business statistics.

5. Automated tests
   - Database migrations.
   - Authentication and logout.
   - Unauthorized access rejection.
   - Session expiration.
   - CSRF protection.
   - Role authorization.
   - Input validation.

## Acceptance criteria

- npm run typecheck passes.
- npm run lint passes.
- npm test passes.
- npm run build passes.
- Frontend and backend start successfully.
- No additional dependencies.
- No external AI integration inside the application.
- No real customer data.
- No automatic Git commit.

Work only inside this project.
Do not read personal files or credentials.
Stop after two failures of the same operation.
Report actual results and remaining limitations.
