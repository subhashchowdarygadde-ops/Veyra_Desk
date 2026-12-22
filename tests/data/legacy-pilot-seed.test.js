'use strict';
// Legacy pilot seeding is an explicit operation. Normal start-up never writes it, a new tenant never receives it,
// and the operation itself refuses without authorisation, runs once, never overwrites, and backs up first.
//   node --test tests/data/legacy-pilot-seed.test.js
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'legacy-seed-'));
const ROOT = path.join(__dirname, '..', '..');
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const { openDatabase } = require('../../server/db/database');
const { defaultTenantId } = require('../../server/db/tenancy');
const { keyFromName } = require('../../server/db/catalogue');
const { provisionTenant } = require('../../server/services/tenant-provisioning');
const L = require('../../server/db/legacy-pilot-seed');

let counter = 0;
const newFile = (label) => path.join(tmp, `${label}-${++counter}.db`);
const COUNTED = ['teams', 'tenant_products', 'tenant_categories', 'product_categories', 'legacy_seed_runs', 'configuration_audit'];
const now = () => new Date().toISOString();

// A database as the pilot has it: a tenant with an organisation and no catalogue configuration.
function legacyFile(label) {
  const file = newFile(label);
  const db = openDatabase(file);
  db.prepare('INSERT INTO organisations (name, tenant_id, created_at) VALUES (?, ?, ?)').run(`Pilot Client ${counter}`, defaultTenantId(db), now());
  db.close();
  return file;
}

