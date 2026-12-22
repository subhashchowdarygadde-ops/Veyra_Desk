# Veyra Control Centre, Engineering Console and Veyra as a first-class tenant

Status: **proposal for review. Nothing in this document is implemented.**
Written: 2026-12-13. Builds on `docs/MULTI_TENANT_DESIGN.md`, which has open decisions D1-D6. Where this document depends on those decisions, it says so.

---

## 1. Three experiences and one engineering surface

| Experience | Who uses it | What it is | Tenant context |
|---|---|---|---|
| **Veyra Workspace** | Veyra's own employees | The normal company workspace (tickets, products, teams, milestones, recognition, reports) for Veyra's internal work. | Tenant "Veyra" (a normal tenant, see §3). |
| **Customer Workspace** | Each subscribing company's employees | The same workspace modules, configured by that company. | Its own tenant. Never another. |
| **Veyra Control Centre** | Authorised Veyra administrators, support, account managers | Customer directory, subscriptions, onboarding, platform health, access management, audit. | Platform level. Reads tenant *metadata* on demand. Does not read tenant *business content*. |
| **Engineering Console** | Authorised Veyra engineers | Technical investigation of one customer and environment at a time, platform incidents, deployments, controlled diagnostics. | Platform level plus an explicitly selected tenant and environment, with a visible context banner. |

The first two are **the same application modules** running under different tenants. The last two are **platform-level applications** that share the same backend services but use separate API prefixes, separate roles and separate audit streams.

Veyra does not build a second ticket engine. The internal ticket, the customer ticket and the technical incident are different *record types* that reuse the same workflow services, but they have different owners, permissions and visibility (see §6).

---

## 2. What exists today and what must change

From `docs/MULTI_TENANT_DESIGN.md` §1, plus what has been added since:

| Today | Problem for this brief |
|---|---|
| One database, one implicit tenant (B-One). | Veyra needs its own tenant record and must not be the implicit default for everything. |
| Staff with `all_orgs = 1` (and every administrator) can see every client organisation's tickets. | **Conflicts with the brief:** "Veyra employees must not automatically receive unrestricted access to customer data merely because they work for the platform provider." This is the most important behaviour change. It needs decision C1 below. |
| Administrators hold all ticket actions (decision D1 revised). | For a SaaS platform, administrators of Veyra must not hold customer ticket content by default. Decision C2. |
| `users.role` is one of seven legacy values. | Replaced by memberships and roles per tenant and per platform (see §5). |
| No environments, no versions, no incidents, no platform audit beyond the per-ticket audit log. | All new. |
| `/api/meta` returns the same product, category and team lists to everyone. | Must come from the tenant (multi-tenant design, Phase 2). |

---

## 3. Veyra as a first-class tenant

- Veyra is tenant **"veyra-internal"**, created like any customer. Its employees have ordinary memberships in that tenant, with their own teams, departments, products and categories. Examples such as Platform Engineering, Customer Experience, Infrastructure and Product Development are **configuration data in that tenant**, created by Veyra's own administrators through the same screens customers use. Nothing about them is hardcoded.
- Veyra's internal products (for example, "Veyra Platform", "Veyra Billing") are products of tenant "veyra-internal". Veyra's customers do not see them, and their configuration is not visible in any customer tenant.
- Veyra's internal work (its own tickets, milestones, recognition) lives in tenant "veyra-internal" and follows the same rules as any tenant's internal work: it is visible only to people with a membership in that tenant and the permissions granted there.
- **Veyra as a provider** (the people who run the platform) is separate from **Veyra as a tenant** (the people who work at Veyra). A person can be both, but the two grants are independent. Holding a platform role gives no access to any tenant's business content (see §5).
- The current B-One deployment is tenant 1 (multi-tenant design, D2). Whether that tenant *is* "veyra-internal" or a separate tenant is decision C3.

---

## 4. Four kinds of work item

They must never be mixed. Each has its own table or record type, its own owner field, its own permission set and its own workflow configuration.

