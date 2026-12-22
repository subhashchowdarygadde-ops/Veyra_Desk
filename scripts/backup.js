'use strict';
// Creates a consistent backup of the configured database and its uploads folder.
// Usage: node scripts/backup.js <new-folder>      (the folder must be new or empty)
const path = require('node:path');
const config = require('../server/config/settings');
const { createBackup } = require('../server/db/backup');

const out = process.argv[2];
if (!out) {
  console.error('Usage: node scripts/backup.js <new-folder>');
  process.exit(2);
}
try {
  const r = createBackup({ sourceFile: config.dbFile, uploadDir: config.uploadDir, outDir: path.resolve(out) });
  console.log(`Backup written to ${r.folder}`);
  console.log(`Database: ${r.manifest.database.file} (${r.manifest.database.bytes} bytes, sha256 ${r.manifest.database.sha256})`);
  console.log(`Uploads folder entries: ${r.manifest.uploadsFolderEntries}`);
} catch (err) {
  console.error(`Backup failed: ${err.message}`);
  process.exit(1);
}
