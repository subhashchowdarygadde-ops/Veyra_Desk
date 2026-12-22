'use strict';
// Tenant-owned configuration: products, categories, teams, and the rule that a ticket keeps its
// historical names when configuration changes. No HTTP server.
//   node --test tests/data/catalogue.test.js
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'catalogue-'));
process.env.DATA_DIR = tmp;

const { openDatabase } = require('../../server/db/database');
const { seedDemo } = require('../../server/seed');
const { defaultTenantId } = require('../../server/db/tenancy');
const { provisionTenant } = require('../../server/services/tenant-provisioning');
const { configure, SYNTHETIC_SPEC } = require('../helpers/fixtures');
const { ensureCatalogue } = require('../../server/db/catalogue');
const { effectiveCatalogue, checkTicketChoice } = require('../../server/services/configuration');

const db = openDatabase(path.join(tmp, 'tracker.db'));
after(() => {
  db.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});
seedDemo(db);

const t1 = defaultTenantId(db);
const now = new Date().toISOString();
const empty = provisionTenant(db, { name: 'Empty tenant', slug: 'empty-tenant' }).id;
const t2 = provisionTenant(db, { name: 'Catalogue 2', slug: 'catalogue-2' }).id;
configure(db, t2, SYNTHETIC_SPEC);
configure(db, t1, { teams: ['Team Red'] }); // tenant 1 has a team with the same name as one in tenant 2

const issue = db.prepare('SELECT id, product, product_id, category, category_id FROM issues WHERE tenant_id = ? ORDER BY id LIMIT 1').get(t1);
const productRow = (tenant, name) => db.prepare('SELECT id FROM tenant_products WHERE tenant_id = ? AND name = ?').get(tenant, name);
const teamIn = (tenant, name) => db.prepare('SELECT id, name FROM teams WHERE tenant_id = ? AND name = ?').get(tenant, name);

