# VEYRA Desk: Client Communication & Issue Tracker

A self-hosted issue tracker for client support in financial software. Support, product, advisory and implementation staff work issues with clients in one place, with clearly separated client-visible and internal communication.

It has **no runtime dependencies**. It runs on Node.js built-in modules (`http`, `crypto`, `node:sqlite`), so there is nothing to install beyond Node itself and no paid services or AI APIs are used.

## Requirements

- **Node.js 22.13 or newer** (the app uses the built-in `node:sqlite` module). Check with `node --version`.
- macOS, Windows or Linux. Running on macOS with Node.js 24.19.0 since December 2026.

## Set up from a fresh clone

```bash
cp .env.example config/veyra.env
npm run migrate
npm run create-admin -- <username> "<Full name>" <email>
scripts/local.sh start
```

Open http://127.0.0.1:3500 and sign in with the temporary password that `create-admin` prints. The database, attachments,
real settings and sign-in details are not in this repository. To use existing data, restore a backup instead of running
`create-admin`: see [docs/DATABASE_SETUP_AND_MIGRATION.md](docs/DATABASE_SETUP_AND_MIGRATION.md).

## Quick start on this laptop

```bash
scripts/local.sh start
```

Open http://127.0.0.1:3500 and sign in with the account in `config/test-credentials.env` (a private file, not in source control).
Stop it with `scripts/local.sh stop`.

## Guides

| Guide | Content |
|---|---|
| [PROJECT_MIGRATION_AND_CODEBASE_ASSESSMENT.md](PROJECT_MIGRATION_AND_CODEBASE_ASSESSMENT.md) | What exists, what is missing, and what was restored |
| [docs/LOCAL_DEVELOPMENT_SETUP.md](docs/LOCAL_DEVELOPMENT_SETUP.md) | Running it on this laptop |
| [docs/ENVIRONMENT_CONFIGURATION.md](docs/ENVIRONMENT_CONFIGURATION.md) | Settings |
| [docs/DATABASE_SETUP_AND_MIGRATION.md](docs/DATABASE_SETUP_AND_MIGRATION.md) | Restoring and migrating the database |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | How it is built |
| [docs/TESTING_GUIDE.md](docs/TESTING_GUIDE.md) | How to test it, with the latest results |
| [docs/DEVELOPMENT_PROGRESS.md](docs/DEVELOPMENT_PROGRESS.md) | Known bugs and outstanding work |

The sections below were written on the old laptop. Where they differ from the guides, the guides are current.

### Demo accounts

| Username | Role | Organisation |
|---|---|---|
| `admin` | Administrator | Staff |
| `lead` | Team Lead | Staff |
| `support1`, `support2` | Support | Staff |
| `product1` | Product | Staff |
| `advisory1` | Advisory | Staff |
| `impl1` | Implementation | Staff |
| `client.nb1`, `client.nb2` | Client User | Northbridge Asset Management |
| `client.mp1` | Client User | Meridian Pension Trust |
| `client.hw1` | Client User | Halden Wealth Partners |

`npm run seed` prints the demo password, or uses `VEYRA_TEST_PASSWORD` when it is set. Do not use demo accounts outside a test environment. Create real accounts with:

```bash
npm run create-admin -- <username> "<Full name>" <email>
```

This prints a one-time temporary password. The account must change it at first sign-in. Set `DATA_DIR` as in `config/veyra.env` first
if the data folder is not `./data`.

### Scripts

| Command | Purpose |
|---|---|
| `scripts/local.sh start`, `stop`, `restart`, `status`, `backup` | Run and back up the application on this Mac |
| `npm run migrate` | Apply the schema and print its counts. Never seeds or deletes data |
| `npm run seed -- --force` | Reset a **disposable** database to the demo dataset. Refused for the live database (see [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)) |
| `npm run create-admin -- ...` | Create an administrator account |
| `npm run sync-roles` | Apply `config/roles.js` to the template roles in the database. Never run automatically |
| `npm test` | Run the automated suite (529 tests) |

### Configuration (environment variables)

| Variable | Default | Notes |
|---|---|---|
| `PORT` | `3000` | |
| `HOST` | `127.0.0.1` | Keep on localhost unless a reverse proxy is in front of the app |
| `DATA_DIR` | `./data` | Database and attachments. **Put this outside OneDrive or any synced folder.** |
| `SECURE_COOKIES` | off | Set to `1` when served over HTTPS |
| `SESSION_HOURS` | `8` | Sliding session lifetime |

## Architecture (Phase 1)

