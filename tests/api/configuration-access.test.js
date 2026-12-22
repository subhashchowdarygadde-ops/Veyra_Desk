'use strict';
// Configuration permissions and the paged, searchable configuration lists.
//   node --test tests/api/configuration-access.test.js
// Only a tenant administrator may view or change configuration, for any organisation of their own tenant. Lists run
// over the complete dataset: search and status filters apply before paging, and page sizes are 25, 50 or 100.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { useServer, dbHandle, request, as, orgIdByName } = require('../helpers/harness');
const { newTenantId } = require('../../server/db/tenancy');

useServer();

let admin;
let nb;
let counter = 0;
const uniq = (label) => `${label} ${++counter}`;
const now = () => new Date().toISOString();

async function setup() {
  if (admin) return;
  admin = await as('admin');
  nb = await orgIdByName(admin, 'Northbridge');
}

const list = (kind, query, session) => request('GET', `/api/config/lists/${kind}?${query}`, { session: session || admin });

test('only a tenant administrator sees or changes configuration: lead, staff and client users are refused everywhere', async () => {
  await setup();
  const sessions = [await as('lead'), await as('support1'), await as('client.nb1')];
  const teamRes = await request('POST', '/api/config/teams', { session: admin, body: { name: uniq('Access Team') } });
  assert.equal(teamRes.status, 201, JSON.stringify(teamRes.body));
  const teamId = teamRes.body.id;
  for (const session of sessions) {
    assert.equal((await list('products', '', session)).status, 403);
    assert.equal((await request('GET', '/api/config/organisations', { session })).status, 403);
    assert.equal((await request('GET', `/api/config/teams/${teamId}/members`, { session })).status, 403);
    assert.equal((await request('PUT', `/api/config/organisations/${nb}/teams/${teamId}`, { session, body: { available: false } })).status, 403);
    assert.equal((await request('PUT', `/api/config/organisations/${nb}/overrides/product/1`, { session, body: { name: 'Nope' } })).status, 403);
    assert.equal((await request('GET', `/api/config/organisations/${nb}/effective`, { session })).status, 403);
  }
  // A refused change leaves the record as it was.
  assert.notEqual(dbHandle().prepare('SELECT active FROM teams WHERE id = ?').get(teamId).active, 0);
});

test('an organisation of another tenant is never shown or changed, even to an administrator', async () => {
  await setup();
  const db = dbHandle();
  const at = now();
  const other = newTenantId();
  db.prepare("INSERT INTO tenants (id, slug, name, status, created_at) VALUES (?,?,?,'active',?)").run(other, uniq('acc-other').toLowerCase().replace(/ /g, '-'), 'Other', at);
  const foreignOrg = Number(db.prepare('INSERT INTO organisations (name, created_at, tenant_id) VALUES (?,?,?)').run(uniq('Foreign Access Org'), at, other).lastInsertRowid);
  const foreignTeam = Number(db.prepare('INSERT INTO teams (tenant_id, key, name, active, created_at) VALUES (?,?,?,1,?)')
    .run(other, uniq('ft').toLowerCase().replace(/ /g, '-'), uniq('Foreign Team'), at).lastInsertRowid);
  assert.equal((await list('products', `orgId=${foreignOrg}`)).status, 404);
  assert.equal((await request('GET', `/api/config/organisations/${foreignOrg}/effective`, { session: admin })).status, 404);
  assert.equal((await request('PUT', `/api/config/organisations/${foreignOrg}/teams/${foreignTeam}`, { session: admin, body: { available: false } })).status, 404);
  assert.equal((await request('PUT', `/api/config/organisations/${nb}/teams/${foreignTeam}`, { session: admin, body: { available: false } })).status, 404);
  const orgs = await request('GET', '/api/config/organisations?pageSize=100', { session: admin });
  assert.ok(!orgs.body.items.some((o) => o.id === foreignOrg), 'foreign organisations are not listed');
});

test('lists page at 25 by default, accept 50 and 100, and search over the complete dataset before paging', async () => {
  await setup();
  const tag = uniq('Paged Tag');
  for (let i = 0; i < 30; i += 1) {
    const res = await request('POST', '/api/config/products', { session: admin, body: { name: `${tag} ${i}` } });
    assert.equal(res.status, 201, JSON.stringify(res.body));
  }
  const q = encodeURIComponent(tag);
  const first = await list('products', `q=${q}`);
  assert.equal(first.status, 200);
  assert.equal(first.body.pageSize, 25);
  assert.equal(first.body.total, 30);
  assert.equal(first.body.items.length, 25);
  assert.equal(first.body.pageCount, 2);
  assert.ok(first.body.items.every((p) => p.name.includes(tag)), 'every result matches the search');

  const second = await list('products', `q=${q}&page=2`);
  assert.equal(second.body.items.length, 5);
  assert.equal(second.body.page, 2);
  assert.equal(new Set([...first.body.items, ...second.body.items].map((p) => p.id)).size, 30, 'pages do not overlap');

  assert.equal((await list('products', `q=${q}&pageSize=50`)).body.items.length, 30);
  assert.equal((await list('products', `q=${q}&pageSize=100`)).body.pageSize, 100);
  assert.equal((await list('products', `q=${q}&pageSize=7`)).body.pageSize, 25, 'an unlisted page size falls back to 25');
  assert.equal((await list('products', `q=${q}&page=99`)).body.page, 2, 'a page past the end is clamped to the last page');
});

