'use strict';
// Organisation overrides: sparse overrides of tenant defaults, inheritance, restore, subcategory moves, and
// historical tickets. Every change is made through the HTTP routes; the database is read only to check results.
//   node --test tests/api/config-overrides.test.js
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { useServer, dbHandle, request, as, orgIdByName } = require('../helpers/harness');
const { defaultTenantId, newTenantId } = require('../../server/db/tenancy');

useServer();

let admin;
let nb;
let hw;
let counter = 0;
const uniq = (label) => `${label} ${++counter}`;
const now = () => new Date().toISOString();
const row = (sql, ...args) => dbHandle().prepare(sql).get(...args);

async function setup() {
  if (admin) return;
  admin = await as('admin');
  nb = await orgIdByName(admin, 'Northbridge');
  hw = await orgIdByName(admin, 'Halden');
}

const effective = async (org) => {
  const res = await request('GET', `/api/config/organisations/${org}/effective`, { session: admin });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body;
};
const recordIn = (view, list, id) => view[list].find((r) => r.id === id);
const putOverride = (org, entity, id, body) => request('PUT', `/api/config/organisations/${org}/overrides/${entity}/${id}`, { session: admin, body });
const restoreOverride = (org, entity, id, body = { confirm: true }) => request('POST', `/api/config/organisations/${org}/overrides/${entity}/${id}/restore`, { session: admin, body });

async function makeProduct(name) {
  await setup();
  const res = await request('POST', '/api/config/products', { session: admin, body: { name } });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.id;
}
async function makeCategory(name) {
  await setup();
  const res = await request('POST', '/api/config/categories', { session: admin, body: { name } });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.id;
}
async function link(productId, categoryId) {
  const res = await request('PUT', '/api/config/product-categories', { session: admin, body: { productId, categoryId, offered: true } });
  assert.equal(res.status, 200, JSON.stringify(res.body));
}
async function makeSubcategory(categoryId, name) {
  const res = await request('POST', '/api/config/subcategories', { session: admin, body: { categoryId, name } });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.id;
}

test('with no organisation override, an organisation inherits every tenant default', async () => {
  await setup();
  const p = await makeProduct(uniq('Inherited Product'));
  const c = await makeCategory(uniq('Inherited Category'));
  await link(p, c);
  const tenantName = row('SELECT name FROM tenant_products WHERE id = ?', p).name;
  const view = await effective(nb);
  const product = recordIn(view, 'products', p);
  assert.equal(product.name, tenantName);
  assert.equal(product.active, true);
  assert.equal(product.source, 'tenant');
  assert.deepEqual(product.overridden, { name: false, active: false });
  assert.equal(product.tenant.name, tenantName);
  const pair = view.pairs.find((x) => x.productId === p && x.categoryId === c);
  assert.equal(pair.offered, true);
  assert.equal(pair.source, 'tenant');
  assert.equal(row('SELECT COUNT(*) AS n FROM configuration_overrides WHERE target_id = ? AND entity = ?', p, 'product').n, 0, 'nothing is stored for an inherited record');
});

test('a partial override changes only the name; the active state keeps inheriting', async () => {
  await setup();
  const p = await makeProduct(uniq('Partial Product'));
  const tenantName = row('SELECT name FROM tenant_products WHERE id = ?', p).name;
  const res = await putOverride(nb, 'product', p, { name: 'Northbridge name' });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.name, 'Northbridge name');
  assert.equal(res.body.active, true);
  assert.deepEqual(res.body.overridden, { name: true, active: false });
  assert.equal(row('SELECT name FROM tenant_products WHERE id = ?', p).name, tenantName, 'the tenant record is unchanged');
  const view = await effective(nb);
  assert.equal(recordIn(view, 'products', p).source, 'organisation');
});

test('two organisations override the same product differently, and neither sees the other\'s override', async () => {
  await setup();
  const p = await makeProduct(uniq('Shared Product'));
  const original = row('SELECT name FROM tenant_products WHERE id = ?', p).name;
  const nbName = uniq('NB shared name');
  assert.equal((await putOverride(nb, 'product', p, { name: nbName })).status, 200);
  assert.equal((await putOverride(hw, 'product', p, { active: false })).status, 200);
  const nbView = await effective(nb);
  const hwView = await effective(hw);
  assert.equal(recordIn(nbView, 'products', p).name, nbName);
  assert.equal(recordIn(nbView, 'products', p).active, true);
  assert.equal(recordIn(hwView, 'products', p).name, original, 'Halden keeps the tenant name');
  assert.equal(recordIn(hwView, 'products', p).active, false);
});

