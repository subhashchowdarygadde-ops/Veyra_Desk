'use strict';
// The role and team migration (server/db/role-migration.js), run on a database in the earlier shape:
// team-named roles (support, product, ...) and an unassigned team stored as an empty string.
// Checks that every person keeps the same permissions and team memberships, that tickets keep their teams,
// that the new constraints hold, and that running the migration again changes nothing.
//   node --test tests/data/role-migration.test.js
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'role-migration-'));
process.env.DATA_DIR = tmp;

const { openDatabase } = require('../../server/db/database');
const { rebuildTable, storedDdl } = require('../../server/db/rebuild');
const { migrateRoles } = require('../../server/db/role-migration');
const { staffTemplateOf } = require('../../server/db/rbac');
const { permissionsFromDb } = require('../../server/auth/permissions');
const { seedDemo } = require('../../server/seed');

const db = openDatabase(path.join(tmp, 'legacy.db'));
after(() => {
  db.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});
seedDemo(db);

const NEW_CHECK = "CHECK (role IN ('administrator','team_lead','staff','client'))";
const OLD_CHECK = "CHECK (role IN ('administrator','team_lead','support','product','advisory','implementation','client'))";
const LEGACY_NAME = { support1: 'support', support2: 'support', product1: 'product', advisory1: 'advisory', impl1: 'implementation' };

// Put the database back into the earlier shape, using the same rebuild helper the migration uses.
function toEarlierShape() {
  rebuildTable(db, 'users', { create: storedDdl(db, 'users', { replace: [[NEW_CHECK, OLD_CHECK]] }),
    select: { role: "CASE WHEN role = 'staff' THEN 'support' ELSE role END" } });
  for (const [username, legacy] of Object.entries(LEGACY_NAME)) {
    db.prepare('UPDATE users SET role = ? WHERE username = ?').run(legacy, username);
  }
  const first = db.prepare('SELECT MIN(id) AS id FROM issues').get().id;
  db.prepare('UPDATE issues SET responsible_team = NULL WHERE id = ?').run(first); // unassigned, in the new shape
  rebuildTable(db, 'issues', { create: storedDdl(db, 'issues', { replace: [['responsible_team    TEXT,', 'responsible_team    TEXT NOT NULL,']] }),
    select: { responsible_team: "COALESCE(responsible_team, '')" } });
  return first;
}

const people = () => db.prepare('SELECT id, username, role FROM users ORDER BY id').all().map((u) => ({
  ...u,
  permissions: [...permissionsFromDb(db, { id: u.id })].sort(),
  template: u.role === 'staff' ? staffTemplateOf(db, u.id) : null,
  team: (db.prepare('SELECT t.key AS key FROM team_memberships tm JOIN teams t ON t.id = tm.team_id WHERE tm.user_id = ? AND tm.is_primary = 1 AND tm.removed_at IS NULL').get(u.id) || {}).key ?? null,
}));

test('the earlier shape really has team-named roles and an empty unassigned team', () => {
  const unassigned = toEarlierShape();
  const roles = new Set(db.prepare('SELECT role FROM users').all().map((r) => r.role));
  assert.ok(roles.has('support') && roles.has('product'));
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM issues WHERE id = ? AND responsible_team = ''").get(unassigned).n, 1);
});

test('the migration keeps every person\'s permissions and team, and turns team-named roles into staff', () => {
  const before = people();
  const issueCount = db.prepare('SELECT COUNT(*) AS n FROM issues').get().n;
  const unassigned = db.prepare("SELECT MIN(id) AS id FROM issues").get().id;

  migrateRoles(db);

  const after = people();
  assert.deepEqual(after.map((p) => [p.id, p.username]), before.map((p) => [p.id, p.username]));
  for (const [i, p] of after.entries()) {
    assert.deepEqual(p.permissions, before[i].permissions, `${p.username} permissions`);
    assert.equal(p.team, before[i].team, `${p.username} team`);
    if (LEGACY_NAME[p.username]) assert.equal(p.role, 'staff', `${p.username} is now staff`);
  }
  assert.deepEqual(after.filter((p) => p.role === 'staff').map((p) => p.template), after.filter((p) => p.role === 'staff').map(() => 'support_engineer'));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM issues').get().n, issueCount, 'no ticket is lost');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM issues WHERE responsible_team = ''").get().n, 0, 'no empty-string team remains');
  assert.equal(db.prepare('SELECT responsible_team AS t FROM issues WHERE id = ?').get(unassigned).t, null, 'the unassigned ticket is NULL');
});

test('the new constraints hold: a team-named role is refused, and an unassigned team is allowed', () => {
  const user = db.prepare("SELECT id FROM users WHERE role = 'staff' LIMIT 1").get();
  assert.throws(() => db.prepare("UPDATE users SET role = 'support' WHERE id = ?").run(user.id), /CHECK/);
  const issue = db.prepare('SELECT id FROM issues LIMIT 1').get();
  db.prepare('UPDATE issues SET responsible_team = NULL WHERE id = ?').run(issue.id);
});

test('the triggers that link tickets to teams survive the migration, and running it again changes nothing', () => {
  const schemaBefore = db.prepare("SELECT name, sql FROM sqlite_master WHERE type IN ('table','trigger') ORDER BY name").all();
  const triggers = db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'issues_team_%'").get().n;
  assert.equal(triggers, 2);
  migrateRoles(db);
  migrateRoles(db);
  assert.deepEqual(db.prepare("SELECT name, sql FROM sqlite_master WHERE type IN ('table','trigger') ORDER BY name").all(), schemaBefore);
});
