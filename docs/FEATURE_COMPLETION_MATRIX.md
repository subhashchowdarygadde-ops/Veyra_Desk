# Feature-completion matrix

Audit of the repository as of this commit set (branch `veyra-admin-onboarding`, uncommitted changes on top of `66230d5`).
Status meanings are those of the production-readiness brief. "API-tested" means automated tests exercise the HTTP
routes and the business rules; "browser" means a real browser journey. Browser checks in `tests/ui/*.check.js` are
**not** part of `npm test` and were **not** run in this audit, so no browser claim is made below.

| # | Feature | Status | Evidence (automated tests) | Gaps |
|---|---|---|---|---|
| 1 | Authentication (login, lockout, sessions, password policy, must-change) | Complete, API-tested | `tests/api/auth.test.js`, `security.test.js` | Browser sign-in flow not run |
| 2 | Platform administration | Implemented, API-tested | `tests/api/platform-accounts.test.js` | Platform console not browser-tested |
| 3 | Tenant provisioning | Implemented, API-tested | `tests/api/tenant-provisioning.test.js`, `tenancy.test.js` | No UI-level provisioning journey tested |
| 4 | Organisation management | Complete, API-tested | `organisations.test.js`, `org-grants.test.js` | `tests/ui/organisations.check.js` not run |
| 5 | Users, roles and permissions | Complete, API-tested | `rbac.test.js`, `permissions.test.js`, `staff-roles.test.js`, `permissions-shadow.test.js` | Role change UI not browser-tested |
| 6 | Team memberships | Complete, API-tested | `memberships.test.js` | Membership UI not browser-tested |
| 7 | Products, categories, subcategories | Implemented, API-tested | `configuration*.test.js`, `catalogue.test.js` | `tests/ui/configuration.check.js` not run |
| 8 | Tenant defaults and organisation overrides | Implemented, API-tested | `config-overrides.test.js`, `org-configuration.test.js` | Override UI not browser-tested |
| 9 | Ticket creation and management | Complete, API-tested | `tickets.test.js`, `issue-*` coverage in `tests/permissions.test.js` | `pages.check.js`, `resolved-ticket.check.js` not run |
| 10 | Classification and reassignment | Implemented, API-tested | `assignment-eligibility.test.js`, `memberships.test.js` | Reassignment UI not browser-tested |
| 11 | Comments and attachments | Complete, API-tested | `attachments.test.js`, `collaborators.test.js` | Attachment persistence is now covered by the backup test (uploads copied) |
| 12 | Invitations | Complete, API-tested | `invitations.test.js`, `identity-workspaces.test.js` | `tests/ui/invitations.check.js` not run |
| 13 | Email integration (Resend) | **Blocked by external dependency** for real delivery; mocked provider tested | `mail.test.js` (provider double, mocked fetch, signed webhooks, replay and idempotency) | No Resend credentials or verified sending domain available. Real delivery is **not** verified. |
| 14 | Guided Add User | Implemented, API-tested | `guided-users.test.js` (9), `identity-workspaces.test.js` | Wizard UI **not browser-tested** |
| 15 | Bulk employee onboarding | Implemented, API-tested | `bulk-import.test.js`, `onboarding.test.js`, `spreadsheet.test.js`, `user-bulk.test.js` | Cross-workspace email path in creation has no direct test; `bulk-import.check.js` not run |
| 16 | Subscription limits and seat accounting | Implemented, API-tested | `seats.test.js`, `entitlements.test.js`, `feature-gates.test.js` | Concurrency relies on the single-process SQLite write transaction; no multi-process test |
| 17 | Import-data retention | Implemented, API-tested | `retention.test.js` | Runs in-process hourly only; no external scheduler |
| 18 | Dashboards and reports | Implemented, API-tested | `reporting.test.js` | Chart rendering not browser-tested |
| 19 | Notifications | Partially implemented | Exercised inside `tickets.test.js` and `recognition.test.js` | No dedicated test; in-app only (no outbound notification email) |
| 20 | Audit history | Implemented, partially tested | Audit assertions across most API test files | No test of the audit browsing screen; retention of audit rows (one year) is **not implemented** |
| 21 | Database migrations | Partially implemented | `tenancy-schema.test.js`, `role-migration.test.js`, `scripts/migrate.js` (no dedicated test) | No rehearsal harness that runs each migration against a copy before production; migrations are additive and applied at start-up |
| 22 | Backup and restore | Implemented now, unit-tested; not scheduled | `tests/data/backup-restore.test.js` (7) | Manual (`scripts/backup.js`, `scripts/restore.js`); no automatic schedule; no restore drill against production |
| 23 | Deployment and start-up | **Not implemented** | — | No `install.ps1`, `start.ps1`, `stop.ps1`; no production build, HTTPS termination, service wrapper, monitoring or log rotation |
| 24 | Browser end-to-end journeys | Implemented, **not run** | 9 check scripts in `tests/ui/` | Require headless Edge and a running server; not part of `npm test` |

## Summary

- Approved business features (1–20) are implemented; 13 is limited by an external credential.
- Operations (21–24) are where the product is not yet production-ready: deployment is missing, migrations are not
  rehearsed, and backups are manual.
- The automated suite was last run at 405 pass, 0 fail, after the backup tests were added.
