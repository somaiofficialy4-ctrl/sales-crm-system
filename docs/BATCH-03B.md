# Batch 03B.1 — Leads Management Backend API

## Scope

Implement authenticated, business-scoped REST endpoints for listing and retrieving leads, creating and updating active leads, and archiving leads. Add an authenticated minimal directory for assigning a lead to an existing user. Persist all lead changes in the existing schema-v3 SQLite database and write successful mutation audit records transactionally with those changes.

Lead fields: title; optional customer association; optional assigned user; status (`new`, `contacted`, `qualified`, `converted`, `lost`); archive state; and UTC `created_at` / `updated_at` timestamps. Lists support case-insensitive title search, status/customer/assignee/archive filters, bounded server-side pagination, and deterministic `created_at DESC, id DESC` ordering. Unknown body and query fields are rejected.

Status behavior: status is workflow metadata only. Setting a lead to `converted` does not create or modify a customer, deal, or any other record.

## Permission matrix

| Operation | Admin | Manager | Sales |
|---|---:|---:|---:|
| Read leads and assignment directory | Yes | Yes | Yes |
| Create active leads | Yes | Yes | Yes |
| Update active leads | Yes | Yes | Yes |
| Archive active leads | Yes | Yes | No |

All endpoints require authentication; all mutations additionally require the existing Origin/JSON and CSRF protections. Archived leads are readable, but are read-only. No permanent deletion endpoint is provided. Read/write queries are restricted to the configured business. Customers must exist in that business and be active when newly associated; existing historical customer relationships are retained. Assigned users must exist; the directory exposes only `id`, `email`, and `role`, never authentication credentials or session data.

## API

- `GET /api/leads` — list and filters (`search`, `status`, `customerId`, `assignedUserId`, `archived`, `page`, `limit`).
- `GET /api/leads/:id` — lead details.
- `POST /api/leads` — create (`title`, optional `customer_id`, optional `assigned_user_id`, optional `status`).
- `PUT /api/leads/:id` — update supplied fields (`title`, `status`, `customer_id`, `assigned_user_id`); use `null` to clear either optional relationship.
- `POST /api/leads/:id/archive` — admin/manager only.
- `GET /api/users/assignable` — authenticated safe assignment directory.

## Exclusions

No migration/schema changes, frontend, deals, activities, Kanban, external services, dependencies, deployment, or commit. Conversion is intentionally not an automated customer/deal workflow.
