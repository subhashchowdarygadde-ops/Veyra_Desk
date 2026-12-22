'use strict';
// Destructive seeding must never reach the live database. Every database here lives in a
// temporary folder; the "live" database is a temporary stand-in for the real one, except
// in the last test, which only compares path strings and never opens the real file.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const { assertDisposableSeedTarget, GuardError, CONFIRM_PHRASE, MARKER_NAME, MARKER_TEXT } = require('../../server/db/destructive-guard');
const { openDatabase } = require('../../server/db/database');
const { seedDemo } = require('../../server/seed');
const config = require('../../server/config/settings');

const ROOT = path.resolve(__dirname, '..', '..');
const SEED = path.join(ROOT, 'server', 'seed.js');
const MIGRATE = path.join(ROOT, 'scripts', 'migrate.js');

function tempFolder(label) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `veyra-guard-${label}-`));
}

function withMarker(folder) {
  fs.writeFileSync(path.join(folder, MARKER_NAME), `${MARKER_TEXT}\n`);
  return folder;
}

function digest(files) {
  const h = crypto.createHash('sha256');
  for (const f of files) if (fs.existsSync(f)) h.update(fs.readFileSync(f));
  return h.digest('hex');
}

function runSeed(dataDir, { phrase = CONFIRM_PHRASE, args = ['--force'], script = SEED } = {}) {
  const env = { ...process.env, DATA_DIR: dataDir };
  delete env.VEYRA_DESTRUCTIVE_SEED;
  if (phrase !== null) env.VEYRA_DESTRUCTIVE_SEED = phrase;
  return spawnSync(process.execPath, [script, ...args], { env, encoding: 'utf8', timeout: 60000 });
}

function tableCount(file, table) {
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
  } finally {
    db.close();
  }
}

// --- Path, location and confirmation checks (in-process, no database written) ---

test('refuses the live database itself, even with a marker and the confirmation phrase', () => {
  const root = tempFolder('live-path');
  const liveData = path.join(root, 'data');
  fs.mkdirSync(liveData);
  withMarker(liveData);
  const live = path.join(liveData, 'tracker.db');
  assert.throws(
    () => assertDisposableSeedTarget({ dbFile: live, liveDbFile: live, env: { VEYRA_DESTRUCTIVE_SEED: CONFIRM_PHRASE } }),
    (err) => err instanceof GuardError && /is the live database/.test(err.message)
  );
  assert.equal(fs.existsSync(live), false, 'the guard must not create the file it refused');
});

test('refuses any database inside the live data folder, whatever its file name', () => {
  const root = tempFolder('live-folder');
  const liveData = path.join(root, 'data');
  fs.mkdirSync(liveData);
  withMarker(liveData);
  const renamed = path.join(liveData, 'renamed-copy.db');
  assert.throws(
    () => assertDisposableSeedTarget({ dbFile: renamed, liveDbFile: path.join(liveData, 'tracker.db'), env: { VEYRA_DESTRUCTIVE_SEED: CONFIRM_PHRASE } }),
    (err) => err instanceof GuardError && /inside the live data folder/.test(err.message)
  );
});

test('refuses the default live location by path (path comparison only, no file is opened)', () => {
  const live = path.join(config.root, 'data', 'tracker.db');
  assert.throws(
    () => assertDisposableSeedTarget({ dbFile: live, liveDbFile: live, env: { VEYRA_DESTRUCTIVE_SEED: CONFIRM_PHRASE } }),
    (err) => err instanceof GuardError && /is the live database/.test(err.message)
  );
});

test('refuses without the confirmation phrase, and with a wrong one', () => {
  const root = tempFolder('phrase');
  const live = path.join(root, 'live', 'tracker.db');
  const target = path.join(withMarker(tempFolder('phrase-target')), 'tracker.db');
  assert.throws(() => assertDisposableSeedTarget({ dbFile: target, liveDbFile: live, env: {} }), /VEYRA_DESTRUCTIVE_SEED/);
  assert.throws(() => assertDisposableSeedTarget({ dbFile: target, liveDbFile: live, env: { VEYRA_DESTRUCTIVE_SEED: 'yes' } }), /VEYRA_DESTRUCTIVE_SEED/);
});

test('refuses a folder without the disposable marker, or with the wrong marker text', () => {
  const live = path.join(tempFolder('marker-live'), 'tracker.db');
  const unmarked = tempFolder('unmarked');
  const env = { VEYRA_DESTRUCTIVE_SEED: CONFIRM_PHRASE };
  assert.throws(() => assertDisposableSeedTarget({ dbFile: path.join(unmarked, 'tracker.db'), liveDbFile: live, env }), /no VEYRA_DISPOSABLE_DATABASE marker/);
  const wrong = tempFolder('wrong-marker');
  fs.writeFileSync(path.join(wrong, MARKER_NAME), 'production\n');
  assert.throws(() => assertDisposableSeedTarget({ dbFile: path.join(wrong, 'tracker.db'), liveDbFile: live, env }), /no VEYRA_DISPOSABLE_DATABASE marker/);
});

