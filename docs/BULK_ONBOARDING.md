# Bulk employee onboarding

Administrators can add many employees at once from an Excel or CSV file, place each one in a team, and send each new
person an invitation link. The file is checked and shown in full before anything changes. Nothing is created until an
administrator confirms the counts on the review screen.

Who can use it: tenant administrators only (`/api/imports`, screen `#/import`). Team leads, staff and clients are refused.
The entry point is the **Bulk onboard employees** button on the Users tab.

## Steps

1. **Template.** Download the Excel or CSV template. The Excel file has an Instructions sheet and a list of the
   permission templates. Neither contains a sample employee.
2. **Upload.** Choose the organisation the employees belong to, then drop or choose the file. Files up to 2 MB and
   5,000 rows are accepted.
3. **Columns.** Veyra matches the headings by name. Check each field's column and save. Unmatched columns are never guessed.
4. **Review.** See the counts, the teams the file needs, and each row's result. Choose the default role and default
   permission template, approve or decline new teams, leave out rows, and correct rows (corrections are checked again at once).
5. **Confirm.** Tick "I have checked these numbers" and create. The numbers sent must equal the numbers on screen; if the
   plan has changed, the request is refused and the review must be repeated.
6. **Processing.** Accounts are created in the background, a few at a time. The screen updates by itself.
7. **Reports.** Download the problems report (invalid, duplicate and failed rows) or the full report, both as CSV.

## File rules

- Excel (`.xlsx`) or CSV saved as UTF-8. The first row holds the column names; data is read from the first worksheet.
- Macros, embedded objects and external links are never run. Password-protected Excel files are refused.
- XML declarations of entities (DTDs) are refused, and archives that would expand far beyond their size are refused
  before they are unpacked.
- Cells that begin with `=`, `+`, `-` or `@` are written to reports with a leading apostrophe, so a spreadsheet program
  never runs them as formulas.

| Column | Required | Notes |
|---|---|---|
| Employee Name | yes | 2 to 120 characters |
| Email Address | yes | Matched to existing people by email, ignoring capitals |
| Team | yes | Primary team. Matched ignoring capitals and extra spaces |
| Employee ID | no | Unique in the workspace. An ID held by someone else is refused |
| Job Title | no | Up to 120 characters |
| Role | no | `Staff` or `Team Lead`. Blank uses the default chosen on the review screen |
| Permission Template | staff | One of the staff templates. Blank uses the default; a staff row with neither is refused |
| Additional Teams | no | Other teams separated by semicolons. The Team column is the primary team |

## Rules

- **Roles.** Only Staff and Team Lead can be imported. Administrators and clients cannot. No elevated role is assigned
  silently: a blank role takes the default the administrator chose, and staff always receive an explicit template.
- **Teams.** A name matches an existing team when equal after trimming and ignoring case. Each team in the file is shown
  once, with the spelling first seen. Teams that do not exist are proposed for creation and are created only when approved.
  An existing team the organisation may not use is proposed for granting to the organisation. An inactive team blocks
  its rows until it is reactivated in Configuration. Team names are never turned into roles or permissions.
- **Existing people.** A person who already has an account is shown as "Already in workspace" and is not changed. If
  the administrator chooses "add people who already have an account", they are added to the organisation (not to
  teams and not with any role change). Client accounts belong to one organisation and are never added this way.
- **Duplicates.** The first valid row for an email address or employee ID is used; later rows are marked duplicate.
- **Usernames.** Generated from the email address and made unique against existing and new accounts.
- **Plan limit.** The active-user limit is checked before anything is created. If the new accounts would not fit, confirmation
  is refused, the review shows the room left, and nothing is created. People added to an organisation do not use a user slot.

Row results, in the order they are decided: left out by the administrator, invalid (the notes say why), duplicate,
already in the workspace (or to be added to the organisation), new account.

## What confirmation creates

For each new employee, in one database transaction together with the row's result:

- the account (through `server/services/accounts.js`, so the same validation, tenant limits, RBAC sync and audit as the
  individual form apply), with no usable password yet;
- access to the import's organisation (`org_access`);
- an invitation link, valid for 7 days (`server/services/invitations.js`);
- memberships in the primary team and each additional team, the first being primary.

Each approved new team is created once, and an existing team is granted to the organisation once.

## Retry and resume

- Rows are written and marked in the same transaction, so a row is either fully created or not at all.
- A stopped import (for example after a server restart) shows **Resume import**. Rows already created are not created
  again. Failed rows are tried again; a row whose email has since been taken is refused rather than duplicated.
- A confirmed import cannot be confirmed again, and a completed import cannot be resumed.
- Only an import that has not started can be cancelled. Nothing is undone automatically once accounts exist; an
  administrator deactivates an account from the Users tab.

## Invitation links

Invitation links are never stored in readable form, so they cannot be shown again. Each new person's pending invitation
is listed on the Invitations tab, where an administrator can resend a link (the earlier link stops working). Veyra does
not send email, so administrators hand links on themselves.

## Statuses

