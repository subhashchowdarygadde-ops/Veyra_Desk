# VEYRA Desk: migration and codebase assessment

Assessed on 22 December 2026 on the new laptop (macOS 26.6, Apple silicon, Node.js 24.19.0).

## 1. Summary

- The supplied backup is complete enough to run. All 279 files in its checksum manifest match.
- The database was included and restored. It was not recreated. All 55 tables have the same row counts as the backup manifest.
- The application runs at http://127.0.0.1:3500 from this folder. The supplied files were not changed.
- New tickets cannot be raised yet, because the restored data has no products or categories. It was already like this on the old laptop.
- The product calls itself "Veyra" on screen and `client-issue-tracker` in `package.json`. It is the only product in the backup, so it was taken to be VEYRA Desk.

## 2. What was supplied

| Folder | Content | Used for |
|---|---|---|
| `application/` | Source, tests and scripts | Copied to `VEYRA_DESK/` |
| `documentation/` | 24 design and operations documents | Copied to `VEYRA_DESK/docs/`, where the tests expect them |
| `data/databases/` | SQLite snapshot of 21 December 2026 and its manifest | Restored to `VEYRA_DESK/data/tracker.db` |
| `configuration/` | Environment template, no secrets | Basis for `config/veyra.env` |
| `deployment/` | Windows installer and start/stop scripts | Not used: they rely on PowerShell and `taskkill` |
| `verification/` | Checksums and test records from the old laptop | Compared with the results here |

There are no Docker files, no third-party packages and no lock file. The application uses only what Node.js provides.

### Missing from the backup

| Missing | Effect | What is needed |
|---|---|---|
| Git history (documents mention branch `veyra-admin-onboarding`, commit `66230d5`, with uncommitted changes) | No change history here | The `.git` folder of the project on the old laptop |
| Resend API key, webhook secret and verified sender domain | No email is sent. Invitation links are shown to the administrator instead | Keys from the Resend account, if email is wanted |
| The old `veyra.env` | None found. Defaults were used | Only if it held custom settings |
| Older database backups (`%LOCALAPPDATA%\Veyra-backups`) | None for running the application | Copy them if older data matters |

The snapshot has no attachments, and its manifest also records none. The 3 organisations and 11 users have the same names as the
application's demo data. If real client data existed on the old laptop, it is not in this snapshot.

## 3. Modules and state

Status: **Working** was tested here from request to saved data. **API only** has no screen. **Partial** has the stated gap.

| Module | What it does | Status |
|---|---|---|
| Sign-in and sessions | Username and password, forced password change, lockout, sign-out | Working |
| Dashboard | Totals, status, priority, client and workload charts, SLA figures | Working |
| Client home | Counts, recent requests, support team, progress tracker | Working |
| Organisations | List, workspace summary, contacts, search | Working. No edit, archive or delete |
| Tickets | Create, view, edit, search, filter, bulk change, duplicates, links, collaborators, PDF | Working once products exist. No delete, by design |
| Communication | Client replies, internal notes, findings, decisions, action items, mentions, templates | Working |
| Attachments | Upload and download, 10 MB limit, type check | Working. No delete, no malware scan |
| Status workflow and SLA | Ten statuses, resolution rule, reopen, client confirmation | Working |
| Pending actions, notifications | In-app lists and alerts | Working. No email notifications |
| Recognition | Appreciations, points, categories, policy | Working. Withdrawing one is API only |
| Milestones | Private records, submit for review, performance PDF | Working |
| Reports | Summary and four CSV exports | Working. No Excel or Word export |
| Users and directory | Create, edit, deactivate, reset password, bulk actions, guided setup | Working |
| Invitations | Link, resend, revoke, accept | Working by link. Email delivery not verified |
| Employee import | Excel or CSV, mapping, review, confirm | Working |
| Organisation import | Upload, preview, correct, confirm | Screen added on 22 December 2026 under Administration > Client organisations. Tested on a copy |
| Configuration | Products, categories, subcategories, teams, organisation overrides | Working |
| Assignment rules | Product and category choose the team | API only |
| Field settings | Table exists | Partial: no screen or API to change them |
| Workspaces (tenants) | Several workspaces in one installation | Partial: no workspace switcher on screen, and see BUG-3 |
| Platform administration | Create workspaces, platform accounts, audit | API only |
| Audit log | Changes, sign-ins and downloads | Working. No filter or paging |

