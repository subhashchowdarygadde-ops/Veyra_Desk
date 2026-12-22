# Multi-tenant configurable platform: inspection and design

Status: **proposal for review. Nothing in this document is implemented yet.**
Written: 2026-12-13. Scope: the brief "Veyra as a configurable multi-tenant business work management platform".

---

## 1. What the current code assumes

Inspection of the code at commit `1993ce2`.

| Area | Current state | Why it matters for multi-tenancy |
|---|---|---|
| Tenant concept | None. No `tenant_id` anywhere (0 references). | Every company would share one database, one set of users, one set of settings. |
| "Organisation" | `organisations` table = a **client** that raises tickets with B-One support. Staff work across all organisations (`all_orgs`, `org_access`). | This is a service-desk model, not a subscribing-company model. It must be kept, but it sits one level below a tenant in the new design (see §3). |
| Products | `server/lib/domain.js:24` hardcoded list of 8 B-One products. Stored as free text in `issues.product`. | Violates the brief directly. Every company would see B-One's products. |
| Categories | `domain.js:25` hardcoded list of 8 categories, free text in `issues.category`. | Categories cannot differ per product. |
| Responsible teams | `domain.js:26` hardcoded 5 teams, free text in `issues.responsible_team`. A separate `teams` table exists for RBAC (`server/db/rbac.js`), seeded with 4 teams, linked by a trigger. Two sources of truth. | Teams must be per tenant, many-to-many with products, and routable. |
| Priorities and statuses | `domain.js:17,23` constants, enforced in `services/actions.js:81` and `api/issue-actions.js:100-103`. | Workflows must be configurable per tenant. Priority can stay global at first. |
| Routing | None. Responsible team is chosen by hand on create and edit. | The brief requires a rule engine. Nothing to extend; it is a new module. |
| Users | `users.role` is one of 7 legacy values with a CHECK constraint. One user has one role and one `org_id`. | A person can belong to several companies in the brief. Identity and membership must be separated. |
| RBAC | Global templates (`roles`, `role_permissions`), `user_roles` with scope `global / organisation / team`. | Needs a `tenant` scope level and tenant-owned custom roles. |
| Isolation | Every query uses `org_id` via `orgScope()` in `server/auth/access.js`. 81 `org_id` references in 19 server files. | Isolation is by *client organisation*, not by *company*. A second tenant would be visible to B-One staff with `all_orgs` unless every query also filters by tenant. |
| Frontend | `meta` (from `/api/meta`) returns the 8 products, 8 categories, 5 teams to every screen. 10 frontend uses of `state.meta` lists. | The frontend must read these from the tenant's configuration. |
| Navigation | Sidebar was just reduced to one Organisations entry. | Good base. Company-level items (Products, Teams) are still to be added. |
| Tests | 84 tests. Isolation tests cover client organisations only. | No test yet uses a second company, which the brief requires. |

**Summary:** the code is a well-isolated single-company service desk with clients as organisations. Making it a platform means adding a tenant layer above organisations, moving every business list from constants into tenant-owned tables, and adding a routing engine. The existing isolation discipline (server-side scope, no frontend-only filtering) is a good foundation and should be extended, not replaced.

---

## 2. Recommended model

### 2.1 Two levels

**Level 1: Veyra platform.** Platform owners only. Creates tenants (companies), sets plans and entitlements, sees platform-wide health. Cannot read a tenant's tickets by default. Any cross-tenant access is an explicit, audited, time-limited platform action (not in the first phases).

**Level 2: Tenant workspace.** One company. Owns its users, teams, products, categories, rules, workflows, roles, dashboards and settings. Its data is invisible to every other tenant.

### 2.2 Tenant and client organisation

- `tenants` = subscribing companies (Company A, B, C...).
- `organisations` (existing) = **customers of a tenant**, e.g. the clients a consulting firm supports. Each organisation gets a `tenant_id`.
- The existing B-One deployment becomes **tenant 1**. Its 8 products, 8 categories and 5 teams move into tenant-1 configuration tables. Its clients stay as organisations under tenant 1. Nothing about current behaviour changes for B-One users.

This keeps the existing service-desk behaviour intact and answers the brief's "Company A must never see Company B" at the top level.

### 2.3 Tenancy approach: decision needed (see §9, D1)