| Kind | Example | Lives in | Visible to | Owner |
|---|---|---|---|---|
| **Internal business ticket** | A Veyra employee asks HR for a laptop; an engineer reports a bug in an internal tool. | Tenant "veyra-internal" (or any customer tenant, for its own staff). | Members of that tenant with the right permission. Never customers. | Responsible team of that tenant. |
| **Customer business ticket** | A customer's user reports a fault in the customer's own product. | The customer's tenant. | Customer users (their organisation only) and the customer's staff. Veyra's support staff only with a granted, audited scope (see §5.3). | Customer's responsible team. |
| **Veyra technical incident** | Platform outage, failed deployment, a defect affecting several customers, an integration failure. | Platform-level incident store, linked to affected tenants and environments. | Veyra engineers and incident managers. Customers only receive a separate, approved status message. | Veyra engineering team and technical owner. |
| **Customer-facing support communication** | Status update or resolution note sent to a customer about its ticket or incident. | The customer's tenant (as a message on the customer ticket, or a notice). | The customer. | Veyra support, approved before sending. |

Rules:
- An internal Veyra note on an incident must never appear in a customer ticket or customer notice unless someone deliberately publishes it as a customer-facing message (a separate action, audited).
- A technical incident may link to many customer tickets. Closing the incident does not close the customer tickets automatically; each customer message is separate.
- A customer must never see another customer's incident, Veyra's internal discussions, employee milestones, or other tenants' names.

---

## 5. Access model

### 5.1 Two planes

- **Platform plane:** Veyra's own staff, acting on platform metadata (tenant list, plans, environment health, deployment history, configuration *summary*, audit trail, incident store). Roles are platform roles.
- **Tenant plane:** a person acting inside one tenant (its employees and customers). Roles are tenant roles, and every row carries `tenant_id`.

A platform role never implies tenant-content access. Tenant content (tickets, notes, attachments, milestones, appreciation, personal records) is reachable from the platform plane only through a **Customer Access Grant** (§5.3).

### 5.2 Platform roles

| Role | Can | Cannot |
|---|---|---|
| Platform owner | Everything at platform level, including platform role assignment. Break-glass procedures are defined by the owner. | Read tenant content without a grant, even as owner. |
| Platform administrator | Create and suspend tenants, manage plans and entitlements, manage platform settings, view platform health and audit. | Read tenant content. |
| Account manager | View customer directory, subscription, onboarding status, contacts, usage summary. Create onboarding tasks. | Change technical configuration. Read tenant content. |
| Platform support | View customer directory summary, tenant configuration *metadata* (names, counts, status), support history. Raise and work technical incidents and customer communications. | Read tenant content. Change configuration. Impersonate. |
| Platform engineer | Engineering Console: environment and version info, feature flags, integration status, incidents, deployments. Read configuration *metadata* for the selected tenant. | Read tenant content without a grant. Change tenant configuration without a change record. |
| Platform auditor | Read-only access to audit and security records across tenants. | Anything that changes data. |

Roles are granular permissions (for example `tenant.read_metadata`, `tenant.suspend`, `incident.create`, `grant.request`, `grant.approve`), not hardcoded screens. The existing permission catalogue (`server/auth/permissions.js`) is the place to extend.

### 5.3 Customer Access Grants (for troubleshooting customer content)

Access to a customer's business content by a Veyra employee requires a **grant**:

- **Purpose** (required): troubleshooting incident X, or support ticket Y.
- **Scope**: one tenant, optionally narrowed to one environment, one product, or one ticket.
- **Duration**: time-limited, default 4 hours, maximum 72 hours. Expiry is enforced by the server, not the UI.
- **Approval**: requested by an engineer or support employee, approved by a second person with the grant-approval permission, and by the customer's administrator where the contract requires it (decision C5).
- **Read-only by default.** Any write under a grant requires an explicit write grant.
- **Every read and write under a grant is audited** with grant id, actor, record id and time.
- **Revocable** by the customer's administrator and by the platform owner at any time.

No impersonation of customer users. Engineers see what a grant exposes, not what a customer user sees (decision C4).

### 5.4 Tenant roles

Customer administrators, managers and employees use the tenant roles already designed (RBAC steps 1–3), with one change: tenant roles are stored per tenant and can be customised per tenant. Veyra's own employees have tenant roles inside "veyra-internal" and no tenant role anywhere else.

### 5.5 Enforcement points

