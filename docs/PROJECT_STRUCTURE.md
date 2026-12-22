# Project structure

This document describes the layout as it is now, the frontend layout still to come, and which parts of the engineering requirement are met. The backend layers were completed in Phase B.

## Current layout

```
Veyra/
├── server/                     Node.js backend (no framework, Node built-ins only)
│   ├── index.js                Entry point: opens the database, starts HTTP and the alert sweep
│   ├── app.js                  Request pipeline: access levels (ACCESS), static files, JSON bodies
│   ├── api/                    HTTP route handlers, one file per feature (see docs/FEATURE_MAP.md)
│   │   ├── index.js            Registers the feature route modules below, in order
│   │   ├── auth.js             Sign-in, sign-out, profile, password change
│   │   ├── admin.js            Organisations, users, templates, reference data (for the UI)
│   │   ├── issues.js           Issue list, create, detail, similar issues
│   │   ├── issue-actions.js    Status, field updates, bulk actions, links, PDF, confirmation, reopen
│   │   ├── comments.js         Replies, internal notes, action items
│   │   ├── attachments.js      Upload and download
│   │   ├── notifications.js    Notifications and pending work
│   │   ├── reports.js          Summary metrics, exports, audit log
│   │   ├── workspaces.js       Organisation workspace summaries
│   │   ├── recognition.js      Appreciations, categories, policy, recognition dashboards
│   │   ├── collaborators.js    Add and remove collaborators on a ticket
│   │   ├── client-home.js      Client home summary
│   │   ├── milestones.js       Personal milestones and their reports
│   │   └── platform.js         Platform accounts: sign-in, tenant counts, audit, platform account management
│   ├── auth/                   Who may do what, and who may see what
│   │   ├── security.js         Sessions, CSRF, password hashing, login throttling, security headers
│   │   ├── access.js           Organisation scope for staff and clients
│   │   └── permissions.js      Permission catalogue, role templates, can() and canViewIssue() (not yet used by routes)
│   ├── services/               Business rules and workflows
│   │   ├── actions.js          Status transitions, field updates, notifications, audit, collaborators, alerts
│   │   ├── recognition.js      Appreciation rules, points ledger, recognition dashboards
│   │   ├── milestones.js       Private employee milestones, submit and unsubmit rules, reports
│   │   ├── reports.js          Summary metrics, operational report, pending actions, CSV export
│   │   └── workspace.js        Organisation workspace calculations
│   ├── db/
│   │   ├── database.js         SQLite schema, migrations, table list for reset
│   │   ├── destructive-guard.js Refuses demo seeding and reset unless the target is a marked, disposable database
│   │   ├── rebuild.js          Shared helper for changing a table's definition (keeps triggers, views and row counts)
│   │   ├── role-migration.js   One-time role and team migration (team-named roles become staff; empty team becomes NULL)
│   │   ├── tenant-scope.js     One-time tenant scoping of templates, appreciation categories and the recognition policy
│   │   └── rbac.js             Role templates, account-type sync, explicit staff templates
│   ├── lib/                    Shared building blocks with no business rules
│   │   ├── http.js             Router, request and response helpers, HttpError
│   │   ├── domain.js           Business constants (statuses, priorities, SLA hours, roles) and view shapes
│   │   └── pdf.js              PDF writer for issue copies and milestone reports
│   ├── config/
│   │   └── settings.js         Port, host, data folder, session length, upload limits
│   └── seed.js                 Demo data
├── config/
│   └── roles.js                Editable starter role templates (data only, read by server/permissions.js)
├── public/                    Browser code (no framework, plain ES modules)
│   ├── index.html              Shell page
│   ├── app.js                  Entry point: start-up calls only
│   ├── app/                    Shell and routing
│   │   ├── shell.js            Boot, sign-in, navigation shell, notifications, theme
│   │   └── routing.js          Hash router (routes to pages)
│   ├── pages/                  One file per screen (see docs/FEATURE_MAP.md)
│   │   ├── dashboard.js        Staff dashboard
│   │   ├── issue-list.js       Issue list and filters
│   │   ├── issue-detail.js     Ticket page
│   │   ├── new-issue.js        Raise an issue
│   │   ├── conversations.js    Client communication overview
│   │   ├── pending.js          Pending actions
│   │   ├── reports.js          Reports and analytics
│   │   ├── admin.js            Settings and administration
│   │   ├── organisations.js    Organisation list and workspaces
│   │   ├── recognition.js      Recognition screens
│   │   ├── client-home.js      Client home, ticket cards and progress tracker
│   │   └── milestones.js       Personal milestones
│   ├── features/               Feature pieces used by more than one page
│   │   ├── ticket-sections.js  Ticket summary, resolution and appreciation sections
│   │   └── collaborators.js    Collaborator panel on a ticket
│   ├── components/             Reusable pieces with no feature knowledge
│   │   ├── dom.js              Element builder h(), $, SVG helpers, setMain
│   │   ├── status.js           Status pills, priority chips, SLA labels
│   │   ├── feedback.js         Toasts and error boxes
│   │   └── charts.js           Inline SVG charts
│   ├── http/                   API client (not under /api/: that prefix is reserved for the server's JSON routes)
│   │   └── client.js           api(): CSRF, errors, JSON
│   ├── state/
│   │   └── store.js            Shared state, poll timer, role checks
│   ├── lib/
│   │   └── format.js           Dates, initials, slugs
│   ├── brand/                  Veyra logo (kept for future use; the app shows the name as text)
│   └── styles/
│       ├── tokens.css          Design tokens on :root, light and dark
│       └── components.css      Component styles (loaded after tokens)
├── scripts/
│   ├── create-admin.js         Creates an administrator from the command line
│   └── migrate.js              Applies the schema to the configured database and prints counts (never seeds)
├── tests/
│   ├── api/                    API tests, one file per feature (node:test; see docs/TESTING.md)
│   ├── data/                   Data-layer tests on the database, without an HTTP server
│   ├── helpers/harness.js      Shared test server and request helpers (one temporary database per test file)
│   ├── permissions.test.js     Permission catalogue and role template tests (node:test)
│   └── ui/                     Browser checks driven by headless Edge (not part of npm test; see tests/ui/README.md)
├── docs/                       Engineering documentation (see the list below)
├── data/                       Runtime database and uploads (created at first run, not in git)
├── package.json                Scripts only; no runtime dependencies
├── README.md                   Setup and feature overview
└── TEST_REPORT.md              Last recorded test results
```

