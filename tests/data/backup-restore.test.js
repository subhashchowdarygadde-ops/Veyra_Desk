'use strict';
// Backup and restore. Runs only on temporary databases. Covers a consistent copy with its uploads, the refusals
// (existing folder, existing target, live path, tampered backup) and that a restored copy has the same rows.
//   node --test tests/data/backup-restore.test.js
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDatabase } = require('../../server/db/database');
const { seedDemo } = require('../../server/seed');
const { createBackup, restoreBackup, tableCounts, checkDatabase } = require('../../server/db/backup');

function sourceDatabase() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'veyra-bk-src-'));
  const file = path.join(dir, 'tracker.db');
  const db = openDatabase(file);
  seedDemo(db);
  db.close();
  const uploads = path.join(dir, 'uploads');
  fs.mkdirSync(uploads);
  fs.writeFileSync(path.join(uploads, 'a.txt'), 'attachment body');
  return { dir, file, uploads };
}

test('a backup is a consistent copy with its uploads and a manifest, and the source is unchanged', () => {
  const src = sourceDatabase();
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'veyra-bk-out-')), 'b1');
  const before = tableCounts(src.file);
  const r = createBackup({ sourceFile: src.file, uploadDir: src.uploads, outDir: out });
  assert.deepEqual(checkDatabase(r.file), []);
  assert.deepEqual(r.manifest.tables, before, 'every table has the same row count');
  assert.equal(fs.readFileSync(path.join(out, 'uploads', 'a.txt'), 'utf8'), 'attachment body');
  assert.ok(fs.existsSync(path.join(out, 'manifest.json')));
  assert.deepEqual(tableCounts(src.file), before, 'the source database is unchanged');
});

test('a backup refuses a folder that already has files', () => {
  const src = sourceDatabase();
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'veyra-bk-busy-'));
  fs.writeFileSync(path.join(out, 'keep.txt'), 'do not overwrite');
  assert.throws(() => createBackup({ sourceFile: src.file, uploadDir: src.uploads, outDir: out }), /new or empty/);
  assert.equal(fs.readFileSync(path.join(out, 'keep.txt'), 'utf8'), 'do not overwrite');
});

test('a restore writes a new checked copy with the same rows', () => {
  const src = sourceDatabase();
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'veyra-bk-r-')), 'b');
  const { file } = createBackup({ sourceFile: src.file, uploadDir: src.uploads, outDir: out });
  const target = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'veyra-restored-')), 'restored.db');
  const r = restoreBackup({ backupFile: file, targetFile: target, livePath: src.file });
  assert.deepEqual(r.tables, tableCounts(src.file));
  assert.deepEqual(checkDatabase(target), []);
});

test('a restore never overwrites an existing file', () => {
  const src = sourceDatabase();
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'veyra-bk-o-')), 'b');
  const { file } = createBackup({ sourceFile: src.file, uploadDir: src.uploads, outDir: out });
  const existing = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'veyra-exist-')), 'other.db');
  fs.writeFileSync(existing, 'not a database');
  assert.throws(() => restoreBackup({ backupFile: file, targetFile: existing, livePath: src.file }), /never overwrites/);
  assert.equal(fs.readFileSync(existing, 'utf8'), 'not a database');
});

test('a restore refuses the live database path, even when the file is missing', () => {
  const src = sourceDatabase();
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'veyra-bk-l-')), 'b');
  const { file } = createBackup({ sourceFile: src.file, uploadDir: src.uploads, outDir: out });
  const live = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'veyra-live-')), 'tracker.db');
  assert.throws(() => restoreBackup({ backupFile: file, targetFile: live, livePath: live }), /never writes to the live database path/);
  assert.equal(fs.existsSync(live), false);
});

test('a backup whose checksum no longer matches its manifest is not restored', () => {
  const src = sourceDatabase();
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'veyra-bk-t-')), 'b');
  const { file } = createBackup({ sourceFile: src.file, uploadDir: src.uploads, outDir: out });
  const manifest = path.join(out, 'manifest.json');
  const m = JSON.parse(fs.readFileSync(manifest, 'utf8'));
  m.database.sha256 = '0'.repeat(64);
  fs.writeFileSync(manifest, JSON.stringify(m));
  const target = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'veyra-tamper-')), 'x.db');
  assert.throws(() => restoreBackup({ backupFile: file, targetFile: target, livePath: src.file }), /checksum does not match/);
  assert.equal(fs.existsSync(target), false);
});

test('a backup of a missing database is refused', () => {
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'veyra-bk-m-')), 'b');
  assert.throws(() => createBackup({ sourceFile: path.join(out, 'nope.db'), outDir: out }), /Database not found/);
});