```
issue-tracker/
  server/
    index.js      entry point, alert sweep, graceful shutdown
    app.js        request pipeline: auth, CSRF, access checks, static files, downloads
    api.js        REST routes (all business rules live here)
    services.js   audit, notifications, status transitions, field updates
    reports.js    dashboard summary, CSV export
    domain.js     statuses, SLA rules, identifiers, view models (what each role may see)
    db.js         schema and transactions (SQLite via node:sqlite, WAL mode)
    security.js   scrypt password hashing, tokens, cookies, rate limiters, security headers
    http.js       router and body parsing with size limits
    seed.js       fictional demo data
  scripts/create-admin.js
  scripts/sync-roles.js
  public/         single-page front end (plain ES modules, no build step)
  tests/api/        API tests by feature (see docs/TESTING.md)
  tests/permissions.test.js
  tests/ui/         browser checks (headless Edge; see tests/ui/README.md)
```

Key decisions:

- **SQLite (`node:sqlite`)** is enough for a single team's volume and needs no database server. It is backed up by copying one file (see Operations).
- **No framework and no build step.** The front end is plain JavaScript modules. Charts are hand-written inline SVG. This keeps the dependency surface and the attack surface small.
- **Identity comes only from the session.** The server derives the author, organisation and role of every issue, comment, status change and audit entry from the authenticated session. Names or IDs sent by the browser are ignored for these fields. Author names are stored as snapshots, so history stays correct if a user is renamed.
- **Organisation isolation is enforced on the server** for every issue, comment, attachment, link and report query. Client users never receive staff-only data, even through direct API calls.

## Security model

- Passwords: scrypt (N=16384, r=8, p=1) with a per-password salt. Minimum 12 characters with letters and digits, not containing the username.
- Sessions: 32-byte random token in an `HttpOnly`, `SameSite=Strict` cookie. Only its SHA-256 hash is stored. Expires after `SESSION_HOURS` of inactivity. Deactivating a user or resetting a password revokes their sessions.
- CSRF: per-session token sent in the `X-CSRF-Token` header on every state-changing request.
- Brute force: login is limited per username (5 failures) and per IP (50 failures), so one shared office IP does not lock out everyone. Login errors are generic.
- Headers: strict Content-Security-Policy (`default-src 'self'`, no inline scripts), `frame-ancestors 'none'`, `X-Content-Type-Options: nosniff`.
- Uploads: 10 MB limit per file, streamed to disk, downloads served with `Content-Disposition: attachment` and RFC 5987 file names.
- CSV export: cells starting with `= + - @` are prefixed with an apostrophe to block spreadsheet formula injection. A UTF-8 BOM is written so Excel reads accented names correctly.
- Audit log: every create, update, status change, comment, download, login, role change and user action records the actor, action, entity and IP.

### Roles

| Capability | Client User | Support | Product / Advisory / Implementation | Team Lead | Administrator |
|---|---|---|---|---|---|
| See own organisation's issues and client-visible replies | ✔ | ✔ (all orgs) | ✔ (all orgs) | ✔ | ✔ |
| Raise issues and reply to the team | ✔ | ✔ | ✔ | ✔ | ✔ |
| Internal notes, decisions, action items | | ✔ | ✔ | ✔ | ✔ |
| Change status, assignment, priority | | ✔ | ✔ | ✔ | ✔ |
| Templates (create/edit) | | | | ✔ | ✔ |
| Audit log | | | | ✔ | ✔ |
| Manage users, roles, passwords, organisations | | | | | ✔ |

Clients never see internal notes, staff-only status reasons, internal links, SLA details or other clients' data. The exact rules are in `server/api.js` and `server/domain.js`, and are covered by the integration tests.

## Features

- **Dashboard:** KPI tiles, status and priority bars, client and team-member breakdowns, resolution time, monthly trend. Light and dark themes.
- **Issues:** creation with product, category, priority, team, client reference, target date and duplicate suggestions while typing a title. Search, filters, sorting, saved views (browser-local), pagination and bulk actions.
- **Communication:** timeline separating client-visible messages from internal notes, findings, decisions and action items. Replies, `@mentions`, attachments, reusable templates with placeholder filling, and Ctrl+Enter to send.
- **Workflow:** ten statuses with a full history. Resolving or closing requires a resolution summary. Reopening is limited to client-reopenable states. Awaiting-client issues return to *Under Investigation* automatically when the client replies.
- **SLA:** response and resolution targets by priority (Critical 4 h / 48 h, High 8 h / 120 h, Medium 24 h / 240 h, Low 48 h / 480 h). Breaches and due-soon items appear on the dashboard and in notifications.
- **Notifications:** in-app only, for mentions, assignment, client replies, SLA breaches, overdue issues and client follow-ups after 3 days. Each user can switch types on or off.
- **Organisation workspaces:** an Organisations section in the navigation. Each organisation has its own statistics (total, open, in progress, waiting for client or internal team, resolved, closed, overdue, escalated), ageing, workload, priority tickets and recent activity. Quick filters on the issue list cover My tickets, Unassigned, Open, In progress, Waiting for client, Waiting for internal team, Resolved, Closed and Overdue, plus "waiting on our reply" and date filters.
- **Organisation access:** administrators set, per staff member, either all organisations or a list. Enforced on the server for issues, attachments, PDFs, reports, organisation data and search.
- **Client appreciation:** on a solved ticket, a client can appreciate the people who worked on it (assigned, commented, or changed its status) with a configurable category and points. One appreciation per person per ticket by default; the policy can be changed in Administration. Withdrawals are recorded as reversals; the original record is kept.
- **Recognition:** employees see their own totals and history. Team leads and administrators see a dashboard with leaders, monthly trend, and breakdowns by organisation, category and team, filterable by employee, team, organisation, category and date.
- **Ticket page:** header with actions, summary (original request, expected and actual behaviour, environment, impact), communication timeline, attachments, resolution record (staff-only root cause and investigation), appreciation panel, and a status and ownership sidebar showing the next responsible party.
- **Client confirmation:** clients can confirm a solved resolution; the team is notified.
- **Issue PDF:** a *Download PDF* button on every issue. The PDF has the details, description, resolution, related issues, attachment names and the full conversation with status history. Staff copies include internal notes and are marked as internal. Client copies contain only what that client can see.
- **Reports:** summary metrics and CSV exports (issues, workload, clients, SLA).
- **Administration:** users, roles, organisations, templates and the audit log.

