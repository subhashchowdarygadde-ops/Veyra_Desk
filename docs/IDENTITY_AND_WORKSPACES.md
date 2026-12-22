# Identity across workspaces

Veyra is multi-tenant: one installation can hold several workspaces. This note records the rules for accounts, emails
and usernames, the lookup paths that were checked, and where each rule is enforced.

## Rules

| Rule | Where it is enforced (backend) |
|---|---|
| Usernames are unique across the whole system, case-insensitively. A taken username returns the generic message "This username is unavailable." It never names the workspace or account that holds it. | `users.username` is `UNIQUE COLLATE NOCASE` (schema). The create paths map the constraint error to the message in `server/services/accounts.js` (`USERNAME_UNAVAILABLE`). Guided add checks first with the same message. |
| Emails are unique within one workspace only. A duplicate is refused with a message that names no other workspace. | `assertEmailAvailable(db, tenantId, email, exceptUserId)` in `server/services/accounts.js`. It checks only accounts that have a membership in the given workspace. It runs in account creation (`validateAccount`: admin form, invitations, guided add, bulk onboarding), in administrator edits (`PATCH /api/users/:id`), in self-service profile edits (`PATCH /api/me`), and at bulk-import creation time. |
| A staff account may be created without an organisation. It has no organisation access until an authorised administrator grants it. No organisation is assigned automatically. | Organisation access comes only from explicit `org_access` rows (`server/auth/access.js`). Account creation writes no grant unless the caller asks for one. New accounts are stored with `all_orgs = 0`; that legacy column is no longer read. The guided review shows a warning. |

The email rule is a backend check, not a database constraint. An email-per-workspace `UNIQUE` index would need a
workspace column on `users`, which a live migration would need separate approval for. Existing data is not changed:
the check applies to new and edited accounts.

## Lookup paths reviewed

The same email address can belong to accounts in several workspaces. These paths were checked to confirm it is safe:

- **Sign-in** (`POST /api/auth/login`) looks up the account by username only. An email address does not sign anyone in.
- **Session** resolves the account by id, and the tenant from that account's membership.
- **Password reset** (`POST /api/users/:id/reset-password`) is by user id and requires a membership in the caller's
  workspace. A 404 is returned for accounts in other workspaces.
- **Invitation acceptance** is by token, which identifies one invitation and one account.
- **Bulk onboarding** classifies people only within the current workspace (`bulk-import.js`); the re-check at creation
  (`bulk-import-run.js`) was changed from a global email lookup to the workspace-scoped check.
- **There is no "forgot password" flow** in this release. No path looks up an account by email.

## Tests

`tests/api/identity-workspaces.test.js` creates a second workspace with its own administrator and covers: the same
email in two workspaces; duplicate emails refused inside one workspace; duplicate emails on administrator edits and
profile edits; username uniqueness across workspaces and case-insensitively, with the same generic message from both
sides; sign-in by username (email refused); password reset confined to the workspace; staff with no organisation
(no grant, all_orgs 0, the review warning); and organisation visibility with and without a grant.

Not covered end to end: the bulk-import creation path with an email used in another workspace. It calls the same
helper, but there is no dedicated test for it yet.