Mapping → Ready to review → Processing → Completed, or Completed with errors, or Failed (resumable). Cancelled is possible
only before processing.

## Audit

`import.create`, `import.confirm`, `import.add_org`, `import.complete`, plus the existing `user.create`,
`invitation.create` and team records for each account and team created. Audit detail holds counts and identifiers only,
never passwords, invitation links or the uploaded cells.

## Data kept

Each import keeps the uploaded cells of every row (`import_rows.raw`) and its normalised fields, so reports and the
history can be read later. These rows contain personal data. Imports are not deleted automatically; removing old imports
is a retention decision that has not been built.

## Performance

Measured with `tests/perf/bulk-import.bench.js` on this machine (`node tests/perf/bulk-import.bench.js 10 100 5000`):

| Rows | Read and check | Re-check after a change | Create accounts |
|---|---|---|---|
| 10 | 8 ms | 4 ms | 0.7 s |
| 100 | 12 ms | 7 ms | 6.7 s |
| 5,000 | 246 ms | 95 ms | 364.7 s (6 min 5 s), 73 ms each |

Creating an account costs about 70 ms, almost all of it hashing the invitation secret. A 5,000-row import took 6 minutes 5
seconds on this machine, all of it in the background, and the screen stays usable while it runs.

## Bulk organisation onboarding

Screen: **Administration > Client organisations > Import organisations** (`#/admin/import-orgs`, administrators only),
in `public/pages/org-import.js`. Get the template, upload the file, map the columns if they were not recognised, review
and correct the rows, then tick the count and create the organisations. The screen adds no rules of its own; it uses the
routes below. The file name is not stored, so the history lists imports by number.

Routes under `/api/org-imports` (administrators only; every call is scoped to the caller's workspace).

1. `GET /api/org-imports/template/xlsx|csv`: blank template, headings only.
2. `POST /api/org-imports` with the file as the raw body and an `X-Filename` header. The file is checked before it is
   parsed: at most 5 MB and 1,000 rows; `.xlsx` (a real zip) or UTF-8 `.csv` only; no NUL bytes in CSV. The parser
   refuses archives with a DTD and ignores macros and embedded content. The column names are matched to fields by label
   or known synonym. If no column matches **Organisation Name**, the import waits in status `mapping`.
3. `POST /api/org-imports/:id/mapping` `{ mapping: { name: 0, code: 1, ... } }`: sets the columns. Corrections made
   earlier are kept.
4. `GET /api/org-imports/:id?page&pageSize&classification&q`: the job summary and one page of rows (25 by default,
   at most 100). Filters: `new`, `existing`, `duplicate_in_file`, `invalid`, `excluded`. `q` searches the row values.
5. `PATCH /api/org-imports/:id/rows/:rowId` corrects supported fields; the row and the whole job are classified again.
   `POST .../remove` and `POST .../restore` take a row out of the import and back.
6. `POST /api/org-imports/:id/confirm` `{ confirm: true, expectedNew: n }`: creates the new organisations in one
   transaction. `expectedNew` must equal the number of new rows in the preview; otherwise nothing is created and the
   administrator reviews again. A repeated confirmation changes nothing.

### Import columns

**Import organisations > Edit columns** (`#/admin/import-orgs/columns`, `public/pages/org-import-columns.js`) sets the
columns for the whole workspace: rename, require, reorder, turn off, or add a text column (up to 500 characters, 40
columns in all). The template, column matching, checks, review and import all use this list.

- `GET /api/org-import-columns` returns the list. `PUT` with `{ columns: [{ key, label, required, active }] }` replaces
  it. A new column is sent without a key. Rules are in `server/services/org-import-columns.js`.
- The list is stored in `tenant_settings` under `org_import.columns`. Without it, the standard columns apply.
- The organisation name is always used and required. A saved column can be turned off but not removed, so values already
  imported keep their name.
- Saving checks every open import again and writes `orgimport.columns` to the audit log.
- Values of added columns are stored in `organisations.custom_fields` as JSON `{ columnKey: text }`. The column is added
  to an existing database at the next start.
- `GET /api/organisations/:id/details` (administrators only) returns the stored details. They are shown in the Settings
  section of the organisation.

Classification rules:

| Class | Meaning | Created? |
|---|---|---|
| `new` | Valid, not in this workspace yet | Yes |
| `existing` | Name matches an organisation of this workspace; never changed | No |
| `duplicate_in_file` | A later row repeats an earlier name or code in the file | No |
| `invalid` | A field is wrong, or the code belongs to another organisation in this workspace | No |
| `excluded` | Removed by the administrator | No |

A name that is already used anywhere in the system (organisation names are currently unique system-wide, see
`BUSINESS_RULES.md`) is reported as "cannot be used" without saying where it is used.

Retention: after 30 days the contact details and cells of each row are cleared, and an unconfirmed import is
cancelled. The classification, the created organisations and the audit trail are kept.

Not yet built: the employee import's organisation column and combined organisation-then-employee workflow, and
background processing for files approaching the 1,000-row limit.
