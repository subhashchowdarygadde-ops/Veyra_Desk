'use strict';
// Restores a backup database to a NEW file. It never overwrites an existing file or the live database path.
// Usage: node scripts/restore.js <backup.db> <new-target.db>
const path = require('node:path');
const config = require('../server/config/settings');
const { restoreBackup } = require('../server/db/backup');

const [backup, target] = process.argv.slice(2);
if (!backup || !target) {
  console.error('Usage: node scripts/restore.js <backup.db> <new-target.db>');
  process.exit(2);
}
try {
  const r = restoreBackup({ backupFile: path.resolve(backup), targetFile: path.resolve(target), livePath: config.dbFile });
  console.log(`Restored copy written and checked: ${r.target}`);
  console.log(`Tables: ${Object.keys(r.tables).length}. Move the file into place only with the server stopped.`);
} catch (err) {
  console.error(`Restore failed: ${err.message}`);
  process.exit(1);
}
