'use strict';
// Platform accounts (P1): a separate identity plane. These tests drive the real HTTP server and check
// access in both directions: platform cookies never reach tenant routes, and tenant cookies never reach
// platform routes.
//   node --test tests/api/platform-accounts.test.js
const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const { useServer, dbHandle, request, login } = require('../helpers/harness');
const { hashPassword } = require('../../server/auth/security');
const { PLATFORM_PERMISSIONS, PLATFORM_ROLES } = require('../../server/auth/platform-permissions');

const PLATFORM_PASSWORD = 'Platform-Owner-Test-2026!';
useServer();

function addPlatformAccount(username, platformRole) {
  const now = new Date().toISOString();
  dbHandle().prepare(
    'INSERT INTO platform_accounts (username, full_name, email, platform_role, password_hash, must_change_password, active, created_at, updated_at) VALUES (?,?,?,?,?,0,1,?,?)'
  ).run(username, 'Platform Test', `${username}@example.com`, platformRole, hashPassword(PLATFORM_PASSWORD), now, now);
}

async function platformLogin(username, password = PLATFORM_PASSWORD) {
  const res = await request('POST', '/api/platform/login', { body: { username, password } });
  if (res.status !== 200) return { status: res.status, body: res.body };
  return { cookie: res.headers.get('set-cookie').split(';')[0], csrf: res.body.csrfToken, account: res.body.account };
}

before(() => {
  addPlatformAccount('platform.owner', 'owner');
  addPlatformAccount('platform.operator', 'operator');
});

test('a platform owner signs in on the platform cookie, and the account has no tenant', async () => {
  const res = await request('POST', '/api/platform/login', { body: { username: 'platform.owner', password: PLATFORM_PASSWORD } });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('set-cookie'), /^psid=/);
  assert.equal(res.body.account.platformRole, 'owner');
  assert.equal(res.body.account.tenantId, undefined);
  const me = await platformLogin('platform.owner');
  const check = await request('GET', '/api/platform/me', { session: me });
  assert.equal(check.status, 200);
  assert.equal(check.body.account.username, 'platform.owner');
});

test('a platform cookie is refused by every tenant route', async () => {
  const owner = await platformLogin('platform.owner');
  const res = await request('GET', '/api/issues', { session: owner });
  assert.equal(res.status, 401, 'tenant routes do not accept platform sessions');
  const me = await request('GET', '/api/auth/me', { session: owner });
  assert.equal(me.status, 401);
});

test('a tenant session is refused by every platform route', async () => {
  const tenant = await login('support1');
  assert.equal(tenant.status ?? 200, 200);
  for (const [method, url] of [['GET', '/api/platform/me'], ['GET', '/api/platform/tenants'], ['GET', '/api/platform/audit'], ['GET', '/api/platform/accounts']]) {
    const res = await request(method, url, { session: tenant });
    assert.equal(res.status, 401, `${method} ${url} must refuse a tenant session`);
  }
});

test('tenant sign-in is unaffected by platform accounts', async () => {
  const admin = await login('admin');
  assert.equal(admin.user.username, 'admin');
  assert.ok(admin.cookie.startsWith('sid='));
  const res = await request('GET', '/api/auth/me', { session: admin });
  assert.equal(res.status, 200);
});

test('an operator can view tenants and audit history but cannot manage platform accounts', async () => {
  const op = await platformLogin('platform.operator');
  assert.equal((await request('GET', '/api/platform/tenants', { session: op })).status, 200);
  assert.equal((await request('GET', '/api/platform/audit', { session: op })).status, 200);
  assert.equal((await request('GET', '/api/platform/accounts', { session: op })).status, 403);
  const created = await request('POST', '/api/platform/accounts', {
    session: op, body: { username: 'ops.intruder', fullName: 'X', email: 'x@example.com', platformRole: 'operator', password: PLATFORM_PASSWORD },
  });
  assert.equal(created.status, 403);
});