test('accepts a disposable folder with the marker and the phrase, and an empty database file', () => {
  const live = path.join(tempFolder('accept-live'), 'tracker.db');
  const target = path.join(withMarker(tempFolder('accept')), 'tracker.db');
  assert.doesNotThrow(() => assertDisposableSeedTarget({ dbFile: target, liveDbFile: live, env: { VEYRA_DESTRUCTIVE_SEED: CONFIRM_PHRASE } }));
});

// --- Content check: a disposable-looking database that holds pilot data is still refused ---

test('refuses a marked database that holds the B-One pilot tenant', () => {
  const folder = withMarker(tempFolder('pilot-tenant'));
  const file = path.join(folder, 'tracker.db');
  const db = openDatabase(file);
  seedDemo(db);
  db.exec("UPDATE tenants SET slug = 'b-one'");
  db.close();
  assert.throws(
    () => assertDisposableSeedTarget({ dbFile: file, liveDbFile: path.join(tempFolder('pilot-live'), 'tracker.db'), env: { VEYRA_DESTRUCTIVE_SEED: CONFIRM_PHRASE } }),
    (err) => err instanceof GuardError && /pilot/.test(err.message)
  );
});

test('refuses a marked database that records a legacy pilot seed run', () => {
  const folder = withMarker(tempFolder('pilot-run'));
  const file = path.join(folder, 'tracker.db');
  const db = openDatabase(file);
  seedDemo(db);
  const tenantId = db.prepare('SELECT id FROM tenants LIMIT 1').get().id;
  db.prepare(`INSERT INTO legacy_seed_runs (tenant_id, seed_id, operator, approval_ref, run_at, changes)
    VALUES (?, 'legacy-pilot-catalogue-v1', 'test', 'test-ref', '2026-12-14T00:00:00Z', '{}')`).run(tenantId);
  db.close();
  assert.throws(
    () => assertDisposableSeedTarget({ dbFile: file, liveDbFile: path.join(tempFolder('pilot-run-live'), 'tracker.db'), env: { VEYRA_DESTRUCTIVE_SEED: CONFIRM_PHRASE } }),
    (err) => err instanceof GuardError && /legacy pilot seed run/.test(err.message)
  );
});

// --- The real commands, run as child processes against temporary folders ---

test('npm run seed --force is refused on a folder without the marker, and the database is byte-identical afterwards', () => {
  const folder = tempFolder('cmd-refused');
  const file = path.join(folder, 'tracker.db');
  const db = openDatabase(file);
  seedDemo(db);
  db.close();
  const before = digest([file, `${file}-wal`]);
  const result = runSeed(folder);
  assert.equal(result.status, 2, result.stderr);
  assert.match(result.stderr, /no VEYRA_DISPOSABLE_DATABASE marker/);
  assert.equal(digest([file, `${file}-wal`]), before, 'a refused run must not change the database');
});

test('npm run seed --force is refused when the phrase is missing, even in a marked folder', () => {
  const folder = withMarker(tempFolder('cmd-no-phrase'));
  const result = runSeed(folder, { phrase: null });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /VEYRA_DESTRUCTIVE_SEED/);
  assert.equal(fs.existsSync(path.join(folder, 'tracker.db')), false);
});

test('npm run seed --force works on a marked, disposable folder with the phrase', () => {
  const folder = withMarker(tempFolder('cmd-ok'));
  const file = path.join(folder, 'tracker.db');
  const result = runSeed(folder);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Demo data created/);
  assert.ok(tableCount(file, 'users') > 0);
  // Without --force, existing demo data is kept and the command says so.
  const again = runSeed(folder, { args: [] });
  assert.equal(again.status, 1);
  assert.match(again.stdout, /already contains data/);
});

test('npm run migrate applies the schema to a fresh folder and seeds nothing', () => {
  const folder = tempFolder('migrate-only');
  const file = path.join(folder, 'tracker.db');
  const env = { ...process.env, DATA_DIR: folder };
  delete env.VEYRA_DESTRUCTIVE_SEED;
  const result = spawnSync(process.execPath, [MIGRATE], { env, encoding: 'utf8', timeout: 60000 });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /integrity_check: ok/);
  for (const table of ['users', 'teams', 'tenant_products', 'tenant_categories', 'product_categories', 'legacy_seed_runs']) {
    assert.equal(tableCount(file, table), 0, `${table} must stay empty after a migration`);
  }
});
