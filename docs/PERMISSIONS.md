# Permissions and roles

Generated from `config/roles.js` and `server/permissions.js`. Regenerate after changing either. Status: step 1 (the engine exists; routes still use the older checks, see `docs/RBAC_DESIGN.md`).

## Role templates

| Template key | Name | Description |
|---|---|---|
| `support_engineer` | Support Engineer | Handles assigned and collaborating tickets. |
| `senior_support_engineer` | Senior Support Engineer | Experienced engineer: team view, reassignment, escalation, closure. |
| `team_leader` | Team Leader | Leads one or more teams. |
| `team_manager` | Team Manager | Accountable for team outcomes and membership. |
| `system_administrator` | System Administrator | Users, roles, teams and configuration. No ticket content by default. |
| `client_user` | Client User | Raises and follows their organisation's requests. |
| `client_administrator` | Client Administrator | Client User who also manages users in their own organisation. |
| `client_manager` | Client Manager | Oversees their organisation's service, reports and achievements. |

## Permission matrix

| Permission | Support Engineer | Senior Support Engineer | Team Leader | Team Manager | System Administrator | Client User | Client Administrator | Client Manager |
|---|:---:|:---:|:---:|:---:|:---:|:---:|:---:|:---:|
| `tickets.view.own` | ✓ | ✓ | ✓ | ✓ |  |  |  |  |
| `tickets.view.team` |  | ✓ | ✓ | ✓ |  |  |  |  |
| `tickets.view.org` |  |  |  |  | ✓ | ✓ | ✓ | ✓ |
| `tickets.create` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `tickets.edit` | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |  |
| `tickets.assign` | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |  |
| `tickets.reassign` | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |  |
| `tickets.set_priority` | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |  |
| `tickets.set_status` | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |  |
| `tickets.note.internal` | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |  |
| `tickets.reply.client` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `tickets.collaborators.manage` | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |  |
| `tickets.escalate` | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |  |
| `tickets.close` | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |  |
| `tickets.reopen` | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |  |
| `tickets.review_resolution` | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |  |
| `org.view` |  |  |  |  | ✓ | ✓ | ✓ | ✓ |
| `org.manage_users` |  |  |  |  |  |  | ✓ |  |
| `org.settings` |  |  |  |  | ✓ |  |  |  |
| `teams.view` |  |  | ✓ | ✓ | ✓ |  |  |  |
| `teams.manage_members` |  |  |  | ✓ | ✓ |  |  |  |
| `teams.manage_managers` |  |  |  | ✓ | ✓ |  |  |  |
| `users.manage` |  |  |  |  | ✓ |  |  |  |
| `roles.manage` |  |  |  |  | ✓ |  |  |  |
| `audit.view` |  |  |  |  | ✓ |  |  |  |
| `system.config` |  |  |  |  | ✓ |  |  |  |
| `reports.view.team` |  |  | ✓ | ✓ |  |  |  |  |
| `reports.view.org` |  |  |  |  |  |  |  | ✓ |
| `reports.export` |  |  |  | ✓ |  |  |  |  |
| `milestones.own` | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |  |
| `milestones.review` |  |  | ✓ | ✓ |  |  |  |  |
| `recognition.review` |  |  | ✓ | ✓ |  |  |  |  |
| `achievements.approve` |  |  |  |  |  |  |  | ✓ |

## Account types and staff templates

| Account type (`users.role`) | Template |
|---|---|
| `administrator` | `system_administrator` |
| `team_lead` | `team_leader` |
| `client` | `client_user` |
| `staff` | chosen explicitly per person: `support_engineer`, `senior_support_engineer`, `team_manager` |

No template is derived from a team name. A staff member has no permissions until a template is chosen. See `docs/RBAC_DESIGN.md` §1a.

## Rules

- Role decides which actions are allowed. Team membership and access scope decide where they apply (see `docs/RBAC_DESIGN.md` §2).
- Membership alone never shows team tickets. The team-view permission is also required (step 3).
- Client roles never receive internal-note, assignment, status, or staff-administration permissions.
- A system administrator has no ticket-content permission by default (decision D1).

## Platform permissions (platform accounts only)

Platform accounts are separate from tenant users and cannot read customer content. Platform permissions are defined in `server/auth/platform-permissions.js`.

| Permission | Owner | Operator | Allows |
|---|---|---|---|
| `platform.tenants.view` | yes | yes | List tenants (`GET /api/platform/tenants`). |
| `platform.audit.view` | yes | yes | Read the platform audit trail. |
| `platform.tenants.provision` | yes | no | Create a tenant with its first administrator (`POST /api/platform/tenants`). |

Tenant creation starts the tenant empty: no teams, products, categories, templates, organisations or tickets. The first administrator receives a one-time temporary password, must change it at first sign-in, and sees only their own tenant. The creation is audited as `platform.tenant_provision` with the slug and administrator username; the password is never recorded.

## Invitations (new accounts)

- Only a tenant administrator creates, lists, resends or revokes invitations (`/api/invitations`). Team leads, staff and clients are refused.
- An invitation creates the account through the same service as the individual form (`server/services/accounts.js`), so the role, staff template, organisation and tenant limits are checked the same way.
- The account cannot sign in until the person sets their own password through the link. The link is shown once to the administrator, and only its hash is stored.
- The accept page (`#/invite/<token>`) and its two API calls are public. The token travels in a request body or a URL fragment, never in a query string. A link is refused when it is used, expired, revoked, or its account is deactivated; the refusal says nothing about which accounts exist.
- Revoking deactivates the account. Resending issues a new link, invalidates the old one, and reactivates a revoked account.

## Directory bulk actions

- Only a tenant administrator uses `POST /api/admin/users/bulk` (activate, deactivate, add to team, remove from team). Each person in the selection gets the single-person rules: an administrator cannot deactivate their own account, the last active administrator cannot be deactivated, clients cannot join teams, and an inactive team takes no members.
- A selection can include at most 500 people. People outside the workspace are reported as not found and never changed; each change is audited as `user.bulk_<action>`.

## Bulk onboarding (imports)

- Only a tenant administrator uses bulk onboarding (`/api/imports`). Its file uploads, reports and templates are refused to everyone else.
- Imports can create only Staff and Team Lead accounts. Administrators and clients are never created by an import, and no role or permission is assigned from a team name.
- An import can add existing people only to the organisation it was started for, and only when the administrator chooses it. It never changes their role, team or template, and never adds a client account.
- An import uses the organisation access rules: the administrator must hold access to the organisation the employees belong to.
- Each employee gets the same invitation link flow as an individual invitation. See [BULK_ONBOARDING.md](BULK_ONBOARDING.md).
