# Testing

## Run the tests

```
npm test
```

This runs every `tests/**/*.test.js` file with Node's built-in test runner. It needs no packages and no database server. Each file starts its own HTTP server on its own temporary database, so the files do not interfere with each other and can run in any order.

Expected result: 344 tests pass across 45 test files (API, data-layer and permission tests).

## Test files

| File | What it covers |
|---|---|
| `tests/api/auth.test.js` | Unauthenticated requests, generic sign-in errors, session cookie attributes, CSRF, login throttling, logout |
| `tests/api/isolation.test.js` | Client organisation isolation, internal content hidden from clients, role limits, restricted staff organisation access, organisation workspace summary, PDF visibility, client home |
| `tests/api/tickets.test.js` | Client and staff messages, internal notes, mentions and notifications, action items, resolution and reopen, bulk actions, duplicate detection, overdue filter, input validation, client-raised issues |
| `tests/api/attachments.test.js` | Allowed and refused file types, cross-client download blocked |
| `tests/api/admin.test.js` | User lifecycle (create, temporary password, reset, deactivate, last-administrator rule), audit attribution, profile changes |
| `tests/api/reporting.test.js` | Summary breakdowns by role, CSV export encoding and formula neutralising, search with wildcard and quote characters |
| `tests/api/security.test.js` | Oversized request bodies refused, static files served with a strict content policy and no path traversal |
| `tests/api/recognition.test.js` | Client appreciation on solved tickets, eligibility, one per policy, reversals, confirmation and category administration |
| `tests/api/milestones.test.js` | Personal milestones: evidence rules, owner-only privacy, submit lock, private PDF report |
| `tests/api/collaborators.test.js` | Collaborators on a ticket without changing the primary assignee |
| `tests/api/organisations.test.js` | Organisation picker: case-insensitive search, wildcard characters as text, paging, id lookup limited to access, client denial, contacts show names only, restricted staff |
| `tests/api/tenancy.test.js` | Tenant isolation over HTTP: a second tenant cannot see or change the first tenant’s tickets, comments, users, reports, audit, recognition or milestones; suspension ends sessions; workspace switching; per-tenant terminology |
| `tests/api/org-grants.test.js` | C1: no implicit organisation access; administrators see only granted organisations; the retired all_orgs flag grants nothing; explicit "all" grants; the one-time migration runs once |
| `tests/api/feature-gates.test.js` | Plan features enforced on the server: milestones, recognition and report export return 403 when a tenant lacks the feature; core tickets are not gated |
| `tests/data/catalogue.test.js` | Tenant-owned products, categories and teams: separation between tenants, idempotent seeding, cross-tenant refusals, historical tickets unchanged by renames and deactivations, validation against tenant lists |
| `tests/data/onboarding.test.js` | Neutral onboarding: a new tenant starts empty, administrators configure it independently, and tenants never see each other's configuration |
| `tests/data/destructive-seed-guard.test.js` | Demo seeding refused for the live database by path and location, without the confirmation variable, without the disposable marker, and for a database holding pilot data; a refused run leaves the file byte-identical; the marked demo run works; `npm run migrate` seeds nothing (temporary folders only) |
| `tests/data/legacy-pilot-seed.test.js` | Start-up never seeds the legacy pilot; provisioned tenants stay empty; only the explicit operation reaches the pilot data; dry run writes nothing; apply needs authorisation, backs up first, runs once, never overwrites, stops on a clash; operator script refuses without the phrase |
| `tests/api/configuration.test.js` | Administrator configuration over HTTP: each record kind, duplicates, rules, and refusal for non-administrators |
| `tests/api/configuration-management.test.js` | Rename, deactivate and reactivate, offers, ticket links after rename, cross-tenant and organisation records not reachable, audit trail |
| `tests/api/user-bulk.test.js` | Directory bulk actions: administrator-only, self and last-administrator protection, activate and deactivate, team add and remove rules (inactive team, client, already a member, not a member), request limits, tenant isolation of selections, directory metrics |
| `tests/api/user-directory.test.js` | Administrator user directory: paged list (10/50/100), search across the whole tenant, filters, sorting, tenant isolation, on-demand profile, administrator-only access |
| `tests/api/bulk-import.test.js` | Bulk onboarding over HTTP: administrator-only access, file limits, column mapping, row classes, team matching and approval, confirmation counts, creation with invitation, organisation access and teams, existing people and clients, exclusion, cancel, reports without secrets |
| `tests/data/spreadsheet.test.js` | Spreadsheet layer without libraries: Excel and CSV round trips, formula neutralisation, content detection, refused encrypted, DTD-bearing, damaged and oversized archives |
| `tests/api/invitations.test.js` | Invitation links: creation, hashed storage, accept with own password, single use, expiry, resend, revoke, tenant and role rules, public link pages, audit |
| `tests/api/tenant-provisioning.test.js` | Platform-created tenant: owner-only, starts empty, temporary password, pilot isolation, refused requests change nothing, audit without the password |
| `tests/data/tenancy-schema.test.js` | Triggers refuse cross-tenant rows (ticket org or tenant change, comment, attachment, notification recipient, organisation access, organisation without tenant) (no HTTP server) |
| `tests/data/entitlements.test.js` | Plans, overrides, feature switches, usage counts, user and organisation limits (403), plan assignment (no HTTP server) |
| `tests/data/workflow.test.js` | Default workflow, tenant overrides, refusal of in-use statuses and priorities (409), malformed definitions (400), terminology (no HTTP server) |
| `tests/data/rbac.test.js` | Role and team tables: seeding, idempotence, constraints, account-type changes keep memberships, staff templates (no HTTP server) |
| `tests/data/role-migration.test.js` | The role and team rebuild on a database in the earlier shape: permissions and teams kept, empty team becomes NULL, constraints, idempotence |
| `tests/api/staff-roles.test.js` | Staff must have an explicit staff template; account and client templates refused for staff; template choices in the user list and metadata |
| `tests/api/memberships.test.js` | Explicit team membership over HTTP: add, primary team, refusal for clients and unknown teams, removal blocked by an open assignee ticket |
| `tests/data/tenant-scope.test.js` | One-time tenant scoping of templates, appreciation categories and the policy; idempotence; names unique per tenant |
| `tests/api/tenant-scope.test.js` | Templates, categories, policy and points isolated between tenants over HTTP |
| `tests/data/roles-sync.test.js` | The `sync-roles` command: brings older template rights up to date, records the change, is idempotent, leaves custom roles alone |
| `tests/data/permissions-shadow.test.js` | Database-backed rules compared with the legacy rules: clients identical, never more than the legacy rules show, team view and manager scope, responsible team id |
| `tests/permissions.test.js` | Permission catalogue, role templates, account-type mapping, staff templates, client roles never receive staff permissions (see `docs/PERMISSIONS.md`) |

