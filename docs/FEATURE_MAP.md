# Feature map

Where to change each feature. Route handlers are in `server/api/<feature>.js`, and screen functions are in `public/pages/<screen>.js`. Function names are the search terms; line numbers move as the code changes.

| Feature | Backend (file → function or route) | Frontend (`public/` module) | Tests |
|---|---|---|---|
| Sign-in, sessions, CSRF | `auth/security.js` (sessions, hashing, throttling); `api/` `POST /api/auth/login`, `/logout`, `GET /api/auth/me` | `showLogin`, `showForcedPassword`, `boot` | `tests/api/*.test.js` login/CSRF/throttle tests |
| Password change | `api/` `POST /api/me/password` | `showForcedPassword`, settings view | password tests |
| Profile and notification preferences | `api/` `PATCH /api/me` | `viewSettings` | settings tests |
| Users (admin) | `api/` `GET/POST /api/users`, `PATCH /api/users/:id`, reset routes | `adminUsers`, `staffAccess` | user lifecycle tests |
| Organisations (admin) | `api/` `GET/POST /api/orgs`; `auth/access.js` | `adminOrgs` | org isolation tests |
| Organisation import (admin) | `services/org-import.js`, `services/org-import-columns.js`; `api/org-imports.js` `/api/org-imports` | `viewOrgImport` (`pages/org-import.js`, `pages/org-import-columns.js`) | `org-import.test.js`, `ui/org-import.check.js` |
| Client organisation scope | `auth/access.js` `accessibleOrgIds`, `canSeeOrg`, `orgScope` | — | isolation tests |
| Organisation workspaces | `services/workspace.js` `organisationList`, `organisationSummary`, `organisationPicker`, `organisationContacts`; `api/workspaces.js` `/api/organisations`, `/picker`, `/:id/contacts` | `viewOrganisations`, `viewOrgWorkspace`; selector `components/org-picker.js`; memory `lib/org-memory.js` | summary/quick filter test; `tests/api/organisations.test.js`; `tests/ui/organisations.check.js` |
| Issue list, filters, search | `api/` `issueFilters`, `GET /api/issues`, `QUICK_GROUPS`, `SORTS` | `viewIssueList`, `quickChips`, `LIST_DEFAULTS` | search and filter tests |
| My issues | `api/` `MINE_SQL` (primary or collaborator) | `viewIssueList` with `mineOnly` | collaborator test |
| Conversations list | `api/` `conversationsQuery`, `GET /api/conversations` | `viewConversations` | — |
| Create issue | `api/` `POST /api/issues` | `viewNewIssue` | create/validation tests |
| Issue detail | `api/` `issueDetail`, `GET /api/issues/:id` | `viewIssue`, `renderIssue` | client visibility tests |
| Timeline and replies | `api/` `POST /api/issues/:id/comments`; `services/actions.js`; `PATCH /api/comments/:id` (action items) | `renderTimeline`, `buildComposer` | visibility and threading tests |
| Status changes and workflow | `services/actions.js` `transitionStatus`; `lib/domain.js` `STATUSES`, `CLOSED_STATUSES`; `api/` `POST /api/issues/:id/status` | `buildSide` (status control), `renderIssue` (escalate) | status rule tests |
| Assignment and field updates | `services/actions.js` `updateIssueFields`, `UPDATABLE`; `api/` `PATCH /api/issues/:id` | `buildSide` (assignee, priority, team, target date) | assignment tests |
| Bulk actions | `api/` `POST /api/issues/bulk` | `viewIssueList` (`renderBulk`) | bulk tests |
| Collaborators | `services/actions.js` `addCollaborator`, `removeCollaborator`, `listCollaborators`; `api/` `POST/DELETE /api/issues/:id/collaborators` | `collaboratorControl` (in `buildSide`) | collaborator test |
| Related issues and duplicates | `api/` `POST /api/issues/:id/links`, `DELETE /api/issues/:id/links/:otherId`, `GET /api/issues/similar`; table `issue_links` | `buildSide` (related issues) | similar-search test |
| Attachments | `api/` `POST /api/issues/:id/attachments` (upload), `GET /api/attachments/:id` (download); `lib/domain.js` `attachmentView` | `buildComposer` (attach), `renderIssue` (files card) | attachment tests |
| Client confirmation of resolution | `api/` `POST /api/issues/:id/confirm` | `buildResolution` | confirmation test |
| Resolution record | `api/` `PATCH /api/issues` (resolution fields) | `buildResolution` | resolution tests |
| SLA targets and status | `lib/domain.js` `SLA_HOURS`, `slaFor`; `services/actions.js` `sweepAlerts` (run from `index.js`) | `slaLabel`, `slaSpan`, dashboard tiles | SLA tests |
| Overdue and reminders | `services/actions.js` `sweepAlerts`; `notifyOnce` | — | — |
| Notifications | `services/actions.js` `notify`, `notifyOnce`, `PREF_KEY`; `api/` `GET /api/notifications`, `POST /api/notifications/read` | `toggleNotifications`, `renderNotifications`, `refreshUnread` | notification and mention tests |
| Dashboards (staff, client) | `services/reports.js` `reportSummary`; `api/` `GET /api/reports/summary`; `GET /api/client/home` | `viewDashboard`, `viewClientHome`, `barChart`, `trendChart` | client isolation, summary tests |
| Pending actions | `services/reports.js` `pendingItems`; `GET /api/pending` | `viewPending` | pending action tests |
| Reports and exports | `services/reports.js` `exportCsv`; `GET /api/reports/export` | `viewReports` | CSV encoding test |
| Client appreciation | `services/recognition.js` `submit`, `forIssue`, `appreciationOptions`, `eligibleEmployees`; `api/` `POST /api/issues/:id/appreciations` | `buildAppreciation` | eligibility, duplicate, rate-limit tests |
| Appreciation corrections | `services/recognition.js` `reverse`; `api/` `POST /api/appreciations/:id/reverse` | `adminRecognition` | reversal test |
| Points, categories, policy | `services/recognition.js` `categories`, `getPolicy`, `dashboard`, `profile`; `api/` `/api/recognition/*` | `viewRecognition`, `adminRecognition` | category admin test |
| Client confirmation and progress tracker | `api/` `POST /api/issues/:id/confirm`; progress is derived from `status_history` | `progressTracker`, `buildResolution` | client progress checks (UI) |
| Personal milestones | `services/milestones.js` `add`, `update`, `submit`, `unsubmit`, `remove`, `listMine`, `listShared`, `reportFor`; `api/` `/api/milestones*` and `POST /api/issues/:id/milestone` | `viewMilestones`, `milestoneCard`, `milestoneAddPanel` | milestone privacy tests |
| Performance review PDF | `lib/pdf.js` `buildReportPdf`; `api/` `milestoneReportPdf`, `GET /api/milestones/report.pdf` | `viewMilestones` (download link) | milestone PDF test |
| Issue PDF | `lib/pdf.js` `buildIssuePdf`; `api/` `GET /api/issues/:id/pdf` | `renderIssue` (download link) | PDF viewer-rule test |
| Templates | `api/` `GET/POST/PUT /api/templates` | `adminTemplates` | — |
| Audit log | `services/actions.js` `audit`; `api/` `GET /api/audit` | `adminAudit`, `describe` | audit attribution test |
| Access levels for routes | `app.js` `ACCESS` (`staff`, `admin`, `lead`, `client`) | — | unauthenticated and role tests |
| Database schema and migrations | `db/database.js` `SCHEMA`, `MIGRATIONS`, `TABLES`, `migrate` | — | exercised by every test |
| Demo data | `seed.js` | — | used by test setup |
| Browser screens | — | `public/app.js`; `public/styles.css` | `tests/ui/*.check.js` |

## Common modifications

- **Add a status:** `lib/domain.js` (`STATUSES`, `CLOSED_STATUSES`); `services/actions.js` `transitionStatus` rules; `public/app.js` `STATUS_TONE`; `services/reports.js` `isClosedStatus` decides open vs closed.
- **Add an issue column:** `db/database.js` `MIGRATIONS` (for existing databases) and `SCHEMA`; `lib/domain.js` `issueView`; `api/` `UPDATABLE`-style mapping in `services/actions.js` if editable; `public/app.js` display.
- **Add a permission check to a route:** `app.js` `ACCESS` level, plus the scope check inside the handler (`requireVisibleIssue`, `orgScope`).
- **Add a notification type:** `services/actions.js` `PREF_KEY` and `notify` call; `public/app.js` `renderNotifications` label.
- **Add a recognition or milestone category:** `services/recognition.js` `DEFAULT_CATEGORIES` (or the admin screen), `services/milestones.js` `CATEGORIES`, and the matching list in `public/app.js` (`MS_CATEGORIES`).
