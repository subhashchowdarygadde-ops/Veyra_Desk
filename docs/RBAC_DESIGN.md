# Roles, Permissions, Teams and Access Scope — Design

Status: **partly implemented.** Section 1a describes the code as it is now. The rest of the document is the design and the history of its steps; where it differs from 1a, 1a is current.

## 1a. Implemented model (current)

- **Account type** (`users.role`, `server/db/schema/core.js`): `administrator`, `team_lead`, `staff`, `client`. Account types decide the live backend checks (`isAdmin`, `canLead`, `isStaff`, client scope). No value is a team name.
- **Permission template** (`user_roles`): administrators, team leads and clients carry the template for their account type (`ACCOUNT_ROLE_TEMPLATE` in `server/auth/permissions.js`). Staff carry one template chosen explicitly (`assignStaffTemplate` in `server/db/rbac.js`), from `STAFF_TEMPLATE_KEYS`: every template that is neither an account nor a client template. Changing the account type removes the staff template.
- **Teams**: tenant-owned rows in `teams` (names are configured per tenant). No code names a team; no role implies one.
- **Memberships** (`team_memberships`): managed explicitly by `server/services/memberships.js`. A person may belong to several teams, and may belong to none. A role change never adds or removes one. Removal is refused while the person is the assignee of an open ticket in that team.
- **Tickets**: `issues.responsible_team` is a text snapshot of the team name, and NULL when the ticket is unassigned. `responsible_team_id` is kept by triggers.
- **Migration**: `server/db/role-migration.js` rebuilds `users` (team-named roles become `staff`, their templates are kept) and `issues` (empty-string team becomes NULL), once, through `server/db/rebuild.js`.
- **Not yet enforced**: the database-backed permission engine (`permissionsFromDb`) reads the staff template but no route uses it yet (section 1 and step 3 below).

## 1. Previous state (before the role and team rebuild, kept for history)

- `users.role` was a single text column with seven values: `administrator`, `team_lead`, `support`, `product`, `advisory`, `implementation`, `client`. The last four were team names used as roles.
- Access is decided by three helpers: `isStaff`, `isAdmin`, `canLead`, plus `ACCESS` in `server/app.js`. About 35 call sites in `server/api.js`, `server/recognition.js`, `server/reports.js` and `server/access.js` test the role directly.
- Staff access to client organisations is stored in `org_access` (with `users.all_orgs` as an override). Clients are bound to one `org_id`.
- Teams existed only as text (`issues.responsible_team`) before step 2. Section 1a describes the tables that exist now.
- Ticket-level access: an issue is visible to staff if it is in an accessible organisation. Team membership does not restrict tickets today.

## 2. Concepts, modelled separately

| Concept | Answers | Stored in |
|---|---|---|
| **Permission** | What action is allowed? | Catalogue in code (`server/permissions.js`) |
| **Role** | Which set of permissions? | `roles` + `role_permissions` (seeded from `config/roles.js`) |
| **Role assignment** | Which role, where? | `user_roles` (user, role, scope) |
| **Team membership** | Which teams does the person take part in? | `team_memberships` (many per user, one primary) |
| **Team management** | Which teams does a manager oversee? | `team_managers` |
| **Reporting line** | Who manages whom? (informational, optional) | `users.manager_id` (not used for access) |
| **Access scope** | Which organisations, teams, and tickets can this person see? | Derived by the permission engine from the rows above |

Rules that follow from this separation:
- Having a role never grants access to data on its own. The role says *what*; scope says *where*.
- Team membership never grants access to the team's tickets on its own. It must be combined with a role that carries a team-level view permission.
- Reporting lines never grant access. A manager sees a report line's data only through a team or organisation scope.

## 3. Database design

All new tables use `INTEGER PRIMARY KEY` and `TEXT` ISO timestamps, matching the existing schema.