### Documentation in docs/

| File | Covers |
|---|---|
| `ARCHITECTURE.md` | Shape of the system, layers, security model, known structural debt |
| `FEATURE_MAP.md` | Which route and browser module implements each feature |
| `PROJECT_STRUCTURE.md` | This file |
| `RBAC_DESIGN.md` | Roles, teams, permissions and access scope design, and the approved decisions |
| `PERMISSIONS.md` | Generated permission matrix for the role templates |

## Module dependencies

- Server: `index.js` → `app.js` → `api/index.js` → `api/*.js` → `services/*.js`, `auth/*.js`, `lib/*.js`, `db/database.js`, `config/settings.js`. `auth/permissions.js` requires `config/roles.js` (the root config folder) and `auth/access.js`. Lower layers never require upper ones: `lib/` and `auth/` do not require `api/` or `services/`, so there are no cycles at the server level.
- Browser: `app.js` → `app/shell.js` and `app/routing.js`. Pages import the helpers they use from `components/`, `http/`, `state/` and `lib/`, and from other pages or features. Some pages link back to the router, so the browser modules form import cycles. Function declarations are safe under this, and the browser checks load every module.

## Where to start

- Server: the route for a feature is in `server/api/<feature>.js`. Business rules for it are in `server/services/`. Input helpers are in `server/lib/input.js`, issue field validation in `server/services/issue-validation.js`, issue queries and the detail view in `server/services/issue-queries.js`, and assignee eligibility in `server/services/assignment.js`. Permission rules are in `server/auth/permissions.js`, with the templates in `config/roles.js`.
- Browser: each screen is in `public/pages/<screen>.js`. Shared helpers are in `components/`, `http/`, `state/` and `lib/`.
- Tests: `tests/api/<feature>.test.js` and `tests/permissions.test.js` (npm test), `tests/ui/*.check.js` (screens). See `docs/TESTING.md`.

## Frontend layout (Phase C, done)

The browser code is split by responsibility: `app/`, `pages/`, `features/`, `components/`, `http/`, `state/`, `lib/`, and `styles/`. Imports are explicit between files. The browser checks in `tests/ui/` ran against the split code: pages 15/15, solved-ticket 6/6, screens 16/16 with no console errors.

Folder names avoid `/api/`. The server sends every path that starts with `/api/` to its JSON router, so a browser file there returns 404 and the app never starts. The API client lives in `public/http/` for that reason.

**Tests (Phase D, done)** are grouped by feature under `tests/api/`, with a shared harness in `tests/helpers/`. `docs/TESTING.md` describes how to run each group.

## Known gaps

### Backend

- SQL is still written inside many route handlers in `server/api/`. Shared issue queries now live in `server/services/issue-queries.js`; the rest is a later step, and the tests cover the behaviour either way.
- `server/services/` holds the business rules. Role checks are enforced in `server/app.js` and the route `access` options; the `tickets.view.org` team-lead rule is enforced in the permission engine but not yet in the live ticket routes (see PERMISSIONS.md).

## Requirement status

| Requirement | Status |
|---|---|
| Layers for frontend, backend, database, API, business logic, auth, shared code, configuration, integrations, testing, documentation, deployment | Partly met. Backend layers are separate (Phase B). The frontend is not split yet (Phase C). SQL still sits in route handlers. Integrations and deployment do not exist yet. |
| Feature-based structure | Met for routes, backend services and browser screens. Not yet met for SQL and tests. |
| Frontend: pages, feature components, reusable components, forms, API client, state, hooks, types, styles, navigation | Partly met. Pages, features, components, API client, state, and styles are separate (Phase C). Forms and types are not separate modules, and there are no hooks. |
| Consistent naming and no duplicate implementations | Partly met. Status and role strings are still repeated (see ARCHITECTURE.md §6). |
| Features in the list not yet built: SLA management, escalations and handovers, client feedback, employee workspace, manager dashboards, senior management analytics, team membership | Not built. These are roadmap items and are not part of the restructure. |
