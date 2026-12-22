'use strict';
// Configuration management (D): the administrator renames, deactivates and reactivates tenant defaults, and
// switches product offers on and off. Records are never deleted. Ticket history keeps its own snapshot.
// Rename and deactivate must not break ticket links, assignment rules, or other tenants.
//   node --test tests/api/configuration-management.test.js
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { useServer, dbHandle, request, as, orgIdByName } = require('../helpers/harness');
const { ensureIssueTeams } = require('../../server/db/rbac');
const { defaultTenantId, newTenantId } = require('../../server/db/tenancy');

useServer();

let admin;
let nb;
const now = () => new Date().toISOString();
const row = (sql, ...args) => dbHandle().prepare(sql).get(...args);
const pilot = () => defaultTenantId(dbHandle());

async function setup() {
  if (admin) return;
  admin = await as('admin');
  nb = await orgIdByName(admin, 'Northbridge');
}

let counter = 0;
const uniq = (label) => `${label} ${++counter}`;

async function makeTeam(name) {
  await setup();
  const res = await request('POST', '/api/config/teams', { session: admin, body: { name } });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.id;
}

// Creates a product, a category and a link between them, returning their ids.
async function makeProductAndCategory(productName, categoryName) {
  await setup();
  const p = await request('POST', '/api/config/products', { session: admin, body: { name: productName } });
  const c = await request('POST', '/api/config/categories', { session: admin, body: { name: categoryName } });
  assert.equal(p.status, 201, JSON.stringify(p.body));
  assert.equal(c.status, 201, JSON.stringify(c.body));
  const link = await request('PUT', '/api/config/product-categories', { session: admin, body: { productId: p.body.id, categoryId: c.body.id, offered: true } });
  assert.equal(link.status, 200, JSON.stringify(link.body));
  return { productId: p.body.id, categoryId: c.body.id };
}