```
roles(id, key UNIQUE, name, description, is_template, active, created_at, updated_at)
role_permissions(role_id, permission_key, PRIMARY KEY(role_id, permission_key))
user_roles(id, user_id -> users, role_id -> roles,
           scope_type CHECK IN ('global','organisation','team'),
           scope_id NULL (org id or team id; NULL for global),
           granted_by, granted_at, revoked_at NULL,
           UNIQUE(user_id, role_id, scope_type, scope_id))

teams(id, key UNIQUE, name, active, created_at)
team_memberships(id, user_id -> users, team_id -> teams,
                 is_primary INTEGER 0/1, added_by, added_at, removed_at NULL,
                 UNIQUE(user_id, team_id))
  -- at most one primary team per user:
  CREATE UNIQUE INDEX uq_primary_team ON team_memberships(user_id)
    WHERE is_primary = 1 AND removed_at IS NULL
team_managers(team_id -> teams, user_id -> users, granted_by, granted_at, revoked_at NULL,
              PRIMARY KEY(team_id, user_id))

membership_history(id, user_id, team_id, action CHECK IN ('add','remove','set_primary'),
                   actor_id, reason, at)
role_history(id, role_id, action, actor_id, detail JSON, at)
```

Existing tables are unchanged except:
- `issues.responsible_team` stays as text in Phase 1 for compatibility. A later step will change it to `team_id`.
- `users.role` stays during the transition. It is kept in sync with the primary role and removed only at the end (see §8).

## 4. Permission catalogue (Phase 1)

Permissions are granular and named by resource and action. The catalogue is in code so every permission used by the engine is known and tested.

Ticket: `tickets.view.own` (assigned or collaborating or following), `tickets.view.team`, `tickets.view.org`, `tickets.create`, `tickets.edit`, `tickets.assign`, `tickets.reassign`, `tickets.set_priority`, `tickets.set_status`, `tickets.note.internal`, `tickets.reply.client`, `tickets.collaborators.manage`, `tickets.escalate`, `tickets.close`, `tickets.reopen`, `tickets.review_resolution`.

Organisation and client: `org.view`, `org.manage_users` (client admin, own org only), `org.settings`.

Team and admin: `teams.view`, `teams.manage_members`, `teams.manage_managers`, `users.manage`, `roles.manage`, `audit.view`, `system.config`.

Reporting and people: `reports.view.team`, `reports.view.org`, `reports.export`, `milestones.own`, `milestones.review`, `recognition.review`, `achievements.approve`.

The catalogue is a closed list in code. Adding a permission needs a code change and a test (by design). Adding a role does not.

## 5. Starter role templates (editable, not permanent)

Each role in `config/roles.js` is marked `isTemplate: true`. On startup the app seeds any missing template roles. Changing a template in config updates the role only when `npm run sync-roles` is run, so an edited production role is never overwritten silently.

| Role | Intended for | Key permissions (summary) |
|---|---|---|
| Support Engineer | Day-to-day ticket handling | own tickets: create, edit, internal notes, client replies, collaborators, milestones; and, as today, assign, reassign, priority, status, escalate, close, reopen, review resolution (decision A) |
| Senior Support Engineer | Experienced engineer | Support Engineer + team view (`tickets.view.team`); same ticket actions as Support Engineer for now |
| Team Leader | Leads one or more teams | team view, assign within team, review team milestones, team reports |
| Team Manager | Accountable for team outcomes | Team Leader + manage team members and managers within scope, export team reports |
| System Administrator | Platform configuration and all ticket work | users.manage, roles.manage, teams.manage_*, audit.view, system.config, plus every ticket action, tickets.view.org and milestones.own (decision D1, revised: administrators can do everything on tickets, including their own milestones) |
| Client User | Raises and follows own org's requests | org-scoped: view own org's tickets, create, reply |
| Client Administrator | Manages own organisation | Client User + org.manage_users (own org only) |
| Client Manager | Oversees own organisation's service | Client User + org-level reports and achievement review for own org |

Future roles (Senior Manager, Department Head, specialist roles) are added as new rows, with no structural change.

## 6. Scope and access rules

A staff user's access is the union of their role assignments, each limited by its scope.

**Organisation access.** Global-scope roles see all organisations. Organisation-scope roles see the organisations listed. `org_access` and `users.all_orgs` are migrated into organisation-scope `user_roles`, and the old checks are then retired.

**Team access.** A team-scope role applies to the teams named in `scope_id`. For team managers, the scope comes from `team_managers`.

**Ticket visibility** (the central rule; evaluated in one function, `canViewIssue`):

