'use strict';
// User directory (U1): the administrator's user list is paged, searched, filtered and sorted on the server, and a
// profile's details load on demand. Scope is the administrator's tenant. Non-administrators are refused.
//   node --test tests/api/user-directory.test.js
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { useServer, dbHandle, request, as, orgIdByName, DEMO_PASSWORD } = require('../helpers/harness');
const { hashPassword } = require('../../server/auth/security');
const { defaultTenantId, newTenantId } = require('../../server/db/tenancy');

useServer();

let admin;
let nb;
const now = () => new Date().toISOString();
const pilot = () => defaultTenantId(dbHandle());
let counter = 0;

async function setup() {
  if (admin) return;
  admin = await as('admin');
  nb = await orgIdByName(admin, 'Northbridge');
}

// Adds a user straight to a tenant. Bulk data for the list tests; the API under test is the list itself.
function addUser(tenantId, { name, role = 'staff', active = 1, org = null, email }) {
  const db = dbHandle();
  counter += 1;
  const username = `dir.${counter}.${Date.now().toString(36)}`;
  const at = now();
  const id = Number(db.prepare(
    `INSERT INTO users (username, full_name, email, org_id, role, password_hash, must_change_password, active, created_at, updated_at)
     VALUES (?,?,?,?,?,?,0,?,?,?)`
  ).run(username, name, email || `${username}@example.com`, org, role, hashPassword(DEMO_PASSWORD), active, at, at).lastInsertRowid);
  db.prepare('INSERT INTO tenant_memberships (user_id, tenant_id, status, created_at) VALUES (?,?,\'active\',?)').run(id, tenantId, at);
  return id;
}

test('the first page holds at most ten users and says how many match in total', async () => {
  await setup();
  const res = await request('GET', '/api/admin/users', { session: admin });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.ok(res.body.items.length <= 10);
  assert.equal(res.body.page, 1);
  assert.equal(res.body.pageSize, 10);
  assert.equal(res.body.total, res.body.summary.total);
  assert.equal(res.body.pages, Math.max(1, Math.ceil(res.body.total / 10)));
  const row = res.body.items[0];
  assert.ok(!('password_hash' in row) && !('passwordHash' in row), 'no password data in the list');
  assert.equal(typeof row.teamCount, 'number');
  assert.equal(typeof row.orgCount, 'number');
});

test('page sizes of 10, 50 and 100 are accepted; any other size is refused', async () => {
  await setup();
  for (const size of [10, 50, 100]) {
    const res = await request('GET', `/api/admin/users?pageSize=${size}`, { session: admin });
    assert.equal(res.status, 200);
    assert.equal(res.body.pageSize, size);
  }
  const bad = await request('GET', '/api/admin/users?pageSize=25', { session: admin });
  assert.equal(bad.status, 400);
});

test('search finds a user anywhere in the tenant, not only on the first page, and pages through all matches', async () => {
  await setup();
  const tag = `Searchable${Date.now().toString(36)}`;
  for (let i = 0; i < 25; i += 1) addUser(pilot(), { name: `${tag} Person ${i}` });
  const first = await request('GET', `/api/admin/users?q=${tag}&pageSize=10`, { session: admin });
  assert.equal(first.body.total, 25, 'every match is counted, not just the page');
  assert.equal(first.body.items.length, 10);
  assert.equal(first.body.pages, 3);
  const seen = new Set();
  for (let page = 1; page <= 3; page += 1) {
    const res = await request('GET', `/api/admin/users?q=${tag}&pageSize=10&page=${page}`, { session: admin });
    for (const u of res.body.items) {
      assert.ok(!seen.has(u.id), 'no user appears on two pages');
      seen.add(u.id);
    }
  }
  assert.equal(seen.size, 25);
  const last = await request('GET', `/api/admin/users?q=${tag}&pageSize=10&page=99`, { session: admin });
  assert.equal(last.body.page, 3, 'a page past the end is clamped to the last page');
});

test('search matches email and username as well as name, is case-insensitive, and treats wildcard characters literally', async () => {
  await setup();
  const id = addUser(pilot(), { name: 'Plain Name', email: 'unique.mailbox.zq9@example.org' });
  const byEmail = await request('GET', '/api/admin/users?q=ZQ9', { session: admin });
  assert.ok(byEmail.body.items.some((u) => u.id === id), 'email match, any case');
  const percent = await request('GET', '/api/admin/users?q=%25', { session: admin });
  assert.equal(percent.body.total, 0, 'a literal percent sign matches no user name');
  const underscore = await request('GET', '/api/admin/users?q=_', { session: admin });
  assert.equal(underscore.body.total, 0, 'a literal underscore matches no user name');
});