- Every API route declares its plane (platform or tenant) and its permission. The router refuses a request whose plane does not match the session.
- Tenant-plane queries go through one tenant-scoped repository. Platform-plane queries never read tenant business tables; they read metadata views.
- Grant checks happen in the same repository layer, so no route can bypass them.
- Row-level security is not available in SQLite. The equivalent is the repository layer plus composite foreign keys plus tests that try to cross tenants on every endpoint (see §10).

---

## 6. Data architecture

Five logical groups. Each table belongs to exactly one group, and that group determines its tenant rule.

| Group | Examples | Tenant rule | Access |
|---|---|---|---|
| **1. Platform entities** | `platform_users`, `platform_roles`, `tenants` (registry), `plans`, `platform_settings`, `environments` (registry of deployments) | No tenant_id. | Platform plane. |
| **2. Tenant business entities** | `organisations` (customers of a tenant), `issues`, `comments`, `attachments`, `employee_milestones`, `appreciations`, `notifications`, `incidents` (customer-facing copy only) | `tenant_id` NOT NULL on every row, composite foreign keys. | Tenant plane, or platform plane through a grant. |
| **3. Tenant configuration** | `products`, `categories`, `teams`, `departments`, `routing_rules`, `workflows`, `custom_fields`, `tenant_roles`, `tenant_settings`, `tenant_terminology` | `tenant_id` NOT NULL. Configuration rows carry `version` and `updated_by`. | Tenant admins. Platform engineers read a *summary* view for the selected tenant. |
| **4. Platform operational metadata** | `environments`, `deployments`, `app_versions`, `feature_flags`, `integration_status`, `health_checks`, `usage_daily` (counts only) | Has `tenant_id` where it is per tenant. Contains no business content. | Platform plane. |
| **5. Audit and security** | `audit_log` (extended with tenant_id, plane, actor type), `grants`, `grant_events`, `configuration_history`, `privileged_actions`, `login_events` | Append-only. Tenant_id where applicable. | Auditors and owners. Customers see their own tenant's relevant entries. |

Important points:
- **Permanent tenant ID**: a generated, never-reused identifier (for example `t_` plus 12 random characters). Slugs and names can change; ids do not.
- **Shared database first** (D1 in the multi-tenant design). The migration path to a database per tenant is kept by never letting tables reference another tenant's rows and by keeping group 1 separate from groups 2-3.
- **Indexes**: every group 2 and 3 table gets `(tenant_id, …)` indexes on its hot queries.
- **Transactions**: configuration changes and their history rows are written in one transaction.
- **Secrets**: never stored in these tables in clear text. Integration credentials live in a secrets store with references only (see §8).

---

## 7. Customer directory, profile and configuration registry

### 7.1 Directory fields (per tenant)

Unique tenant id, legal name, display name, industry, status (trial, active, suspended, closed), plan, onboarding status (not started, in progress, live), account owner (platform account manager), customer administrator contacts, created date, environments (list with status), usage summary (users, open tickets, storage). Searchable and paged from the start. A customer can be found by id, name or contact in under 300 ms with 10,000 tenants (index requirement; to be verified by a test with generated data).

### 7.2 Profile tabs

| Tab | Shows | Source |
|---|---|---|
| Overview | Status, plan, onboarding, owner, environments, health summary | Groups 1, 4 |
| Business Structure | Departments, teams, hierarchy | Group 3 summary |
| Products and Services | Products, categories count, primary team per product | Group 3 summary |
| Teams and Responsibilities | Teams, managers, membership counts, routing rule count | Group 3 summary |
| Users and Permissions | User counts by tenant role, deactivated users, admins | Group 3 metadata; names only where the platform role allows it |
| Environments | Production, staging, sandbox: version, feature flags, health | Group 4 |
| Configurations | Feature switches, integration status, terminology | Group 3 summary and group 4 |
| Subscription and Usage | Plan, entitlements, limits, usage against limits | Group 1, group 4 counts |
| Support History | Platform support records for this tenant (§8) | Group 2-style incident records |
| Audit Logs | Platform and configuration changes for this tenant | Group 5 |

Every tab shows the tenant name and id in the heading. Business content is not on any of these tabs; a grant is needed to see it, and then it opens in the Engineering Console with the grant banner (§8.4).

### 7.3 Configuration registry