A staff user can view an issue when **all** of these hold:
1. The issue's organisation is in their organisation scope.
2. At least one of the following holds:
   - they are the primary assignee, a collaborator or a follower (`tickets.view.own`), or
   - the issue's responsible team is one of their teams **and** they hold `tickets.view.team`, or
   - they manage the issue's responsible team (`team_managers`), or
   - they hold `tickets.view.org` within the issue's organisation.

Team membership alone never satisfies rule 2. A member without `tickets.view.team` sees only their own tickets.

**Client access.** A client user can view issues where `issues.org_id` equals their organisation. A client administrator and client manager have the same ticket scope. Their extra permissions apply only to their own organisation. Internal notes and internal-only fields are never returned to any client role, regardless of permissions.

**Milestones.** Owner-only by default. `milestones.review` allows a team leader or manager to see submitted milestones of people in their teams. Drafts are never visible to anyone but the owner.

**System Administrator.** `users.manage`, `roles.manage`, `teams.*`, `audit.view` and `system.config` are configuration rights. Administrators also hold `tickets.view.org` and every ticket action, and milestones.own, so they can do everything on tickets and manage their own milestones (decision D1, revised by the owner).

## 7. Enforcement

- One permission engine module (`server/permissions.js`, planned) exposes:
  - `can(user, permission, resource?)`
  - `scopeFor(user)` → `{ orgIds, teamIds, managedTeamIds, global }`
  - `canViewIssue(user, issue)`
  - `issueScopeSql(user, alias)` → SQL fragment and parameters, so list queries filter in the database rather than in JavaScript.
- Routes declare a required permission (`{ permission: 'tickets.view.team' }`) in addition to the existing `access` levels. The engine is the only place that decides.
- Existing helpers (`isStaff`, `isAdmin`, `canLead`) become thin wrappers over the engine and are then removed route by route.
- Every list endpoint uses `issueScopeSql` so filters, counts, search, exports and PDFs share one rule.
- Sensitive changes (role create, edit, activate, permission change, role assignment, team membership change, manager change) write to `role_history` / `membership_history` and to `audit_log`.

## 8. Migration plan

**Status.** Steps 1 and 2 are done.
- Step 1: the permission engine, templates and tests (`server/auth/permissions.js`, `config/roles.js`).
- Step 2: the tables in `server/db/database.js`, the seed, the backfill and the sync (`server/db/rbac.js`). Routes still use the old checks, so behaviour is unchanged.

Decisions made in step 2:
- Staff roles are global. Clients get an organisation-scoped Client User role for their own organisation.
- Organisation visibility stays in `org_access` and `users.all_orgs`. Those are access scope (§2), so they are not copied into `user_roles`.
- Administrators and team leaders get no team, because the legacy column does not say which team a team leader leads. Team Leader stays global until a team assignment exists (D2).
- `product`, `advisory` and `implementation` map to the Support Engineer template, with their own primary team.
- The sync runs for every user when the database opens, and after each write that changes a user's role, organisation or active state. In this phase the legacy column wins: a change made directly in `team_memberships` would be overwritten by the next sync, so do not edit those rows by hand. The team UI in step 3 will change this.
- `npm run sync-roles` (applying template edits to existing roles) is not built yet. Existing roles are never overwritten.

- Step 3 (started, shadow mode): the database-backed rules are built in `server/auth/permissions.js` (`permissionsFromDb`, `scopeFor`, `canViewIssueByRules`). No route uses them yet. `issues.responsible_team_id` is added (D5): triggers keep it in step with the text column, and the text stays for compatibility. `tests/data/permissions-shadow.test.js` compares the new and legacy rules.

**Decision D6 (option C, chosen): ticket visibility is unchanged in this phase.** Staff keep the organisation-wide view they have today. The design rule is not enforced yet. The comparison below shows what it would change, for reference: Today every staff account in the demo data has all organisations, so the legacy rule shows every ticket to every staff member. Under §6 the visible tickets would be (demo data, 18 tickets):

| User | Role | Legacy rule | Design rule |
|---|---|---|---|
| admin | administrator | 18 | 18 (D1 revised: all tickets) |
| lead | team_leader | 18 | 0 (no team yet) |
| support1, support2 | support | 18 | 5 each (own work) |
| product1 | product | 18 | 1 (own work) |
| advisory1 | advisory | 18 | 2 (own work) |
| impl1 | implementation | 18 | 3 (own work) |

