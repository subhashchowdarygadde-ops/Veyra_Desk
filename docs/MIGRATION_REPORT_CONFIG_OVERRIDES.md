# Migration report: configuration overrides, screens and related schema

Written for: the administrator who approved the live migration and anyone who must recover or audit it.

## Status

| Item | Status |
|---|---|
| **Live schema migration** (`data/tracker.db`) | **Applied on 14 Dec 2026**, after your written approval. Code: branch `veyra-admin-onboarding`, commit `66230d5`. |
| Legacy pilot seed | **Not run.** It needs its own approval (`docs/DEPLOYMENT.md`, section 4). |
| Pilot database restore | **Not done.** No readable database backup exists in the root archives (section B). |
| Destructive seed safeguard | Implemented after the migration. Uncommitted. See "Destructive seed safeguard" below. |
| Product links for historical tickets | **Not done.** 0 of 18 issues are linked, by decision. No association was invented. |
| Pushed to a remote | **No.** |

Three kinds of figure appear below, and each is labelled:

- **Planned**: what the code is designed to change.
- **Tested**: results on a temporary copy of the verified backup, run with the current code on 14 Dec.
- **Applied**: results read from the live database after the migration.

## Corrections to earlier versions of this report

The first version of this report had figures that were wrong or out of date. They are withdrawn:

- "Teams 4 → 5" and "one team added". The live result is 4 teams, all active. No team was added.
- "`product_categories` 64" and "`tenant_products` 8" and "one-time catalogue seed". Those figures came from a copy run before the automatic pilot seeding was removed (commit `9323936`). No seed ran on the live database, and the current code creates no product, category or link rows at start-up. The live result is **0** in each table.
- "`tenant_settings` 1 → 4". The live result is 1 → 2.
- "Indexes 21 → 46". Verified counts: user-created indexes 21 → 54, and automatic indexes 26 → 40 (total 47 → 94).
- "Tables added (18)". The verified number is 19. The earlier list omitted `legacy_seed_runs`.
- "The copy was deleted". That was true of an earlier copy. The copy used for the figures in this version was securely deleted on 14 Dec (see "Temporary copy deletion").

## A. Migration

### A1. What changes in the schema

**Planned and applied: 19 tables added, none removed.**

| Group | Tables |
|---|---|
| Configuration | `tenant_products`, `tenant_categories`, `tenant_subcategories`, `product_categories`, `organisation_settings`, `organisation_team_access`, `assignment_rules`, `field_settings`, `configuration_audit`, `configuration_overrides`, `subcategory_moves`, `legacy_seed_runs` |
| Platform | `platform_accounts`, `platform_audit`, `platform_sessions` |
| Onboarding | `user_invitations`, `import_jobs`, `import_rows`, `import_teams` |

**Planned and applied: columns added to existing tables** (existing rows keep their values; the new columns are empty or backfilled as shown):

| Table | Columns added | Backfill |
|---|---|---|
| `issues` | `product_id`, `category_id`, `subcategory_id`, `subcategory` | none. 0 of 18 issues are linked (by decision). The text snapshots (`product`, `category`) are unchanged. |
| `users` | `employee_id`, `job_title` | none (empty) |
| `teams` | `tenant_id` | all 4 rows, to the only tenant (`b-one`) |
| `templates` | `tenant_id` | all 10 rows, to the only tenant |
| `appreciation_categories` | `tenant_id` | all 8 rows, to the only tenant |

**Applied: indexes and triggers.**

| Measure | Before | After |
|---|---|---|
| User-created indexes | 21 | 54 |
| Automatic indexes (SQLite, for `UNIQUE` and primary keys) | 26 | 40 |
| Triggers | 15 | 31 |

No index or trigger was dropped.

### A2. What changes in the data

1. **Recognition duplicate policy moved (applied).** The global `settings` row `appreciation_duplicate_policy = once_per_ticket` was moved to `tenant_settings` (tenant `b-one`) as `recognition.duplicate_policy = once_per_ticket`. The value is the same. The old `settings` row was removed. `access.explicit_org_grants = v1` stays in `settings`.
2. **No seeding (verified).** Start-up creates no team, product, category, subcategory, link or assignment rule. `legacy_seed_runs` is empty.
3. **Nothing else changes.** Existing rows in every other table are unchanged (A3).

### A3. Record counts

Before: the verified backup taken at 17:54 on 14 Dec. After: the live database, read after the migration and again after the restart. Both are the same.

| Table | Before | After (applied) |
|---|---|---|
| `organisations` | 3 | 3 |
| `users` | 11 | 11 |
| `issues` | 18 | 18 |
| `comments` | 69 | 69 |
| `attachments` | 0 | 0 |
| `audit_log` | 35 | 35 |
| `team_memberships` | 5 | 5 |
| `teams` | 4 | 4 (all active) |
| `tenants` | 1 | 1 |
| `sessions` | 7 | 7 |
| `user_roles` | 11 | 11 |
| `tenant_memberships` | 11 | 11 |
| `org_access` | 21 | 21 |
| `issue_links` | 2 | 2 |
| `notifications` | 31 | 31 |
| `status_history` | 61 | 61 |
| `settings` | 2 | 1 (one row moved; see A2) |
| `tenant_settings` | 1 | 2 (the moved row added) |
| Tables | 34 | 53 (19 added) |
| Configuration tables (`product_categories`, `tenant_products`, `tenant_categories`, `tenant_subcategories`, `legacy_seed_runs`) | absent | 0 each |

Latest timestamps are unchanged: newest issue update 2026-12-11 10:47:32 UTC; newest audit entry 2026-12-13 08:21:18 UTC.

Planned figures are not repeated here. The table above is the applied result.

### A4. Testing before the live migration

