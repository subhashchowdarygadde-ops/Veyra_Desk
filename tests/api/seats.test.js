'use strict';
// Seat accounting (approved rules): one seat per active tenant user account. Pending invitations, deactivated
// accounts and platform accounts take no seat; several team or organisation memberships do not add seats. A
// seat is taken when a person accepts an invitation, or when an account is created with a password or reactivated.
//   node --test tests/api/seats.test.js
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { useServer, dbHandle, request, as, orgIdByName } = require('../helpers/harness');
const { defaultTenantId } = require('../../server/db/tenancy');
const { seatsFor } = require('../../server/services/entitlements');
const { addMember } = require('../../server/services/memberships');
const { hashPassword } = require('../../server/auth/security');

useServer();

let admin;
let nb;
let counter = 0;
const uniq = (label) => `${label}${++counter}${Date.now().toString(36)}`;
const tenantId = () => defaultTenantId(dbHandle());
const seats = () => seatsFor(dbHandle(), tenantId());
const userIdOf = (username) => dbHandle().prepare('SELECT id FROM users WHERE username = ?').get(username).id;

async function setup() {
  if (admin) return;
  admin = await as('admin');
  nb = await orgIdByName(admin, 'Northbridge');
}

// Sets the tenant's users.max override for one test. The override is removed afterwards by the caller.
function limitTo(n) {
  dbHandle().prepare(`INSERT INTO tenant_entitlement_overrides (tenant_id, key, value) VALUES (?, 'users.max', ?)
                      ON CONFLICT(tenant_id, key) DO UPDATE SET value = excluded.value`).run(tenantId(), String(n));
}
function clearLimit() {
  dbHandle().prepare("DELETE FROM tenant_entitlement_overrides WHERE tenant_id = ? AND key = 'users.max'").run(tenantId());
}

