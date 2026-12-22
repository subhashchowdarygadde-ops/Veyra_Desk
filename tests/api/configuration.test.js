'use strict';
// Tenant configuration over HTTP: the administrator creates each kind of record on its own, duplicates and
// invalid rules are refused, and only administrators may write configuration.
//   node --test tests/api/configuration.test.js
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { useServer, request, as } = require('../helpers/harness');

useServer();

const names = (items) => items.map((i) => i.name);

test('the administrator creates each kind of record on its own, and the catalogue lists them', async () => {
  const admin = await as('admin');
  const team = await request('POST', '/api/config/teams', { session: admin, body: { name: 'Team Red' } });
  assert.equal(team.status, 201, JSON.stringify(team.body));
  const product = await request('POST', '/api/config/products', { session: admin, body: { name: 'Product Alpha' } });
  assert.equal(product.status, 201, JSON.stringify(product.body));
  const category = await request('POST', '/api/config/categories', { session: admin, body: { name: 'Category One' } });
  assert.equal(category.status, 201, JSON.stringify(category.body));
  const sub = await request('POST', '/api/config/subcategories', { session: admin, body: { categoryId: category.body.id, name: 'Sub A' } });
  assert.equal(sub.status, 201, JSON.stringify(sub.body));
  const link = await request('POST', '/api/config/product-categories', { session: admin, body: { productId: product.body.id, categoryId: category.body.id } });
  assert.equal(link.status, 201, JSON.stringify(link.body));
  const rule = await request('POST', '/api/config/assignment-rules', { session: admin, body: { productId: product.body.id, teamId: team.body.id } });
  assert.equal(rule.status, 201, JSON.stringify(rule.body));

  const list = await request('GET', '/api/config/catalogue', { session: admin });
  assert.equal(list.status, 200);
  assert.ok(names(list.body.teams).includes('Team Red'));
  assert.ok(names(list.body.products).includes('Product Alpha'));
  assert.ok(names(list.body.categories).includes('Category One'));
  assert.ok(names(list.body.subcategories).includes('Sub A'));
  assert.ok(list.body.productCategories.some((pc) => pc.productId === product.body.id && pc.categoryId === category.body.id));
  assert.ok(list.body.assignmentRules.some((r) => r.productKey === 'product-alpha' && r.team === 'Team Red'));
});

test('a name already in use for the same kind of record is refused with a readable message', async () => {
  const admin = await as('admin');
  const again = await request('POST', '/api/config/teams', { session: admin, body: { name: 'team red' } });
  assert.equal(again.status, 409);
  assert.match(again.body.error, /already exists/);
});

test('a rule needs a condition and an active team of this tenant', async () => {
  const admin = await as('admin');
  const none = await request('POST', '/api/config/assignment-rules', { session: admin, body: { teamId: 1 } });
  assert.equal(none.status, 400);
  assert.match(none.body.error, /Choose a product, a category or both/);
  const noTeam = await request('POST', '/api/config/assignment-rules', { session: admin, body: { categoryId: 1, teamId: 999999 } });
  assert.equal(noTeam.status, 400);
});

test('a name is required', async () => {
  const admin = await as('admin');
  const blank = await request('POST', '/api/config/products', { session: admin, body: { name: '   ' } });
  assert.equal(blank.status, 400);
});

test('only the administrator writes configuration: team leads, staff and clients are refused', async () => {
  for (const user of ['lead', 'support1', 'client.nb1']) {
    const session = await as(user);
    const res = await request('POST', '/api/config/teams', { session, body: { name: `Blocked ${user}` } });
    assert.equal(res.status, 403, `${user} must not write configuration`);
    const read = await request('GET', '/api/config/catalogue', { session });
    assert.equal(read.status, 403, `${user} must not read configuration either`);
  }
});

test('an anonymous request is refused', async () => {
  const res = await request('POST', '/api/config/teams', { body: { name: 'Anonymous' } });
  assert.equal(res.status, 401);
});
