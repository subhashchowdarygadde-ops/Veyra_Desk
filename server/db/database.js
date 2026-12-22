'use strict';
// Opening, transactions and reset of the database. The table definitions live in schema/core.js (core),
// tenancy.js, catalogue.js, rbac.js and platform-schema.js; additive column migrations live in migrations.js.
// Every start applies them in the same order (see openDatabase).
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { ensureRbac } = require('./rbac');
const { TENANCY_SCHEMA, ensureTenancy } = require('./tenancy');
const { CATALOGUE_SCHEMA, ensureCatalogue } = require('./catalogue');
const { PLATFORM_SCHEMA, PLATFORM_TABLES } = require('./platform-schema');
const { CORE_SCHEMA, CORE_TABLES } = require('./schema/core');
const { migrate } = require('./migrations');
const { ensureOrgImport, ORG_IMPORT_TABLES } = require('./schema/org-import');
const { rebuildOrganisationNames } = require('./schema/organisation-names');
const { scopeTenantTables } = require('./tenant-scope');
const { migrateRoles } = require('./role-migration');

// Tables dropped by resetDatabase(), children first.
const TABLES = [...ORG_IMPORT_TABLES, ...PLATFORM_TABLES, ...CORE_TABLES];

function openDatabase(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  db.exec(CORE_SCHEMA);
  db.exec(TENANCY_SCHEMA);
  db.exec(CATALOGUE_SCHEMA);
  db.exec(PLATFORM_SCHEMA);
  migrate(db);
  ensureTenancy(db);
  scopeTenantTables(db);
  ensureCatalogue(db);
  rebuildOrganisationNames(db);
  ensureOrgImport(db);
  migrateRoles(db);
  ensureRbac(db);
  return db;
}

// Runs fn inside a write transaction; rolls back if it throws.
function transaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

// Drops every table and recreates the schema. Used only by the demo seeder (--force).
function resetDatabase(db) {
  db.exec('PRAGMA foreign_keys = OFF;');
  for (const table of TABLES) db.exec(`DROP TABLE IF EXISTS ${table};`);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(CORE_SCHEMA);
  db.exec(TENANCY_SCHEMA);
  db.exec(CATALOGUE_SCHEMA);
  db.exec(PLATFORM_SCHEMA);
  migrate(db);
  ensureTenancy(db);
  scopeTenantTables(db);
  ensureCatalogue(db);
  rebuildOrganisationNames(db);
  ensureOrgImport(db);
  migrateRoles(db);
  ensureRbac(db);
}

module.exports = { openDatabase, transaction, resetDatabase };