On 14 Dec, the current code was run against a temporary copy of the verified backup. The copy was then removed. Results (tested):

- Same schema, same counts as the live result above.
- Start-up run twice: the second start changed nothing.
- `PRAGMA integrity_check` ok; 0 foreign-key violations.
- No product, category or link rows created.

The full automated suite was run on the branch (332 passing) and again after the live migration (see the final report). The suite uses temporary databases only.

### A5. Applying the migration (what was done on 14 Dec)

1. Verified the backup (checksums of the three raw files and of the consistent copy: all OK).
2. Confirmed the live files matched the raw backup byte for byte.
3. Stopped the server on the live folder (port 3000, PID 32412) after you stopped it in its terminal.
4. Confirmed no other process was running (PID 17644, the temporary UI server, had been stopped earlier with your approval).
5. Applied the migration with the current code: `openDatabase` on the live file, path checked to be exactly `...\Veyra\data\tracker.db`.
6. Ran the start-up a second time: no change.
7. Verified the schema, the moved setting, the counts and the timestamps (A3).
8. Restarted Veyra with `npm start` against the live folder. The log shows `Database: ...\Veyra\data\tracker.db`. Port 3000, `/api/health` returns `{"ok":true}`.
9. Ran `npm test`: 332 tests, 332 passing, 0 failing. The test harness uses temporary folders only.

### A6. Rollback and recovery

- **Before any post-migration write**: stop the server, check the backup checksums (`sha256sum -c raw/SHA256SUMS.txt` from the backup folder), copy `raw\tracker.db`, `raw\tracker.db-wal` and `raw\tracker.db-shm` over the three files in `data\`, then start the server. This returns the database to its pre-migration state.
- **After post-migration writes** (tickets, comments, logins that change data, audit rows): restoring the backup removes that work. Check for it first, and export it if it matters.
- **Backup location:** `AppData\Local\Veyra-backups\live-20261214-175454\`. It contains `raw\` (byte copies of the three files) and `tracker-consistent.db` (a single consistent file made with `VACUUM INTO`). Both were verified. The backup is kept, not deleted.

## B. Pilot database restore

**Not done, and not needed for the migration.**

The three root archives contain no usable database:

| Archive | Result |
|---|---|
| `Veyra-backup-20261213-0023.zip` | Valid zip, source code only. No `tracker.db`. |
| `Veyra-backup-20261212-1934.zip` | Not a readable zip (no end-of-directory record). |
| `Veyra-20261210-1935.zip` | Valid zip, older layout, no database. |

A restore would have no source and would replace the live database, including its uncheckpointed WAL. It is not recommended. If one is ever wanted, first obtain a readable database backup and export the live activity made after it.

## C. Recommendation

1. The migration is applied. It is additive, except for the single settings move (A2), which is verified.
2. Do not run the legacy pilot seed without its own approval (`docs/DEPLOYMENT.md`, section 4). If it is approved, take a fresh backup first.
3. Linking historical tickets to product records needs a separate, approved data-mapping decision. Until then, 0 of 18 issues stay unlinked, and their text snapshots remain the record.
4. Keep the backup until the new configuration has run in use for long enough to be trusted.

## Destructive seed safeguard

Added after the migration, to stop `npm run seed -- --force` from ever reaching live data.

- **What it did before.** `npm run seed -- --force` opened whichever database `DATA_DIR` or the default path pointed to, and then ran `resetDatabase`, which drops every table and deletes the uploads folder. Nothing checked whether the target was live.
- **What it does now.** `server/db/destructive-guard.js` refuses the target unless every check passes, in this order: not the live path (resolved, including symlinks and letter case); not inside the live data folder; the confirmation variable `VEYRA_DESTRUCTIVE_SEED=yes-destroy-this-disposable-database`; a marker file `VEYRA_DISPOSABLE_DATABASE` in the target folder; no pilot markers in an existing database. The checks run before the database is opened. A refusal exits with status 2 and changes nothing.
- **Scope.** Applies to every demo seed run, with or without `--force`.
- **Separate migration command.** `npm run migrate` applies the schema and prints counts. It never seeds or deletes.
- **Tests.** `tests/data/destructive-seed-guard.test.js`, 12 tests, all on temporary folders. The "live" database in those tests is a temporary stand-in. The last test compares path strings only and never opens the real file. The command-level tests check that a refused run leaves the database byte-identical.
- **Not executed.** The destructive seed command was not run against any database as part of this work.

## Temporary copy deletion

The temporary copy `AppData\Local\Temp\p9-migrate-copy\` (a copy of the backup, containing personal data) was removed on 14 Dec, after these checks:

- The live migration was complete and verified.
- No process referenced the copy at the time of the check.
- No later testing depended on it. The post-migration suite uses temporary folders.
- The verified backup was intact (checksums OK).

Each file was overwritten with zeros, then deleted: `tracker.db` (720,896 bytes), `tracker.db-wal` (0 bytes), `tracker.db-shm` (32,768 bytes), and the folder. This is the best removal available on this machine. It does not reach blocks an SSD may have remapped, or copies held by OneDrive or other caches.

## Verification log

| Check | Result |
|---|---|
| Backup checksums (raw and consistent copy) | OK, before migration |
| Live integrity (`PRAGMA integrity_check`) | ok, after migration and after restart |
| Live foreign-key check | 0 violations |
| Live counts, after migration and after restart | identical; no change between the two |
| Legacy seed | not run; `legacy_seed_runs` has 0 rows |
| Automated tests (`npm test`), after the live migration | 332 passing, 0 failing (step 9 above). After the destructive seed guard tests were added: **344 passing, 0 failing**, 45 files. |
| Destructive seed guard tests | 12 passing |
