'use strict';
// Tenant scoping of templates, appreciation categories and the recognition duplicate policy.
// Starts from the table shapes earlier releases had (shared by every company), then checks the
// one-time migration: rows keep their ids and move to the pilot tenant, the policy moves to tenant
// settings, a second run changes nothing, and names are unique per tenant rather than globally.
//   node --test tests/data/tenant-scope.test.js
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDatabase } = require('../../server/db/database');
const { scopeTenantTables } = require('../../server/db/tenant-scope');
const { defaultTenantId } = require('../../server/db/tenancy');
const { provisionTenant } = require('../../server/services/tenant-provisioning');
const { getPolicy } = require('../../server/services/recognition');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tenant-scope-'));

// A database whose templates, categories and policy are in the earlier, unscoped shape.
function legacyDatabase(name) {
  const db = openDatabase(path.join(dir, `${name}.db`));
  const now = new Date().toISOString();
  db.exec('PRAGMA foreign_keys = OFF;');
  db.exec('DROP TABLE templates; DROP TABLE appreciation_categories;');
  db.exec(`
    CREATE TABLE templates (
      id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE, subject TEXT NOT NULL,
      body TEXT NOT NULL, updated_at TEXT NOT NULL, updated_by INTEGER REFERENCES users(id));
    CREATE TABLE appreciation_categories (
      id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE COLLATE NOCASE,
      description TEXT NOT NULL DEFAULT '', points INTEGER NOT NULL CHECK (points BETWEEN 1 AND 100),
      active INTEGER NOT NULL DEFAULT 1, sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
  `);
  db.exec('PRAGMA foreign_keys = ON;');
  db.prepare("INSERT INTO templates (name, subject, body, updated_at) VALUES ('Legacy welcome', 'Welcome', 'Legacy body text.', ?)").run(now);
  db.prepare("INSERT INTO templates (name, subject, body, updated_at) VALUES ('Legacy closure', 'Closed', 'Legacy closure text.', ?)").run(now);
  db.prepare("INSERT INTO appreciation_categories (name, description, points, created_at, updated_at) VALUES ('Teamwork', '', 5, ?, ?)").run(now, now);
  db.prepare("INSERT INTO appreciation_categories (name, description, points, created_at, updated_at) VALUES ('Quality', '', 10, ?, ?)").run(now, now);
  db.prepare("INSERT INTO settings (key, value, updated_at) VALUES ('appreciation_duplicate_policy', 'unlimited', ?)").run(now);
  return db;
}

test('the one-time migration moves shared rows to the pilot tenant and keeps their ids', () => {
  const db = legacyDatabase('migrate');
  const pilot = defaultTenantId(db);
  scopeTenantTables(db);

  const templateCols = db.prepare('PRAGMA table_info(templates)').all().map((c) => c.name);
  assert.ok(templateCols.includes('tenant_id'));
  const templates = db.prepare('SELECT id, tenant_id, name FROM templates ORDER BY id').all();
  assert.deepEqual(templates.map((t) => [t.id, t.tenant_id, t.name]), [
    [1, pilot, 'Legacy welcome'],
    [2, pilot, 'Legacy closure'],
  ]);
  const categories = db.prepare('SELECT id, tenant_id, name, points FROM appreciation_categories ORDER BY id').all();
  assert.deepEqual(categories.map((c) => [c.id, c.tenant_id, c.name, c.points]), [
    [1, pilot, 'Teamwork', 5],
    [2, pilot, 'Quality', 10],
  ]);

  // The global policy row became the pilot tenant's own setting.
  assert.equal(db.prepare("SELECT 1 FROM settings WHERE key = 'appreciation_duplicate_policy'").get(), undefined);
  assert.equal(getPolicy(db, pilot), 'unlimited');
  db.close();
});

test('running the migration again changes nothing', () => {
  const db = legacyDatabase('rerun');
  scopeTenantTables(db);
  const before = JSON.stringify([
    db.prepare('SELECT * FROM templates ORDER BY id').all(),
    db.prepare('SELECT * FROM appreciation_categories ORDER BY id').all(),
    db.prepare("SELECT * FROM tenant_settings WHERE key = 'recognition.duplicate_policy'").all(),
  ]);
  scopeTenantTables(db);
  scopeTenantTables(db);
  const after = JSON.stringify([
    db.prepare('SELECT * FROM templates ORDER BY id').all(),
    db.prepare('SELECT * FROM appreciation_categories ORDER BY id').all(),
    db.prepare("SELECT * FROM tenant_settings WHERE key = 'recognition.duplicate_policy'").all(),
  ]);
  assert.equal(after, before);
  db.close();
});

test('names are unique within a tenant, not across tenants, and a new tenant starts with the default policy', () => {
  const db = legacyDatabase('names');
  const pilot = defaultTenantId(db);
  scopeTenantTables(db);
  const second = provisionTenant(db, { name: 'Second Co', slug: 'second-co' }).id;

  // The same template name is allowed in another tenant...
  db.prepare("INSERT INTO templates (tenant_id, name, subject, body, updated_at) VALUES (?, 'Legacy welcome', 'Hi', 'Second tenant body.', ?)")
    .run(second, new Date().toISOString());
  // ...but not twice in the same tenant.
  assert.throws(() => db.prepare("INSERT INTO templates (tenant_id, name, subject, body, updated_at) VALUES (?, 'Legacy welcome', 'Hi', 'Duplicate body.', ?)")
    .run(pilot, new Date().toISOString()), /UNIQUE/);

  assert.equal(getPolicy(db, second), 'once_per_ticket');
  assert.equal(getPolicy(db, pilot), 'unlimited');
  db.close();
});
