'use strict';
// Tenant isolation: a second company (tenant) sits beside B-One in the same database. Nothing one
// tenant can see or change may leak to the other, on any API route, and a person in several
// workspaces only ever works in the one they selected.
//   node --test tests/api/tenancy.test.js
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { useServer, request, login, as, dbHandle, orgIdByName, userId, DEMO_PASSWORD } = require('../helpers/harness');
const { hashPassword } = require('../../server/auth/security');
const { syncUserRbac, assignStaffTemplate } = require('../../server/db/rbac');
const { grantOrgAccess } = require('../../server/auth/access');
const { defaultTenantId } = require('../../server/db/tenancy');
const { provisionTenant } = require('../../server/services/tenant-provisioning');
const { configure } = require('../helpers/fixtures');
const { assignPlan } = require('../../server/services/entitlements');

useServer();

const T2 = { id: null, org: null, admin: 'admin.other', client: 'client.other', support: 'support.other' };
let t1Issue = null;   // a B-One issue
let t2Issue = null;   // a tenant 2 issue
let b1Org = null;     // a B-One organisation id
let t1Admin = null;   // B-One administrator session

// Setup runs once, on the first test, after the harness has started the server.
let ready = null;
const setup = () => (ready ||= (async () => {
  const db = dbHandle();
  const now = new Date().toISOString();
  // A new tenant starts empty; its administrator (here, the test) configures its own synthetic catalogue.
  T2.id = provisionTenant(db, { name: 'Other Co', slug: 'other-co' }).id;
  assignPlan(db, T2.id, 'pilot', now);
  db.prepare("UPDATE tenant_settings SET value = '\"Service\"' WHERE tenant_id = ? AND key = 'terminology.product'").run(T2.id);
  configure(db, T2.id, { products: ['Other Product'], categories: ['Other Category'], links: { 'Other Product': ['Other Category'] } });
  const orgRow = db.prepare('INSERT INTO organisations (name, tenant_id, created_at) VALUES (?,?,?)').run('Other Co Client', T2.id, now);
  T2.org = Number(orgRow.lastInsertRowid);

  const hash = hashPassword(DEMO_PASSWORD);
  const add = (username, fullName, role, orgId, allOrgs = 1) => {
    const info = db.prepare(
      `INSERT INTO users (username, full_name, email, org_id, role, password_hash, must_change_password, active, all_orgs, created_at, updated_at)
       VALUES (?,?,?,?,?,?,0,1,?,?,?)`
    ).run(username, fullName, `${username}@other.example`, orgId, role, hash, allOrgs, now, now);
    const id = Number(info.lastInsertRowid);
    db.prepare("INSERT INTO tenant_memberships (user_id, tenant_id, status, created_at) VALUES (?,?,'active',?)").run(id, T2.id, now);
    syncUserRbac(db, id, now);
    if (role === 'staff') assignStaffTemplate(db, id, 'support_engineer', now);
    // Staff need an explicit organisation grant (decision C1); the all_orgs flag is no longer honoured.
    if (role !== 'client') grantOrgAccess(db, id, [T2.org]);
    return id;
  };
  add(T2.admin, 'Other Admin', 'administrator', null);
  add(T2.support, 'Other Support', 'staff', null);
  add(T2.client, 'Other Client User', 'client', T2.org, 0);

  // A tenant 2 ticket, raised by its client user through the API.
  const clientSession = await as(T2.client);
  const created = await request('POST', '/api/issues', {
    session: clientSession,
    body: { title: 'Other Co dashboard is blank', description: 'The dashboard shows no data after login.', product: 'Other Product', category: 'Other Category', priority: 'Medium' },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  t2Issue = created.body.issue || created.body;

  b1Org = await orgIdByName(await as('admin'), 'Meridian');
  const seeded = await as('support1');
  t1Issue = await (async () => {
    const r = await request('GET', '/api/issues?q=Quarterly%20report%20pack', { session: seeded });
    return r.body.items[0];
  })();
  t1Admin = await as('admin');
})());

test('the second tenant starts with its own organisation, users and plan, and nothing shared', async () => {
  await setup();
  const db = dbHandle();
  const b1 = db.prepare('SELECT id FROM tenants WHERE id = ?').get(defaultTenantId(db));
  assert.ok(b1 && b1.id !== T2.id);
  const crossOrg = db.prepare('SELECT COUNT(*) AS n FROM organisations WHERE tenant_id = ?').get(b1.id).n;
  assert.ok(crossOrg >= 1, 'B-One keeps its organisations');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM organisations WHERE tenant_id = ? AND name LIKE ?').get(b1.id, '%Other Co%').n, 0);
});

test('tenant 1 administrator cannot see tenant 2 tickets in lists, search, detail, PDF or export', async () => {
  await setup();
  const list = await request('GET', '/api/issues?pageSize=100', { session: t1Admin });
  assert.ok(list.body.items.every((i) => !/Other Co/.test(i.title) && i.orgName !== 'Other Co Client'));
  const detail = await request('GET', `/api/issues/${t2Issue.id}`, { session: t1Admin });
  assert.equal(detail.status, 404);
  const pdf = await request('GET', `/api/issues/${t2Issue.id}/pdf`, { session: t1Admin });
  assert.equal(pdf.status, 404);
  const search = await request('GET', '/api/issues?q=dashboard%20is%20blank', { session: t1Admin });
  assert.equal(search.body.total, 0, 'search finds nothing from tenant 2');
  const exp = await request('GET', '/api/reports/export?type=issues', { session: t1Admin });
  assert.ok(!String(exp.body || '').includes('Other Co Client'), 'CSV export has no tenant 2 rows');
  const conv = await request('GET', '/api/conversations', { session: t1Admin });
  assert.ok(conv.body.items.every((i) => i.orgName !== 'Other Co Client'));
  const pending = await request('GET', '/api/pending', { session: t1Admin });
  assert.ok(!JSON.stringify(pending.body).includes('Other Co Client'));
});

test('tenant 1 administrator cannot change tenant 2 tickets or comments', async () => {
  await setup();
  const comment = await request('POST', `/api/issues/${t2Issue.id}/comments`, { session: t1Admin, body: { body: 'Hello', visibility: 'client', kind: 'message' } });
  assert.equal(comment.status, 404);
  const patch = await request('PATCH', `/api/issues/${t2Issue.id}`, { session: t1Admin, body: { priority: 'Low' } });
  assert.equal(patch.status, 404);
  const status = await request('POST', `/api/issues/${t2Issue.id}/status`, { session: t1Admin, body: { to: 'Acknowledged' } });
  assert.equal(status.status, 404);
  await request('POST', '/api/issues/bulk', { session: t1Admin, body: { ids: [t2Issue.id], action: 'priority', value: 'Low' } });
  const otherSession = await as(T2.admin);
  const after = await request('GET', `/api/issues/${t2Issue.id}`, { session: otherSession });
  assert.equal(after.status, 200, 'tenant 2 administrator can still read its own ticket');
  assert.equal((after.body.issue || after.body).priority, 'Medium', 'the bulk action from tenant 1 did not change the tenant 2 ticket');
});

test('tenant 1 organisation views exclude tenant 2 organisations', async () => {
  await setup();
  const orgs = await request('GET', '/api/orgs', { session: t1Admin });
  assert.ok(!orgs.body.items.some((o) => o.name === 'Other Co Client'));
  const workspace = await request('GET', '/api/organisations', { session: t1Admin });
  assert.ok(!workspace.body.items.some((o) => o.name === 'Other Co Client'));
  assert.equal((await request('GET', `/api/organisations/${T2.org}/summary`, { session: t1Admin })).status, 404);
  assert.equal((await request('GET', `/api/organisations/${T2.org}/contacts`, { session: t1Admin })).status, 404);
  const picker = await request('GET', '/api/organisations/picker?q=Other', { session: t1Admin });
  assert.deepEqual(picker.body.items, []);
  const lookup = await request('GET', `/api/organisations/picker?ids=${T2.org}`, { session: t1Admin });
  assert.deepEqual(lookup.body.items, []);
});

test('tenant 1 user lists and user administration exclude tenant 2 people', async () => {
  await setup();
  const all = await request('GET', '/api/users?all=1', { session: t1Admin });
  const names = all.body.items.map((u) => u.username);
  assert.ok(!names.includes(T2.admin) && !names.includes(T2.client) && !names.includes(T2.support), names.join(','));
  const staff = await request('GET', '/api/users', { session: await as('support1') });
  assert.ok(!staff.body.items.some((u) => u.username === T2.support));
  const other = await dbHandle().prepare('SELECT id FROM users WHERE username = ?').get(T2.client).id;
  assert.equal((await request('PATCH', `/api/users/${other}`, { session: t1Admin, body: { fullName: 'Changed' } })).status, 404);
  assert.equal((await request('POST', `/api/users/${other}/reset-password`, { session: t1Admin, body: {} })).status, 404);
  const orgsOfOther = await request('PATCH', `/api/users/${await userId(t1Admin, 'support1')}`, { session: t1Admin, body: { orgIds: [T2.org] } });
  assert.equal(orgsOfOther.status, 400, 'a B-One staff member cannot be given access to a tenant 2 organisation');
});

test('tenant 1 reports, audit and recognition contain only tenant 1 data', async () => {
  await setup();
  const summary = await request('GET', '/api/reports/summary', { session: t1Admin });
  assert.equal(summary.status, 200);
  assert.ok(!JSON.stringify(summary.body).includes('Other Co Client'));
  const audit = await request('GET', '/api/audit', { session: t1Admin });
  assert.equal(audit.status, 200);
  assert.ok(!JSON.stringify(audit.body).includes('Other Co'), 'audit has no tenant 2 entries');
  const dash = await request('GET', '/api/recognition/dashboard', { session: t1Admin });
  assert.ok(!JSON.stringify(dash.body).includes('Other Co'));
  const milestones = await request('GET', '/api/milestones/shared', { session: await as('support1') });
  assert.ok(!JSON.stringify(milestones.body).includes('Other Co'));
});

test('tenant 2 sees only its own work, and tenant 1 tickets are invisible to it', async () => {
  await setup();
  const other = await as(T2.admin);
  const list = await request('GET', '/api/issues?pageSize=100', { session: other });
  assert.equal(list.status, 200);
  assert.ok(list.body.items.length >= 1);
  assert.ok(list.body.items.every((i) => i.orgName === 'Other Co Client'));
  assert.equal((await request('GET', `/api/issues/${t1Issue.id}`, { session: other })).status, 404);
  const orgs = await request('GET', '/api/orgs', { session: other });
  assert.deepEqual(orgs.body.items.map((o) => o.name), ['Other Co Client']);
  const picker = await request('GET', '/api/organisations/picker?q=Meridian', { session: other });
  assert.deepEqual(picker.body.items, []);
});

test('a suspended tenant ends its people\'s sessions and blocks sign-in until reactivated', async () => {
  await setup();
  const db = dbHandle();
  const other = await as(T2.support);
  db.prepare("UPDATE tenants SET status = 'suspended' WHERE id = ?").run(T2.id);
  try {
    assert.equal((await request('GET', '/api/auth/me', { session: other })).status, 401, 'existing session ends');
    const attempt = await request('POST', '/api/auth/login', { body: { username: T2.support, password: DEMO_PASSWORD }, csrf: false });
    assert.equal(attempt.status, 403);
  } finally {
    db.prepare("UPDATE tenants SET status = 'active' WHERE id = ?").run(T2.id);
  }
  const back = await login(T2.support);
  assert.ok(back.cookie, 'sign-in works again');
});

test('a person in two workspaces works in the one they select, and only in memberships they hold', async () => {
  await setup();
  const db = dbHandle();
  const now = new Date().toISOString();
  const adminId = await userId(t1Admin, 'admin');
  db.prepare("INSERT OR IGNORE INTO tenant_memberships (user_id, tenant_id, status, created_at) VALUES (?,?,'active',?)").run(adminId, T2.id, now);
  const s = await as('admin');
  const mine = await request('GET', '/api/me/tenants', { session: s });
  assert.equal(mine.body.items.length, 2);
  const b1 = db.prepare('SELECT id FROM tenants WHERE id = ?').get(defaultTenantId(db)).id;
  assert.equal(mine.body.active, b1);

  assert.equal((await request('GET', '/api/orgs', { session: s })).body.items.some((o) => o.name === 'Other Co Client'), false);
  const switched = await request('POST', '/api/auth/tenant', { session: s, body: { tenantId: T2.id } });
  assert.equal(switched.status, 200);
  // A membership alone grants no organisation access (decision C1).
  assert.deepEqual((await request('GET', '/api/orgs', { session: s })).body.items, []);
  grantOrgAccess(db, adminId, [T2.org]);
  const orgs = await request('GET', '/api/orgs', { session: s });
  assert.deepEqual(orgs.body.items.map((o) => o.name), ['Other Co Client']);
  const issues = await request('GET', '/api/issues?pageSize=100', { session: s });
  assert.ok(issues.body.items.every((i) => i.orgName === 'Other Co Client'));

  const unknown = await request('POST', '/api/auth/tenant', { session: s, body: { tenantId: 't_notmine000000' } });
  assert.equal(unknown.status, 404);
  await request('POST', '/api/auth/tenant', { session: s, body: { tenantId: b1 } });
  db.prepare('DELETE FROM org_access WHERE user_id = ? AND org_id = ?').run(adminId, T2.org);
  db.prepare('DELETE FROM tenant_memberships WHERE user_id = ? AND tenant_id = ?').run(adminId, T2.id);
});

test('terminology follows the tenant setting, not the platform default', async () => {
  await setup();
  const b1 = await request('GET', '/api/meta', { session: t1Admin });
  assert.equal(b1.status, 200);
  assert.equal(b1.body.labels.product, 'Product');
  const other = await request('GET', '/api/meta', { session: await as(T2.admin) });
  assert.equal(other.body.labels.product, 'Service');
});
