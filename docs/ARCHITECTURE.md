# Sales CRM Architecture

## Product scope

A local-first, single-business management web application
with multiple users and role-based permissions.

## Modules

1. Authentication and users
2. Dashboard
3. Customers and contacts
4. Leads and sales pipeline
5. Products and inventory
6. Sales and invoices
7. Payments and expenses
8. Reports and analytics
9. AI business assistant
10. Automation and follow-up tasks
11. Settings, audit logs and backups

## Source layout

src/client: React application
src/server: Express backend
src/server/database: SQLite and migrations
src/server/routes: REST endpoints
src/server/services: Business logic
src/server/middleware: Security middleware
src/shared: Shared types and validation
tests: Automated tests

## Database entities

- businesses
- users
- sessions
- customers
- contacts
- leads
- deals
- activities
- products
- inventory_movements
- sales
- sale_items
- invoices
- invoice_items
- payments
- expenses
- tasks
- audit_logs
- settings

Introduce entities incrementally with tested migrations.

## Roles

Admin: business settings and user management.
Manager: operational and financial management.
Sales: authorized customer and sales operations.

All permissions must be enforced by the backend.

### Batch 02 permission matrix

| Operation | Admin | Manager | Sales |
|---|---|---|---|
| Read business profile | Yes | Yes | Yes |
| Update business profile | Yes | No | No |
| Read customers and contacts | Yes | Yes | Yes |
| Create customers and contacts | Yes | Yes | Yes |
| Edit active customers and contacts | Yes | Yes | Yes |
| Archive customers and contacts | Yes | Yes | No |
| Permanent deletion | No | No | No |

Archived records are read-only. Contacts belonging to
archived customers cannot be modified or archived.
All mutations require authentication and CSRF protection.
Customer and contact access is scoped to the configured business.
Successful mutations are recorded in the audit log.


## AI integration

Disabled by default.
No real customer data sent to external AI services
without explicit approval and verified privacy controls.

## Design

Professional white and blue interface.
Responsive sidebar navigation.
Dashboard cards, charts, searchable tables and forms.
Support light and dark themes.