No screen was found that shows made-up data. The gaps are the reverse: server functions without a screen.

## 4. Backend

- 131 routes in `server/api/`, listed in [docs/API_DOCUMENTATION.md](docs/API_DOCUMENTATION.md).
- Business rules are in `server/services/`, access rules in `server/auth/`, database code in `server/db/`.
- Background work: an alert sweep every 10 minutes and a retention job every hour, both inside the server process.

## 5. Database

SQLite, one file, 55 tables, 31 triggers. Full reference: [docs/DATABASE_SCHEMA.md](docs/DATABASE_SCHEMA.md). Main relationships:

- A **tenant** (workspace) has organisations, teams, products, categories, templates and members.
- An **organisation** (client) has client users and **issues** (tickets).
- An issue has comments, attachments, status history, links, collaborators, notifications and appreciations.
- Staff reach an organisation only through a row in `org_access`. Triggers refuse rows that cross workspaces.

Restored content: 18 tickets, 69 comments, 11 users, 3 organisations, 4 teams, 10 templates, 37 audit entries.

## 6. Sign-in, roles and permissions

- Passwords are hashed with scrypt. Sessions use an HttpOnly, SameSite=Strict cookie and last 8 hours without activity.
- Changes need a CSRF token. Five failed sign-ins lock a username for 15 minutes.
- Account types: administrator, team lead, staff, client. Staff also hold a template: support engineer, senior support engineer or team manager.
- Routes check the account type and the organisation grants. The finer permission matrix in [docs/PERMISSIONS.md](docs/PERMISSIONS.md)
  is stored, but routes use it for team reassignment only.

## 7. Integrations

Resend (invitation email) is the only one. It is switched off and has only ever been tested against a mock.

## 8. Known bugs

Found or confirmed here. They come from the original code, not from the move, so they were documented and not changed.
Details are in [docs/DEVELOPMENT_PROGRESS.md](docs/DEVELOPMENT_PROGRESS.md).

| ID | Severity | Bug |
|---|---|---|
| BUG-1 | Medium | New issue shows staff the workspace's default products, not the chosen organisation's own names and choices |
| BUG-2 | High | Staff can tick or untick an action item on a ticket in an organisation they have no access to |
| BUG-3 | High once a second workspace exists | Client replies on unassigned tickets, appreciations, and some mentions fail with an error |
| BUG-4 | Low | The word "null" appears on the Configuration screen |

## 9. Technical debt

- Route handlers contain SQL, and migrations have no version numbers.
- The permission matrix and the older role checks exist side by side.
- Backups are manual. Failed sign-in counts are kept in memory, so a restart clears them.
- Some supplied documents are out of date, for example on test counts and on file names such as `server/api.js`.

## 10. Changes made for this laptop

| File | Change |
|---|---|
| `scripts/local.sh` | New. Start, stop, restart, status and backup on macOS |
| `config/veyra.env` | New, private. Local settings, port 3500 |
| `config/test-credentials.env` | New, private. Test sign-in details |
| `tests/e2e/workflows.check.js` | New. End-to-end workflow check |
| `.gitignore` | Private and runtime files added |
| `README.md`, this file and the guides in `docs/` | Created or updated |

No application code, screen, route or table was changed. Port 3500 was chosen because VEYRA Sales uses 3000 and 4000, and VEYRA
Marketing uses 3300 and 4400.
