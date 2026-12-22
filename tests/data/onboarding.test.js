'use strict';
// Neutral onboarding: a new tenant starts with no business configuration, its administrator builds its own,
// tenants never see each other's configuration. Legacy pilot seeding is tested in legacy-pilot-seed.test.js.
//   node --test tests/data/onboarding.test.js
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'onboarding-'));
process.env.DATA_DIR = tmp;

const { openDatabase } = require('../../server/db/database');
const { seedDemo } = require('../../server/seed');
const { defaultTenantId } = require('../../server/db/tenancy');
const { ensureCatalogue } = require('../../server/db/catalogue');
const { provisionTenant } = require('../../server/services/tenant-provisioning');
const CA = require('../../server/services/catalogue-admin');
const { effectiveCatalogue } = require('../../server/services/configuration');
const { configure, SYNTHETIC_SPEC } = require('../helpers/fixtures');
const { HttpError } = require('../../server/lib/http');

const db = openDatabase(path.join(tmp, 'tracker.db'));
after(() => {
  db.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

// Business configuration tables, all tenant-owned.
const CONFIG_TABLES = ['teams', 'tenant_products', 'tenant_categories', 'tenant_subcategories', 'product_categories', 'assignment_rules'];
const countFor = (table, tenantId) => db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE tenant_id = ?`).get(tenantId).n;
const emptyCounts = (tenantId) => Object.fromEntries(CONFIG_TABLES.map((t) => [t, countFor(t, tenantId)]));
const ZERO = Object.fromEntries(CONFIG_TABLES.map((t) => [t, 0]));

test('a fresh install is a neutral, empty workspace', () => {
  const tenant = defaultTenantId(db);
  assert.deepEqual(emptyCounts(tenant), ZERO);
  assert.equal(db.prepare('SELECT name FROM tenants WHERE id = ?').get(tenant).name, 'Default workspace');
});

test('a new tenant starts with zero products, categories, subcategories, teams and rules', () => {
  const { id } = provisionTenant(db, { name: 'Acme Test Co', slug: 'acme-test' });
  assert.deepEqual(emptyCounts(id), ZERO);
  assert.equal(countFor('organisations', id), 0, 'no organisations until the administrator creates them');
  const catalogue = CA.listCatalogue(db, id);
  assert.deepEqual(Object.values(catalogue).map((rows) => rows.length), [0, 0, 0, 0, 0, 0]);
  assert.deepEqual(effectiveCatalogue(db, id).teams, []);
});

test('platform reference data is available to every tenant: the role templates', () => {
  const { id } = provisionTenant(db, { name: 'Reference Check', slug: 'reference-check' });
  assert.ok(db.prepare('SELECT COUNT(*) AS n FROM roles WHERE is_template = 1').get().n > 0, 'role templates exist');
  assert.equal(db.prepare("SELECT value FROM tenant_settings WHERE tenant_id = ? AND key = 'terminology.product'").get(id).value, '"Product"');
});

test('the demo workspace\'s sample catalogue is never copied into a new tenant', () => {
  seedDemo(db);
  const demo = defaultTenantId(db);
  assert.ok(countFor('teams', demo) > 0, 'the demo workspace has sample teams');
  const { id } = provisionTenant(db, { name: 'After Demo', slug: 'after-demo' });
  assert.deepEqual(emptyCounts(id), ZERO);
});

test('the administrator creates and configures each record kind independently', () => {
  const { id } = provisionTenant(db, { name: 'Independent Config', slug: 'independent-config' });
  const ctx = { tenantId: id, actor: null, ip: null, at: new Date().toISOString() };

  const team = CA.createTeam(db, ctx, { name: 'Team Red' });
  assert.equal(countFor('teams', id), 1, 'a team alone is valid');
  const product = CA.createProduct(db, ctx, { name: 'Product Alpha' });
  const category = CA.createCategory(db, ctx, { name: 'Category One' });
  const sub = CA.createSubcategory(db, ctx, { categoryId: category.id, name: 'Sub A' });
  assert.ok(sub.id, 'a subcategory belongs to a category it was created under');
  CA.linkProductCategory(db, ctx, { productId: product.id, categoryId: category.id });
  const rule = CA.createAssignmentRule(db, ctx, { productId: product.id, categoryId: null, teamId: team.id });
  assert.ok(rule.id);

  const catalogue = effectiveCatalogue(db, id);
  assert.deepEqual(catalogue.teams.map((t) => t.name), ['Team Red']);
  assert.deepEqual(catalogue.productNames, ['Product Alpha']);
  assert.deepEqual(catalogue.categoryNames, ['Category One']);
  assert.ok(catalogue.pairs.has('product-alpha\0category-one'), 'the product offers the category');
});

test('the same name cannot be used twice for one kind of record, and the message is readable', () => {
  const { id } = provisionTenant(db, { name: 'Duplicates', slug: 'duplicates' });
  const ctx = { tenantId: id, actor: null, ip: null, at: new Date().toISOString() };
  CA.createTeam(db, ctx, { name: 'Team Red' });
  assert.throws(() => CA.createTeam(db, ctx, { name: 'team red' }), (err) => err instanceof HttpError && err.status === 409 && /already exists/.test(err.message));
});

test('a rule needs at least one condition, so it cannot silently catch every ticket', () => {
  const { id } = provisionTenant(db, { name: 'Rule Check', slug: 'rule-check' });
  const ctx = { tenantId: id, actor: null, ip: null, at: new Date().toISOString() };
  const team = CA.createTeam(db, ctx, { name: 'Team Red' });
  assert.throws(() => CA.createAssignmentRule(db, ctx, { productId: null, categoryId: null, teamId: team.id }), /Choose a product, a category or both/);
});

test('one tenant\'s configuration is never visible to another', () => {
  const a = provisionTenant(db, { name: 'Tenant A', slug: 'tenant-a' }).id;
  const b = provisionTenant(db, { name: 'Tenant B', slug: 'tenant-b' }).id;
  configure(db, a, SYNTHETIC_SPEC);
  assert.equal(countFor('teams', b), 0);
  assert.deepEqual(effectiveCatalogue(db, b).productNames, []);
  assert.equal(countFor('teams', a), 2);
  // A product of tenant A cannot be used by tenant B, even by id.
  const productA = db.prepare('SELECT id FROM tenant_products WHERE tenant_id = ? LIMIT 1').get(a).id;
  const ctxB = { tenantId: b, actor: null, ip: null, at: new Date().toISOString() };
  assert.throws(() => CA.linkProductCategory(db, ctxB, { productId: productA, categoryId: 1 }), /Choose a valid product/);
});

test('a tenant slug is unique and must be a readable identifier', () => {
  provisionTenant(db, { name: 'Slug Owner', slug: 'slug-owner' });
  assert.throws(() => provisionTenant(db, { name: 'Second', slug: 'slug-owner' }), (err) => err.status === 409);
  assert.throws(() => provisionTenant(db, { name: 'Bad', slug: 'Not Valid!' }), (err) => err.status === 400);
});

test('running the start-up again creates nothing for a new tenant', () => {
  const { id } = provisionTenant(db, { name: 'Restart Check', slug: 'restart-check' });
  ensureCatalogue(db);
  ensureCatalogue(db);
  assert.deepEqual(emptyCounts(id), ZERO);
});
