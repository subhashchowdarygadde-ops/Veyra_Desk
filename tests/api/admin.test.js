'use strict';
// Users, deactivation, audit and profile.
//   node --test tests/api/admin.test.js
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { useServer, baseUrl, dbHandle, request, login, as, findIssue, solvedTicket, orgIdByName, userId, sessionFor, DEMO_PASSWORD } = require('../helpers/harness');

useServer();
let tester1Temp = '';

test('admin creates a user, the user changes the temporary password, and an admin reset revokes sessions', async () => {
  const admin = await as('admin');
  const created = await request('POST', '/api/users', {
    session: admin,
    body: { username: 'tester1', fullName: 'Test Person', email: 'tester1@example.com', role: 'staff', permissionTemplate: 'support_engineer' },
  });
  assert.equal(created.status, 201);
  const temp = created.body.temporaryPassword;
  const first = await login('tester1', temp);
  assert.equal(first.mustChangePassword, true);

  const changed = await request('POST', '/api/me/password', { session: first, body: { currentPassword: temp, newPassword: 'Brand-New-2026' } });
  assert.equal(changed.status, 200);

  const reset = await request('POST', `/api/users/${created.body.user.id}/reset-password`, { session: admin });
  assert.equal(reset.status, 200);
  tester1Temp = reset.body.temporaryPassword;
  const revoked = await request('GET', '/api/auth/me', { session: { cookie: first.cookie, csrf: first.csrf } });
  assert.equal(revoked.status, 401);
  const old = await login('tester1', 'Brand-New-2026');
  assert.equal(old.status, 401);
});

test('deactivating a user blocks sign-in immediately, and the last administrator cannot be removed', async () => {
  const admin = await as('admin');
  const list = await request('GET', '/api/users?all=1', { session: admin });
  const t = list.body.items.find((u) => u.username === 'tester1');
  const before = await login('tester1', tester1Temp);
  assert.equal(before.cookie ? 200 : 401, 200, 'tester1 can sign in before deactivation');
  const deactivate = await request('PATCH', `/api/users/${t.id}`, { session: admin, body: { active: false } });
  assert.equal(deactivate.status, 200);
  const blocked = await login('tester1', tester1Temp);
  assert.equal(blocked.status, 401);
  const stillOpen = await request('GET', '/api/auth/me', { session: before });
  assert.equal(stillOpen.status, 401, 'an existing session stops working once the account is deactivated');

  const self = list.body.items.find((u) => u.username === 'admin');
  const selfDemote = await request('PATCH', `/api/users/${self.id}`, { session: admin, body: { role: 'staff', permissionTemplate: 'support_engineer' } });
  assert.equal(selfDemote.status, 400);
});

test('the audit log attributes actions to the signed-in user', async () => {
  // Self-contained: this test makes the actions it checks, so it does not depend on other test files.
  const mei = await as('support2'); // Mei Tanaka
  const issue = await findIssue(mei, 'Quarterly report pack');
  const changed = await request('POST', `/api/issues/${issue.id}/status`, { session: mei, body: { status: 'Acknowledged' } });
  assert.equal(changed.status, 200);
  const failed = await login('admin', 'not-the-password-1');
  assert.notEqual(failed.status, 200, 'a wrong password must not sign in');

  const admin = await as('admin');
  const res = await request('GET', '/api/audit?limit=500', { session: admin });
  assert.equal(res.status, 200);
  const statusEntry = res.body.items.find((e) => e.action === 'issue.status' && e.actor === 'Mei Tanaka');
  assert.ok(statusEntry, 'status change by Mei Tanaka should be in the audit log');
  assert.ok(res.body.items.some((e) => e.action === 'auth.login_failed'));
});

test('profile name changes apply to the profile but keep historical message authors accurate', async () => {
  const s = await as('impl1');
  const before = await request('GET', '/api/issues?q=Risk%20dashboard&pageSize=5', { session: s });
  const issueId = before.body.items[0].id;
  const detailBefore = await request('GET', `/api/issues/${issueId}`, { session: s });
  const oldAuthors = detailBefore.body.timeline.filter((t) => t.type === 'comment' && t.comment.author.id === s.user.id);
  const rename = await request('PATCH', '/api/me', { session: s, body: { fullName: 'Ravi K. Iyer' } });
  assert.equal(rename.body.user.fullName, 'Ravi K. Iyer');
  const detailAfter = await request('GET', `/api/issues/${issueId}`, { session: s });
  const historical = detailAfter.body.timeline.filter((t) => t.type === 'comment' && t.comment.author.id === s.user.id);
  assert.equal(historical.length, oldAuthors.length);
  assert.ok(historical.every((t) => t.comment.author.name === 'Ravi Iyer'), 'historical entries keep the name used when written');
  await request('PATCH', '/api/me', { session: s, body: { fullName: 'Ravi Iyer' } });
});

test('admin role changes update the permission template, never the team membership', async () => {
  const admin = await as('admin');
  const created = await request('POST', '/api/users', {
    session: admin,
    body: { username: 'rbac-sync1', fullName: 'Sync Person', email: 'rbac-sync1@example.com', role: 'staff', permissionTemplate: 'support_engineer' },
  });
  assert.equal(created.status, 201);
  const id = created.body.user.id;
  const db = dbHandle();
  const current = () => ({
    roles: db.prepare('SELECT r.key AS key FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = ? AND ur.revoked_at IS NULL').all(id).map((r) => r.key),
    team: (db.prepare('SELECT t.key AS key FROM team_memberships tm JOIN teams t ON t.id = tm.team_id WHERE tm.user_id = ? AND tm.is_primary = 1 AND tm.removed_at IS NULL').get(id) || {}).key ?? null,
  });
  assert.deepEqual(current(), { roles: ['support_engineer'], team: null }, 'a new support user has no team until an administrator adds one');

  // A different staff template replaces the old one; the team is untouched.
  const retemplated = await request('PATCH', `/api/users/${id}`, { session: admin, body: { permissionTemplate: 'senior_support_engineer' } });
  assert.equal(retemplated.status, 200, JSON.stringify(retemplated.body));
  assert.deepEqual(current(), { roles: ['senior_support_engineer'], team: null });

  // Changing the account type to team lead gives the team lead template and removes the staff one.
  const patched = await request('PATCH', `/api/users/${id}`, { session: admin, body: { role: 'team_lead' } });
  assert.equal(patched.status, 200);
  assert.deepEqual(current(), { roles: ['team_leader'], team: null });
});
