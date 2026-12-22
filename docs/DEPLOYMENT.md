# Deployment and database initialisation

This document says what runs when the server starts, what does not, and how the one optional operation (legacy
pilot seeding) is authorised. The code is in `server/db/database.js` (`openDatabase`), `server/db/catalogue.js`,
`server/db/legacy-pilot-seed.js` and `scripts/seed-legacy-pilot.js`.

## 1. Three kinds of database work

| Kind | What it does | When it runs | Writes business data? |
|---|---|---|---|
| **Schema migration** | Creates missing tables, indexes and triggers, adds missing columns, rebuilds a table when its shape changes. Everything is additive or idempotent. | Every start, by `openDatabase`. | No. A table rebuild keeps every row, and the team rebuild is verified before it commits. |
| **Platform reference data** | Role templates, plans and entitlements, which every tenant shares. Written with `INSERT OR IGNORE`. | Every start. | No tenant data. |
| **Legacy pilot seeding** | Writes the B-One pilot's starter configuration (5 teams, 8 products, 8 categories, 64 links) into the pilot tenant. | **Never at start-up.** Only when an operator runs `scripts/seed-legacy-pilot.js` with authorisation. Once per tenant. | Yes: creates configuration records only. It never updates or deletes an existing record. |

Two further operations are not start-up and are not part of this table:

- **Demo seed** (`npm run seed`): creates a sample workspace for development. `--force` deletes every table and every upload in the database it is pointed at. It is therefore allowed only for a disposable database, as described in section 3a. The live database is always refused.
- **Tenant provisioning** (`server/services/tenant-provisioning.js`): creates an empty tenant. It writes no configuration.

## 2. What start-up does

`openDatabase(file)` runs these steps in order, on every start:

1. Core, tenancy, catalogue and platform schema (`CREATE TABLE IF NOT EXISTS`).
2. `migrate`: additive column migrations.
3. `ensureTenancy`: creates the first tenant row once, if the database has none. A pre-tenancy database that already has organisations receives the pilot's tenant identity (name and slug) at this point. That is identity only, not configuration.
4. `scopeTenantTables`: adds tenant columns, once.
5. `ensureCatalogue`: rebuilds the team table if its shape is old, installs the catalogue triggers, links existing tickets to configuration records that already exist **by name** (only where the id is still empty), and verifies that every ticket points at configuration in its own organisation.
6. `migrateRoles` and `ensureRbac`: role and permission reference data.

Start-up does **not** create teams, products, categories, subcategories, links or assignment rules. It does not write a seed marker. Running it again changes nothing once the schema is current (tested).

## 3. Environments

| Environment | Start command | Database | Legacy pilot seed |
|---|---|---|---|
| Development | `npm start` | `data/tracker.db` or `DATA_DIR` | Never needed. Use `npm run seed` for demo data, in a disposable folder only (section 3a). |
| Testing | `npm test` | A temporary database per test file | Tested directly with temporary copies (`tests/data/legacy-pilot-seed.test.js`). |
| Production (live) | `npm start` | The live database | Only by the operator procedure in section 4, after its own approval. Start-up never does it. |

## 3a. Schema migration and demo seed are separate commands

- **`npm run migrate`** applies the schema to the configured database and prints its table counts and integrity result. It never writes demo or pilot data and never deletes anything. Use it to check or prepare a database; `npm start` also applies the schema.
- **`npm run seed -- --force`** replaces a database with demo data. It is refused unless every check in `server/db/destructive-guard.js` passes, in this order:
  1. The target is not the live database (`<project>/data/tracker.db`), compared by resolved path, so symlinks and letter case do not help.
  2. The target is not inside the live data folder, whatever its file name.
  3. The environment has `VEYRA_DESTRUCTIVE_SEED=yes-destroy-this-disposable-database`.
  4. The target's folder contains a file named `VEYRA_DISPOSABLE_DATABASE` whose text is `disposable-test-database`. Creating that file is the operator's deliberate act.
  5. If the database already exists, it holds no pilot markers (the `b-one` tenant or any legacy seed run). It is opened read-only for this check.

  The checks run before the database is opened, so a refused run changes nothing. A refusal exits with status 2 and says which check failed.

To create a disposable demo database (PowerShell):

```powershell
New-Item -ItemType Directory -Path C:\veyra-demo-db | Out-Null
Set-Content -Path C:\veyra-demo-db\VEYRA_DISPOSABLE_DATABASE -Value 'disposable-test-database'
$env:DATA_DIR = 'C:\veyra-demo-db'
$env:VEYRA_DESTRUCTIVE_SEED = 'yes-destroy-this-disposable-database'
npm run seed -- --force
Remove-Item Env:DATA_DIR, Env:VEYRA_DESTRUCTIVE_SEED
```

