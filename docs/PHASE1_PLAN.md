# Phase 1 plan: tenant foundation

Status: implemented and tested (121 of 121 automated tests pass; browser checks pass). Not committed. Live database migration tested on a copy; the live server must be restarted to run the new code. Decisions D1-D6 confirmed on 2026-12-13 (see `docs/MULTI_TENANT_DESIGN.md` §9). Open decisions C1-C9 (`docs/CONTROL_CENTRE_DESIGN.md` §13) are **not** confirmed and this phase does not decide them.

## 1. Review of the current architecture

| Area | Finding | Phase 1 treatment |
|---|---|---|
| Boundary | Isolation is by client organisation (`org_id`). Staff with `all_orgs` or administrators see every organisation. | Tenant becomes the root. Organisation access is limited to the tenant. The all-organisations behaviour inside a tenant is **preserved** (decision C1 open). |
| Users | Global identity with one `org_id` and one legacy `role`. | Stay global. Add `tenant_memberships`. Sessions carry an active tenant. |
| Scope helpers | `accessibleOrgIds` returns `null` for "all". 24 callers. | Always return explicit ids; "all" becomes "all in the tenant", expressed as a subquery. |
| Inserts | About 35 insert statements in 12 files. | Each tenant-owned insert sets `tenant_id`. Database triggers reject NULL or mismatched tenant. |
| Enums | Products, categories, teams, priorities and statuses are constants in `server/lib/domain.js`. | Products, categories and teams are Phase 2 (tenant-owned tables). Priorities and statuses move to a central workflow definition with tenant overrides (D5). |
| Terminology | "Product" hardcoded in labels. | Tenant setting `terminology.product`, default "Product" (D4). |
| Plans | None. | Plans, subscriptions, entitlements and usage (D3). Pilot plan has every feature on. |
| Migration | `MIGRATIONS` only adds columns. | Add columns, backfill to the pilot tenant, then create triggers. Runs before any request. |

## 2. Decisions applied

- **D1 shared database.** Tenant-owned tables carry `tenant_id`. Triggers enforce that a child row matches its parent's tenant, so relationships cannot cross tenants. Not every table gets a column: `status_history`, `issue_collaborators`, `issue_links` and `point_ledger` are scoped through their parent issue or user and are listed as such.
- **D2 B-One as tenant 1.** The pilot tenant "B-One" is created by migration. Its clients stay organisation records inside it. No B-One rule is added to the core code.
- **D3 subscriptions.** Plans, plan entitlements, tenant subscriptions, entitlement overrides and usage counts. No payment code.
- **D4 terminology.** Tenant setting with default "Product". Exposed through `/api/meta`.
- **D5 workflow.** Default statuses and priorities in one module. Tenant overrides stored in `tenant_workflows`; the resolver falls back to the default.
- **D6 review first.** This document.

## 3. Tenant-owned tables (Phase 1)

| Table | tenant_id | Parent check |
|---|---|---|
| `organisations` | NOT NULL | root |
| `issues` | NOT NULL | organisation's tenant must equal |
| `comments` | NOT NULL | issue's tenant |
| `attachments` | NOT NULL | issue's tenant |
| `appreciations` | NOT NULL | issue's tenant |
| `notifications` | NOT NULL | recipient must be a member of the tenant |
| `employee_milestones` | NOT NULL | owner must be a member of the tenant |
| `org_access` | via organisation | user must be a member of the organisation's tenant |
| `audit_log` | nullable | platform events have no tenant |

Not yet tenant-owned (Phase 2 or later, stated explicitly): `teams`, `team_memberships`, `roles`, `user_roles`, `templates`, `appreciation_categories`, `settings`. These are shared across tenants until their own phase.

## 4. Preserved

- All 84 existing tests (any change to an expected value is listed in the test log).
- Every route, screen and permission for B-One users.
- The live data in `data/` (migration runs on a copy first, then on the live file after a backup).
- The legacy permission checks and the shadow rules.

## 5. Risks

- Query breakage where a scope helper returned `null` for "all". Mitigation: every caller updated, and the full suite runs.
- Triggers on insert are strict: any insert path that forgets `tenant_id` fails loudly. This is intended; it surfaces missed paths in tests.
- Migration on the live database. Mitigation: backup, copy test, row-count checks.

## 6. Test plan

New `tests/api/tenancy.test.js` creates a second tenant with its own organisation, users, tickets, comments and attachments, then checks every relevant endpoint refuses access across tenants. New `tests/data/tenancy-schema.test.js` checks the triggers. New `tests/data/entitlements.test.js` checks user and organisation limits and plan assignment. New `tests/api/feature-gates.test.js` checks that plan features are enforced on the server (route prefixes in `server/app.js` FEATURE_PREFIXES). New `tests/data/workflow.test.js` checks the default and override resolver.