## Browser checks (not part of `npm test`)

`tests/ui/*.check.js` drive headless Microsoft Edge against a running server, and they need Edge installed. See `tests/ui/README.md` for the steps.

| Script | What it checks |
|---|---|
| `pages.check.js` | Client home, ticket cards, progress tracker, milestones, mobile layout |
| `configuration.check.js` | Configuration tab: four record kinds listed, add, rename and deactivate a team, product offer switch saved, no console errors |
| `bulk-import.check.js` | Bulk onboarding: Users tab entry, template links, drop upload, refused row with its reason, row correction, confirmation gated on the counts, completion, history; saves desktop and phone screenshots |
| `org-import.check.js` | Organisation import: Administration entry, templates, drop upload, row classes, correction, leaving a row out, confirmation gated on the count, new organisations listed, column mapping, editing the workspace's import columns, history; saves screenshots |
| `users-directory.check.js` | Users tab: metrics, server-side search, selection and bulk bar, a bulk action that reports people it does not change, profile drawer and Escape; saves desktop and phone screenshots |
| `invitations.check.js` | Invitations: default invitation choice, link shown once, Invitations tab, accept page, used link refused, person signs in, revoke |
| `roles.check.js` | People screen: staff template picker shown only for staff, change saved on the server, staff-only template choices in the add-user form |
| `resolved-ticket.check.js` | Solved-ticket presentation and the resolved-tickets filter |
| `screens.check.js` | Opens 16 staff and admin screens and reports any console error |

## Test harness

`tests/helpers/harness.js` provides:

- `useServer()`: call once at the top of a test file. It starts the server before the file's tests run and stops it afterwards.
- `request(method, path, options)`: an HTTP call with the session cookie and the CSRF header.
- `login`, `as(username)`: sign-in helpers. `as` asserts that the sign-in succeeded.
- `findIssue`, `solvedTicket`, `orgIdByName`, `userId`, `sessionFor`: lookups against the seeded demo data.

The demo data comes from `server/seed.js` and is recreated for every test file.

## Adding a test

1. Put it in the feature file it belongs to. Create a new file under `tests/api/` only when a new feature needs one.
2. Start the file with `useServer()`, and use the harness helpers instead of writing your own.
3. Do not depend on another file's tests. Make each test create the data it checks.
4. Inside one file, tests run in order. If one test depends on another, keep them together and say so in a comment, as `tests/api/admin.test.js` does for `tester1Temp`.
5. Run `npm test`. Also run the file on its own to check that it does not rely on other files: `node --test tests/api/<feature>.test.js`.

## Performance benchmark (manual)

`node tests/perf/bulk-import.bench.js 10 100 5000` times bulk onboarding (read, check, re-check, and account creation up to 200 rows). See [BULK_ONBOARDING.md](BULK_ONBOARDING.md) for the figures.


`node tests/perf/users-directory.bench.js 5000 50000` builds synthetic tenants in a throwaway database and reports the median time of each user-directory query. It is not part of `npm test`. The timings are service-level (no HTTP overhead).

## Known limits

- The browser checks are not part of `npm test`, so run them by hand before a release.
- Permission routes are not yet enforced through the permission engine. See `docs/RBAC_DESIGN.md` for the planned steps and the tests they will need.

## Generated reference docs

`docs/DATABASE_SCHEMA.md` and `docs/API_DOCUMENTATION.md` are generated from the code by `npm run docs` (`scripts/generate-docs.js`). `tests/docs/generated-docs.test.js` fails when they are out of date, so run `npm run docs` after changing a table, column, index or route, and commit the result.