test('restoring one organisation\'s override leaves the other organisation and the tenant record unchanged, and is audited', async () => {
  await setup();
  const p = await makeProduct(uniq('Restore Product'));
  const original = row('SELECT name FROM tenant_products WHERE id = ?', p).name;
  await putOverride(nb, 'product', p, { name: 'Northbridge only' });
  await putOverride(hw, 'product', p, { active: false });

  const noConfirm = await restoreOverride(nb, 'product', p, {});
  assert.equal(noConfirm.status, 400, 'a restore needs confirmation');
  assert.equal(recordIn(await effective(nb), 'products', p).name, 'Northbridge only', 'nothing changed without confirmation');

  const restored = await restoreOverride(nb, 'product', p);
  assert.equal(restored.status, 200, JSON.stringify(restored.body));
  const nbView = await effective(nb);
  assert.equal(recordIn(nbView, 'products', p).name, original, 'Northbridge inherits the tenant name again');
  assert.equal(recordIn(nbView, 'products', p).source, 'tenant');
  assert.equal(recordIn(await effective(hw), 'products', p).active, false, 'Halden keeps its own override');
  assert.equal(row('SELECT name FROM tenant_products WHERE id = ?', p).name, original, 'the tenant record is unchanged');
  assert.equal((await restoreOverride(nb, 'product', p)).status, 409, 'nothing left to restore');

  const audit = row(`SELECT action, old_value, organisation_id FROM configuration_audit WHERE entity = 'product' AND action = 'restore' AND entity_key = (SELECT record_key FROM tenant_products WHERE id = ?) ORDER BY id DESC LIMIT 1`, p);
  assert.equal(audit.organisation_id, nb);
  assert.match(audit.old_value, /Northbridge only/, 'the previous override is recorded');
});

test('switching a product off for one organisation stops it being offered there only', async () => {
  await setup();
  const p = await makeProduct(uniq('Off Product'));
  const c = await makeCategory(uniq('Off Category'));
  await link(p, c);
  const name = row('SELECT name FROM tenant_products WHERE id = ?', p).name;
  const catName = row('SELECT name FROM tenant_categories WHERE id = ?', c).name;
  assert.equal((await putOverride(nb, 'product', p, { active: false })).status, 200);
  const blocked = await request('POST', '/api/issues', { session: admin, body: { title: uniq('Off'), description: 'A description long enough to pass validation.', product: name, category: catName, priority: 'Low', orgId: nb } });
  assert.equal(blocked.status, 400, 'a product switched off for this organisation is not offered for new tickets');
  const ok = await request('POST', '/api/issues', { session: admin, body: { title: uniq('Off other org'), description: 'A description long enough to pass validation.', product: name, category: catName, priority: 'Low', orgId: hw } });
  assert.equal(ok.status, 201, 'another organisation still offers it');
  assert.equal((await restoreOverride(nb, 'product', p)).status, 200);
  assert.equal(recordIn(await effective(nb), 'products', p).active, true);
});

test('switching a category association off for one organisation does not touch the tenant link', async () => {
  await setup();
  const p = await makeProduct(uniq('Pair Product'));
  const c = await makeCategory(uniq('Pair Category'));
  await link(p, c);
  const off = await request('PUT', `/api/config/organisations/${nb}/product-categories`, { session: admin, body: { productId: p, categoryId: c, offered: false } });
  assert.equal(off.status, 200, JSON.stringify(off.body));
  assert.equal((await effective(nb)).pairs.find((x) => x.productId === p && x.categoryId === c).offered, false);
  assert.equal((await effective(hw)).pairs.find((x) => x.productId === p && x.categoryId === c).offered, true, 'Halden keeps the link');
  assert.equal(row('SELECT active FROM product_categories WHERE product_id = ? AND category_id = ? AND organisation_id IS NULL', p, c).active, 1, 'the tenant link is unchanged');
  const restored = await request('POST', `/api/config/organisations/${nb}/product-categories/restore`, { session: admin, body: { productId: p, categoryId: c, confirm: true } });
  assert.equal(restored.status, 200, JSON.stringify(restored.body));
  assert.equal((await effective(nb)).pairs.find((x) => x.productId === p && x.categoryId === c).offered, true, 'inherits the tenant link again');
});

