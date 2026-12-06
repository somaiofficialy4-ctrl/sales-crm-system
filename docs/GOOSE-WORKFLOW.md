# Goose Coding Workflow

## Context management

- Never run ls -R on the project.
- Never read node_modules, dist, coverage or .git.
- Use git ls-files to discover tracked files.
- Use targeted file searches.
- Read only relevant source sections.
- Limit shell output to 120 lines per command.
- Split large implementation tasks into small units.
- Avoid repeating identical failed commands.

## Security

- Never read or expose API keys or .env files.
- Never access real customer records.
- Never weaken existing security controls.
- Never install dependencies without approval.
- Never use paid APIs or services.
- Never commit or deploy without approval.

## Validation

After each implementation unit, run relevant checks.

Before declaring completion, run:

- npm run typecheck
- npm run lint
- npm test
- npm run build

## Continuation

Before reaching session limits, record:

- Completed implementation.
- Modified files.
- Passed and failed checks.
- Remaining tasks.
- Exact next action.

Save progress in docs/GOOSE-CHECKPOINT.md.

Do not claim completion when tests fail.
Stop after two consecutive unsuccessful attempts.
