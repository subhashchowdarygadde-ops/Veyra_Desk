'use strict';
// Data-layer tests for roles, teams and memberships (docs/RBAC_DESIGN.md §3 and §8). No HTTP server.
//   node --test tests/data/rbac.test.js
// Tests in this file share one database and run in order: the first tests check the seed, later tests change it.
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rbac-data-'));
process.env.DATA_DIR = tmp;

const { openDatabase, resetDatabase } = require('../../server/db/database');
const { ensureRbac, syncUserRbac, assignStaffTemplate, staffTemplateOf } = require('../../server/db/rbac');
const { seedDemo } = require('../../server/seed');
const { TEMPLATES, ACCOUNT_ROLE_TEMPLATE } = require('../../server/auth/permissions');

const db = openDatabase(path.join(tmp, 'tracker.db'));
after(() => {
  db.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const count = (sql, ...args) => db.prepare(sql).get(...args).n;
const activeRoles = (userId) => db.prepare(
  'SELECT r.key AS key, ur.scope_type AS scope_type, ur.scope_id AS scope_id FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = ? AND ur.revoked_at IS NULL'
).all(userId);
const primaryTeam = (userId) => {
  const row = db.prepare(
    'SELECT t.key AS key FROM team_memberships tm JOIN teams t ON t.id = tm.team_id WHERE tm.user_id = ? AND tm.is_primary = 1 AND tm.removed_at IS NULL'
  ).get(userId);
  return row ? row.key : null;
};
const setLegacyRole = (userId, role) => db.prepare('UPDATE users SET role = ? WHERE id = ?').run(role, userId);

test('templates are seeded, no teams are, and seeding again changes nothing', () => {
  const expectedPermissions = [...TEMPLATES.values()].reduce((n, t) => n + t.permissions.length, 0);
  assert.equal(count('SELECT COUNT(*) AS n FROM roles WHERE is_template = 1'), TEMPLATES.size);
  assert.equal(count('SELECT COUNT(*) AS n FROM role_permissions'), expectedPermissions);
  assert.equal(count('SELECT COUNT(*) AS n FROM teams'), 0); // a new tenant starts with no teams

  ensureRbac(db);
  assert.equal(count('SELECT COUNT(*) AS n FROM roles'), TEMPLATES.size);
  assert.equal(count('SELECT COUNT(*) AS n FROM role_permissions'), expectedPermissions);
  assert.equal(count('SELECT COUNT(*) AS n FROM teams'), 0); // a new tenant starts with no teams
});

test('every demo user has one active role that matches their account type, scoped as the design says', () => {
  seedDemo(db);
  const users = db.prepare('SELECT id, username, role, org_id FROM users').all();
  assert.ok(users.length > 0);
  for (const user of users) {
    const roles = activeRoles(user.id);
    assert.equal(roles.length, 1, `${user.username} should have exactly one active role`);
    // Staff hold the template they were given (the demo gives every staff member support_engineer).
    const expected = user.role === 'staff' ? 'support_engineer' : ACCOUNT_ROLE_TEMPLATE[user.role];
    assert.equal(roles[0].key, expected, `${user.username} role template`);
    if (user.role === 'staff') assert.equal(staffTemplateOf(db, user.id), 'support_engineer');
    if (user.role === 'client') {
      assert.deepEqual([roles[0].scope_type, roles[0].scope_id], ['organisation', user.org_id], `${user.username} is scoped to its organisation`);
    } else {
      assert.deepEqual([roles[0].scope_type, roles[0].scope_id], ['global', null], `${user.username} has a global role`);
    }
  }
});

test('team membership is explicit: the demo workspace has the memberships it was given, and a role never adds one', () => {
  const explicit = { support1: 'support', support2: 'support', product1: 'product', advisory1: 'advisory', impl1: 'implementation' };
  const users = db.prepare('SELECT id, username FROM users').all();
  for (const user of users) {
    assert.equal(primaryTeam(user.id), explicit[user.username] || null, `${user.username} primary team`);
  }
});

test('the database refuses a second primary team for one user', () => {
  const user = db.prepare('SELECT user_id AS id FROM team_memberships WHERE is_primary = 1 AND removed_at IS NULL LIMIT 1').get();
  const other = db.prepare('SELECT id FROM teams WHERE key = ? AND tenant_id = (SELECT tenant_id FROM teams WHERE key = ? LIMIT 1)').get('advisory', 'advisory');
  assert.throws(() => db.prepare(
    'INSERT INTO team_memberships (user_id, team_id, is_primary, added_at) VALUES (?, ?, 1, ?)'
  ).run(user.id, other.id, new Date().toISOString()), /UNIQUE/);
});

test('a global role cannot carry a scope id, and an organisation role must have one', () => {
  const user = db.prepare("SELECT id FROM users WHERE role = 'staff' LIMIT 1").get();
  const role = db.prepare("SELECT id FROM roles WHERE key = 'support_engineer'").get();
  assert.throws(() => db.prepare(
    "INSERT INTO user_roles (user_id, role_id, scope_type, scope_id, granted_at) VALUES (?, ?, 'global', 1, ?)"
  ).run(user.id, role.id, new Date().toISOString()), /CHECK/);
  assert.throws(() => db.prepare(
    "INSERT INTO user_roles (user_id, role_id, scope_type, scope_id, granted_at) VALUES (?, ?, 'organisation', NULL, ?)"
  ).run(user.id, role.id, new Date().toISOString()), /CHECK/);
});

test('changing an account type changes the permission template and never the team membership', () => {
  const user = db.prepare("SELECT id FROM users WHERE username = 'support1'").get();
  assert.equal(primaryTeam(user.id), 'support');
  const historyBefore = count('SELECT COUNT(*) AS n FROM membership_history WHERE user_id = ?', user.id);

  setLegacyRole(user.id, 'team_lead');
  syncUserRbac(db, user.id);
  assert.deepEqual(activeRoles(user.id).map((r) => r.key), ['team_leader'], 'the staff template is removed with the account type');
  assert.equal(primaryTeam(user.id), 'support', 'membership is unchanged by a role change');
  assert.equal(count('SELECT COUNT(*) AS n FROM membership_history WHERE user_id = ?', user.id), historyBefore, 'and nothing is recorded for it');

  setLegacyRole(user.id, 'staff');
  assignStaffTemplate(db, user.id, 'support_engineer');
  syncUserRbac(db, user.id);
  assert.deepEqual(activeRoles(user.id).map((r) => r.key), ['support_engineer']);
  assert.equal(primaryTeam(user.id), 'support');
});

test('a staff template is only for staff, only a staff template, and replaces the previous one', () => {
  const staff = db.prepare("SELECT id FROM users WHERE role = 'staff' LIMIT 1").get();
  const lead = db.prepare("SELECT id FROM users WHERE role = 'team_lead' LIMIT 1").get();
  assert.throws(() => assignStaffTemplate(db, staff.id, 'system_administrator'), /Not a staff permission template/);
  assert.throws(() => assignStaffTemplate(db, lead.id, 'senior_support_engineer'), /Only staff members/);
  assignStaffTemplate(db, staff.id, 'senior_support_engineer');
  assert.deepEqual(activeRoles(staff.id).map((r) => r.key), ['senior_support_engineer']);
  assignStaffTemplate(db, staff.id, 'support_engineer');
  assert.deepEqual(activeRoles(staff.id).map((r) => r.key), ['support_engineer']);
});

test('a client moved to another organisation keeps exactly one active role, scoped to the new organisation', () => {
  const client = db.prepare("SELECT id, org_id FROM users WHERE role = 'client' LIMIT 1").get();
  const other = db.prepare('SELECT id FROM organisations WHERE id <> ? LIMIT 1').get(client.org_id);
  db.prepare('UPDATE users SET org_id = ? WHERE id = ?').run(other.id, client.id);
  syncUserRbac(db, client.id);
  const roles = activeRoles(client.id);
  assert.equal(roles.length, 1);
  assert.deepEqual([roles[0].key, roles[0].scope_type, roles[0].scope_id], ['client_user', 'organisation', other.id]);
});

test('a reset drops the new tables and recreates the templates, but no teams', () => {
  resetDatabase(db);
  assert.equal(count('SELECT COUNT(*) AS n FROM roles WHERE is_template = 1'), TEMPLATES.size);
  assert.equal(count('SELECT COUNT(*) AS n FROM teams'), 0); // a new tenant starts with no teams
  assert.equal(count('SELECT COUNT(*) AS n FROM user_roles'), 0);
});