Do not point `DATA_DIR` at the live data folder to "fix" a refusal. Tested in `tests/data/destructive-seed-guard.test.js` (12 tests, all on temporary folders): refusals by path, location, phrase, marker and pilot content; a refused run leaves the file byte-identical; the marked demo run works; `npm run migrate` seeds nothing.

The live database is never opened by a test. A test that needs a database uses a copy or a temporary file.

## 4. Legacy pilot seeding (explicit operation)

Preconditions:

- The schema migration for the target database has been approved and applied (it is a separate decision).
- The pilot tenant is identified: you will confirm its identifier with `--tenant-slug`.
- A reviewer has agreed to the approval reference you will record.

Procedure:

1. **Dry run.** Reads only, and writes nothing:
   ```
   node scripts/seed-legacy-pilot.js --db <file> --tenant-slug <slug>
   ```
   Check the list of what would be created, what would be kept, and any conflicts. A conflict means a record with a different key has the same name, and apply will stop.
2. **Stop the server** that uses that database file.
3. **Apply.** Set the authorisation phrase in the environment, then run:
   ```
   set VEYRA_LEGACY_PILOT_SEED=yes-i-approve-legacy-pilot-seed
   node scripts/seed-legacy-pilot.js --db <file> --tenant-slug <slug> --apply \
     --operator "<name>" --approval "<reference>" --backup-to "<new file>" [--live]
   ```
   `--live` is required when `<file>` is the configured live database. `--backup-to` must name a file that does not exist.
4. **Verify.** The script prints the backup path and the changes. Check the counts (teams 5, products 8, categories 8, links 64 for an empty pilot tenant) and `PRAGMA integrity_check`.
5. **Restart** the server.

Safeguards in the code (`server/db/legacy-pilot-seed.js`):

- Refuses without the exact authorisation phrase, an operator name, an approval reference, a new backup file, and a known tenant identifier. Nothing is changed on refusal.
- Plans again inside the write transaction, so a change made in between is caught.
- Creates a record only when no record with its key exists. It never updates, renames, reactivates or deletes an existing record.
- Stops before any write if a name clashes with a record under a different key.
- Runs once per tenant. `legacy_seed_runs` holds one row per tenant and seed (unique), and a second apply is refused whatever the data looks like. An empty table is never taken as permission.
- Takes a consistent backup (`VACUUM INTO`) before the first write.
- Records who ran it, the approval reference, the host, the backup path, the time and the changes (`legacy_seed_runs`). Each created record also has a `configuration_audit` row with action `legacy-seed` and the operator's name.

Rollback: stop the server and restore the backup file over the database files, together with its `-wal` and `-shm` files. This also removes the run record, so the seed can then be applied again under a new approval. Any work done after the backup is lost, so check for that first.

## 5. What is not in the code path

Checked by `tests/data/legacy-pilot-seed.test.js`:

- Only `server/db/legacy-pilot-seed.js` imports the pilot configuration. `server/db/tenancy.js` imports the pilot tenant identity only, and never the configuration.
- No server module imports the seed operation. Start-up, provisioning and the HTTP routes cannot reach it.
- Normal start-up, repeated, on a database with an organisation and no configuration, creates no configuration and writes no seed marker.
- A platform-provisioned tenant is empty after provisioning and after restarts.

Removed in this change, for the record:

- `ensureCatalogue` called `markLegacyPilot` and `ensureTenantCatalogue` on every start. `ensureTenantCatalogue` wrote the pilot configuration for any tenant marked `catalogue.legacy_pilot`.
- `ensureTenantCatalogue` also ran for every tenant at every start. It wrote the `catalogue.seeded` marker.
- `server/services/tenant-provisioning.js` called `ensureTenantCatalogue` when it created a tenant.
- `catalogue.js` imported the pilot configuration at the top of the module.

Kept, with reasons: the ticket-link backfill in `ensureCatalogue` (it links only where a record already exists by name and writes no configuration); the demo seed's `seedRecords` (development only); and the tenant identity import in `tenancy.js` (a name and slug, once, for a pre-tenancy database).

## Platform-specific guides

- Portable Windows deployment (install.ps1, start.ps1, stop.ps1): [WINDOWS_SETUP.md](WINDOWS_SETUP.md). Tested.
- Commercial production on Linux (systemd, HTTPS proxy, backups): [LINUX_DEPLOYMENT.md](LINUX_DEPLOYMENT.md). Prepared, not tested.
- Invitation email configuration: [EMAIL_INTEGRATION.md](EMAIL_INTEGRATION.md).