test('team availability: an organisation can be limited to some teams; restoring gives back every active team', async () => {
  await setup();
  const t1 = await request('POST', '/api/config/teams', { session: admin, body: { name: uniq('Limited A') } });
  const t2 = await request('POST', '/api/config/teams', { session: admin, body: { name: uniq('Limited B') } });
  const a = t1.body.id; const b = t2.body.id;
  const set = await request('PUT', `/api/config/organisations/${nb}/team-availability`, { session: admin, body: { teamIds: [a] } });
  assert.equal(set.status, 200, JSON.stringify(set.body));
  const nbTeams = (await effective(nb)).teams.teams;
  assert.equal(nbTeams.find((t) => t.id === a).available, true);
  assert.equal(nbTeams.find((t) => t.id === b).available, false);
  assert.equal((await effective(hw)).teams.teams.find((t) => t.id === b).available, true, 'Halden keeps every team');

  await request('PATCH', `/api/config/teams/${b}`, { session: admin, body: { active: false } });
  const inactive = await request('PUT', `/api/config/organisations/${nb}/team-availability`, { session: admin, body: { teamIds: [b] } });
  assert.equal(inactive.status, 400, 'an inactive team cannot be made available');
  await request('PATCH', `/api/config/teams/${b}`, { session: admin, body: { active: true } });

  assert.equal((await request('POST', `/api/config/organisations/${nb}/team-availability/restore`, { session: admin, body: {} })).status, 400);
  const restored = await request('POST', `/api/config/organisations/${nb}/team-availability/restore`, { session: admin, body: { confirm: true } });
  assert.equal(restored.status, 200, JSON.stringify(restored.body));
  assert.equal((await effective(nb)).teams.teams.find((t) => t.id === b).available, true, 'every active team is back');
});

test('a subcategory cannot move while an organisation overrides it; the answer names that organisation', async () => {
  await setup();
  const c1 = await makeCategory(uniq('Move From'));
  const c2 = await makeCategory(uniq('Move To'));
  const s = await makeSubcategory(c1, uniq('Movable'));
  assert.equal((await putOverride(nb, 'subcategory', s, { active: false })).status, 200);
  const blocked = await request('POST', `/api/config/subcategories/${s}/move`, { session: admin, body: { categoryId: c2, confirm: true } });
  assert.equal(blocked.status, 409, JSON.stringify(blocked.body));
  assert.match(blocked.body.error ?? blocked.body.message ?? JSON.stringify(blocked.body), /Northbridge/);
  const blockers = await request('GET', `/api/config/subcategories/${s}/move-blockers`, { session: admin });
  assert.equal(blockers.body.items.length, 1);
  assert.equal(blockers.body.items[0].organisationId, nb);
  assert.deepEqual(blockers.body.items[0].fields, ['active']);
  assert.equal(row('SELECT category_id FROM tenant_subcategories WHERE id = ?', s).category_id, c1, 'nothing changed');
});

test('a subcategory moves once its overrides are restored: the id is kept, the move is recorded, and the new parent is used', async () => {
  await setup();
  const c1 = await makeCategory(uniq('Source Category'));
  const c2 = await makeCategory(uniq('Destination Category'));
  const s = await makeSubcategory(c1, uniq('Relocated'));
  await putOverride(nb, 'subcategory', s, { active: false });
  await restoreOverride(nb, 'subcategory', s);
  const noConfirm = await request('POST', `/api/config/subcategories/${s}/move`, { session: admin, body: { categoryId: c2 } });
  assert.equal(noConfirm.status, 400);
  const moved = await request('POST', `/api/config/subcategories/${s}/move`, { session: admin, body: { categoryId: c2, confirm: true } });
  assert.equal(moved.status, 200, JSON.stringify(moved.body));
  assert.equal(moved.body.fromCategoryId, c1);
  assert.equal(moved.body.toCategoryId, c2);
  assert.match(moved.body.note, /Existing tickets keep/);
  assert.equal(row('SELECT category_id FROM tenant_subcategories WHERE id = ?', s).category_id, c2);
  const move = row('SELECT from_category_id, to_category_id FROM subcategory_moves WHERE subcategory_id = ?', s);
  assert.equal(move.from_category_id, c1);
  assert.equal(move.to_category_id, c2);
  const destKey = row('SELECT record_key FROM tenant_categories WHERE id = ?', c2).record_key;
  const view = await effective(nb);
  assert.equal(view.subcategories.find((x) => x.id === s).categoryKey, destKey, 'new classification options use the new parent');
  const again = await request('POST', `/api/config/subcategories/${s}/move`, { session: admin, body: { categoryId: c2, confirm: true } });
  assert.equal(again.status, 400, 'moving to the category it is already in is refused');
});

