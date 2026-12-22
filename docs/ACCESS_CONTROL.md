# Access control and separation of duties

Status: C1 implemented and tested. C4 verified: no impersonation code exists, and none is added. C2, C3 and C5 are decided and designed here but not yet built. Decisions are the user's C1–C5 confirmations of 2026-12-13.

## 1. Four separate domains

| Domain | Who | What it covers | What it never covers |
|---|---|---|---|
| Platform administration | Veyra platform operators (not yet a role in the code) | Tenant creation and configuration, plans and entitlements, platform settings, onboarding status, usage and health, access and audit records | Ticket content, descriptions, discussions, attachments, communications, milestones, private records (C2) |
| Tenant administration | Administrators inside one tenant | Users, roles, organisation grants, workflow and terminology of their own tenant | Other tenants (enforced by tenant scope and triggers) |
| Engineering diagnostics | Staff engineers | Technical diagnosis of a customer environment, with an explicit reason, scope and expiry (C4, design in §5) | Customer credentials and session tokens; never impersonation |
| Customer content access | Staff who work on a ticket, within their organisation grants | Tickets and communications for the organisations they are granted | Anything outside the grant, and anything in another tenant |

The current code has only tenant administration and staff/client roles. Platform administration does not exist as a separate role yet, so today a tenant administrator is the highest role. C2 must be built before any Veyra-operated platform role is added.

## 2. Review: where access was implicit (before C1)

| Location | What it did | Status |
|---|---|---|
| `server/auth/access.js` `accessibleOrgIds` | Returned "all organisations of the tenant" (`null`) for every administrator and for any staff user with `all_orgs = 1` | **Removed.** Always an explicit list. |
| `users.all_orgs` column | Global "all organisations" shortcut, default 1, so new staff saw everything | **Retired.** Migration converted it to rows; the column is no longer read or written. |
| `server/api/admin.js` `PATCH /api/users/:id` | Accepted `allOrgs` as a flag and excluded administrators from grant editing | **Changed.** `allOrgs: true` writes one explicit grant per tenant organisation. Administrators are editable like other staff. |
| `server/api/admin.js` `GET /api/orgs` | Branch for "all in tenant" | **Removed.** |
| Demo seed | Relied on the default flag | **Changed.** Seed writes explicit grants. |
| Organisation creation | Visible to administrators through the flag | **Changed.** Creating an organisation writes explicit grants for the tenant's active administrators (audited as `administratorsGranted`). Other staff need a grant. |
| Cross-tenant | Trigger-enforced: `org_access` requires the user to be a member of the organisation's tenant; issues, comments, attachments, notifications and milestones must match their parent's tenant | Unchanged, tested in `tests/data/tenancy-schema.test.js`. |
| Client users | Own organisation only | Unchanged. |
| Impersonation | Searched the server and public code for impersonation and session switching | **None exists.** C4 holds. Nothing to remove. |

## 3. Enforcement (backend, not UI)

- `accessibleOrgIds` is the single source of truth for organisation visibility. `canSeeOrg` and `orgScope` derive from it. Every route that returns issues, attachments, reports, organisation data or PDFs uses one of these.
- Single-ticket routes use `requireVisibleIssue`. Bulk actions now check `canSeeOrg` per ticket (fixed this session, a leak found by the tenancy tests).
- Database triggers refuse cross-tenant rows even if application code forgets a check.
- The frontend only renders what the API returns. Hiding a menu item is never the control.

## 4. Migration

- One-time, guarded by a `settings` marker (`access.explicit_org_grants = v1`). It runs on the first start of the new code.
- For every non-client user who is an administrator or had `all_orgs = 1`, it inserts one `org_access` row per organisation of their tenant (`INSERT OR IGNORE`), then clears `all_orgs` for staff.
- Tested on a copy of the live database: all seven staff users keep access to all three organisations, and the marker is set.
- The marker prevents later revocations from being undone on restart. Tested in `tests/api/org-grants.test.js`.
- Rollback: restore the backup taken before the change. The old code still reads `all_orgs`, which the migration cleared, so an old-code rollback needs the backup, not just a code revert.

## 5. Designed, not yet built (C2, C3, C5, and C4's diagnostics)

**C2 (platform administrators).** Add a platform role separate from tenant roles. Its permissions cover configuration only. Ticket and content routes must refuse it by permission domain, not by role name. Test: a platform operator gets 403 on every content route.

**C3 (two tenants).** Keep B-One as tenant 1 with its data unchanged. Create `veyra-internal` through the normal tenant creation path, with its own organisations and users. Nothing in code names either tenant id. Veyra staff use the standard workspace. Needs the user's confirmation of who the Veyra employees are and which plan they get.

**C5 (purpose-based content access).** A grant table with: subject engineer (real identity), tenant, organisation, environment, record scope, purpose, reason, requested, approved by (where the policy requires customer approval), `expires_at` (default 4h, maximum 72h, per open decision C6), revoked_at, and an access log of every record viewed. Approval requirement is a per-tenant policy setting, left configurable until the contract review (open decision C5 remains open). No staff path reads customer content without a live grant.

**C4 diagnostics.** A diagnostic session is a grant of the engineer's own identity with a stated reason and scope. It never creates a session as the customer user, never returns credentials or tokens, and is logged.

## 6. Open items (not decided here)

- C2, C3, C5, C6 (grant durations) and the approval requirement itself still need the user's decision or the contract review. Phase 1 does not decide them.
- Newly created staff users get no organisation grants by default. Previously they saw every organisation. This is the intended C1 behaviour, but it changes what a new staff account sees on day one; the administrator must grant access explicitly.