test('a new tenant starts with no business configuration', () => {
  const count = (table) => db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE tenant_id = ?`).get(empty).n;
  for (const table of ['teams', 'tenant_products', 'tenant_categories', 'tenant_subcategories', 'product_categories', 'assignment_rules']) {
    assert.equal(count(table), 0, `${table} starts empty`);
  }
});

test('names can repeat across tenants, but the records never do', () => {
  assert.ok(teamIn(t1, 'Team Red') && teamIn(t2, 'Team Red'));
  assert.notEqual(teamIn(t1, 'Team Red').id, teamIn(t2, 'Team Red').id, 'team records are never shared');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM tenant_products WHERE tenant_id = ? AND name = 'Product Alpha'").get(t1).n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM tenant_subcategories WHERE tenant_id = ?').get(t2).n, 1);
});
test('running the seeding again creates nothing new', () => {
  const count = (sql) => db.prepare(sql).get().n;
  const before = [count('SELECT COUNT(*) AS n FROM teams'), count('SELECT COUNT(*) AS n FROM tenant_products'), count('SELECT COUNT(*) AS n FROM tenant_categories'), count('SELECT COUNT(*) AS n FROM product_categories')];
  ensureCatalogue(db);
  ensureCatalogue(db);
  const after2 = [count('SELECT COUNT(*) AS n FROM teams'), count('SELECT COUNT(*) AS n FROM tenant_products'), count('SELECT COUNT(*) AS n FROM tenant_categories'), count('SELECT COUNT(*) AS n FROM product_categories')];
  assert.deepEqual(after2, before);
});

test('renaming a team in one tenant does not change the other tenant', () => {
  const t1Team = teamIn(t1, 'Team Red').id;
  const t2Team = teamIn(t2, 'Team Red').id;
  db.prepare('UPDATE teams SET name = ? WHERE id = ?').run('Escalations', t2Team);
  assert.equal(db.prepare('SELECT name FROM teams WHERE id = ?').get(t1Team).name, 'Team Red');
  db.prepare('UPDATE teams SET name = ? WHERE id = ?').run('Team Red', t2Team);
});
test('a person cannot be put in a team of another tenant', () => {
  const member = db.prepare('SELECT user_id FROM tenant_memberships WHERE tenant_id = ? LIMIT 1').get(t1).user_id;
  const otherTeam = teamIn(t2, 'Team Red').id;
  assert.throws(
    () => db.prepare("INSERT INTO team_memberships (user_id, team_id, is_primary, added_at) VALUES (?,?,0,?)").run(member, otherTeam, now),
    /team must belong/
  );
});

test('a ticket cannot point at another tenant\'s product or category', () => {
  const foreignProduct = productRow(t2, 'Product Alpha').id;
  assert.throws(() => db.prepare('UPDATE issues SET product_id = ? WHERE id = ?').run(foreignProduct, issue.id), /ticket configuration/);
});

test('a product cannot be linked to another tenant\'s category', () => {
  const ownProduct = productRow(t1, 'Reporting').id;
  const foreignCategory = db.prepare('SELECT id FROM tenant_categories WHERE tenant_id = ? LIMIT 1').get(t2).id;
  assert.throws(
    () => db.prepare('INSERT INTO product_categories (tenant_id, product_id, category_id, active, created_at) VALUES (?,?,?,1,?)').run(t1, ownProduct, foreignCategory, now),
    /FOREIGN KEY/i
  );
});

test('renaming a product does not rewrite the historical ticket', () => {
  const before = db.prepare('SELECT product, product_id FROM issues WHERE id = ?').get(issue.id);
  const row = db.prepare('SELECT id, name FROM tenant_products WHERE id = ?').get(before.product_id);
  db.prepare('UPDATE tenant_products SET name = ? WHERE id = ?').run('Renamed product', row.id);
  const after = db.prepare('SELECT product, product_id FROM issues WHERE id = ?').get(issue.id);
  assert.equal(after.product, before.product, 'the ticket keeps the name it was raised with');
  assert.equal(after.product_id, before.product_id, 'and still points at the same record');
  db.prepare('UPDATE tenant_products SET name = ? WHERE id = ?').run(row.name, row.id);
});

test('deactivating a product keeps it on historical tickets but removes it from new choices', () => {
  const row = productRow(t1, issue.product);
  db.prepare('UPDATE tenant_products SET active = 0 WHERE id = ?').run(row.id);
  try {
    assert.equal(db.prepare('SELECT product FROM issues WHERE id = ?').get(issue.id).product, issue.product);
    assert.ok(!effectiveCatalogue(db, t1, issue.org_id).productNames.includes(issue.product), 'not offered for new tickets');
    assert.equal(db.prepare('SELECT product_id FROM issues WHERE id = ?').get(issue.id).product_id, row.id, 'the reference is kept');
  } finally {
    db.prepare('UPDATE tenant_products SET active = 1 WHERE id = ?').run(row.id);
  }
});

test('a configuration record that a ticket uses cannot be deleted', () => {
  const used = db.prepare('SELECT product_id FROM issues WHERE id = ?').get(issue.id).product_id;
  assert.throws(() => db.prepare('DELETE FROM tenant_products WHERE id = ?').run(used), /FOREIGN KEY/i);
});

test('a renamed product is not brought back by a later start-up', () => {
  const row = productRow(t1, 'Benchmarks');
  db.prepare('UPDATE tenant_products SET name = ? WHERE id = ?').run('Benchmarking Suite', row.id);
  ensureCatalogue(db);
  assert.equal(productRow(t1, 'Benchmarks'), undefined, 'the old name is not re-created');
  assert.ok(effectiveCatalogue(db, t1, issue.org_id).productNames.includes('Benchmarking Suite'));
  db.prepare('UPDATE tenant_products SET name = ? WHERE id = ?').run('Benchmarks', row.id);
});

test('new tickets are validated against the organisation\'s active products, categories and teams', () => {
  const orgId = issue.org_id;
  const base = { product: 'Reporting', category: 'Data issue', priority: 'Low' };
  const check = (input, extra = {}) => checkTicketChoice(db, { tenantId: t1, orgId, input: { ...base, ...input }, creating: true, canReassign: false, ...extra });
  assert.equal(check({}).product, 'Reporting');
  assert.throws(() => check({ product: 'Not a product' }), /not a valid option/);
  assert.throws(() => check({ responsibleTeam: 'Nobody' }), /cannot handle/);
  const suggested = check({}).responsibleTeam;
  const other = effectiveCatalogue(db, t1, orgId).teams.map((t) => t.name).find((n) => n !== suggested);
  assert.ok(other, 'another team exists to choose');
  assert.throws(() => check({ responsibleTeam: other }), /cannot choose a different responsible team/, 'a different team needs the reassign permission');
  assert.equal(check({ responsibleTeam: other }, { canReassign: true }).responsibleTeam, other);
  const pairRow = db.prepare("SELECT pc.id FROM product_categories pc JOIN tenant_products p ON p.id = pc.product_id JOIN tenant_categories c ON c.id = pc.category_id WHERE pc.tenant_id = ? AND pc.organisation_id IS NULL AND p.name = 'Reporting' AND c.name = 'Data issue'").get(t1);
  db.prepare('UPDATE product_categories SET active = 0 WHERE id = ?').run(pairRow.id);
  try {
    assert.throws(() => check({}), /not available for the selected product/);
  } finally {
    db.prepare('UPDATE product_categories SET active = 1 WHERE id = ?').run(pairRow.id);
  }
});

test('the historical ticket still reads correctly after its tenant configuration changes', () => {
  const before = db.prepare('SELECT product, category, responsible_team FROM issues WHERE id = ?').get(issue.id);
  db.prepare("UPDATE tenant_categories SET name = 'Renamed category' WHERE tenant_id = ? AND name = ?").run(t1, before.category);
  db.prepare("UPDATE teams SET name = 'Renamed team' WHERE tenant_id = ? AND name = ?").run(t1, before.responsible_team);
  const after = db.prepare('SELECT product, category, responsible_team FROM issues WHERE id = ?').get(issue.id);
  assert.deepEqual(after, before);
  db.prepare("UPDATE tenant_categories SET name = ? WHERE tenant_id = ? AND name = 'Renamed category'").run(before.category, t1);
  db.prepare("UPDATE teams SET name = ? WHERE tenant_id = ? AND name = 'Renamed team'").run(before.responsible_team, t1);
});