test('tickets raised before a move keep their original category and subcategory', async () => {
  await setup();
  const p = await makeProduct(uniq('History Product'));
  const c1 = await makeCategory(uniq('History From'));
  const c2 = await makeCategory(uniq('History To'));
  await link(p, c1);
  const s = await makeSubcategory(c1, uniq('History Sub'));
  const created = await request('POST', '/api/issues', { session: admin, body: {
    title: uniq('Classified ticket'), description: 'A description long enough to pass validation.',
    product: row('SELECT name FROM tenant_products WHERE id = ?', p).name, category: row('SELECT name FROM tenant_categories WHERE id = ?', c1).name,
    subcategory: row('SELECT name FROM tenant_subcategories WHERE id = ?', s).name, priority: 'Low', orgId: nb,
  } });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const before = row('SELECT category, category_id, subcategory, subcategory_id, product_id FROM issues WHERE id = ?', created.body.issue.id);
  assert.equal(before.subcategory_id, s);

  await putOverride(nb, 'subcategory', s, { name: 'Renamed for NB' });
  await restoreOverride(nb, 'subcategory', s);
  const moved = await request('POST', `/api/config/subcategories/${s}/move`, { session: admin, body: { categoryId: c2, confirm: true } });
  assert.equal(moved.status, 200, JSON.stringify(moved.body));

  const after = row('SELECT category, category_id, subcategory, subcategory_id, product_id FROM issues WHERE id = ?', created.body.issue.id);
  assert.deepEqual(after, before, 'the ticket is unchanged by the move');
  assert.equal(row('SELECT category_id FROM tenant_subcategories WHERE id = ?', s).category_id, c2);
});

test('an override cannot target another tenant\'s record, an organisation of another tenant is not found, and the database refuses it too', async () => {
  await setup();
  const db = dbHandle();
  const other = newTenantId();
  const at = now();
  db.prepare("INSERT INTO tenants (id, slug, name, status, created_at) VALUES (?,?,?,'active',?)").run(other, uniq('ov-other').toLowerCase().replace(/ /g, '-'), 'Other', at);
  const foreignProduct = Number(db.prepare('INSERT INTO tenant_products (tenant_id, organisation_id, record_key, name, active, sort_order, created_at, updated_at) VALUES (?,NULL,?,?,1,1,?,?)')
    .run(other, uniq('foreign').toLowerCase().replace(/ /g, '-'), uniq('Foreign Product'), at, at).lastInsertRowid);
  const foreignOrg = Number(db.prepare('INSERT INTO organisations (name, created_at, tenant_id) VALUES (?,?,?)').run(uniq('Foreign Org'), at, other).lastInsertRowid);
  assert.equal((await putOverride(nb, 'product', foreignProduct, { name: 'Taken' })).status, 404);
  assert.equal((await effective(foreignOrg).then(() => 200).catch(() => 404)), 404);
  const res = await request('GET', `/api/config/organisations/${foreignOrg}/effective`, { session: admin });
  assert.equal(res.status, 404);
  assert.throws(() => db.prepare('INSERT INTO configuration_overrides (tenant_id, organisation_id, entity, target_id, name, created_at, updated_at) VALUES (?,?,?,?,?,?,?)')
    .run(defaultTenantId(db), nb, 'product', foreignProduct, 'Sneaky', at, at), /override must target/);
  assert.notEqual(row('SELECT name FROM tenant_products WHERE id = ?', foreignProduct).name, 'Taken');
});

test('only an administrator changes organisation overrides; other roles and anonymous requests are refused', async () => {
  await setup();
  const p = await makeProduct(uniq('Guarded Product'));
  const lead = await as('lead');
  const forLead = await request('PUT', `/api/config/organisations/${nb}/overrides/product/${p}`, { session: lead, body: { name: 'Nope' } });
  assert.equal(forLead.status, 403);
  const anonymous = await request('PUT', `/api/config/organisations/${nb}/overrides/product/${p}`, { body: { name: 'Nope' } });
  assert.ok(anonymous.status === 401 || anonymous.status === 403, `anonymous got ${anonymous.status}`);
  assert.equal(row('SELECT COUNT(*) AS n FROM configuration_overrides WHERE target_id = ? AND entity = ?', p, 'product').n, 0);
});
