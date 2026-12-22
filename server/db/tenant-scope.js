'use strict';
// One-time, idempotent tenant scoping for tables that earlier releases shared between every company:
//   - templates and appreciation_categories gain tenant_id (their rows move to the pilot tenant, because
//     before tenancy there was only one company). Row ids are kept, so appreciations still point at them.
//   - the recognition duplicate policy moves from the global settings table to the tenant's settings.
// On a fresh database the tables are already created in their tenant-scoped shape and this does nothing.
const { defaultTenantId } = require('./tenancy');
const { templatesDdl, categoriesDdl } = require('./schema/core');
const { rebuildTable } = require('./rebuild');

const DDL = { templates: templatesDdl, appreciation_categories: categoriesDdl };

function hasColumn(db, table, column) {
  return db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column);
}

// Moves the recognition duplicate policy into the tenant's own settings. Only the pilot tenant held the
// old global value; every other tenant starts with the default (once per ticket).
function movePolicy(db, tenantId) {
  const row = db.prepare("SELECT value FROM settings WHERE key = 'appreciation_duplicate_policy'").get();
  if (!row) return;
  const policy = row.value === 'unlimited' ? 'unlimited' : 'once_per_ticket';
  db.prepare(
    `INSERT INTO tenant_settings (tenant_id, key, value) VALUES (?, 'recognition.duplicate_policy', ?)
     ON CONFLICT(tenant_id, key) DO NOTHING`
  ).run(tenantId, JSON.stringify(policy));
  db.prepare("DELETE FROM settings WHERE key = 'appreciation_duplicate_policy'").run();
}

// Runs once per start; safe to repeat. Call after ensureTenancy (it needs a tenant to own the rows).
function scopeTenantTables(db) {
  const tenantId = defaultTenantId(db);
  if (!/^[a-z0-9_]+$/.test(tenantId)) throw new Error('Unexpected tenant id format.');
  for (const table of Object.keys(DDL)) {
    if (hasColumn(db, table, 'tenant_id')) continue;
    rebuildTable(db, table, { create: DDL[table], add: { tenant_id: `'${tenantId}'` } });
    if (table === 'appreciation_categories') {
      // Only the references this rebuild can affect are checked here.
      const orphans = db.prepare(
        'SELECT COUNT(*) AS n FROM appreciations WHERE category_id IS NOT NULL AND category_id NOT IN (SELECT id FROM appreciation_categories)'
      ).get().n;
      if (orphans) throw new Error(`${orphans} appreciation(s) point at a missing category while scoping ${table}.`);
    }
  }
  movePolicy(db, tenantId);
}

module.exports = { scopeTenantTables };
