# Test report

Scope: organisation-wise ticket workspaces, client appreciation and recognition, and the redesigned ticket page (requirements v2).

## Summary

| Area | Automated (API) | Browser (headless Edge) |
|---|---|---|
| Organisation isolation and workspaces | 2 tests | 9 checks |
| Client appreciation and recognition | 3 tests | 5 checks |
| Ticket page sections and actions | covered by existing tests | 6 checks |
| Client view restrictions | existing tests (34) | 3 checks |
| Responsive layout (390 px) | — | 2 checks |
| **Total** | **40 of 40 passing** | **24 of 24 passing, no console errors** |

Run the suite with `npm test`. Browser checks were run against a seeded database, and their scripts are not part of the repository.

## Automated tests (npm test)

Result of the final run: 40 tests, 40 passing, 0 failing, about 5 s.

Original release (34 tests, still passing):
authentication and CSRF, rate limits, organisation isolation, client redaction, role rules, forced visibility, status workflow, threading, mentions, action items, resolution rules, reopen, bulk actions, duplicate detection, overdue filter, validation, attachments, user lifecycle and session revocation, audit attribution, profile renames, summary scope, CSV export safety, search safety, body size limit, static files.

New in this release (6 tests):

1. **Restricted staff only see and open their assigned organisations.** A staff member limited to one organisation sees only that organisation's issues and organisations. Requests for another organisation's issue, its PDF, or its workspace summary return 404. Reports exclude the other organisations. The restriction is removed again afterwards.
2. **Organisation workspace statistics and quick filters are computed on the server.** Totals, the waiting-for-client count and the "My tickets" filter match the underlying issue data.
3. **Client appreciation rules.** A client can appreciate only people who worked the ticket, only once the ticket is solved, and only once per person per ticket under the default policy. Staff cannot appreciate. Unrelated employees are refused. The employee is notified, the appreciation appears in their profile, and it appears on the ticket with its points.
4. **Corrections are reversals.** Only administrators can withdraw an appreciation, and a reason is required. The original record stays in place and is marked withdrawn, net points become zero, a second withdrawal is refused, and clients no longer see withdrawn appreciations. The audit log records the withdrawal.
5. **Client confirmation and category administration.** A client can confirm a solved ticket once. Team members cannot. Only administrators can add or edit categories, duplicate category names are refused, and the duplicate policy only accepts the two allowed values.

## Browser checks (headless Microsoft Edge, DevTools protocol)

Staff (administrator):
- Navigation shows the Organisations group with one entry per organisation, plus Recognition.
- Organisation list shows one card per organisation.
- Organisation workspace shows all statistics, ageing and workload bars, and no other organisation's tickets.
- Quick filter chips reflect the active filter; "Waiting for client" returns only matching tickets.
- Ticket page has Summary, Communication, Attachments, Resolution and Appreciation sections, the Escalate action, the "Next responsible" field, and the internal resolution editor.
- Escalate changes the status to Awaiting Product Team.
- Recognition dashboard renders; administration shows the category editor and organisation-access controls for staff.

Client:
- Navigation has no Organisations or Recognition entries.
- Appreciation list shows the existing appreciation with points. The appreciation form lists eligible people, shows points before submission, and submitting it adds the appreciation to the ticket.
- Confirm-resolution action is shown on a solved ticket. Internal-only fields are not shown.
- The client recognition page is not the manager dashboard.
- Ticket page on a 390 px screen has no sideways scrolling.

Console errors across the run: none.

## Not covered

- **Email notifications.** Not implemented. Notifications are in-app only.
- **Timeline events for assignment and priority changes.** These are recorded in the audit trail (staff only) but are not shown as separate events in the conversation timeline.
- **Organisation logos.** Not stored; organisations show initials.
- **Visual check of the generated PDF.** The PDF structure was verified programmatically (cross-reference offsets and page count) but not opened in a PDF reader in this run.
- **Runtime.** Tests ran on the Node 24 runtime bundled with VS Code. The project requires Node 22.13 or newer.

## Client home, ticket cards, progress and personal milestones

Automated (tests/api.test.js, 43 of 43 passing):
- Milestones need the employee's own comment or status change as evidence, and submit needs contribution, actions and impact (missing fields are named).
- Milestones are owner-only; other employees get 404 on edit and delete; managers see only submitted milestones in their organisations.
- A submitted milestone is locked until returned to draft; removing a milestone leaves the ticket unchanged.
- The milestone PDF is private; clients get 403 on milestone routes and on the client home for staff.
- The client home contains only the client's own organisation and no internal visibility data.

Browser (headless Edge, 15 of 15 passing, no console errors, 390 px and 1280 px):
- Client home: greeting, five tiles, support team, no internal-only labels, no horizontal scroll at 390 px.
- Client ticket list is cards (no table); client filter wording; ticket page shows the five-step progress tracker and no staff-only sections.
- Staff ticket offers the personal milestone form; the milestones page shows summary tiles, the privacy note, no literal "null", and no horizontal scroll at 390 px.

Not covered: Excel and Word exports, client achievements, service reports, and milestone evidence attachments. These are not built yet.

## Test layout (Phase D)

The API tests were split from one file into one file per feature under `tests/api/`, with a shared harness in `tests/helpers/harness.js`. Each file starts its own server on its own temporary database, so no test file depends on another. Two order dependencies inside a feature are kept in one file. The audit-log test was made self-contained during the split. It used to read a status change and a failed sign-in made by other test files.

- `npm test`: 56 of 56 passing (44 API across 10 feature files, plus 12 permission tests).
- `tests/ui/` browser checks: pages 15 of 15, solved-ticket 6 of 6, screens 16 of 16, no console errors (run against the split frontend, Phase C).

See `docs/TESTING.md` for what each file covers and how to run them.
