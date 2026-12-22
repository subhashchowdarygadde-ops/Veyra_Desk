'use strict';
// Consistent backups and guarded restores. A backup is written with VACUUM INTO, which reads a consistent snapshot
// (including the write-ahead log) without stopping the server and without changing the source. The uploads folder
// is copied alongside, so attachments are restored with the database. A restore never overwrites an existing file
// and never writes to the live database path: it creates a new file that an operator checks and then moves into
// place while the server is stopped (see docs/DATABASE_BACKUP_AND_RESTORE.md).
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

// Integrity and foreign-key checks on a database file. Returns problems as strings; empty means healthy.
function checkDatabase(file) {
  const db = new DatabaseSync(file);
  try {
    const problems = [];
    const integrity = db.prepare('PRAGMA integrity_check').all().map((r) => r.integrity_check);
    if (integrity.length !== 1 || integrity[0] !== 'ok') problems.push(`integrity_check: ${integrity.slice(0, 5).join('; ')}`);
    const fk = db.prepare('PRAGMA foreign_key_check').all();
    if (fk.length) problems.push(`foreign_key_check: ${fk.length} violation(s)`);
    return problems;
  } finally {
    db.close();
  }
}

// Row counts per table, for the manifest. Counts only: no row content leaves the database.
function tableCounts(file) {
  const db = new DatabaseSync(file);
  try {
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all();
    return Object.fromEntries(tables.map(({ name }) => [name, db.prepare(`SELECT COUNT(*) AS n FROM "${name}"`).get().n]));
  } finally {
    db.close();
  }
}

// Creates <outDir>/tracker-<stamp>.db, a copy of the uploads folder and manifest.json. outDir must be new or empty.
function createBackup({ sourceFile, uploadDir, outDir, now = new Date() }) {
  if (!fs.existsSync(sourceFile)) throw new Error(`Database not found: ${path.basename(sourceFile)}`);
  if (fs.existsSync(outDir) && fs.readdirSync(outDir).length) throw new Error('The backup folder must be new or empty.');
  fs.mkdirSync(outDir, { recursive: true });
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\..+/, '').replace('T', '-');
  const dbName = `tracker-${stamp}.db`;
  const target = path.join(outDir, dbName);
  const src = new DatabaseSync(sourceFile);
  try {
    src.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`);
  } finally {
    src.close();
  }
  const problems = checkDatabase(target);
  if (problems.length) {
    fs.rmSync(target, { force: true });
    throw new Error(`The backup failed its own checks and was removed: ${problems.join(' | ')}`);
  }
  let uploads = 0;
  if (uploadDir && fs.existsSync(uploadDir)) {
    const dest = path.join(outDir, 'uploads');
    fs.cpSync(uploadDir, dest, { recursive: true, errorOnExist: true, force: false });
    uploads = fs.readdirSync(dest).length;
  }
  const manifest = {
    createdAt: now.toISOString(),
    database: { file: dbName, bytes: fs.statSync(target).size, sha256: sha256File(target) },
    uploadsFolderEntries: uploads,
    tables: tableCounts(target),
  };
  fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  return { folder: outDir, file: target, manifest };
}

// Restores a backup to a NEW file. Refuses: an existing target, the live database path, and a backup whose checksum
// does not match its manifest. The copy is made with VACUUM INTO and checked before it is reported as ready.
function restoreBackup({ backupFile, targetFile, livePath }) {
  if (!fs.existsSync(backupFile)) throw new Error('Backup file not found.');
  if (fs.existsSync(targetFile)) throw new Error('The target already exists. A restore never overwrites a file.');
  if (livePath && path.resolve(targetFile).toLowerCase() === path.resolve(livePath).toLowerCase()) {
    throw new Error('A restore never writes to the live database path. Restore to a new file and move it in place with the server stopped.');
  }
  const manifestFile = path.join(path.dirname(backupFile), 'manifest.json');
  if (fs.existsSync(manifestFile)) {
    const expected = JSON.parse(fs.readFileSync(manifestFile, 'utf8')).database?.sha256;
    if (expected && expected !== sha256File(backupFile)) throw new Error('The backup checksum does not match its manifest. Nothing was restored.');
  }
  fs.mkdirSync(path.dirname(targetFile), { recursive: true });
  const src = new DatabaseSync(backupFile);
  try {
    src.exec(`VACUUM INTO '${targetFile.replace(/'/g, "''")}'`);
  } finally {
    src.close();
  }
  const problems = checkDatabase(targetFile);
  if (problems.length) {
    fs.rmSync(targetFile, { force: true });
    throw new Error(`The restored copy failed its checks and was removed: ${problems.join(' | ')}`);
  }
  return { target: targetFile, tables: tableCounts(targetFile) };
}

module.exports = { createBackup, restoreBackup, checkDatabase, tableCounts, sha256File };
