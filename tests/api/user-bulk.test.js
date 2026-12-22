'use strict';
// Bulk actions in the user directory: activate, deactivate, add to a team, remove from a team. Every selected person
// gets the same checks as the single-person actions; a person who cannot be changed is reported and the rest still apply.
//   node --test tests/api/user-bulk.test.js
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { useServer, dbHandle, request, as } = require('../helpers/harness');
const { defaultTenantId } = require('../../server/db/tenancy');

useServer();

let admin;
let counter = 0;
const uniq = (label) => `${label}${++counter}${Date.now().toString(36)}`;
const setup = async () => { if (!admin) admin = await as('admin'); };

async function newStaff() {
  await setup();
  const name = uniq('bulk');
  const res = await request('POST', '/api/invitations', {
    session: admin, body: { username: name, fullName: `Bulk ${name}`, email: `${name}@example.com`, role: 'staff', permissionTemplate: 'support_engineer' },
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.user.id;
}

async function bulk(body, session) {
  await setup();
  return request('POST', '/api/admin/users/bulk', { session: session || admin, body });
}

const activeOf = (id) => dbHandle().prepare('SELECT active FROM users WHERE id = ?').get(id).active;
const adminId = () => dbHandle().prepare("SELECT id FROM users WHERE username = 'admin'").get().id;
const activeTeam = () => dbHandle().prepare('SELECT id, name FROM teams WHERE tenant_id = ? AND active = 1 ORDER BY id LIMIT 1').get(defaultTenantId(dbHandle()));
const membership = (userId, teamId) => dbHandle().prepare('SELECT removed_at FROM team_memberships WHERE user_id = ? AND team_id = ? ORDER BY id DESC LIMIT 1').get(userId, teamId);

test('only administrators can use bulk actions', async () => {
  const staff = await as('support1');
  const res = await bulk({ action: 'deactivate', userIds: [1] }, staff);
  assert.equal(res.status, 403);
});

test('deactivate skips the signed-in administrator and changes everyone else selected', async () => {
  await setup();
  const id = await newStaff();
  const res = await bulk({ action: 'deactivate', userIds: [adminId(), id] });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.done, 1);
  assert.equal(activeOf(id), 0);
  assert.equal(activeOf(adminId()), 1, 'the administrator stays active');
  assert.ok(res.body.skipped.some((s) => /own account/.test(s.reason)));
});

test('activate brings deactivated people back, and reports people already active', async () => {
  const id = await newStaff();
  await bulk({ action: 'deactivate', userIds: [id] });
  const res = await bulk({ action: 'activate', userIds: [id, adminId()] });
  assert.equal(res.body.done, 1);
  assert.equal(activeOf(id), 1);
  assert.ok(res.body.skipped.some((s) => /Already active/.test(s.reason)));
});

test('team membership: add to an active team once, then report that they are already a member', async () => {
  const id = await newStaff();
  const team = activeTeam();
  const first = await bulk({ action: 'team_add', userIds: [id], teamId: team.id });
  assert.equal(first.body.done, 1);
  assert.equal(membership(id, team.id).removed_at, null);
  const again = await bulk({ action: 'team_add', userIds: [id], teamId: team.id });
  assert.equal(again.body.done, 0);
  assert.match(again.body.skipped[0].reason, /already a member/);
});

test('team membership: removal reports people who are not members', async () => {
  const id = await newStaff();
  const team = activeTeam();
  const res = await bulk({ action: 'team_remove', userIds: [id], teamId: team.id });
  assert.equal(res.body.done, 0);
  assert.match(res.body.skipped[0].reason, /not a member/);
});

test('an inactive team cannot receive members, and a client cannot be made a member', async () => {
  const db = dbHandle();
  const tenantId = defaultTenantId(db);
  const inactive = Number(db.prepare('INSERT INTO teams (tenant_id, key, name, active, created_at) VALUES (?,?,?,0,?)')
    .run(tenantId, uniq('bulk-inactive'), uniq('Inactive Bulk'), new Date().toISOString()).lastInsertRowid);
  const id = await newStaff();
  const refused = await bulk({ action: 'team_add', userIds: [id], teamId: inactive });
  assert.equal(refused.status, 400);
  const client = db.prepare("SELECT id FROM users WHERE username = 'client.nb1'").get().id;
  const res = await bulk({ action: 'team_add', userIds: [client], teamId: activeTeam().id });
  assert.equal(res.body.done, 0);
  assert.match(res.body.skipped[0].reason, /Clients cannot be members/);
});

test('people outside this workspace are reported as not found and not changed', async () => {
  const res = await bulk({ action: 'deactivate', userIds: [999999] });
  assert.equal(res.body.done, 0);
  assert.equal(res.body.skipped[0].reason, 'Not found in this workspace.');
});

test('requests are checked: an unknown action, no people, too many people', async () => {
  assert.equal((await bulk({ action: 'delete', userIds: [1] })).status, 400);
  assert.equal((await bulk({ action: 'activate', userIds: [] })).status, 400);
  const many = Array.from({ length: 501 }, (_, i) => i + 1000);
  assert.equal((await bulk({ action: 'activate', userIds: many })).status, 400);
});

test('the directory summary counts people by role, without a team, and with a pending invitation', async () => {
  await setup();
  await newStaff();
  const res = await request('GET', '/api/admin/users?pageSize=10', { session: admin });
  const s = res.body.summary;
  for (const key of ['staff', 'teamLeads', 'administrators', 'clients', 'withoutTeam', 'pendingInvitations']) {
    assert.equal(typeof s[key], 'number', key);
  }
  assert.ok(s.pendingInvitations >= 1);
});