test('platform permissions never include customer content', () => {
  const forbidden = /ticket|comment|attachment|note|issue|reply|milestone|recognition|client/i;
  for (const key of PLATFORM_PERMISSIONS) assert.ok(!forbidden.test(key), `${key} must not grant customer content`);
  for (const [role, keys] of Object.entries(PLATFORM_ROLES)) {
    for (const key of keys) assert.ok(PLATFORM_PERMISSIONS.includes(key), `${role} holds only catalogued keys`);
  }
});

test('the tenant overview shows names, status and counts only', async () => {
  const owner = await platformLogin('platform.owner');
  const res = await request('GET', '/api/platform/tenants', { session: owner });
  assert.equal(res.status, 200);
  assert.ok(res.body.items.length >= 1);
  const allowed = new Set(['id', 'name', 'slug', 'status', 'created_at', 'member_count']);
  for (const row of res.body.items) for (const key of Object.keys(row)) assert.ok(allowed.has(key), `unexpected field ${key}`);
});

test('the owner creates a platform account that must change its password, and names are kept apart from tenant users', async () => {
  const owner = await platformLogin('platform.owner');
  const created = await request('POST', '/api/platform/accounts', {
    session: owner, body: { username: 'ops.engineer', fullName: 'Ops Engineer', email: 'ops@example.com', platformRole: 'operator', password: PLATFORM_PASSWORD },
  });
  assert.equal(created.status, 201);
  const row = dbHandle().prepare('SELECT platform_role, must_change_password FROM platform_accounts WHERE username = ?').get('ops.engineer');
  assert.equal(row.platform_role, 'operator');
  assert.equal(row.must_change_password, 1);
  const tenantName = await request('POST', '/api/platform/accounts', {
    session: owner, body: { username: 'admin', fullName: 'X', email: 'x@example.com', platformRole: 'operator', password: PLATFORM_PASSWORD },
  });
  assert.equal(tenantName.status, 400, 'a tenant username cannot be reused for a platform account');
  const duplicate = await request('POST', '/api/platform/accounts', {
    session: owner, body: { username: 'ops.engineer', fullName: 'X', email: 'x@example.com', platformRole: 'operator', password: PLATFORM_PASSWORD },
  });
  assert.equal(duplicate.status, 400);
});

test('a platform request without the security token is refused', async () => {
  const owner = await platformLogin('platform.owner');
  const res = await request('POST', '/api/platform/accounts', {
    session: owner, csrf: false, body: { username: 'no.token', fullName: 'X', email: 'x@example.com', platformRole: 'operator', password: PLATFORM_PASSWORD },
  });
  assert.equal(res.status, 403);
});

test('signing out ends the platform session', async () => {
  const owner = await platformLogin('platform.owner');
  assert.equal((await request('POST', '/api/platform/logout', { session: owner })).status, 200);
  assert.equal((await request('GET', '/api/platform/me', { session: owner })).status, 401);
});

test('failed platform sign-ins are audited on the platform trail, not the tenant audit log', async () => {
  const bad = await request('POST', '/api/platform/login', { body: { username: 'platform.owner', password: 'wrong-password-here' } });
  assert.equal(bad.status, 401);
  const db = dbHandle();
  assert.ok(db.prepare("SELECT 1 FROM platform_audit WHERE action = 'platform.login_failed'").get());
  assert.equal(db.prepare("SELECT COUNT(*) n FROM audit_log WHERE action = 'platform.login_failed'").get().n, 0);
});

test('platform sign-in is throttled after repeated failures', async () => {
  let last;
  for (let i = 0; i < 7; i += 1) {
    last = await request('POST', '/api/platform/login', { body: { username: 'platform.throttle', password: 'nope-nope-nope-1' } });
  }
  assert.equal(last.status, 429);
});

test('the owner can read the platform audit trail, which records sign-ins', async () => {
  const owner = await platformLogin('platform.owner');
  const res = await request('GET', '/api/platform/audit', { session: owner });
  assert.equal(res.status, 200);
  assert.ok(res.body.items.some((i) => i.action === 'platform.login'));
});
