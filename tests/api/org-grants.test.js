'use strict';
// Decision C1: no implicit organisation access. Staff, including administrators, see exactly the
// organisations they hold an explicit grant for. The retired all_orgs flag grants nothing.
//   node --test tests/api/org-grants.test.js
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { useServer, dbHandle, request, as, userId, orgIdByName } = require('../helpers/harness');
const { grantOrgAccess, tenantOrgIds } = require('../../server/auth/access');
const { ensureTenancy, defaultTenantId } = require('../../server/db/tenancy');

useServer();

const grantsOf = (db, userIdValue) => db.prepare('SELECT org_id FROM org_access WHERE user_id = ? ORDER BY org_id').all(userIdValue).map((r) => r.org_id);

test('an administrator with no explicit grant sees no organisations and no tickets', async () => {
  const db = dbHandle();
  const admin = await as('admin');
  const adminId = await userId(admin, 'admin');
  const saved = grantsOf(db, adminId);
  db.prepare('DELETE FROM org_access WHERE user_id = ?').run(adminId);
  try {
    assert.deepEqual((await request('GET', '/api/orgs', { session: admin })).body.items, []);
    const issues = await request('GET', '/api/issues?pageSize=100', { session: admin });
    assert.equal(issues.body.total, 0, 'an administrator without grants must not see tickets');
  } finally {
    for (const orgId of saved) grantOrgAccess(db, adminId, [orgId]);
  }
});

test('the retired all_orgs flag grants nothing on its own', async () => {
  const db = dbHandle();
  const s = await as('support2');
  const id = await userId(s, 'support2');
  const saved = grantsOf(db, id);
  db.prepare('DELETE FROM org_access WHERE user_id = ?').run(id);
  db.prepare('UPDATE users SET all_orgs = 1 WHERE id = ?').run(id);
  try {
    assert.deepEqual((await request('GET', '/api/orgs', { session: s })).body.items, []);
    assert.equal((await request('GET', '/api/issues?pageSize=100', { session: s })).body.total, 0);
  } finally {
    db.prepare('UPDATE users SET all_orgs = 0 WHERE id = ?').run(id);
    for (const orgId of saved) grantOrgAccess(db, id, [orgId]);
  }
});

test('a new organisation is visible to administrators, and to other staff only once granted', async () => {
  const db = dbHandle();
  const admin = await as('admin');
  const support = await as('support1');
  const created = await request('POST', '/api/orgs', { session: admin, body: { name: 'Grant Test Org' } });
  assert.equal(created.status, 201);
  const newId = created.body.id;
  const adminSees = (await request('GET', '/api/orgs', { session: admin })).body.items.map((o) => o.id);
  assert.ok(adminSees.includes(newId), 'administrators are granted new organisations');
  const supportSees = (await request('GET', '/api/orgs', { session: support })).body.items.map((o) => o.id);
  assert.ok(!supportSees.includes(newId), 'other staff are not granted it implicitly');
  const supportId = await userId(support, 'support1');
  grantOrgAccess(db, supportId, [newId]);
  const after = (await request('GET', '/api/orgs', { session: support })).body.items.map((o) => o.id);
  assert.ok(after.includes(newId), 'an explicit grant makes it visible');
});

test('"all organisations" in the user editor writes one explicit grant per organisation, and clearing it removes them', async () => {
  const db = dbHandle();
  const admin = await as('admin');
  const supportId = await userId(admin, 'support2');
  const tenantId = defaultTenantId(db);
  const all = tenantOrgIds(db, tenantId);
  const saved = grantsOf(db, supportId);
  try {
    const on = await request('PATCH', '/api/users/' + supportId, { session: admin, body: { allOrgs: true, orgIds: [] } });
    assert.equal(on.status, 200);
    assert.deepEqual(grantsOf(db, supportId), all, 'explicit rows for every organisation of the tenant');
    const listed = (await request('GET', '/api/users?all=1', { session: admin })).body.items.find((u) => u.id === supportId);
    assert.equal(listed.allOrgs, true);
    const off = await request('PATCH', '/api/users/' + supportId, { session: admin, body: { allOrgs: false, orgIds: [] } });
    assert.equal(off.status, 200);
    assert.deepEqual(grantsOf(db, supportId), []);
  } finally {
    db.prepare('DELETE FROM org_access WHERE user_id = ?').run(supportId);
    for (const orgId of saved) grantOrgAccess(db, supportId, [orgId]);
  }
});

test('the C1 migration grants legacy staff once and never restores a revoked grant', async () => {
  const db = dbHandle();
  const tenantId = defaultTenantId(db);
  const id = await userId(await as('support1'), 'support1');
  const saved = grantsOf(db, id);
  try {
    // Recreate the pre-C1 state for this user: flagged all_orgs, no explicit rows, no marker.
    db.prepare("DELETE FROM settings WHERE key = 'access.explicit_org_grants'").run();
    db.prepare('DELETE FROM org_access WHERE user_id = ?').run(id);
    db.prepare('UPDATE users SET all_orgs = 1 WHERE id = ?').run(id);
    ensureTenancy(db);
    assert.deepEqual(grantsOf(db, id), tenantOrgIds(db, tenantId), 'legacy flag converted to explicit rows');
    assert.equal(db.prepare('SELECT all_orgs FROM users WHERE id = ?').get(id).all_orgs, 0);

    // A later revocation survives a restart (the migration has already run).
    const first = grantsOf(db, id)[0];
    db.prepare('DELETE FROM org_access WHERE user_id = ? AND org_id = ?').run(id, first);
    ensureTenancy(db);
    assert.equal(grantsOf(db, id).includes(first), false, 'a revoked grant is not restored on restart');
  } finally {
    db.prepare('DELETE FROM org_access WHERE user_id = ?').run(id);
    for (const orgId of saved) grantOrgAccess(db, id, [orgId]);
  }
});

test('the demo organisation names still resolve for the restored grants', async () => {
  const admin = await as('admin');
  assert.ok(await orgIdByName(admin, 'Northbridge'));
});