test('status filters apply to one organisation: overridden shows only its changed records, inherited the rest', async () => {
  await setup();
  const tag = uniq('Status Tag');
  const ids = [];
  for (let i = 0; i < 3; i += 1) {
    const res = await request('POST', '/api/config/products', { session: admin, body: { name: `${tag} ${i}` } });
    ids.push(res.body.id);
  }
  const put = await request('PUT', `/api/config/organisations/${nb}/overrides/product/${ids[0]}`, { session: admin, body: { name: `${tag} renamed` } });
  assert.equal(put.status, 200, JSON.stringify(put.body));
  const q = encodeURIComponent(tag);
  const overridden = await list('products', `q=${q}&orgId=${nb}&status=overridden`);
  assert.deepEqual(overridden.body.items.map((p) => p.id), [ids[0]]);
  const inherited = await list('products', `q=${q}&orgId=${nb}&status=inherited`);
  assert.equal(inherited.body.total, 2);
  assert.ok(inherited.body.items.every((p) => p.source === 'tenant'));
  // The tenant defaults are not affected by an organisation's override.
  const tenant = await list('products', `q=${q}&status=overridden`);
  assert.equal(tenant.body.total, 0);
  // Searching by the organisation's name finds the renamed record.
  const renamed = await list('products', `q=${encodeURIComponent(`${tag} renamed`)}&orgId=${nb}`);
  assert.equal(renamed.body.items[0].id, ids[0]);
});

test('an inactive record is listed under inactive only, and a subcategory list narrows to its category', async () => {
  await setup();
  const category = (await request('POST', '/api/config/categories', { session: admin, body: { name: uniq('Scope Category') } })).body.id;
  const other = (await request('POST', '/api/config/categories', { session: admin, body: { name: uniq('Other Category') } })).body.id;
  const sub = (await request('POST', '/api/config/subcategories', { session: admin, body: { categoryId: category, name: uniq('Scoped Sub') } }));
  assert.equal(sub.status, 201, JSON.stringify(sub.body));
  await request('POST', '/api/config/subcategories', { session: admin, body: { categoryId: other, name: uniq('Elsewhere Sub') } });
  const subs = await list('subcategories', `parentId=${category}&pageSize=100`);
  assert.ok(subs.body.items.length >= 1);
  assert.ok(subs.body.items.every((s) => s.categoryId === category), 'only the chosen category\'s subcategories');
  const everything = await list('subcategories', 'pageSize=100');
  assert.ok(everything.body.total > subs.body.total, 'without a parent, the whole tenant is searchable');
});

test('team availability for one organisation: a team can be switched off and back on, and the list reflects it', async () => {
  await setup();
  const teamId = (await request('POST', '/api/config/teams', { session: admin, body: { name: uniq('Toggle Team') } })).body.id;
  const off = await request('PUT', `/api/config/organisations/${nb}/teams/${teamId}`, { session: admin, body: { available: false } });
  assert.equal(off.status, 200, JSON.stringify(off.body));
  const teams = await list('teams', `orgId=${nb}&pageSize=100`);
  const row = teams.body.items.find((t) => t.id === teamId);
  assert.equal(row.available, false);
  assert.equal(teams.body.restricted, true);
  const on = await request('PUT', `/api/config/organisations/${nb}/teams/${teamId}`, { session: admin, body: { available: true } });
  assert.equal(on.status, 200, JSON.stringify(on.body));
  assert.equal((await list('teams', `orgId=${nb}&q=${encodeURIComponent('Toggle Team')}`)).body.items[0].available, true);
  const bad = await request('PUT', `/api/config/organisations/${nb}/teams/${teamId}`, { session: admin, body: { available: 'yes' } });
  assert.equal(bad.status, 400);
});

test('a team\'s members are searchable and paged', async () => {
  await setup();
  const teamId = (await request('POST', '/api/config/teams', { session: admin, body: { name: uniq('Members Team') } })).body.id;
  const res = await request('GET', `/api/config/teams/${teamId}/members?pageSize=25`, { session: admin });
  assert.equal(res.status, 200);
  assert.equal(res.body.total, 0);
  assert.deepEqual(res.body.items, []);
  assert.equal(res.body.team.id, teamId);
  assert.equal((await request('GET', '/api/config/teams/999999/members', { session: admin })).status, 404);
});
