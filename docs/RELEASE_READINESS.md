# Release readiness

Status scale: **Passed** (verified by evidence), **Passed with limitations** (verified, with the stated gaps),
**Failed** (criterion not met), **Not tested** (not run), **Blocked** (cannot be run in this environment).

**Verdict: not production-ready.** Several criteria are Failed, Not tested or Blocked, and the security
review leaves open risks (see [SECURITY_REVIEW.md](SECURITY_REVIEW.md)).

## Evidence summary

- `npm test`: 529 tests, 510 pass, 0 fail, 19 skipped (the 19 are cross-workspace routes not yet seedable, see the security review).
- Browser checks (headless Edge, disposable database): 10 scripts, all exit 0, including the new Guided Add User check.
- Live database after migration: integrity ok, foreign-key violations 0, backup verified (see [DATABASE_BACKUP_AND_RESTORE.md](DATABASE_BACKUP_AND_RESTORE.md)).

## Matrix

| # | Area | Status | Evidence and limits |
|---|---|---|---|
| 1 | Guided Add User (wizard, server review, invitation) | Passed | 9 API tests; browser check passes (steps, review, creation, duplicate refused, no password shown). |
| 2 | Organisation bulk import: API | Passed with limitations | 17 API tests (template, preview classes, paging, correction, guarded confirm, idempotent confirm, unsafe files, retention). |
| 3 | Organisation bulk import: screen | Passed | Built on 22 December 2026. `tests/ui/org-import.check.js` (26 checks) passed in Chrome on a copy of the restored data. |
| 4 | Employee bulk import: organisation, team and role validation; combined workflow | Failed | Not built. Existing employee import works and passes its tests and browser check. |
| 5 | Organisation name uniqueness per workspace | Passed | Migration rehearsed and applied live; 6 rebuild tests; cross-workspace API test. |
| 6 | Tenant isolation (API sweep) | Passed with limitations | 41 id-routes refused, 37 list routes leak-free, workspace data byte-identical. 19 routes not exercised. |
| 7 | Cross-workspace side effects | Passed | Alert sweep scoped to the requesting workspace (fixed); verified by the sweep's byte-identical check. |
| 8 | Retention (import details 30 days, outcomes 1 year) | Passed with limitations | Tests pass. General one-year audit retention is not implemented. |
| 9 | Migrations (additive and organisation names) | Passed | Rehearsed on a copy, applied live after a verified backup; integrity and foreign keys clean. |
| 10 | Backup and restore | Passed with limitations | Backup verified on the live database. Restore tested on copies (7 tests). Restore on the live database not performed. |
| 11 | Windows deployment (install, start, stop, upgrade with backup) | Passed with limitations | Tested earlier in a temporary folder, before the last code changes. Not re-run since. |
| 12 | Linux deployment (systemd, Caddy, install, backup) | Blocked | No Linux, WSL or Docker on this machine. Scripts were only syntax-checked (`bash -n`). |
| 13 | Email delivery (Resend) | Blocked | Mocked only. Needs a verified sending domain and credentials; no real message sent. |
| 14 | Security review | Passed with limitations | See [SECURITY_REVIEW.md](SECURITY_REVIEW.md). Session, reset-token and log review not done in depth. No penetration test. |
| 15 | Browser tests of important workflows | Passed with limitations | 10 scripts on a disposable database. Org import and employee import screens not covered (not built). |
| 16 | Architecture and module organisation | Not tested | No architecture refactoring done in this release. |
| 17 | Documentation | Passed with limitations | Generated docs current; backup record and security review written; release matrix written. Architecture and feature-map docs not updated in this pass. |

## Blockers and external dependencies

- A Linux host or VM for the staging deployment test (row 12).
- A verified sending domain and Resend credentials for real email (row 13).
- A business decision on the combined organisation and employee import, if it is to be built now (row 4).

## Live changes made in this session

- Migrations applied to the live database after a verified backup (see the backup document).
- Live server restarted twice; the second restart loaded the alert-sweep fix. Both were graceful stops; the current
  process runs the latest code.
- Temporary folders deleted: the migration rehearsal copy (zero-overwritten before removal), and the two temporary
  test folders from the Windows deployment and UI runs.
- One disposable folder created for the browser check remains in the temp directory. It holds only demo data.

No commits or pushes were made.
