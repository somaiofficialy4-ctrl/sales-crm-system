# Batch 03A — CRM Database Migration V3

## Scope

Implement only the version 2 to version 3 SQLite schema migration. Introduce
business-scoped leads, deals, and activities with customer/lead/deal
relationships, assigned users, checked statuses, UTC timestamp fields, archival
protection, integer minor-unit deal amounts, three-letter currency codes,
foreign keys, constraints, and indexes. Composite foreign keys must reject
relationships that cross business ownership boundaries.

The migration must run transactionally and serialize concurrent openers while
preserving existing version 1 and version 2 records. Extend migration tests for
fresh, v1, and v2 databases; constraints and relationship enforcement;
concurrency; rollback; unsupported versions; and persistence/integrity.

## Explicit exclusions

No CRM API endpoints, frontend, UI, or Batch 03B behavior. No new dependencies,
external services, deployment, or automatic commit. This batch creates schema
only; future batches may add application workflows and validation.