test('filters by status, role, team and organisation combine on the server', async () => {
  await setup();
  const db = dbHandle();
  const tag = `Filter${Date.now().toString(36)}`;
  const team = Number(db.prepare("INSERT INTO teams (tenant_id, key, name, active, created_at) VALUES (?,?,?,1,?)").run(pilot(), tag.toLowerCase(), `${tag} Team`, now()).lastInsertRowid);
  const member = addUser(pilot(), { name: `${tag} Member`, role: 'staff' });
  const idle = addUser(pilot(), { name: `${tag} Inactive`, role: 'team_lead', active: 0 });
  db.prepare('INSERT INTO team_memberships (user_id, team_id, is_primary, added_at) VALUES (?,?,1,?)').run(member, team, now());
  db.prepare('INSERT INTO org_access (user_id, org_id) VALUES (?,?)').run(idle, nb);

  const byTeam = await request('GET', `/api/admin/users?q=${tag}&team=${team}`, { session: admin });
  assert.deepEqual(byTeam.body.items.map((u) => u.id), [member]);
  const byStatus = await request('GET', `/api/admin/users?q=${tag}&status=inactive`, { session: admin });
  assert.deepEqual(byStatus.body.items.map((u) => u.id), [idle]);
  const byRole = await request('GET', `/api/admin/users?q=${tag}&role=team_lead`, { session: admin });
  assert.deepEqual(byRole.body.items.map((u) => u.id), [idle]);
  const byOrg = await request('GET', `/api/admin/users?q=${tag}&org=${nb}`, { session: admin });
  assert.deepEqual(byOrg.body.items.map((u) => u.id), [idle], 'organisation access counts');
  const combined = await request('GET', `/api/admin/users?q=${tag}&team=${team}&status=inactive`, { session: admin });
  assert.equal(combined.body.total, 0);

  assert.equal((await request('GET', '/api/admin/users?status=retired', { session: admin })).status, 400);
  assert.equal((await request('GET', '/api/admin/users?role=superuser', { session: admin })).status, 400);
});

test('a team or organisation from another tenant is refused as a filter', async () => {
  await setup();
  const db = dbHandle();
  const other = newTenantId();
  db.prepare("INSERT INTO tenants (id, slug, name, status, created_at) VALUES (?,?,?,'active',?)").run(other, `dir-${Date.now().toString(36)}`, 'Dir Other', now());
  const foreignTeam = Number(db.prepare("INSERT INTO teams (tenant_id, key, name, active, created_at) VALUES (?,?,?,1,?)").run(other, `ft-${Date.now().toString(36)}`, `Foreign ${Date.now().toString(36)}`, now()).lastInsertRowid);
  const res = await request('GET', `/api/admin/users?team=${foreignTeam}`, { session: admin });
  assert.equal(res.status, 400);
  const foreignOrg = Number(db.prepare("INSERT INTO organisations (tenant_id, name, created_at) VALUES (?,?,?)").run(other, `Foreign Org ${Date.now().toString(36)}`, now()).lastInsertRowid);
  assert.equal((await request('GET', `/api/admin/users?org=${foreignOrg}`, { session: admin })).status, 400);
});

test('another tenant\'s users never appear in the list, even when their name matches the search', async () => {
  await setup();
  const db = dbHandle();
  const other = newTenantId();
  const at = now();
  db.prepare("INSERT INTO tenants (id, slug, name, status, created_at) VALUES (?,?,?,'active',?)").run(other, `iso-${Date.now().toString(36)}`, 'Iso Other', at);
  const tag = `Isolated${Date.now().toString(36)}`;
  const foreign = addUser(other, { name: `${tag} Outsider` });
  const res = await request('GET', `/api/admin/users?q=${tag}`, { session: admin });
  assert.equal(res.body.total, 0);
  assert.equal((await request('GET', `/api/admin/users/${foreign}`, { session: admin })).status, 404, 'its details are not found either');
});

test('sorting by name and by role works in both directions, and an unknown sort is refused', async () => {
  await setup();
  const asc = await request('GET', '/api/admin/users?sort=name&dir=asc&pageSize=100', { session: admin });
  const names = asc.body.items.map((u) => u.fullName.toLowerCase());
  assert.deepEqual(names, [...names].sort());
  const desc = await request('GET', '/api/admin/users?sort=name&dir=desc&pageSize=100', { session: admin });
  assert.deepEqual(desc.body.items.map((u) => u.fullName.toLowerCase()), [...names].reverse());
  const byRole = await request('GET', '/api/admin/users?sort=role&pageSize=100', { session: admin });
  assert.equal(byRole.status, 200);
  assert.equal((await request('GET', '/api/admin/users?sort=password', { session: admin })).status, 400);
});

test('a profile loads its teams, organisations, permissions and activity on demand', async () => {
  await setup();
  const db = dbHandle();
  const team = Number(db.prepare("INSERT INTO teams (tenant_id, key, name, active, created_at) VALUES (?,?,?,1,?)").run(pilot(), `pd-${Date.now().toString(36)}`, `Profile Team ${Date.now().toString(36)}`, now()).lastInsertRowid);
  const person = addUser(pilot(), { name: 'Profile Person' });
  // The membership goes through the API, which writes the history the activity view reads.
  const added = await request('POST', `/api/config/teams/${team}/members`, { session: admin, body: { userId: person, primary: true } });
  assert.equal(added.status, 201, JSON.stringify(added.body));
  db.prepare('INSERT INTO org_access (user_id, org_id) VALUES (?,?)').run(person, nb);
  const res = await request('GET', `/api/admin/users/${person}`, { session: admin });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.user.fullName, 'Profile Person');
  assert.equal(res.body.teams.length, 1);
  assert.equal(res.body.teams[0].primary, true);
  assert.ok(res.body.organisations.some((o) => o.id === nb && o.via === 'granted'));
  assert.equal(typeof res.body.permissions.count, 'number');
  assert.ok(Array.isArray(res.body.activity));
  assert.ok(res.body.activity.some((a) => a.action === 'membership.add'), 'the team addition is in the activity');
});

test('the directory is for administrators only: staff, team leads and clients are refused, and anonymous requests are refused', async () => {
  await setup();
  const person = addUser(pilot(), { name: 'Guarded Person' });
  for (const user of ['lead', 'support1', 'client.nb1']) {
    const session = await as(user);
    assert.equal((await request('GET', '/api/admin/users', { session })).status, 403, `${user} must not list users`);
    assert.equal((await request('GET', `/api/admin/users/${person}`, { session })).status, 403, `${user} must not open a profile`);
  }
  assert.equal((await request('GET', '/api/admin/users')).status, 401);
});