## Testing

```bash
npm test
```

The suite starts a real server against a temporary database and checks authentication, CSRF, rate limiting, organisation isolation, client redaction, role rules, the status workflow, threading, mentions, action items, resolution rules, duplicate detection, bulk actions, uploads, user lifecycle and session revocation, audit attribution, CSV safety, the body size limit and static-file traversal protection.

Latest run: 34 of 34 passing.

The front end was also exercised in headless Microsoft Edge over the DevTools protocol: login, dashboard and charts, filtering, posting an internal note, status changes, dark theme, reports, pending items, administration, a client's restricted view, creating an issue as a client, and a 390 px mobile layout. No JavaScript errors were logged.

## Operations and deployment (Phase 5)

### Recommended hosting

- One small Windows or Linux VM, or an existing internal server, running `npm start` as a service (for example via NSSM on Windows or systemd on Linux).
- A reverse proxy (IIS with ARR, nginx or Caddy) providing HTTPS, with `HOST=127.0.0.1`, `SECURE_COOKIES=1`, and the proxy forwarding to the app port.
- Access limited to the internal network, or published through your existing VPN or zero-trust access.

### Costs

- **Licences:** none. Node.js, SQLite and all code are free and open source.
- **Infrastructure:** a small VM or repurposed internal server. This depends on your environment and is usually the only recurring cost.
- **Staff time:** routine updates, backups and user administration. Expect a few hours a quarter.

### Database and backups

- The database is a single file at `DATA_DIR/tracker.db`, with attachments under `DATA_DIR`. Back up the whole `DATA_DIR` folder daily with a backup tool that handles SQLite (or a short service stop plus copy). Test a restore periodically.
- Keep `DATA_DIR` out of OneDrive and other sync clients. Sync tools can corrupt an open SQLite database.

### Maintenance

- Keep Node.js on a supported LTS release (22.13 or newer).
- Review the audit log and active administrator accounts each quarter.
- Use `npm test` before any update to the code.

### Scaling path

- The app suits a single team and a few hundred concurrent users. For more, move the storage layer in `server/db.js` to PostgreSQL or SQL Server and move attachments to object storage or a file share. The route and rule layers are independent of the storage choice.
- Put more than one app instance behind a load balancer only after moving sessions and the alert sweep out of process (sessions live in the database, but the alert sweep runs in every instance).

## Known limitations

- **No email.** Notifications are in-app only. Email would need an SMTP relay and is a small addition.
- **No single sign-on.** Accounts are local. SSO would require an identity provider integration.
- **Attachments are not content-checked.** Files are type-restricted by extension and size only, not by file signature. Scan them with your endpoint or mail gateway tooling if required.
- **No attachment deletion** in the interface yet.
- **Saved views** are stored in the browser's local storage, so they are per browser and per user device.
- **Node 22.13+ is required** for `node:sqlite`. Tests were run on the Node runtime bundled with VS Code (Node 24).

## Client home and personal milestones

- Clients get a home dashboard with their own request counts, the requests waiting for their reply, recent updates, their support team and appreciations.
- Client request lists are cards with filters for open, waiting for your reply, being investigated, and solved or closed.
- Each client request shows a five-step progress tracker built only from recorded status changes and the report date.
- Staff can add a ticket to **My milestones** (private to them, needs their own comment or status change on the ticket). Milestones are edited, submitted for review, returned to draft or removed on the **My milestones** page. Submitted milestones are shared read-only with team leads. The performance PDF downloads from that page.
- Excel and Word exports, client achievements and service reports are not implemented yet.
