'use strict';
// The one-time organisation-name rebuild: global UNIQUE(name) becomes UNIQUE(tenant_id, name).
// Tested on a database shaped like the legacy schema (with a child table, triggers and an id gap).
//   node --test tests/data/organisation-names.test.js
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { rebuildOrganisationNames, hasLegacyNameRule } = require('../../server/db/schema/organisation-names');

function legacyDb() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(`
    CREATE TABLE tenants (id TEXT PRIMARY KEY, name TEXT NOT NULL);
    CREATE TABLE organisations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE COLLATE NOCASE,
      created_at TEXT NOT NULL,
      tenant_id TEXT REFERENCES tenants(id),
      code TEXT, contact_name TEXT, contact_email TEXT, contact_phone TEXT, address TEXT,
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive')),
      notes TEXT
    );
    CREATE TRIGGER trg_organisations_tenant_required BEFORE INSERT ON organisations
    WHEN NEW.tenant_id IS NULL BEGIN SELECT RAISE(ABORT, 'organisation needs a tenant'); END;
    CREATE TABLE issues (id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL REFERENCES organisations(id), title TEXT);
    CREATE TRIGGER trg_issues_org_exists BEFORE INSERT ON issues
    WHEN NOT EXISTS (SELECT 1 FROM organisations o WHERE o.id = NEW.org_id)
    BEGIN SELECT RAISE(ABORT, 'issue needs an organisation'); END;
    INSERT INTO tenants (id, name) VALUES ('t1', 'One'), ('t2', 'Two');
  `);
  return db;
}

const at = '2026-01-01T00:00:00.000Z';
const orgs = (db) => db.prepare('SELECT id, name, tenant_id FROM organisations ORDER BY id').all();
const names = (db, type) => db.prepare("SELECT name FROM sqlite_master WHERE type = ? ORDER BY name").all(type).map((r) => r.name);

test('the legacy global rule is detected, and rebuilt into a per-workspace rule', () => {
  const db = legacyDb();
  db.prepare('INSERT INTO organisations (name, created_at, tenant_id) VALUES (?,?,?)').run('Acme', at, 't1');
  db.prepare('INSERT INTO organisations (name, created_at, tenant_id) VALUES (?,?,?)').run('Beta', at, 't1');
  db.prepare('INSERT INTO issues (org_id, title) VALUES (1, ?)').run('linked');
  assert.equal(hasLegacyNameRule(db), true);
  const before = orgs(db);

  assert.deepEqual(rebuildOrganisationNames(db), { rebuilt: true, rows: 2 });

  assert.equal(hasLegacyNameRule(db), false);
  assert.deepEqual(orgs(db), before, 'ids, names and tenants are unchanged');
  assert.equal(db.prepare('SELECT org_id FROM issues').get().org_id, 1, 'child rows still point at the same organisation');
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
});

test('after the rebuild the same name is allowed in another workspace, and refused within one', () => {
  const db = legacyDb();
  db.prepare('INSERT INTO organisations (name, created_at, tenant_id) VALUES (?,?,?)').run('Acme', at, 't1');
  rebuildOrganisationNames(db);
  db.prepare('INSERT INTO organisations (name, created_at, tenant_id) VALUES (?,?,?)').run('Acme', at, 't2');
  assert.throws(
    () => db.prepare('INSERT INTO organisations (name, created_at, tenant_id) VALUES (?,?,?)').run('acme', at, 't1'),
    /UNIQUE/,
  );
  assert.equal(orgs(db).length, 2);
});

test('triggers on the table and on child tables are kept, and the id sequence does not go backwards', () => {
  const db = legacyDb();
  db.prepare('INSERT INTO organisations (name, created_at, tenant_id) VALUES (?,?,?)').run('Acme', at, 't1');
  db.prepare('INSERT INTO organisations (name, created_at, tenant_id) VALUES (?,?,?)').run('Beta', at, 't1');
  db.prepare('DELETE FROM organisations WHERE id = 2').run(); // leaves a gap at the top of the sequence
  rebuildOrganisationNames(db);
  assert.ok(names(db, 'trigger').includes('trg_organisations_tenant_required'));
  assert.ok(names(db, 'trigger').includes('trg_issues_org_exists'));
  const next = Number(db.prepare('INSERT INTO organisations (name, created_at, tenant_id) VALUES (?,?,?)').run('Gamma', at, 't1').lastInsertRowid);
  assert.equal(next, 3, 'a deleted organisation id is not handed out again');
  assert.throws(() => db.prepare('INSERT INTO organisations (name, created_at, tenant_id) VALUES (?,?,?)').run('Null tenant', at, null), /needs a tenant/);
});

test('names that match after trimming and case within one workspace stop the rebuild and change nothing', () => {
  const db = legacyDb();
  db.prepare('INSERT INTO organisations (name, created_at, tenant_id) VALUES (?,?,?)').run('Acme', at, 't1');
  db.prepare('INSERT INTO organisations (name, created_at, tenant_id) VALUES (?,?,?)').run('Acme ', at, 't1');
  const before = orgs(db);
  let caught;
  try { rebuildOrganisationNames(db); } catch (err) { caught = err; }
  assert.ok(caught, 'the rebuild must refuse');
  assert.equal(caught.duplicates.length, 1);
  assert.equal(caught.duplicates[0].tenant_id, 't1');
  assert.equal(hasLegacyNameRule(db), true, 'the legacy rule is still in place');
  assert.deepEqual(orgs(db), before, 'nothing was changed');
  assert.equal(db.prepare('PRAGMA foreign_keys').get().foreign_keys, 1, 'foreign keys are switched back on');
});

test('an organisation with no workspace stops the rebuild and changes nothing', () => {
  const db = legacyDb();
  db.exec('DROP TRIGGER trg_organisations_tenant_required');
  db.prepare('INSERT INTO organisations (name, created_at, tenant_id) VALUES (?,?,?)').run('Orphan', at, null);
  assert.throws(() => rebuildOrganisationNames(db), /no workspace/);
  assert.equal(hasLegacyNameRule(db), true);
});

test('running the rebuild again does nothing', () => {
  const db = legacyDb();
  db.prepare('INSERT INTO organisations (name, created_at, tenant_id) VALUES (?,?,?)').run('Acme', at, 't1');
  rebuildOrganisationNames(db);
  assert.deepEqual(rebuildOrganisationNames(db), { rebuilt: false });
});