async function createTicket(title, { product, category, team }) {
  await setup();
  const res = await request('POST', '/api/issues', {
    session: admin,
    body: { title, description: 'A description long enough to pass validation.', product, category, priority: 'Low', orgId: nb, ...(team ? { responsibleTeam: team } : {}) },
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.issue;
}

const patch = (kind, id, body) => request('PATCH', `/api/config/${kind}/${id}`, { session: admin, body });

test('the administrator renames a team and a product; the record key stays the same', async () => {
  const teamId = await makeTeam(uniq('Rename Team'));
  const keyBefore = row('SELECT key FROM teams WHERE id = ?', teamId).key;
  const res = await patch('teams', teamId, { name: 'Renamed Team Name' });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(row('SELECT name FROM teams WHERE id = ?', teamId).name, 'Renamed Team Name');
  assert.equal(row('SELECT key FROM teams WHERE id = ?', teamId).key, keyBefore, 'the key is not changed by a rename');

  const p = await makeProductAndCategory(uniq('Rename Product'), uniq('Rename Category'));
  const res2 = await patch('products', p.productId, { name: 'Renamed Product' });
  assert.equal(res2.status, 200, JSON.stringify(res2.body));
  assert.equal(row('SELECT name FROM tenant_products WHERE id = ?', p.productId).name, 'Renamed Product');
});

test('a rename to a name already in use, or a blank name, is refused and nothing changes', async () => {
  const a = await makeTeam(uniq('Clash A'));
  const b = await makeTeam(uniq('Clash B'));
  const clash = await patch('teams', b, { name: row('SELECT name FROM teams WHERE id = ?', a).name.toLowerCase() });
  assert.equal(clash.status, 409);
  assert.match(clash.body.error, /already exists/);
  const blank = await patch('teams', b, { name: '   ' });
  assert.equal(blank.status, 400);
  const nothing = await patch('teams', b, {});
  assert.equal(nothing.status, 400);
  assert.match(nothing.body.error, /Nothing to change/);
  const badFlag = await patch('teams', b, { active: 'no' });
  assert.equal(badFlag.status, 400);
});

test('renaming a team keeps its tickets linked to it, including after a restart', async () => {
  const team = await makeTeam(uniq('Linked Team'));
  const p = await makeProductAndCategory(uniq('Linked Product'), uniq('Linked Category'));
  const ticket = await createTicket(uniq('Linked ticket'), { product: row('SELECT name FROM tenant_products WHERE id = ?', p.productId).name, category: row('SELECT name FROM tenant_categories WHERE id = ?', p.categoryId).name, team: row('SELECT name FROM teams WHERE id = ?', team).name });
  const before = row('SELECT responsible_team_id AS id FROM issues WHERE id = ?', ticket.id).id;
  assert.equal(before, team, 'the ticket is linked to the team');
  const oldText = row('SELECT name FROM teams WHERE id = ?', team).name;

  const res = await patch('teams', team, { name: uniq('Linked Team Renamed') });
  assert.equal(res.status, 200);
  assert.equal(row('SELECT responsible_team_id AS id FROM issues WHERE id = ?', ticket.id).id, team, 'the link survives the rename');
  ensureIssueTeams(dbHandle()); // the start-up repair runs on every start
  assert.equal(row('SELECT responsible_team_id AS id FROM issues WHERE id = ?', ticket.id).id, team, 'the start-up repair keeps the link');
  assert.equal(row('SELECT responsible_team AS t FROM issues WHERE id = ?', ticket.id).t, oldText, 'the ticket keeps its historical team name');
});

test('an assignment rule keeps working after its product and category are renamed', async () => {
  const team = await makeTeam(uniq('Rule Team'));
  const pName = uniq('Rule Product');
  const cName = uniq('Rule Category');
  const p = await makeProductAndCategory(pName, cName);
  const rule = await request('POST', '/api/config/assignment-rules', { session: admin, body: { productId: p.productId, categoryId: p.categoryId, teamId: team } });
  assert.equal(rule.status, 201, JSON.stringify(rule.body));

  assert.equal((await patch('products', p.productId, { name: `${pName} new` })).status, 200);
  assert.equal((await patch('categories', p.categoryId, { name: `${cName} new` })).status, 200);
  const ticket = await createTicket(uniq('Rule after rename'), { product: `${pName} new`, category: `${cName} new` });
  assert.equal(ticket.responsibleTeam, row('SELECT name FROM teams WHERE id = ?', team).name, 'the rule still suggests the team');
});

test('a subcategory can be renamed and deactivated, and a deactivated one is no longer offered', async () => {
  await setup();
  const c = await request('POST', '/api/config/categories', { session: admin, body: { name: uniq('Sub Parent') } });
  const s = await request('POST', '/api/config/subcategories', { session: admin, body: { categoryId: c.body.id, name: uniq('Sub Child') } });
  assert.equal(s.status, 201, JSON.stringify(s.body));
  const renamed = await patch('subcategories', s.body.id, { name: uniq('Sub Renamed') });
  assert.equal(renamed.status, 200, JSON.stringify(renamed.body));
  const off = await patch('subcategories', s.body.id, { active: false });
  assert.equal(off.status, 200);
  assert.equal(row('SELECT active FROM tenant_subcategories WHERE id = ?', s.body.id).active, 0);
  const meta = await request('GET', '/api/meta', { session: admin });
  assert.ok(!meta.body.subcategories.some((x) => x.name === row('SELECT name FROM tenant_subcategories WHERE id = ?', s.body.id).name && x.category === row('SELECT name FROM tenant_categories WHERE id = ?', c.body.id).name));
  const on = await patch('subcategories', s.body.id, { active: true });
  assert.equal(on.status, 200);
});

test('a team that still owns open tickets cannot be deactivated; once none are open it can, and it is not offered while inactive', async () => {
  const team = await makeTeam(uniq('Busy Team'));
  const p = await makeProductAndCategory(uniq('Busy Product'), uniq('Busy Category'));
  const teamName = row('SELECT name FROM teams WHERE id = ?', team).name;
  const ticket = await createTicket(uniq('Busy ticket'), { product: row('SELECT name FROM tenant_products WHERE id = ?', p.productId).name, category: row('SELECT name FROM tenant_categories WHERE id = ?', p.categoryId).name, team: teamName });

  const refused = await patch('teams', team, { active: false });
  assert.equal(refused.status, 409);
  assert.match(refused.body.error, /1 open ticket\(s\) are assigned to this team/);
  assert.equal(row('SELECT active FROM teams WHERE id = ?', team).active, 1, 'the team stays active');

  // Close the ticket directly through the database: this test is about the team rule, not the workflow.
  dbHandle().prepare("UPDATE issues SET status = 'Closed' WHERE id = ?").run(ticket.id);
  const ok = await patch('teams', team, { active: false });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  const meta = await request('GET', '/api/meta', { session: admin });
  assert.ok(!meta.body.teams.includes(teamName), 'an inactive team is not offered for new tickets');
  assert.equal(row('SELECT responsible_team AS t FROM issues WHERE id = ?', ticket.id).t, teamName, 'the historical ticket keeps its team name');
  assert.equal(row('SELECT responsible_team_id AS id FROM issues WHERE id = ?', ticket.id).id, team, 'and its team link');

  assert.equal((await patch('teams', team, { active: true })).status, 200);
  assert.ok((await request('GET', '/api/meta', { session: admin })).body.teams.includes(teamName));
});

test('a deactivated product is hidden from new tickets but existing tickets keep it', async () => {
  const p = await makeProductAndCategory(uniq('Retire Product'), uniq('Retire Category'));
  const pName = row('SELECT name FROM tenant_products WHERE id = ?', p.productId).name;
  const cName = row('SELECT name FROM tenant_categories WHERE id = ?', p.categoryId).name;
  const ticket = await createTicket(uniq('Before retirement'), { product: pName, category: cName });
  assert.equal((await patch('products', p.productId, { active: false })).status, 200);
  const meta = await request('GET', '/api/meta', { session: admin });
  assert.ok(!meta.body.products.includes(pName));
  const again = await request('POST', '/api/issues', { session: admin, body: { title: uniq('After retirement'), description: 'A description long enough to pass validation.', product: pName, category: cName, priority: 'Low', orgId: nb } });
  assert.equal(again.status, 400, 'a new ticket cannot use the retired product');
  assert.equal(row('SELECT product FROM issues WHERE id = ?', ticket.id).product, pName, 'the existing ticket keeps its product');
});

test('a product offer can be withdrawn and restored without deleting the link', async () => {
  const p = await makeProductAndCategory(uniq('Offer Product'), uniq('Offer Category'));
  const pName = row('SELECT name FROM tenant_products WHERE id = ?', p.productId).name;
  const cName = row('SELECT name FROM tenant_categories WHERE id = ?', p.categoryId).name;
  const off = await request('PUT', '/api/config/product-categories', { session: admin, body: { productId: p.productId, categoryId: p.categoryId, offered: false } });
  assert.equal(off.status, 200);
  let meta = await request('GET', '/api/meta', { session: admin });
  assert.ok(!meta.body.productCategories.some(([a, b]) => a === pName && b === cName));
  assert.equal(row('SELECT COUNT(*) AS n FROM product_categories WHERE product_id = ? AND category_id = ?', p.productId, p.categoryId).n, 1, 'the link row is kept');
  const on = await request('PUT', '/api/config/product-categories', { session: admin, body: { productId: p.productId, categoryId: p.categoryId, offered: true } });
  assert.equal(on.status, 200);
  meta = await request('GET', '/api/meta', { session: admin });
  assert.ok(meta.body.productCategories.some(([a, b]) => a === pName && b === cName));
});

test('an organisation override is not edited through the tenant configuration routes', async () => {
  await setup();
  const at = now();
  const override = dbHandle().prepare(
    'INSERT INTO tenant_products (tenant_id, organisation_id, record_key, name, active, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, 1, 99, ?, ?)'
  ).run(pilot(), nb, uniq('org-only').toLowerCase().replace(/ /g, '-'), uniq('Org Only Product'), at, at).lastInsertRowid;
  const res = await patch('products', Number(override), { name: 'Changed by tenant' });
  assert.equal(res.status, 404, 'a tenant route does not reach an organisation record');
  assert.notEqual(row('SELECT name FROM tenant_products WHERE id = ?', Number(override)).name, 'Changed by tenant');
});

test('another tenant\'s configuration is not found', async () => {
  const db = dbHandle();
  const other = newTenantId();
  db.prepare("INSERT INTO tenants (id, slug, name, status, created_at) VALUES (?,?,?,'active',?)").run(other, uniq('other').toLowerCase().replace(/ /g, '-'), 'Other', now());
  const id = Number(db.prepare('INSERT INTO teams (tenant_id, key, name, active, created_at) VALUES (?,?,?,1,?)').run(other, uniq('x').toLowerCase().replace(/ /g, '-'), uniq('Foreign Team'), now()).lastInsertRowid);
  const res = await patch('teams', id, { name: 'Taken over' });
  assert.equal(res.status, 404);
  assert.notEqual(db.prepare('SELECT name FROM teams WHERE id = ?').get(id).name, 'Taken over');
});

test('only the administrator changes configuration; anonymous requests are refused', async () => {
  await setup();
  const teamId = await makeTeam(uniq('Guarded Team'));
  for (const user of ['lead', 'support1', 'client.nb1']) {
    const session = await as(user);
    const res = await request('PATCH', `/api/config/teams/${teamId}`, { session, body: { name: 'Hijacked' } });
    assert.equal(res.status, 403, `${user} must not rename`);
    const off = await request('PUT', '/api/config/product-categories', { session, body: { productId: 1, categoryId: 1, offered: false } });
    assert.equal(off.status, 403, `${user} must not change offers`);
  }
  assert.equal((await request('PATCH', `/api/config/teams/${teamId}`, { body: { name: 'Anon' } })).status, 401);
});

test('each change is recorded in the configuration audit trail with who made it and the old and new values', async () => {
  const teamId = await makeTeam(uniq('Audited Team'));
  const oldName = row('SELECT name FROM teams WHERE id = ?', teamId).name;
  await patch('teams', teamId, { name: uniq('Audited Renamed') });
  const entry = dbHandle().prepare("SELECT * FROM configuration_audit WHERE entity = 'team' AND entity_key = ? AND action = 'rename' ORDER BY id DESC LIMIT 1").get(String(teamId));
  assert.ok(entry, 'the rename is recorded');
  assert.equal(entry.old_value, oldName);
  assert.ok(entry.new_value.startsWith('Audited Renamed'));
  assert.equal(entry.actor_id, row('SELECT id FROM users WHERE username = ?', 'admin').id);
});