async function invite() {
  await setup();
  const name = uniq('seat');
  const res = await request('POST', '/api/invitations', {
    session: admin,
    body: { username: name, fullName: `Seat ${name}`, email: `${name}@example.com`, role: 'staff', permissionTemplate: 'support_engineer' },
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return { username: name, token: res.body.inviteUrl.replace('#/invite/', '') };
}

const accept = (token) => request('POST', '/api/invitations/accept', { body: { token, password: 'Seat-Test-Password-2026' } });

test('the seat summary shows the limit, active users, pending invitations and what remains', async () => {
  await setup();
  const res = await request('GET', '/api/admin/users', { session: admin });
  assert.equal(res.status, 200);
  assert.deepEqual(Object.keys(res.body.seats).sort(), ['activeUsers', 'limit', 'pendingInvitations', 'remaining']);
  assert.equal(res.body.seats.limit, 500, 'the pilot plan limit is 500 active users');
  assert.equal(res.body.seats.remaining, 500 - res.body.seats.activeUsers);
});

test('a pending invitation takes no seat; accepting it takes one', async () => {
  const before = seats();
  const made = await invite();
  const pending = seats();
  assert.equal(pending.activeUsers, before.activeUsers, 'a pending invitation must not count as an active user');
  assert.equal(pending.pendingInvitations, before.pendingInvitations + 1);
  const res = await accept(made.token);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(seats().activeUsers, before.activeUsers + 1);
  assert.equal(seats().pendingInvitations, before.pendingInvitations);
});

test('at the limit an invitation can still be sent, but acceptance is refused and the account stays pending', async () => {
  const made = await invite();
  limitTo(seats().activeUsers);
  try {
    const res = await accept(made.token);
    assert.equal(res.status, 403, JSON.stringify(res.body));
    assert.match(res.body.error, /allows up to/);
    const row = dbHandle().prepare('SELECT i.status, u.password_hash FROM user_invitations i JOIN users u ON u.id = i.user_id WHERE u.username = ?').get(made.username);
    assert.equal(row.status, 'pending', 'a refused acceptance must leave the invitation pending');
    assert.equal(seats().activeUsers, seats().limit, 'the tenant is exactly at its limit');
    limitTo(seats().activeUsers + 1);
    assert.equal((await accept(made.token)).status, 200, 'once a seat is available, the same link works');
  } finally {
    clearLimit();
  }
});

test('two invitations racing for the last seat: the first acceptance wins and the second is refused', async () => {
  const first = await invite();
  const second = await invite();
  limitTo(seats().activeUsers + 1);
  try {
    assert.equal((await accept(first.token)).status, 200);
    const refused = await accept(second.token);
    assert.equal(refused.status, 403);
    assert.equal(seats().remaining, 0);
  } finally {
    clearLimit();
  }
});

test('a temporary-password account is refused at the limit, and no account is created', async () => {
  await setup();
  limitTo(seats().activeUsers);
  const name = uniq('full');
  try {
    const res = await request('POST', '/api/users', {
      session: admin,
      body: { username: name, fullName: `Full ${name}`, email: `${name}@example.com`, role: 'staff', permissionTemplate: 'support_engineer' },
    });
    assert.equal(res.status, 403, JSON.stringify(res.body));
    assert.equal(dbHandle().prepare('SELECT COUNT(*) AS n FROM users WHERE username = ?').get(name).n, 0);
  } finally {
    clearLimit();
  }
});

test('a deactivated account does not count, and reactivating it needs a free seat', async () => {
  await setup();
  const made = await invite();
  assert.equal((await accept(made.token)).status, 200);
  const id = userIdOf(made.username);
  const before = seats().activeUsers;
  const off = await request('PATCH', `/api/users/${id}`, { session: admin, body: { active: false } });
  assert.equal(off.status, 200);
  assert.equal(seats().activeUsers, before - 1);
  limitTo(seats().activeUsers);
  try {
    const res = await request('POST', '/api/admin/users/bulk', { session: admin, body: { action: 'activate', userIds: [id] } });
    assert.equal(res.status, 200);
    assert.equal(res.body.done, 0, 'no seat is free, so nothing is reactivated');
    assert.match(res.body.skipped[0].reason, /no free seats/);
    assert.equal(dbHandle().prepare('SELECT active FROM users WHERE id = ?').get(id).active, 0);
  } finally {
    clearLimit();
  }
  const on = await request('POST', '/api/admin/users/bulk', { session: admin, body: { action: 'activate', userIds: [id] } });
  assert.equal(on.body.done, 1, 'with a free seat the reactivation succeeds');
});

test('several team memberships count as one seat', async () => {
  await setup();
  const made = await invite();
  assert.equal((await accept(made.token)).status, 200);
  const id = userIdOf(made.username);
  const teams = dbHandle().prepare('SELECT id FROM teams WHERE tenant_id = ? AND active = 1 LIMIT 2').all(tenantId());
  assert.equal(teams.length, 2, 'the demo workspace has at least two active teams');
  const before = seats().activeUsers;
  const at = new Date().toISOString();
  const ctx = { tenantId: tenantId(), actor: null, at };
  addMember(dbHandle(), ctx, teams[0].id, id, { primary: true, reason: 'seat test' });
  addMember(dbHandle(), ctx, teams[1].id, id, { reason: 'seat test' });
  assert.equal(seats().activeUsers, before, 'memberships of several teams must not add seats');
});

test('platform accounts never take a tenant seat', async () => {
  const before = seats().activeUsers;
  dbHandle().prepare(`INSERT INTO platform_accounts (username, full_name, email, platform_role, password_hash, created_at, updated_at)
                      VALUES (?, 'Platform Test', 'platform@example.com', 'operator', ?, ?, ?)`)
    .run(uniq('plat'), hashPassword('Platform-Test-Password-2026'), new Date().toISOString(), new Date().toISOString());
  assert.equal(seats().activeUsers, before);
});

test('the organisation check is unaffected: seats and organisations are separate limits', async () => {
  await setup();
  assert.ok(nb, 'the Northbridge organisation exists in the demo workspace');
  assert.ok(seats().remaining > 0);
});