| Option | Isolation | Operations | Fit |
|---|---|---|---|
| **A. Shared database, `tenant_id` on every tenant-owned row, enforced in one scope helper and tested** (recommended) | Logical. Depends on discipline and tests; mitigated by composite foreign keys and a single query-scope function. | One migration path, one backup, one upgrade. Scales to many tenants with indexes. | Matches the current code, which already uses one scope helper. |
| B. One SQLite file per tenant | Physical. Strongest separation, easy export and deletion per company. | Many files to migrate and back up. Cross-tenant platform reporting needs a separate store. Each `sync-roles` / migration runs per file. | Good for a few large customers; awkward for many small ones. |

Recommendation: **A**, with the scope helper as the only way to read tenant data, and tests that try to cross tenants on every endpoint.

### 2.4 Users and memberships

- `users` becomes **global identity** (username, email, password, sign-in state).
- `tenant_memberships` (user_id, tenant_id, status) says which companies a person belongs to. A user can belong to several.
- The session carries an **active tenant**. A "switch workspace" action changes it; every request is checked against that membership.
- Existing `users.role` and `users.org_id` migrate to a membership in tenant 1, and to `user_roles` rows as today.

---

## 3. Proposed database relationships

```mermaid
erDiagram
  TENANTS ||--o{ TENANT_MEMBERSHIPS : has
  USERS ||--o{ TENANT_MEMBERSHIPS : belongs_to
  TENANTS ||--o{ DEPARTMENTS : has
  TENANTS ||--o{ TEAMS : has
  DEPARTMENTS ||--o{ TEAMS : groups
  TEAMS ||--o{ TEAM_MEMBERSHIPS : has
  USERS ||--o{ TEAM_MEMBERSHIPS : belongs_to
  TENANTS ||--o{ PRODUCTS : offers
  PRODUCTS ||--o{ PRODUCT_TEAMS : supported_by
  TEAMS ||--o{ PRODUCT_TEAMS : supports
  PRODUCTS ||--o{ CATEGORIES : has
  CATEGORIES ||--o{ CATEGORIES : subcategory_of
  TENANTS ||--o{ ROUTING_RULES : defines
  ROUTING_RULES }o--o| PRODUCTS : matches
  ROUTING_RULES }o--o| CATEGORIES : matches
  ROUTING_RULES }o--|| TEAMS : routes_to
  TENANTS ||--o{ ORGANISATIONS : has_customers
  ORGANISATIONS ||--o{ ISSUES : raises
  PRODUCTS ||--o{ ISSUES : concerns
  CATEGORIES ||--o{ ISSUES : classifies
  TEAMS ||--o{ ISSUES : responsible
  ISSUES ||--o{ ROUTING_DECISIONS : records
```

Key tables (all with `tenant_id` except the global identity tables):

- `tenants(id, slug, name, status, plan_id, created_at)`
- `tenant_memberships(user_id, tenant_id, status, UNIQUE(user_id, tenant_id))`
- `departments(id, tenant_id, name, active)` — optional; a tenant may have none.
- `teams` — existing table, gains `tenant_id` and `department_id` (nullable). Single source of truth; the text `responsible_team` column and the RBAC seed are removed after migration.
- `team_memberships` — existing; many per person is already supported. Gains tenant scoping through `teams`.
- `products(id, tenant_id, name, description, status: active|archived, primary_team_id, sort_order)`
- `product_teams(product_id, team_id, role: primary|supporting, UNIQUE(product_id, team_id))` — many-to-many; a team can own many products and a product can have several supporting teams.
- `categories(id, tenant_id, product_id, parent_id, name, status, sort_order)` — product-specific, with optional subcategories via `parent_id`. Same name may exist under different products.
- `routing_rules(id, tenant_id, position, product_id?, category_id?, priority?, ticket_type?, target_team_id, target_user_id?, active)` — null means "any". Fallback = a rule with all conditions null.
- `routing_decisions(id, issue_id, tenant_id, rule_id?, suggested_team_id, chosen_team_id, reason, actor_id, created_at)` — history of suggestions, overrides and handovers.
- `issues` gains `tenant_id`, `product_id`, `category_id`, `responsible_team_id` (existing text columns kept for read-only history until migrated).
- Composite foreign keys, for example `issues(tenant_id, org_id) → organisations(tenant_id, id)`, make cross-tenant links impossible at the database level.

