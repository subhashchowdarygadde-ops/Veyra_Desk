'use strict';
// Platform-controlled tenant creation (E): only a platform owner can create a tenant. The tenant starts empty,
// its first administrator must change a temporary password, and that administrator sees nothing of any other
// tenant. Creation is audited, and the audit trail never holds the password.
//   node --test tests/api/tenant-provisioning.test.js
const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const { useServer, dbHandle, request, login } = require('../helpers/harness');
const { hashPassword } = require('../../server/auth/security');

const PLATFORM_PASSWORD = 'Platform-Owner-Test-2026!';
useServer();

let temporary = null; // the temporary password returned once, when the tenant is created

function addPlatformAccount(username, platformRole) {
  const now = new Date().toISOString();
  dbHandle().prepare(
    'INSERT INTO platform_accounts (username, full_name, email, platform_role, password_hash, must_change_password, active, created_at, updated_at) VALUES (?,?,?,?,?,0,1,?,?)'
  ).run(username, 'Platform Test', `${username}@example.com`, platformRole, hashPassword(PLATFORM_PASSWORD), now, now);
}

async function platformSession(username) {
  const res = await request('POST', '/api/platform/login', { body: { username, password: PLATFORM_PASSWORD } });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return { cookie: res.headers.get('set-cookie').split(';')[0], csrf: res.body.csrfToken };
}

const newTenant = (overrides = {}) => ({
  name: 'Fresh Co', slug: 'fresh-co',
  admin: { username: 'fresh.admin', fullName: 'Fresh Admin', email: 'fresh.admin@example.com' },
  ...overrides,
});

before(() => {
  addPlatformAccount('provision.owner', 'owner');
  addPlatformAccount('provision.operator', 'operator');
});

test('only a platform owner can create a tenant: an operator and an anonymous caller are refused', async () => {
  const operator = await platformSession('provision.operator');
  const refused = await request('POST', '/api/platform/tenants', { session: operator, body: newTenant({ slug: 'op-co' }) });
  assert.equal(refused.status, 403);
  const anonymous = await request('POST', '/api/platform/tenants', { body: newTenant({ slug: 'anon-co' }) });
  assert.equal(anonymous.status, 401);
  assert.equal(dbHandle().prepare("SELECT COUNT(*) AS n FROM tenants WHERE slug IN ('op-co','anon-co')").get().n, 0);
});

test('an owner creates a tenant that starts empty, with a first administrator who must change the password', async () => {
  const owner = await platformSession('provision.owner');
  const res = await request('POST', '/api/platform/tenants', { session: owner, body: newTenant() });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  temporary = res.body.temporaryPassword;
  assert.ok(temporary && temporary.length >= 12, 'a temporary password is returned once');
  assert.equal(res.body.administrator.mustChangePassword, true);

  const db = dbHandle();
  const tenantId = db.prepare('SELECT id FROM tenants WHERE slug = ?').get('fresh-co').id;
  const count = (sql) => db.prepare(sql).get(tenantId).n;
  assert.equal(count('SELECT COUNT(*) AS n FROM organisations WHERE tenant_id = ?'), 0);
  assert.equal(count('SELECT COUNT(*) AS n FROM teams WHERE tenant_id = ?'), 0);
  assert.equal(count('SELECT COUNT(*) AS n FROM tenant_products WHERE tenant_id = ?'), 0);
  assert.equal(count('SELECT COUNT(*) AS n FROM tenant_categories WHERE tenant_id = ?'), 0);
  assert.equal(count('SELECT COUNT(*) AS n FROM tenant_subcategories WHERE tenant_id = ?'), 0);
  assert.equal(count('SELECT COUNT(*) AS n FROM assignment_rules WHERE tenant_id = ?'), 0);
  assert.equal(count('SELECT COUNT(*) AS n FROM templates WHERE tenant_id = ?'), 0);
  assert.equal(count('SELECT COUNT(*) AS n FROM appreciation_categories WHERE tenant_id = ?'), 0);
  assert.equal(count('SELECT COUNT(*) AS n FROM tenant_memberships WHERE tenant_id = ?'), 1, 'the administrator is the only member');
});

test('the new administrator signs in with the temporary password, must change it, and sees only the new tenant', async () => {
  const session = await login('fresh.admin', temporary);
  assert.equal(session.status, undefined, JSON.stringify(session));
  assert.equal(session.mustChangePassword, true);
  const issues = await request('GET', '/api/issues', { session });
  assert.equal(issues.status, 200);
  assert.deepEqual(issues.body.items, [], 'a new tenant has no tickets');
  const users = await request('GET', '/api/users?all=1', { session });
  assert.deepEqual(users.body.items.map((u) => u.username), ['fresh.admin'], 'only its own administrator is listed');
  const templates = await request('GET', '/api/templates', { session });
  assert.deepEqual(templates.body.items, []);
});

test('the first administrator of another tenant cannot see the new tenant, and the new tenant cannot see the pilot', async () => {
  const pilotAdmin = await login('admin');
  const pilotUsers = await request('GET', '/api/users?all=1', { session: { cookie: pilotAdmin.cookie, csrf: pilotAdmin.csrf } });
  assert.ok(!pilotUsers.body.items.some((u) => u.username === 'fresh.admin'), 'pilot administrators do not list the new administrator');
  const fresh = await login('fresh.admin', temporary);
  const freshSession = { cookie: fresh.cookie, csrf: fresh.csrf };
  const meta = await request('GET', '/api/meta', { session: freshSession });
  assert.equal(meta.status, 200);
  assert.deepEqual(meta.body.teams, [], 'the new tenant has no teams of the pilot');
});

test('refused requests change nothing: bad slug, duplicate slug, username in use, weak password', async () => {
  const owner = await platformSession('provision.owner');
  const bad = await request('POST', '/api/platform/tenants', { session: owner, body: newTenant({ slug: 'Not Valid!', admin: { username: 'x.one', fullName: 'X One', email: 'x.one@example.com' } }) });
  assert.equal(bad.status, 400);
  const duplicate = await request('POST', '/api/platform/tenants', { session: owner, body: newTenant({ admin: { username: 'fresh.two', fullName: 'Fresh Two', email: 'two@example.com' } }) });
  assert.equal(duplicate.status, 409);
  const taken = await request('POST', '/api/platform/tenants', { session: owner, body: newTenant({ slug: 'taken-user', admin: { username: 'admin', fullName: 'Taken', email: 'taken@example.com' } }) });
  assert.equal(taken.status, 409, 'a tenant user name is refused');
  const weak = await request('POST', '/api/platform/tenants', { session: owner, body: newTenant({ slug: 'weak-co', admin: { username: 'weak.admin', fullName: 'Weak', email: 'weak@example.com', password: 'short' } }) });
  assert.equal(weak.status, 400);
  const db = dbHandle();
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM tenants WHERE slug IN ('taken-user','weak-co')").get().n, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM users WHERE username IN ('x.one','weak.admin','fresh.two')").get().n, 0);
});

test('the creation is audited, and the audit trail never holds the password', async () => {
  const db = dbHandle();
  const row = db.prepare("SELECT detail FROM platform_audit WHERE action = 'platform.tenant_provision' ORDER BY id DESC LIMIT 1").get();
  assert.ok(row, 'a provisioning event is recorded');
  const detail = JSON.parse(row.detail);
  assert.deepEqual(detail, { slug: 'fresh-co', administrator: 'fresh.admin' });
  assert.ok(!row.detail.includes(temporary), 'the temporary password is not in the audit trail');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM platform_audit WHERE action = 'platform.tenant_provision'").get().n, 1, 'refused requests are not recorded as created');
});
