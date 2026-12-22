'use strict';
// Applies the schema migration to the configured database and prints table row counts.
// It never seeds demo or pilot data and never deletes anything. Usage: npm run migrate
const config = require('../server/config/settings');
const { openDatabase } = require('../server/db/database');

const db = openDatabase(config.dbFile);
try {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all();
  console.log(`Database: ${config.dbFile}`);
  console.log(`Schema is current. ${tables.length} tables.`);
  for (const { name } of tables) {
    console.log(`  ${name.padEnd(28)} ${db.prepare(`SELECT COUNT(*) AS n FROM "${name}"`).get().n}`);
  }
  console.log(`integrity_check: ${db.prepare('PRAGMA integrity_check').get().integrity_check}`);
} finally {
  db.close();
}