// Reads counts for one tenant (the first tenant when none is given). Read-only.
function tenantOf(file, tenantId) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return tenantId
      ? db.prepare('SELECT id, slug FROM tenants WHERE id = ?').get(tenantId)
      : db.prepare('SELECT id, slug FROM tenants ORDER BY created_at, id LIMIT 1').get();
  } finally { db.close(); }
}
const slugOf = (file) => tenantOf(file).slug;
function counts(file, tenantId) {
  const id = tenantId || tenantOf(file).id;
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return Object.fromEntries(COUNTED.map((t) => [t, db.prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE tenant_id = ?`).get(id).n]));
  } finally { db.close(); }
}
const ZERO = Object.fromEntries(COUNTED.map((t) => [t, 0]));

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
}

test('normal start-up never seeds the legacy pilot, however many times it runs', () => {
  const file = legacyFile('startup');
  for (let i = 0; i < 3; i += 1) openDatabase(file).close();
  assert.deepEqual(counts(file), ZERO);
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const marker = db.prepare("SELECT key FROM tenant_settings WHERE key LIKE 'catalogue.%'").all().map((r) => r.key);
    assert.deepEqual(marker, [], 'start-up writes no catalogue marker');
  } finally { db.close(); }
});

test('a tenant created by the platform starts empty and stays empty across restarts', () => {
  const file = newFile('new-tenant');
  const db = openDatabase(file);
  const { id } = provisionTenant(db, { name: 'Fresh Tenant', slug: 'fresh-tenant' });
  db.close();
  openDatabase(file).close();
  openDatabase(file).close();
  assert.deepEqual(counts(file, id), ZERO);
});

test('only the explicit operation reaches the legacy pilot data', () => {
  const files = walk(path.join(ROOT, 'server')).filter((f) => f.endsWith('.js'));
  const importsPilot = files.filter((f) => /require\(['"][^'"]*legacy\/pilot['"]\)/.test(fs.readFileSync(f, 'utf8')))
    .map((f) => path.relative(ROOT, f).replace(/\\/g, '/'));
  // The seed module imports the configuration. tenancy.js imports only the pilot's tenant identity (name and slug),
  // used once when a pre-tenancy database gets its first tenant row. It must never read the configuration.
  assert.deepEqual(importsPilot, ['server/db/legacy-pilot-seed.js', 'server/db/tenancy.js'], 'only the seed and the tenant-identity module import the pilot data');
  assert.doesNotMatch(fs.readFileSync(path.join(ROOT, 'server/db/tenancy.js'), 'utf8'), /PILOT_CATALOGUE/, 'tenancy never reads the pilot configuration');
  const importsSeed = files.filter((f) => /require\(['"][^'"]*legacy-pilot-seed['"]\)/.test(fs.readFileSync(f, 'utf8')))
    .map((f) => path.relative(ROOT, f).replace(/\\/g, '/'));
  assert.deepEqual(importsSeed, [], 'no server code path (start-up, provisioning, routes) imports the seed');
});

test('a dry run reads only: the plan lists what would change and nothing is written', () => {
  const file = legacyFile('dry');
  const before = counts(file);
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const plan = L.planLegacyPilotSeed(db, { tenantSlug: slugOf(file) });
    assert.equal(plan.willCreate.teams.length, 5);
    assert.equal(plan.willCreate.products.length, 8);
    assert.equal(plan.willCreate.categories.length, 8);
    assert.equal(plan.willCreate.links, 64);
    assert.equal(plan.alreadyRun, null);
  } finally { db.close(); }
  assert.deepEqual(counts(file), before);
});

test('apply is refused without the authorisation, an operator, an approval, a backup or a known tenant, and writes nothing', () => {
  const file = legacyFile('refuse');
  const before = counts(file);
  const db = openDatabase(file);
  const base = { tenantSlug: slugOf(file), operator: 'Test Operator', approval: 'CHG-1', authorisation: L.AUTHORISATION, backupTo: newFile('refuse-backup') };
  const attempts = [
    { ...base, authorisation: undefined },
    { ...base, authorisation: 'yes' },
    { ...base, operator: '' },
    { ...base, approval: '' },
    { ...base, backupTo: null },
    { ...base, tenantSlug: 'no-such-tenant' },
  ];
  try {
    for (const attempt of attempts) assert.throws(() => L.applyLegacyPilotSeed(db, attempt), L.LegacySeedError);
  } finally { db.close(); }
  assert.deepEqual(counts(file), before);
  assert.equal(fs.existsSync(base.backupTo), false, 'no backup is written when a refusal happens first');
});

test('apply creates the pilot configuration, keeps existing records, records who ran it, and backs up first', () => {
  const file = legacyFile('apply');
  const db = openDatabase(file);
  const tenant = defaultTenantId(db);
  // Records that already exist: a team with the pilot key, and a product the administrator had switched off.
  db.prepare("INSERT INTO teams (tenant_id, key, name, active, created_at) VALUES (?, 'support', 'Support', 1, ?)").run(tenant, now());
  db.prepare('INSERT INTO tenant_products (tenant_id, organisation_id, record_key, name, active, sort_order, created_at, updated_at) VALUES (?, NULL, ?, ?, 0, 1, ?, ?)')
    .run(tenant, keyFromName('Reporting'), 'Reporting', now(), now());
  const backupTo = newFile('apply-backup');
  const result = L.applyLegacyPilotSeed(db, {
    tenantSlug: slugOf(file), operator: 'Test Operator', approval: 'CHG-42', authorisation: L.AUTHORISATION, host: 'test-host', backupTo,
  });
  assert.deepEqual([...result.changes.created.teams].sort(), ['Advisory', 'Implementation', 'Product', 'Technical']);
  assert.equal(result.changes.created.products.length, 7);
  assert.equal(result.changes.created.links, 64);
  assert.deepEqual(result.changes.kept.products, ['Reporting']);
  db.close();

  assert.deepEqual(counts(file), { teams: 5, tenant_products: 8, tenant_categories: 8, product_categories: 64, legacy_seed_runs: 1, configuration_audit: 19 });
  const check = new DatabaseSync(file, { readOnly: true });
  try {
    assert.equal(check.prepare("SELECT active FROM tenant_products WHERE record_key = ?").get(keyFromName('Reporting')).active, 0, 'the switched-off product stays switched off');
    assert.equal(check.prepare("SELECT active FROM teams WHERE key = 'support'").get().active, 1, 'the existing team is untouched');
    const run = check.prepare('SELECT operator, approval_ref, backup_path, host FROM legacy_seed_runs').get();
    assert.deepEqual({ ...run }, { operator: 'Test Operator', approval_ref: 'CHG-42', backup_path: backupTo, host: 'test-host' });
  } finally { check.close(); }

  const backup = new DatabaseSync(backupTo, { readOnly: true });
  try {
    assert.equal(backup.prepare('SELECT COUNT(*) AS n FROM tenant_products').get().n, 1, 'the backup holds the state before the seed');
    assert.equal(backup.prepare('SELECT COUNT(*) AS n FROM teams').get().n, 1);
  } finally { backup.close(); }
});

test('the seed runs once: a second apply is refused and writes nothing', () => {
  const file = legacyFile('once');
  const slug = slugOf(file);
  const db = openDatabase(file);
  const args = { tenantSlug: slug, operator: 'Test Operator', approval: 'CHG-7', authorisation: L.AUTHORISATION };
  L.applyLegacyPilotSeed(db, { ...args, backupTo: newFile('once-1') });
  const after1 = counts(file);
  assert.throws(() => L.applyLegacyPilotSeed(db, { ...args, backupTo: newFile('once-2') }), /cannot run twice/);
  db.close();
  assert.deepEqual(counts(file), after1);
  assert.equal(after1.legacy_seed_runs, 1);
});

test('a name clash with a record under a different key stops the run before any change', () => {
  const file = legacyFile('clash');
  const db = openDatabase(file);
  const tenant = defaultTenantId(db);
  db.prepare("INSERT INTO teams (tenant_id, key, name, active, created_at) VALUES (?, 'advisory-group', 'advisory', 1, ?)").run(tenant, now());
  const before = counts(file);
  assert.throws(() => L.applyLegacyPilotSeed(db, {
    tenantSlug: slugOf(file), operator: 'Test Operator', approval: 'CHG-9', authorisation: L.AUTHORISATION, backupTo: newFile('clash-backup'),
  }), /clashes/);
  db.close();
  assert.deepEqual(counts(file), before);
});

test('the operator script writes nothing without the environment phrase, and a dry run writes nothing', () => {
  const file = legacyFile('cli');
  const before = counts(file);
  const script = path.join(ROOT, 'scripts', 'seed-legacy-pilot.js');
  const run = (args) => {
    try {
      const out = execFileSync(process.execPath, [script, ...args], { env: { ...process.env, VEYRA_LEGACY_PILOT_SEED: '' }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      return { code: 0, out };
    } catch (err) {
      return { code: err.status, out: `${err.stdout || ''}${err.stderr || ''}` };
    }
  };
  const dry = run(['--db', file, '--tenant-slug', slugOf(file)]);
  assert.equal(dry.code, 0, dry.out);
  assert.match(dry.out, /Dry run only/);
  const apply = run(['--db', file, '--tenant-slug', slugOf(file), '--apply', '--operator', 'Test Operator', '--approval', 'CHG-3', '--backup-to', newFile('cli-backup')]);
  assert.equal(apply.code, 2, apply.out);
  assert.match(apply.out, /Not authorised/);
  assert.deepEqual(counts(file), before);
});
