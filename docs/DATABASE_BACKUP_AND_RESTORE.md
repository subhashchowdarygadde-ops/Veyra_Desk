# Database backup and restore

## What a backup contains

`scripts/backup.js <new-folder>` writes:

- `tracker-<timestamp>.db`: a consistent copy made with `VACUUM INTO`. It reads a snapshot that includes the write-ahead
  log, so it can run while the server is running, and it does not change the source.
- `uploads/`: a copy of the attachments folder, so attachments are restored with the database.
- `manifest.json`: creation time, file size, SHA-256 of the database, and row counts per table. It contains no row content.

The backup refuses a folder that already has files, and it checks the copy (`integrity_check`, `foreign_key_check`)
before reporting success. A failed check removes the copy.

## Restore

`scripts/restore.js <backup.db> <new-target.db>` writes a **new** file and checks it. It refuses:

- an existing target (it never overwrites);
- the live database path;
- a backup whose SHA-256 does not match `manifest.json`.

To put a restored copy into service, an operator does this with the server **stopped**:

1. Stop the server and confirm nothing holds the database open.
2. Keep the current database and its `-wal`/`-shm` files. Move them to a dated folder; do not delete them.
3. Move the restored file to `data/tracker.db`, and copy `uploads/` back to `data/uploads/` if attachments are needed.
4. Start the server and check that the row counts shown by `npm run migrate` match the manifest.

## Limits

- Backups are manual. There is no schedule yet.
- The restore procedure has been tested against temporary databases only (`tests/data/backup-restore.test.js`). It has not
  been drilled against the production pilot database.
- Each backup holds personal data. Store backups in a location with the same access controls as the live data, and
  never inside the source folder.

## Live migration record (14 December 2026)

Applied to the live database on a controlled restart. Nothing was restored, reset or re-seeded.

**Backups.** Taken immediately before the live migration into a new folder, `%LOCALAPPDATA%\Veyra-backups\pre-org-names-20261214-211215`
(database file `tracker-20261214-154216.db`, 712,704 bytes). The manifest checksum matches the file, integrity
check is `ok`, foreign-key check reports no problems, and the backup holds 11 users, 3 organisations, 18 issues and
35 audit rows. Existing backups (`live-20261214-175454` and `pre-switch-20261214-175600`) were not changed or deleted.

**Migrations applied, in order:**

1. Additive: organisations gained `code`, `contact_name`, `contact_email`, `contact_phone`, `address`, `status` and
   `notes`; two new empty tables were created, `org_import_jobs` and `org_import_rows`.
2. Organisation names: the global rule `UNIQUE(name)` was replaced by `UNIQUE(tenant_id, name)` (case-insensitive).
   The table was rebuilt inside one transaction. The three existing organisations kept their IDs, names and
   workspace links; the triggers on the table were recreated unchanged; the foreign-key check was clean before commit.

**Duplicate organisation names.** None. Before the rebuild, the check for names that match within a workspace (after
trimming and ignoring case) found no duplicates, so no business decision was needed. The rebuild would have stopped
and changed nothing if any had been found.

**Rehearsal.** The same migration was run first on a copy of the pre-migration backup, using the production bootstrap.
Results matched the live result: organisations identical, triggers identical, integrity ok, foreign-key violations 0,
and the only table-count change was the two new tables.

**After the live migration.** Integrity `ok`; foreign-key violations 0; the legacy global name rule is absent; the
organisation table is identical to the backup; the only table-count differences are the two new, empty tables.
Startup retention found nothing to clear on the live data (no employee or organisation import jobs and no invitations).

**Restarts.** The server was restarted twice: once to apply the migrations, and once to load a later code fix that
scopes the alert sweep to the requesting workspace (no schema change). Both restarts were graceful stops followed by
a fresh start from the project folder. The second restart's startup log shows the same database path.

**Not done.** No restore was performed on the live database. Restore was tested on a copy (see `tests/data/backup-restore.test.js`).
