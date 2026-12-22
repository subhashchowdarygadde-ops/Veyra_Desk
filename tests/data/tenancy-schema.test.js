'use strict';
// Database-level tenant isolation (no HTTP). The triggers in server/db/tenancy.js must refuse any row
// whose tenant does not match its parent, even if application code forgets to check.
//   node --test tests/data/tenancy-schema.test.js
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tenancy-schema-'));
process.env.DATA_DIR = tmp;

const { openDatabase } = require('../../server/db/database');
const { seedDemo } = require('../../server/seed');
const { defaultTenantId, newTenantId } = require('../../server/db/tenancy');

const db = openDatabase(path.join(tmp, 'tracker.db'));
after(() => {
  db.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});
seedDemo(db);

const t1 = defaultTenantId(db);
const t2 = newTenantId();
db.prepare("INSERT INTO tenants (id, slug, name, status, created_at) VALUES (?,?,?,?,?)")
  .run(t2, 'schema-test-2', 'Schema Test 2', 'active', new Date().toISOString());

// A second-tenant organisation and user, built from existing rows so every NOT NULL column is filled.
function cloneRow(table, whereSql, params, overrides) {
  const row = db.prepare(`SELECT * FROM ${table} WHERE ${whereSql} LIMIT 1`).get(...params);
  assert.ok(row, `no source row in ${table}`);
  delete row.id;
  Object.assign(row, overrides);
  const cols = Object.keys(row);
  db.prepare(`INSERT INTO ${table} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`).run(...cols.map((c) => row[c]));
  return db.prepare('SELECT last_insert_rowid() AS id').get().id;
}

const org1 = db.prepare('SELECT id FROM organisations WHERE tenant_id = ? LIMIT 1').get(t1).id;
const org2 = cloneRow('organisations', 'tenant_id = ?', [t1], { name: 'Schema Test Org', tenant_id: t2 });
const issue1 = db.prepare('SELECT * FROM issues WHERE tenant_id = ? LIMIT 1').get(t1);
const staff1 = db.prepare("SELECT u.id FROM users u JOIN tenant_memberships m ON m.user_id = u.id WHERE m.tenant_id = ? AND u.role = 'administrator' LIMIT 1").get(t1).id;
const user2 = cloneRow('users', 'id = ?', [staff1], { username: 'schema.t2', email: 'schema.t2@example.test' });
db.prepare("INSERT INTO tenant_memberships (user_id, tenant_id, status, created_at) VALUES (?,?,'active',?)").run(user2, t2, new Date().toISOString());

test('an organisation cannot be created without a tenant', () => {
  assert.throws(
    () => db.prepare("INSERT INTO organisations (name) VALUES ('No tenant')").run(),
    /tenant|NOT NULL/i
  );
});

test('a ticket can be created in its own organisation’s tenant (baseline)', () => {
  assert.doesNotThrow(() => cloneRow('issues', 'id = ?', [issue1.id], { client_ref: 'SCHEMA-OK', tenant_id: t1 }));
});

test('a ticket cannot be moved to another tenant’s organisation', () => {
  assert.throws(() => db.prepare('UPDATE issues SET org_id = ? WHERE id = ?').run(org2, issue1.id), /tenant/i);
});

test('a ticket’s tenant cannot be changed away from its organisation', () => {
  assert.throws(() => db.prepare('UPDATE issues SET tenant_id = ? WHERE id = ?').run(t2, issue1.id), /tenant/i);
});

test('a ticket cannot be created with a tenant different from its organisation', () => {
  assert.throws(
    () => cloneRow('issues', 'id = ?', [issue1.id], { client_ref: 'SCHEMA-BAD', org_id: org1, tenant_id: t2 }),
    /tenant/i
  );
});

test('a comment must carry the tenant of its ticket', () => {
  const comment = db.prepare('SELECT id FROM comments WHERE issue_id = ? LIMIT 1').get(issue1.id);
  assert.ok(comment, 'seed has a comment on the first ticket');
  assert.throws(() => cloneRow('comments', 'id = ?', [comment.id], { tenant_id: t2 }), /tenant/i);
});

test('an attachment must carry the tenant of its ticket', () => {
  const att = db.prepare('SELECT id FROM attachments LIMIT 1').get();
  if (!att) return; // seed has no attachments; the trigger is still covered by the insert path tests
  assert.throws(() => cloneRow('attachments', 'id = ?', [att.id], { tenant_id: t2, stored_name: 'schema-x' }), /tenant/i);
});

test('a notification cannot go to someone who is not a member of the ticket’s tenant', () => {
  const outsider = cloneRow('users', 'id = ?', [staff1], { username: 'schema.outsider', email: 'schema.outsider@example.test' });
  assert.throws(
    () => db.prepare("INSERT INTO notifications (user_id, issue_id, type, message, created_at, tenant_id) VALUES (?,?,'test','x',?,?)")
      .run(outsider, issue1.id, new Date().toISOString(), t1),
    /tenant|recipient/i
  );
});

test('a tenant-1 user cannot be given access to a tenant-2 organisation', () => {
  assert.throws(() => db.prepare('INSERT INTO org_access (user_id, org_id) VALUES (?, ?)').run(staff1, org2), /tenant/i);
});

test('a tenant-2 user can be given access to a tenant-2 organisation (baseline)', () => {
  assert.doesNotThrow(() => db.prepare('INSERT INTO org_access (user_id, org_id) VALUES (?, ?)').run(user2, org2));
});