Custom terminology per tenant: `tenant_settings(tenant_id, key, value)` with keys such as `label.product = "Service"`. The core tables stay the same; only labels change.

Entitlements: `plans(id, name, limits_json)`, `tenant_entitlements(tenant_id, key, value)`. All plan checks go through one function (`entitlements.allows(tenant, 'teams.max')`), never inline.

---

## 4. Routing engine

### 4.1 Evaluation

Input: the ticket's tenant, product, category, priority and ticket type, plus the team that is currently responsible (if any).

1. Load active `routing_rules` for the tenant, ordered by `position`.
2. Keep rules whose non-null conditions match the input.
3. Pick the **most specific** match (count of non-null conditions), ties broken by `position`.
4. If no rule matches, use the product's **primary team** (`product_teams` with role `primary`).
5. If that is missing, use the tenant **fallback team** and flag the ticket as "needs routing".
6. Return: suggested team, optional individual assignee, matched rule id, and a human-readable reason ("Product X + Category Y → Team Z").

The engine suggests. It never assigns an individual just because they are on a team. Individual assignment still requires an authorised person, and the team's workload is shown alongside the suggestion, not used to pick someone automatically.

### 4.2 Overrides and history

- The create and edit forms show the suggestion, with the reason.
- A user with `tickets.reassign` can choose another team. The choice requires no reason for routine moves, and is always written to `routing_decisions` with the actor and time.
- Escalation rules are routing rules with a trigger (for example "Critical and no response in 4 hours → product manager team"). They use the same engine, run by a scheduled check. This is a later phase.

### 4.3 What the engine needs to be testable

Pure function: `resolveRoute(rules, ticket) → decision`. No database access inside it. The database layer loads rules; tests call the function directly with rule fixtures, which covers the brief's scenarios without HTTP.

---

## 5. Ticket creation flow (new)

1. **Product** — searchable selector. Lists only the tenant's active products the user may access (server-filtered). Empty state if none.
2. **Category** — loads only categories for that product (server-filtered), with subcategories nested. Cleared automatically when the product changes.
3. **Responsible team** — the routing engine's suggestion for product + category + priority. Shows the reason. Overridable by an authorised user; the override is recorded.
4. **Assignee** (staff only, optional) — searchable, limited to members of the responsible team, or to anyone the user may assign to.
5. Remaining fields as today.

Rule: when the product changes, dependent fields are reset and refreshed. No stale category or team stays selected.

---

## 6. Navigation (proposal)

Sidebar for a tenant user:

- Dashboard
- My Work
- Tickets
- Products (admins and product managers; searchable list with archive state)
- Teams (admins and team managers)
- Organisations (for tenants that have customers; as today)
- Reports
- Milestones
- Notifications
- Settings

Company administration (Settings → Company): profile, business hours, holidays, terminology, departments, teams, products, categories, routing rules, roles. Each uses a searchable list with a detail panel, not a long scroll.

Setup wizard for a new tenant (later phase): company details → add teams → add products → add categories per product → add routing rules → invite users. Each step can be skipped; a small company can finish in three steps.

---

## 7. Existing features affected

| Feature | Impact |
|---|---|
| Ticket create / edit / search / reports / CSV export | Product, category, team become ids. Text history kept. Filters and exports must use tenant-scoped lookups. |
| `GET /api/meta` | Lists now come from the tenant. Currently global constants. |
| Organisation workspaces and picker (just built) | Gain a tenant filter. Organisation access logic is unchanged inside a tenant. |
| RBAC (steps 1-3) | `user_roles` gets a `tenant` scope. Templates stay global; custom roles become tenant-owned. `teams` is shared with the team model above. |
| Permissions shadow rules (`permissionsFromDb`) | Must become tenant-aware before any route uses them. |
| Milestones and recognition categories | Milestone categories are global constants today; recognition categories are already DB rows. Both become tenant-scoped. |
| Notifications, email templates, audit log | Need `tenant_id`. Audit entries must record tenant. |
| Attachments | Storage path and access check must include tenant. |
| Seed and demo data | Seed becomes "tenant 1 = B-One demo" plus a second demo tenant for isolation tests. |
| Existing 84 tests | Most keep working in tenant 1. New tests required (see §8). |

---

## 8. Tests required before any phase is called done

Each item must be an automated test that actually runs (not a description):