- Each product, team, category, rule, workflow and custom field is a **separate record per tenant**. Two tenants with a product named "Reporting" have two unrelated rows. Nothing is merged by name. Matching by name is never used for linking.
- Relationships are explicit foreign keys: product → categories; product → product_teams (primary or supporting); team → memberships; routing_rule → product/category/team.
- **Configuration history**: each change writes a `configuration_history` row: tenant id, entity type, entity id, field, old value, new value, changed_by, changed_at, reason (optional, required for some entity types), and the customer-affected flag. Old values are copied as JSON snapshots so later renames do not lose meaning.

---

## 8. Engineering Console and technical records

### 8.1 Context selection

1. The engineer chooses a **tenant** (search by id or name) and an **environment** (production, staging, sandbox).
2. Every screen shows a fixed banner: `TENANT  Customer name · t_ab12cd34 · PRODUCTION`. The banner turns a warning colour for production.
3. Sensitive operations (changing a feature flag, starting a grant, changing an integration) show a confirmation that repeats the tenant name and environment, and require a reason.
4. Switching tenant clears all customer-specific data from the screen and writes an audit entry.

### 8.2 Technical view for a tenant and environment

Shows: tenant name and id; environment; application version and build date; enabled features (flags with change history); product and module configuration (summary); responsible teams; integration status (connected, failing, last success, last error code only, no credentials); recent configuration changes (from §7.3); technical incidents linked to this tenant; relevant deployments in the last 30 days.

### 8.3 Issue classification

Every investigation is classified as one of:

1. **Platform-wide**: affects several tenants or the platform itself (for example, a failing shared service).
2. **Customer-specific configuration**: caused by how one tenant is configured.
3. **Customer-specific integration**: caused by an external system used by one tenant.
4. **Application defect**: a bug in Veyra code, reproducible for one or more tenants.
5. **Infrastructure or deployment**: caused by hosting, a deployment or an environment problem.

The incident form requires the class and shows **affected tenant count** and **affected environment list**, so an engineer can see at a glance whether an issue affects one customer or many. Where possible, the count is computed from the health and configuration metadata, not from customer content.

### 8.4 Technical incident record

| Field | Notes |
|---|---|
| Incident id | Permanent, for example `INC-0001`, separate from customer ticket keys (`ISS-`). |
| Tenant(s) and environment(s) | One or more. Empty for platform-wide issues, which then list the affected services. |
| Affected product or module | From the platform's module list, not from tenant configuration. |
| Issue class | §8.3. |
| Severity | Critical, high, medium, low, with a defined response target per severity. |
| Assigned engineering team | Veyra's own team (tenant "veyra-internal" teams), not a customer team. |
| Technical owner | One engineer, required before "investigating". |
| Investigation notes | Internal only. Never visible to customers. |
| Root cause | Required before "resolved". |
| Resolution | Summary; can be published to customers as a separate, approved message. |
| Related change | Link to deployment id or configuration change id from `configuration_history`. |
| Customer messages | Each message is a separate record, approved by support, sent to the tenant's contacts. |

Permissions: engineers create and work incidents; support creates and comments; only the technical owner or an incident manager resolves; publishing a customer message needs the support-approval permission. Incident records are group 2 for their customer messages and group 5 for their history.

### 8.5 Deployment and operational history

Deployments are platform records (group 4): version, time, environments affected, tenants affected by a staged rollout, rollback status. Visible in the Control Centre and the console. No secrets or host addresses are shown.

---

## 9. Navigation

### Veyra Workspace and Customer Workspace
As already proposed in the multi-tenant design (Dashboard, My Work, Tickets, Products, Teams, Organisations, Reports, Milestones, Notifications, Settings). The Workspace shows the active tenant name in the header. Veyra's employees see the same navigation.

### Veyra Control Centre (sidebar)
Platform Overview · Customers · Customer Users · Subscriptions and Plans · Configurations · Support · Environments · Platform Health · Access Management · Audit Logs · Usage Analytics · Platform Settings.

Customers is a searchable directory. Opening a customer opens its profile with the tabs in §7.2. "Customer Users" lists users by tenant with names only, and is available only to roles with `tenant.read_users`.

### Engineering Console (sidebar)
Context (tenant and environment picker, always visible) · Technical View · Incidents · Deployments · Access Grants · Feature Flags · Integrations · Platform Health.

Each console screen repeats the tenant banner at the top.

---

## 10. Security and test plan

Each test must be automated and actually executed before a phase is called done. The list is the minimum:

