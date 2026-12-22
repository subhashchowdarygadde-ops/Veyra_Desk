'use strict';
// Organisation names are unique within a workspace (tenant), not across the whole database.
//
// The original schema declared organisations.name UNIQUE globally. That let anyone in one workspace learn
// that a name was already used by another workspace, so this one-time rebuild replaces the global rule with
// UNIQUE(tenant_id, name). Rows keep their IDs, tenant links and every foreign key, so issues, memberships,
// comments and audit history still point at the same organisations.
//
// The rebuild refuses, and changes nothing, when:
//   - any organisation has no tenant,
//   - a workspace has two organisations whose names match after trimming and ignoring case (these need a
//     business decision: merge, rename or keep; the migration never decides for the administrator),
//   - the table has columns this migration does not know about.

const ORG_NAME_COLUMNS = [
  'id', 'name', 'created_at', 'tenant_id', 'code', 'contact_name', 'contact_email',
  'contact_phone', 'address', 'status', 'notes', 'custom_fields',
];

function uniqueIndexColumns(db, indexName) {
  return db.prepare(`PRAGMA index_info("${indexName.replace(/"/g, '""')}")`).all().map((c) => c.name);
}

function hasLegacyNameRule(db) {
  const indexes = db.prepare('PRAGMA index_list(organisations)').all().filter((i) => i.unique);
  const cols = indexes.map((i) => uniqueIndexColumns(db, i.name).join(','));
  return cols.includes('name') && !cols.includes('tenant_id,name');
}

// Returns { rebuilt: boolean }. Safe to call on every start: it does nothing once the rebuild is done.
function rebuildOrganisationNames(db) {
  if (!hasLegacyNameRule(db)) return { rebuilt: false };

  const existing = db.prepare('PRAGMA table_info(organisations)').all().map((c) => c.name);
  const unknown = existing.filter((c) => !ORG_NAME_COLUMNS.includes(c));
  if (unknown.length) {
    throw new Error(`organisations has unexpected columns (${unknown.join(', ')}); organisation-name migration stopped, nothing changed.`);
  }

  const orphans = db.prepare('SELECT COUNT(*) AS n FROM organisations WHERE tenant_id IS NULL').get().n;
  if (orphans) {
    throw new Error(`${orphans} organisation(s) have no workspace; organisation-name migration stopped, nothing changed.`);
  }

  const duplicates = db.prepare(`
    SELECT tenant_id, lower(trim(name)) AS match_key, COUNT(*) AS n, group_concat(id) AS ids
    FROM organisations GROUP BY tenant_id, lower(trim(name)) HAVING COUNT(*) > 1`).all();
  if (duplicates.length) {
    const err = new Error(`${duplicates.length} workspace(s) have organisations with matching names; resolve them before the organisation-name migration can run. Nothing was changed.`);
    err.duplicates = duplicates;
    throw err;
  }

  // Objects defined on organisations itself (triggers, explicit indexes) are dropped with the old table,
  // so they are captured here and recreated afterwards.
  const attached = db.prepare(`
    SELECT sql FROM sqlite_master
    WHERE tbl_name = 'organisations' AND type IN ('trigger', 'index') AND sql IS NOT NULL`).all();

  const copyColumns = existing.filter((c) => ORG_NAME_COLUMNS.includes(c)).join(', ');
  const before = db.prepare('SELECT COUNT(*) AS n FROM organisations').get().n;
  const seqRow = db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'organisations'").get();
  const sequence = seqRow ? Number(seqRow.seq) : 0;

  db.exec('PRAGMA foreign_keys = OFF');
  db.exec('PRAGMA legacy_alter_table = ON');
  try {
    db.exec('BEGIN IMMEDIATE');
    db.exec(`
      CREATE TABLE organisations_new (
        id           INTEGER PRIMARY KEY AUTOINCREMENT,
        name         TEXT NOT NULL COLLATE NOCASE,
        created_at   TEXT NOT NULL,
        tenant_id    TEXT NOT NULL REFERENCES tenants(id),
        code         TEXT,
        contact_name TEXT,
        contact_email TEXT,
        contact_phone TEXT,
        address      TEXT,
        status       TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive')),
        notes        TEXT,
        custom_fields TEXT,
        UNIQUE (tenant_id, name COLLATE NOCASE)
      )`);
    db.exec(`INSERT INTO organisations_new (${copyColumns}) SELECT ${copyColumns} FROM organisations`);
    const copied = db.prepare('SELECT COUNT(*) AS n FROM organisations_new').get().n;
    if (copied !== before) throw new Error(`row count changed during copy (${before} -> ${copied})`);
    db.prepare("UPDATE sqlite_sequence SET seq = MAX(seq, ?) WHERE name = 'organisations_new'").run(sequence);
    db.exec('DROP TABLE organisations');
    db.exec('ALTER TABLE organisations_new RENAME TO organisations');
    for (const row of attached) db.exec(row.sql);
    const broken = db.prepare('PRAGMA foreign_key_check').all();
    if (broken.length) throw new Error(`foreign key check failed after rebuild (${broken.length} problem(s)); nothing committed.`);
    db.exec('COMMIT');
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch (_) { /* no transaction open */ }
    throw err;
  } finally {
    db.exec('PRAGMA legacy_alter_table = OFF');
    db.exec('PRAGMA foreign_keys = ON');
  }
  return { rebuilt: true, rows: before };
}

module.exports = { rebuildOrganisationNames, hasLegacyNameRule };
