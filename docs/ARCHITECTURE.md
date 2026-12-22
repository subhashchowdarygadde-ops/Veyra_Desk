# Architecture

Checked against the code on 22 December 2026, after the move to the new laptop. The structure is unchanged. Notes on what the text below
does not say:

- The product also has workspaces (tenants), configuration, invitations, imports and platform accounts. Their code is in
  `server/services/`, with routes in `server/api/`. See [IDENTITY_AND_WORKSPACES.md](IDENTITY_AND_WORKSPACES.md) and [CONFIGURATION.md](CONFIGURATION.md).
- `all_orgs` is retired. Every staff member, administrators included, sees only the organisations granted in `org_access`.
- The browser's API client is `public/http/client.js`, not `core.js`.
- A retention job also runs in the background, at start-up and every hour (`server/services/retention.js`).
- The schema reference exists: [DATABASE_SCHEMA.md](DATABASE_SCHEMA.md).
- On this Mac, `scripts/local.sh` runs the server on port 3500 with the settings in `config/veyra.env`.

## 1. Shape of the system

A single Node.js process serves a JSON API and static files. The browser runs a single-page app written in plain JavaScript. Data is stored in one SQLite database file (`data/tracker.db`) using Node's built-in `node:sqlite`.

- **Runtime dependencies:** none. Node 22.13 or later is required.
- **Deployment unit:** one process, one database file, one uploads folder.
- **Why this shape:** it runs on any machine with Node, costs nothing to host, and is simple to back up (copy the data folder).

## 2. Layers (server)

| Layer | Files | Responsibility |
|---|---|---|
| Transport | `lib/http.js`, `app.js` | Parse requests, route to handlers, send JSON or files, security headers |
| Security | `auth/security.js` | Sessions, CSRF, password hashing, login throttling |
| Access control | `app.js` (`ACCESS`), `auth/access.js` | Who may call a route; which organisations a user may see |
| Routes and queries | `api/`, `api/*.js` | Route handlers, input checks, SQL for reads |
| Business rules | `services/actions.js`, `services/recognition.js`, `services/milestones.js`, `services/reports.js`, `services/workspace.js` | Status rules, notifications, appreciation rules, milestone rules, metrics |
| Domain constants and views | `lib/domain.js` | Statuses, priorities, roles, SLA hours, shapes returned to the browser |
| Persistence | `db/database.js` | Schema, migrations, table reset |
| Output formats | `lib/pdf.js` | PDF writing |

Requests flow: `app.js` checks the access level → `api/` checks scope and input → `services/actions.js` (or a feature module) applies the rule and writes → `api/` returns a view built by `lib/domain.js`.

## 3. Layers (browser)

The browser code is split by responsibility under `public/`: `app/` (shell and routing), `pages/` (one file per screen), `features/` (pieces shared by several pages), `components/` (reusable pieces, including the inline SVG charts), `http/` (the API client), `state/` (shared state), `lib/` (formatting) and `styles/` (tokens and components). `public/app.js` is the start-up entry only. The layout is in `docs/PROJECT_STRUCTURE.md`.

All server calls go through `api(method, url, body, opts)` in `core.js`, which handles CSRF and errors. Pages render with `setMain`, and each navigation bumps `state.routeToken` so stale responses are ignored. The API client is in `public/http/` because the server reserves the `/api/` URL prefix for JSON routes.

## 4. Security model

- **Authentication:** session cookie (HttpOnly, SameSite=Strict), token stored as a SHA-256 hash, sliding expiry.
- **Authorisation:** route-level levels (`staff`, `admin`, `lead`, `client`) plus scope checks inside handlers.
- **Tenant isolation:** staff see organisations granted in `org_access` (or all, for `all_orgs` users and administrators). Clients see only their own organisation. Enforced in `auth/access.js` and `requireVisibleIssue`, and tested in `tests/api/isolation.test.js` and `tests/api/collaborators.test.js`.
- **Internal content:** internal comments, root cause and investigation fields are removed from every client response, PDF and export by the view builders in `lib/domain.js` and `api/`.
- **Planned change:** role and permission checks move to a central engine (see `docs/RBAC_DESIGN.md`).

## 5. Data model (summary)

Core: `organisations`, `users`, `issues`, `comments`, `attachments`, `status_history`, `issue_links`, `issue_collaborators`, `notifications`, `audit_log`, `sessions`, `templates`, `org_access`, `settings`.
Recognition: `appreciation_categories`, `appreciations`, `point_ledger` (appreciations and the ledger are immutable: update and delete are blocked by triggers).
Access: `roles`, `role_permissions`, `user_roles` (account templates, and an explicit template for each staff member), `teams`, `team_memberships` (explicit, never inferred from a role), `team_managers`, `membership_history`, `role_history`. See `docs/RBAC_DESIGN.md` §1a.
Milestones: `employee_milestones` (private to the owner until submitted).

Details and constraints: `db/database.js` is the source of truth; a written schema reference (`docs/DATABASE_SCHEMA.md`) is planned.

## 6. Known structural debt

- Done (Stage 2): `server/api.js` is split into feature route files, and `public/app.js` into `public/js/*.js`.
- Done (Phase D): the API tests are grouped by feature under `tests/api/`, and each file runs on its own temporary database. See `docs/TESTING.md`.
- Done (Phase C): the browser code is split into `app/`, `pages/`, `features/`, `components/`, `http/`, `state/`, `lib/` and `styles/`. The browser checks were rerun.
- Done (Phase B): the flat `server/` folder is split into `api/`, `services/`, `auth/`, `lib/`, `db/` and `config/`. The move changed paths only. Every local require was rewritten and checked, and the tests were rerun.
- Route handlers contain SQL. A query layer per feature would separate it.
- Status and role strings are repeated in the browser code and some server modules; they should come from `lib/domain.js`.
- Migrations are a list of `ALTER TABLE` steps without version numbers.

These are tracked in the remediation plan in `docs/RBAC_DESIGN.md` and the audit report.

## 7. Background work

`services/actions.js` `sweepAlerts` runs on a timer started by `server/index.js`. It sends SLA warnings, overdue notices and follow-up reminders, once per ticket per alert type (`notifyOnce`). There are no other background jobs.

## 8. Start-up, reference data and seeding

Three kinds of database work are kept apart. Schema migration and platform reference data run on every start, and create no business data. Legacy pilot seeding is an explicit operator command that writes configuration once, under authorisation, with a backup first. Start-up never runs it.

- `openDatabase` (`server/db/database.js`) applies the schema and additive migrations, the tenant and catalogue schema work, and the role reference data. `ensureCatalogue` links tickets to existing configuration by name and creates no configuration.
- `server/db/legacy-pilot-seed.js` is the only module that writes the pilot's starter configuration. It is called only from `scripts/seed-legacy-pilot.js`.
- New tenants are created empty by `server/services/tenant-provisioning.js`.

Details, procedures and rollback are in `docs/DEPLOYMENT.md`.