1. A customer user of tenant A cannot read, list, search, export or download any record of tenant B (API and UI payloads).
2. A platform administrator without a grant receives 404 (not 403) for every tenant-content endpoint.
3. A platform engineer with an active grant reads only the scoped tenant and scope; reads outside the scope are refused.
4. An expired grant is refused on the next request, without a restart.
5. A grant cannot be approved by the person who requested it.
6. Every grant read and write appears in the audit log with the grant id.
7. Configuration changes produce a configuration_history row with old and new values; a failed change writes nothing.
8. Two tenants with products of the same name keep separate records and histories.
9. Incident internal notes never appear in a customer message or customer API response.
10. A customer can see its own published incident messages only, never another tenant's, and never internal notes.
11. Veyra employees in tenant "veyra-internal" cannot see customer tenants' tickets without a grant, even if they are platform administrators.
12. Secrets and integration credentials do not appear in API responses, logs, audit entries or exports (a test scans responses and log output for known secret patterns).
13. The directory search returns the correct tenant among 10,000 generated tenants (performance test, to be run before the Control Centre is called complete).
14. The tenant banner is present on every console screen (browser check).
15. Suspended tenants cannot sign in; their data is retained and not visible to customers.

---

## 11. Migration strategy

1. Keep the existing B-One data working as it does today until Phase 1 of the multi-tenant design is complete.
2. Create the platform group (group 1) and the tenant registry first, with tenant 1 linked to the existing data. No behaviour change for B-One users.
3. Move `all_orgs` access from "every staff member" to explicit tenant memberships and grants (C1). This is the only step that changes what existing users see, so it is done last, after the grant and approval workflow is tested, and announced to B-One's administrators first.
4. Add incidents, environments and deployments as new tables. Nothing existing depends on them.
5. Every migration runs first on a copy of the live database, with a backup, with verification (row counts, sign-in, one ticket round trip) before `data/` is touched.

---

## 12. Prioritised implementation plan

These phases extend the multi-tenant plan (its phases 0-7). Phases below are numbered after it.

| Phase | Content | Done when |
|---|---|---|
| **M0. Decisions** | Answer §13. | Recorded here. |
| **M1. Platform plane and tenant registry** | Platform users and roles, tenant registry with permanent ids, tenant 1 linked, plane check on every route, audit extended with tenant and plane. | Tests 1, 2, 15 pass. |
| **M2. Customer directory and profile (read-only)** | Directory with search and paging, profile tabs using metadata only. | Test 13 passes; no tenant business content on any tab. |
| **M3. Grants** | Request, approve, expire, revoke, audit; read-only grants. | Tests 3-6 pass. |
| **M4. Configuration history and registry** | `configuration_history`, old and new values, customer-affected flag; products and teams per tenant (from the multi-tenant Phase 2). | Tests 7, 8 pass. |
| **M5. Engineering Console** | Context picker and banner, technical view, deployments, feature flags (with history). | Test 14 passes. |
| **M6. Incidents** | Incident records, classification, affected-tenant count, customer messages with approval. | Tests 9, 10 pass. |
| **M7. Subscriptions and usage** | Plans, entitlements, limits, usage analytics from counts only. | Limits enforced in one place; tested. |
| **M8. Platform health** | Health checks, integration status with no credentials, alerts. | Secret scan test (12) passes. |
| **M9. Veyra as tenant** | Tenant "veyra-internal" set up with its own departments, teams, products and workflows through normal admin screens; internal tickets and milestones verified. | Test 11 passes. |

Phases M1-M3 must come before any Control Centre screen that shows tenant data. M5-M6 depend on M3.

Honest scale note: M1-M3 and M9 touch every query and the access model. They are the riskiest parts and the ones most likely to need rework after review.

---

## 13. Decisions needed

