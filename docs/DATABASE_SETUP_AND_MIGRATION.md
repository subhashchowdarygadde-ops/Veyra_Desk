# Database setup and migration

The database is one SQLite file, `data/tracker.db`, opened by Node.js itself (SQLite 3.53.3 in Node 24.19.0). Attachments are in `data/uploads/`.

## What was restored on 22 December 2026

1. The snapshot `tracker-20261221-081832.db` was checked against its SHA-256 in the backup manifest.
2. `scripts/restore.js` wrote it to a new file and checked it. The file was then moved to `data/tracker.db`.
3. `npm run migrate` ran. The schema was already current.
4. Results: integrity check ok, no foreign-key errors, 55 tables, and the same row count as the manifest in every table.

Signing in and opening pages adds sessions, notifications and audit entries, so those counts grow with use.

## Restore again

Stop the server first. Keep the current database: move it aside, do not delete it.

```bash
scripts/local.sh stop
mv data "data-before-restore-$(date +%Y%m%d-%H%M%S)"
mkdir -p data/uploads
node scripts/restore.js "../data/databases/tracker-20261221-081832.db" "$PWD/data/restored.db"
mv data/restored.db data/tracker.db
scripts/local.sh start
```

To restore a newer backup, use its file from `backups/<date>/` and copy its `uploads` folder to `data/uploads`.

## Migrations

The server applies missing schema changes at every start. They add or rebuild structure and never add demo data. To run them alone:

```bash
DATA_DIR="$PWD/data" npm run migrate
```

Run `scripts/local.sh backup` before installing changed code.

## Starter products and categories

The restored workspace has no products or categories, so new tickets cannot be raised. The 18 existing tickets still show theirs.
There are two ways to fix it:

- Add them by hand under Administration, Configuration.
- Run the project's own starter seed. It adds 8 products, 8 categories, their 64 links and the team "Technical". The product and
  category names on the existing tickets all come from this list. It takes a backup first, changes no existing record and can run
  only once. It needs the owner's approval, and the procedure is in [DEPLOYMENT.md](DEPLOYMENT.md), section 4.

Never run `npm run seed -- --force` for this. It replaces a whole database with demo data, and it refuses this one.

More detail: [DATABASE_BACKUP_AND_RESTORE.md](DATABASE_BACKUP_AND_RESTORE.md), [DATABASE_SCHEMA.md](DATABASE_SCHEMA.md).
