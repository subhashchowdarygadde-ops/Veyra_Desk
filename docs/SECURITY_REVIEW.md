# Security review

Scope of this review: tenant (workspace) isolation across the HTTP API, organisation-name uniqueness, cross-workspace
side effects, and the account and import paths changed in this release. It is an engineering review with automated
evidence, not an independent penetration test.

Each finding lists its status: **Fixed** (code changed and tested), **Verified** (tested, no change needed),
**Open** (known, not fixed), or **Not reviewed** (not examined in depth in this review).

## Findings and fixes

| ID | Severity | Finding | Status | Evidence |
|---|---|---|---|---|
| S-1 | Critical | Organisation names were unique across the whole database. `POST /api/orgs` and the organisation import reported "already exists" for a name used by another workspace, so one workspace could learn another's client names. | **Fixed** (rebuild to unique per workspace, `UNIQUE(tenant_id, name)`) | `server/db/schema/organisation-names.js`; `tests/data/organisation-names.test.js` (6 tests); `tests/api/org-import.test.js` (same name allowed across workspaces; other workspace not named); rehearsal and live migration (see [DATABASE_BACKUP_AND_RESTORE.md](DATABASE_BACKUP_AND_RESTORE.md)) |
| S-2 | High | A request from one workspace called the alert sweep over **every** workspace. `GET /api/notifications` (any signed-in user) wrote overdue and SLA alerts into another workspace's notifications. No data was disclosed to the caller, but one tenant's request drove writes into another tenant. | **Fixed**: the request sweep is limited to the caller's workspace; the scheduled sweep still covers all workspaces | `server/services/actions.js` (`sweepAlerts(db, tenantId)`); `server/api/notifications.js`; caught by the cross-workspace sweep's byte-identical check, which now passes |
| S-3 | Medium | Account messages revealed whether a username or email existed in another workspace. | **Fixed** earlier in this release: a username is unique system-wide and refused with "This username is unavailable."; an email is unique per workspace and refused with a message that names no other workspace | `tests/api/identity-workspaces.test.js`; `tests/api/guided-users.test.js` |
| S-4 | Medium | Self-service email change (`PATCH /api/me`) did not check uniqueness. | **Fixed** earlier in this release | `server/api/auth.js`; `tests/api/identity-workspaces.test.js` |
| S-5 | Medium | Personal contact data from organisation imports and employee import rows was kept indefinitely. | **Fixed**: contact details and row-level import data are cleared after 30 days; outcomes and audit metadata are kept for a year (approved policy). Retention runs are recorded in audit history. | `server/services/retention.js`; `tests/data/retention.test.js`; `tests/api/org-import.test.js` (retention test) |

## Cross-workspace sweep (automated)

`tests/api/tenant-isolation-sweep.test.js` builds two workspaces, creates records in workspace A through the API
(an attachment, an invitation, an organisation import, plus the seeded issues, comments, organisations, teams and
users), then, as an administrator of workspace B:

- calls **every route** in `server/api` that takes a record id, using a workspace A record of the matching kind
  (route list read from the source files, so new routes are included automatically);
- calls every list route and checks that no workspace A organisation name, issue title or user name appears in the response;
- takes a digest of every workspace A table before and after, and requires it to be unchanged.

Result in this release: **41 id-routes exercised, 41 refused (HTTP 4xx), 0 leaks, workspace A byte-identical.**
All 37 list routes showed no workspace A names. The sweep file runs 101 tests: 82 pass and 19 are skipped.

**Not exercised (19 routes, skipped with a reason in the test output):** routes whose record kind the seed does not
create and the test does not yet create: import jobs (9 routes: `/api/imports/:id`, its report, mapping, options,
team and row edits, confirm, resume and cancel), milestones (4 routes), one appreciation reversal, one recognition
category edit, a subcategory move and its move-blockers check, and an organisation override update and restore (2). These are **Not verified** by the sweep. Their handlers use the same tenant-checked helpers as the exercised
routes, but that is an inference, not evidence. Extending the seed is the next step.

## Verified in this review

- Unauthenticated requests to a protected route return 401 (checked on the live server).
- A wrong password is refused (checked on the live server with a non-existent account; no real credential was used).
- Every cross-workspace id-route in the exercised set is refused, and the workspace A data is unchanged.
- Organisation names are unique within a workspace (live database check after migration).
- Foreign keys and integrity are clean on the live database after migration.

## Open risks and limitations

- **Not reviewed in depth in this release:** session lifecycle (expiry, rotation, logout), password reset token
  handling, CSRF token rotation, login rate limiting, and the log output for secrets. The existing tests cover
  part of these, but this review did not audit them line by line.
- **Email is mocked.** Resend delivery and the webhook signature are tested against a mock. No real message has been
  sent or verified, and the webhook has not been tested against the live provider.
- **Notifications are in-app only.** Email notification is not implemented.
- **Audit retention is partial.** Retention runs and import outcomes are kept for a year; a general one-year
  retention of every audit row is not implemented.
- **Quick Add User (admin screen) does not warn** when a staff member is created without an organisation. The guided
  wizard does warn.
- **Attachments** are checked by file extension and size (10 MB) but are not scanned for malware.
- **Spreadsheet uploads** are parsed on the server; macros and embedded objects are not executed, and zip bombs and
  DTD entities are refused. Files are not parsed for formulas: formula text is stored as literal text.
- **Secrets** are read from environment configuration (`config/veyra.env` on Windows, `/etc/veyra/veyra.env` on Linux).
  The live environment file was not inspected in this review.
- **No penetration test** has been performed. The sweep is an automated check of the routes, not a substitute.