| # | Decision | Recommendation |
|---|---|---|
| **C1** | Remove "all staff see all client organisations" (`all_orgs`) for Veyra employees, and move all tenant access to explicit memberships and grants? This changes what existing B-One staff see. | Yes, after M3, announced first. |
| **C2** | Do platform administrators hold customer ticket actions at all? Today administrators hold every ticket action (D1 revised). | No. Platform administrators hold configuration and metadata rights only. Tenant administrators of the tenant that owns the data keep ticket actions inside that tenant. |
| **C3** | Is the current B-One deployment tenant 1 *and* "veyra-internal", or two separate tenants? | Two tenants: the current service-desk data stays as tenant 1 for B-One's customers, and "veyra-internal" is created for Veyra's own staff. The two have no shared data. |
| **C4** | Impersonation of customer users: allowed, or never? | Never. Engineers use grants instead. |
| **C5** | Customer approval for content access: required always, required per contract, or never? | Required for any write and for any read that includes attachments or personal data. Read-only troubleshooting of configuration needs no customer approval. Confirm against your customer contracts. |
| **C6** | Grant durations: default 4 hours, maximum 72 hours. | Accept. |
| **C7** | Incident severity response targets. | To be set by Veyra's support lead; placeholders in the schema only. |
| **C8** | Which environments exist for Veyra's SaaS today (production, staging, sandbox)? | Needed to build the environments registry; the design assumes these three. |
| **C9** | Scale target for the first release of the directory: how many tenants? | Design for 10,000; build and test for 1,000 first. |

Decisions from the multi-tenant design (D1 tenancy model, D2 B-One as tenant 1, D3 billing out of scope, D4 terminology, D5 global priorities and statuses) still apply and are not repeated here.

---

## 14. Documentation map (to be maintained as code is added)

A map for developers, to be kept current. Entries for code that does not exist yet are marked *planned*.

| Concern | Location today | Planned |
|---|---|---|
| Permission catalogue and role templates | `server/auth/permissions.js`, `config/roles.js`, `docs/PERMISSIONS.md` | Platform permissions added here |
| Organisation (client) access rules | `server/auth/access.js` | Replaced by tenant-scoped repository (multi-tenant Phase 1) |
| RBAC tables and sync | `server/db/rbac.js`, `scripts/sync-roles.js` | Tenant-scoped roles |
| Ticket workflows and actions | `server/services/actions.js`, `server/api/issue-actions.js` | Per-tenant workflows (later) |
| Organisation workspaces | `server/services/workspace.js`, `server/api/workspaces.js` | Tenant-scoped |
| Audit log | `server/services/actions.js` `audit()`, `audit_log` table | Extended with tenant and plane |
| Customer administration APIs | `server/api/admin.js` | *planned*: `server/api/control/` for platform, `server/api/tenant/` for tenant administration |
| Platform administration APIs | — | *planned*: `server/api/control/` |
| Tenant registry and tenant context | — | *planned*: `server/tenancy/` |
| Customer data repositories | Direct SQL in route handlers (known gap, Phase B of the earlier audit) | *planned*: `server/repos/` (tenant-scoped) |
| Grants and access enforcement | — | *planned*: `server/access/grants.js`, `server/access/enforce.js` |
| Configuration history | — | *planned*: `server/services/config-history.js` |
| Routing engine | — | *planned*: `server/services/routing.js` (pure function) |
| Incidents | — | *planned*: `server/services/incidents.js`, `server/api/engineering/` |
| Engineering Console UI | — | *planned*: `public/console/` |
| Control Centre UI | — | *planned*: `public/control/` |
| Customer Workspace UI | `public/pages/`, `public/features/` | Unchanged; tenant banner added |

---

## 15. Risks

- **Access-model change breaks existing staff workflows** (C1). Mitigation: M3 before any change; announce; keep an escape hatch only through a grant, never through a role.
- **Leakage between tenants or between internal and customer records.** Mitigation: repositories, plane checks, tests 1, 9, 10, 11.
- **Engineers working in the wrong customer context.** Mitigation: banner, confirmation, audit, reason on sensitive actions.
- **Audit volume at scale.** Mitigation: append-only table with indexes on tenant and time; retention settings per plan (M7).
- **Scope growth.** Thirteen Control Centre modules, a console and grants are a large product. Mitigation: M1-M3 deliver the foundation; later modules only after real customers ask for them.
- **Compliance.** Customer data, personal data and possibly regulated financial data. Access logging, grants and retention need review by Veyra's privacy and security owners before commercial launch. This document is not legal advice.

---

## 16. What this document does not do

- It changes no code, schema or data.
- It does not claim that any Control Centre, console, grant or incident feature exists or has been tested.
- It does not set incident response targets, retention periods or contractual approval rules; those are decisions (C5, C7) for Veyra's management.
