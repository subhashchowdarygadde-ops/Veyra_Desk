# Development progress

State on 22 December 2026, after the move to the new laptop. The module list is in
[PROJECT_MIGRATION_AND_CODEBASE_ASSESSMENT.md](../PROJECT_MIGRATION_AND_CODEBASE_ASSESSMENT.md).

## Known bugs

| ID | Severity | What happens | Where |
|---|---|---|---|
| BUG-1 | Medium | `/api/meta` ignores its `orgId` parameter, and New issue never sends one. Staff see the workspace's default products even when the organisation has its own names or choices | `server/api/admin.js` (`ctx.query.orgId` should be `ctx.query.get('orgId')`), `public/pages/new-issue.js` |
| BUG-2 | High | `PATCH /api/comments/:id` does not check organisation access. Any staff user can tick or untick an action item on a ticket they cannot open. The code has no workspace check either | `server/api/comments.js` |
| BUG-3 | High once a second workspace exists | Client replies on unassigned tickets and appreciations try to notify administrators and leads of every workspace. The database refuses, and the request fails with error 500. Mentioning someone from another workspace fails the same way. There is one workspace today, so it does not happen yet | `server/api/comments.js`, `server/api/recognition.js` |
| BUG-4 | Low | The Configuration screen shows the word "null" above the add form | `public/pages/config/records.js` |

BUG-1 and BUG-2 were reproduced on a copy of the restored data, and BUG-3 on a copy with a second workspace.

## Server functions without a screen

- Assignment rules
- Withdrawing an appreciation
- Creating an email template (editing has a screen)
- Switching between workspaces
- Platform administration

## Not built

- Field visibility and mandatory-field settings
- Editing or archiving an organisation
- Excel and Word exports, client service reports
- Email notifications, forgotten-password flow, single sign-on
- Scheduled backups, general one-year audit retention
- Time-limited access grants and the Control Centre (design documents only)

## Outstanding for the owner

1. Approve the starter products and categories, or add them by hand.
2. Bring the `.git` folder from the old laptop if the history matters.
3. Provide Resend credentials and a verified domain if email is wanted.
4. Decide whether the bugs above should be fixed next. BUG-2 comes first.

The supplied [RELEASE_READINESS.md](RELEASE_READINESS.md) says the product is not production-ready. Nothing here changes that.
