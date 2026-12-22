'use strict';
// The sync-roles command (docs/RBAC_DESIGN.md §5). No HTTP server.
//   node --test tests/data/roles-sync.test.js
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'roles-sync-'));
process.env.DATA_DIR = tmp;

const { openDatabase } = require('../../server/db/database');
const { syncTemplateRoles, staffTemplateOf } = require('../../server/db/rbac');
const { seedDemo } = require('../../server/seed');
const P = require('../../server/auth/permissions');

const db = openDatabase(path.join(tmp, 'tracker.db'));
after(() => {
  db.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});
seedDemo(db);
const users = db.prepare('SELECT id, username, role, org_id FROM users').all()
  .map((u) => ({ ...u, templateKey: staffTemplateOf(db, u.id) }));

test('a database with older template rights is brought up to the templates, and the change is recorded', () => {
  // Simulate a database created before decision A: the support role lacks the ticket actions.
  const role = db.prepare("SELECT id FROM roles WHERE key = 'support_engineer'").get();
  db.prepare("DELETE FROM role_permissions WHERE role_id = ? AND permission_key IN ('tickets.assign', 'tickets.close')").run(role.id);
  const support = users.find((u) => u.username === 'support1');
  assert.equal(P.permissionsFromDb(db, support).has('tickets.close'), false, 'before the sync the role lacks close');

  const changes = syncTemplateRoles(db, new Date().toISOString());
  const supportChange = changes.find((c) => c.key === 'support_engineer');
  assert.ok(supportChange, 'the support template is reported as changed');
  assert.deepEqual(supportChange.added.sort(), ['tickets.assign', 'tickets.close']);
  assert.equal(P.permissionsFromDb(db, support).has('tickets.close'), true);
  assert.ok(db.prepare("SELECT COUNT(*) AS n FROM role_history WHERE role_id = ? AND action = 'sync_template'").get(role.id).n >= 1);
});

test('after the sync, every user holds exactly the permissions of their account or staff template', () => {
  for (const user of users) {
    assert.deepEqual([...P.permissionsFromDb(db, user)].sort(), [...P.permissionsFor(user)].sort(), user.username);
  }
});

test('running the sync again changes nothing', () => {
  assert.deepEqual(syncTemplateRoles(db, new Date().toISOString()), []);
});

test('custom roles are never changed by the sync', () => {
  const now = new Date().toISOString();
  const custom = db.prepare(
    "INSERT INTO roles (key, name, description, is_template, active, created_at, updated_at) VALUES ('field_engineer', 'Field engineer', 'Custom', 0, 1, ?, ?)"
  ).run(now, now);
  db.prepare("INSERT INTO role_permissions (role_id, permission_key) VALUES (?, 'tickets.view.own')").run(custom.lastInsertRowid);
  syncTemplateRoles(db, now);
  const kept = db.prepare('SELECT permission_key AS p FROM role_permissions WHERE role_id = ?').all(custom.lastInsertRowid).map((r) => r.p);
  assert.deepEqual(kept, ['tickets.view.own']);
});