1. Two tenants with completely different products. Each sees only its own, in the API and the UI payloads.
2. The same category name under two products, and under two tenants, stays separate.
3. One team responsible for several products.
4. One product supported by several teams (primary + supporting).
5. Adding a product through the API makes it available to the create form without a code change.
6. Adding a category through the API makes it available for that product only.
7. Automatic team suggestion: exact match, product-level fallback, tenant fallback, and "no rule" case.
8. Manual reassignment by an authorised user is recorded; an unauthorised user is refused (403) and nothing changes.
9. A user in several teams sees the work of each team they belong to, not others.
10. A small tenant with no departments works end to end.
11. Cross-tenant attempts refused on every relevant endpoint: read, create, update, search, export, attachment download, product and team lookup, routing rule edit. Each attempt returns 404 (not 403) so existence is not revealed.
12. A product or team id from another tenant cannot be used in a ticket, a rule or a membership (composite foreign keys and API checks).

---

## 9. Decisions needed from you

| # | Decision | Recommendation |
|---|---|---|
| D1 | Tenancy: shared database with `tenant_id` (A), or one database file per tenant (B)? | A |
| D2 | Confirm the model in §2.2: existing "organisations" stay as customers inside a tenant, and B-One becomes tenant 1. | Yes |
| D3 | Billing and payments: out of scope for now, with only entitlements designed? Payment providers are paid external services. | Out of scope; entitlements only |
| D4 | Terminology: start with "Product" and add the per-tenant label setting in a later phase? | Yes |
| D5 | Priority and status: keep global for now, configurable workflows in a later phase? | Yes |
| D6 | Phase order: the build order in §10 is proposed. Start Phase 1 now? | Start after you review this document |

---

## 10. Incremental plan

Each phase ships working, tested software, and leaves B-One's current behaviour unchanged.

| Phase | Content | Done when |
|---|---|---|
| **0. Decisions** | Answer §9. | Decisions recorded in this document. |
| **1. Tenant foundation** | `tenants`, `tenant_memberships`, `tenant_id` on tenant-owned tables; B-One migrated to tenant 1; single scope helper used by every query; session carries active tenant. | Existing 84 tests pass; new cross-tenant tests (§8 items 1, 11) pass. |
| **2. Business configuration** | `products`, `categories`, `product_teams`, teams made tenant-scoped; text columns migrated to ids; `/api/meta` reads from tenant; admin screens for products, categories, teams (searchable). | §8 items 2-6 pass; B-One screens unchanged for users. |
| **3. Dynamic ticket form** | Product → category → team selector flow with dependent resets. | §8 item 5, 6 in the UI; browser check added. |
| **4. Routing engine** | `routing_rules`, `resolveRoute` as a pure function, suggestion in the form, manual override with history. | §8 items 7, 8 pass, with unit tests on `resolveRoute`. |
| **5. Company administration** | Settings → Company, terminology, departments (optional), roles per tenant. | Tenant admin can configure all of §6 without developer help. |
| **6. Platform level and wizard** | Platform owner area, tenant onboarding wizard, plan entitlements applied to limits. | Platform owner can create tenant 2 and it works in isolation. |
| **7. Escalation and workflows** | Escalation rules, configurable statuses per tenant. | Later; needs its own design. |

Estimated effort (rough, for planning only): Phase 1 is the largest and riskiest, because it touches every query. Phases 2-4 are mostly new tables and screens.

---

## 11. Risks

- **Scope leak.** Any query that forgets the tenant filter exposes data. Mitigation: one scope helper, a lint-style test that searches for `FROM issues` / `FROM organisations` etc. without the helper, and cross-tenant tests on every endpoint.
- **Migration of live data.** The live database has 18 issues and 11 users in B-One. Migration must be run on a copy first, with a backup, and verified (counts, sign-in, a ticket round trip) before touching `data/`.
- **Identity change.** Moving users to global identity with memberships affects sign-in and sessions. Needs its own tests and a careful rollout.
- **Overbuilding.** The brief asks for many features. Phases 1-4 deliver the core; the rest should wait for real customers.
- **Shared-database performance** with many tenants: indexes on `(tenant_id, …)` on every hot table, added in Phase 1.

---

## 12. What this document does not do

- It does not change any code, schema or data.
- It does not claim that any part of the brief is implemented.
- It does not design billing or payments (see D3).