Clients see the same tickets under both rules. The database-backed rules never show a ticket that the legacy rules hide. **Decision for ticket actions (option A, chosen):** the support, product, advisory and implementation roles keep every ticket action the routes allow today (assign, reassign, priority, status, escalate, close, reopen, review resolution). Team view is not granted. Running `npm run sync-roles` applies this to existing databases; without it, existing roles keep their old rights. Administrators hold every ticket action and see every organisation's tickets (D1, revised by the owner: administrators can do everything on tickets).

1. **Schema.** Add the new tables; do not drop anything.
2. **Seed.** Insert the template roles, the initial team list (Support, Product, Advisory, Implementation) and the role-permission matrix.
3. **Backfill.** For each user:
   - `administrator` → System Administrator (global)
   - `team_lead` → Team Leader (global or per team, decision D2)
   - `support` → Support Engineer, primary team Support
   - `product` / `advisory` / `implementation` → Support Engineer, primary team Product / Advisory / Implementation
   - `client` → Client User (organisation scope = `org_id`)
   - `org_access` rows → organisation-scope assignments
   Old columns are kept and written alongside the new tables until the checks are migrated.
4. **Engine and tests first.** Build the engine and the test matrix (§9). Keep the old checks running in parallel and assert that both give the same answer for every test user.
5. **Switch routes** one module at a time (`access.js`, then `reports.js`, `recognition.js`, `api.js` by feature).
6. **Remove** `users.role` checks and the old helpers once all routes pass the matrix.

Each step leaves the application working and the full test suite green.

## 9. Test scenarios (automated)

Cross-team and cross-client restrictions, using separate accounts and realistic data:

| # | Scenario | Expected |
|---|---|---|
| T1 | Member of Product team, no `tickets.view.team`, opens a Product team ticket they are not on | 404 |
| T2 | Same person opens a ticket they collaborate on | 200 |
| T3 | Team Leader of Product opens an unassigned Product ticket | 200 |
| T4 | Team Leader of Product opens an Advisory ticket | 404 |
| T5 | Person in Product and Advisory (multi-team) sees both teams' tickets only with team-view permission | per team scope |
| T6 | Client user of org A requests an org B ticket by id, list, search, PDF, attachment, export | 404 / excluded everywhere |
| T7 | Client administrator of org A adds a user to org B | 403 |
| T8 | Client administrator of org A adds a user to org A | 200 |
| T9 | System Administrator opens a ticket with no support role | 200 (decision D1, revised) |
| T10 | Role with a permission removed takes effect on the next request, with no restart | 403 |
| T11 | Deactivated role assignment grants nothing | 403 |
| T12 | Membership change is recorded in `membership_history` with actor and reason | present |
| T13 | Second primary team is refused | rejected by the unique index |
| T14 | Internal note is absent from every client response, export, PDF and count | absent |
| T15 | Team report excludes tickets outside the manager's teams | excluded |
| T16 | Cross-client attachment download by a guessed id | 404 |

## 10. Decisions

Status: **approved, using the recommendations below.** The owner accepted all five on 2026-12-11.

- **D1.** Should System Administrators see ticket content? Original recommendation: no by default. **Revised by the owner: administrators can do everything on tickets.** Administrators see all organisations' tickets and hold every ticket action.
- **D2.** Is Team Leader global or team-scoped? Recommended: team-scoped, with global available.
- **D3.** Should a team manager be able to change memberships of teams they manage only? Recommended: yes, and only within the same organisation scope.
- **D4.** Are reporting lines used for anything now? Recommended: store only, no access effect, until a feature needs them.
- **D5.** `responsible_team` on issues: migrate to `team_id` now, or keep text and map later? Recommended: migrate in step 3, because team-scoped access needs it.

## 11. Acceptance for this phase

- Multi-team membership works with exactly one primary team per person.
- Team membership without a team-view permission does not expose team tickets.
- Client isolation tests (T6, T7, T14, T16) pass.
- Role and permission changes are audited and take effect without restart.
- Every route in `api.js` declares a permission, and the engine is the only decision point.
- Documentation (`PERMISSIONS.md`, `API_DOCUMENTATION.md`) matches the matrix.
