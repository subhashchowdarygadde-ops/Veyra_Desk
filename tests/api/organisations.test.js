'use strict';
// Organisation picker and organisation contacts: search, lookup, access limits and what is returned.
//   node --test tests/api/organisations.test.js
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { useServer, request, as, orgIdByName, dbHandle } = require('../helpers/harness');

useServer();

test('the picker searches organisation names, without case sensitivity', async () => {
  const admin = await as('admin');
  const id = await orgIdByName(admin, 'Meridian');
  for (const q of ['Meridian', 'meridian', 'MERIDIAN']) {
    const res = await request('GET', `/api/organisations/picker?q=${encodeURIComponent(q)}`, { session: admin });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.items.map((o) => o.id), [id], `query ${q}`);
    assert.deepEqual(Object.keys(res.body.items[0]).sort(), ['id', 'name'], 'picker returns only id and name');
  }
});

test('wildcard characters in the search are treated as text, not as patterns', async () => {
  const admin = await as('admin');
  for (const q of ['%', '_', '%%', 'M%']) {
    const res = await request('GET', `/api/organisations/picker?q=${encodeURIComponent(q)}`, { session: admin });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.items, [], `query ${q} must match no names`);
  }
});

test('the picker pages its results and says when more exist', async () => {
  const admin = await as('admin');
  const all = await request('GET', '/api/orgs', { session: admin });
  assert.ok(all.body.items.length >= 2, 'demo data has more than one organisation');
  const page = await request('GET', '/api/organisations/picker?limit=1', { session: admin });
  assert.equal(page.body.items.length, 1);
  assert.equal(page.body.hasMore, true);
  const huge = await request('GET', '/api/organisations/picker?limit=100000', { session: admin });
  assert.ok(huge.body.items.length <= 50, 'the page size is capped');
});

test('looking up recent or pinned ids returns only the organisations the viewer may see', async () => {
  const admin = await as('admin');
  const all = (await request('GET', '/api/orgs', { session: admin })).body.items;
  const ids = all.map((o) => o.id);
  const res = await request('GET', `/api/organisations/picker?ids=${[ids[1], 999999, 'abc', ids[0]].join(',')}`, { session: admin });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.items.map((o) => o.id), [ids[1], ids[0]], 'order is kept, unknown and invalid ids are dropped');
});

test('client users cannot use the picker or the contacts list', async () => {
  const client = await as('client.nb1');
  assert.equal((await request('GET', '/api/organisations/picker?q=a', { session: client })).status, 403);
  assert.equal((await request('GET', '/api/organisations/1/contacts', { session: client })).status, 403);
});

test('contacts list only client names and active state, never contact details', async () => {
  const admin = await as('admin');
  const orgId = await orgIdByName(admin, 'Northbridge');
  const res = await request('GET', `/api/organisations/${orgId}/contacts`, { session: admin });
  assert.equal(res.status, 200);
  assert.ok(res.body.items.length >= 1, 'the demo organisation has client accounts');
  for (const c of res.body.items) {
    assert.deepEqual(Object.keys(c).sort(), ['active', 'fullName']);
  }
  const missing = await request('GET', '/api/organisations/999999/contacts', { session: admin });
  assert.equal(missing.status, 404);
});

test('staff limited to some organisations see and open only those, in the picker, contacts and workspace', async () => {
  const admin = await as('admin');
  const granted = await orgIdByName(admin, 'Meridian');
  const other = await orgIdByName(admin, 'Northbridge');
  // support2 is restricted to one organisation for this test file's database only.
  const db = dbHandle();
  db.prepare('UPDATE users SET all_orgs = 0 WHERE username = ?').run('support2');
  const uid = db.prepare('SELECT id FROM users WHERE username = ?').get('support2').id;
  db.prepare('DELETE FROM org_access WHERE user_id = ?').run(uid);
  db.prepare('INSERT INTO org_access (user_id, org_id) VALUES (?, ?)').run(uid, granted);

  const s = await as('support2');
  const list = await request('GET', '/api/organisations/picker?limit=50', { session: s });
  assert.deepEqual(list.body.items.map((o) => o.id), [granted]);
  const search = await request('GET', `/api/organisations/picker?q=${encodeURIComponent('North')}`, { session: s });
  assert.deepEqual(search.body.items, [], 'other organisations are not found by search');
  const lookup = await request('GET', `/api/organisations/picker?ids=${other}`, { session: s });
  assert.deepEqual(lookup.body.items, [], 'other organisations are not returned by id lookup');
  assert.equal((await request('GET', `/api/organisations/${other}/summary`, { session: s })).status, 404);
  assert.equal((await request('GET', `/api/organisations/${other}/contacts`, { session: s })).status, 404);
  assert.equal((await request('GET', `/api/organisations/${granted}/contacts`, { session: s })).status, 200);
});
