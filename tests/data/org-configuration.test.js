'use strict';
// Organisation-level configuration on top of tenant defaults: two organisations under one tenant, inheritance,
// override precedence, no leakage between organisations, team assignment, team restriction and field rules.
//   node --test tests/data/org-configuration.test.js
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'org-config-'));
process.env.DATA_DIR = tmp;

const { openDatabase } = require('../../server/db/database');
const { seedDemo } = require('../../server/seed');
const { defaultTenantId } = require('../../server/db/tenancy');
const { keyFromName } = require('../../server/db/catalogue');
const { effectiveCatalogue, checkTicketChoice } = require('../../server/services/configuration');

const db = openDatabase(path.join(tmp, 'tracker.db'));
after(() => {
  db.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});
seedDemo(db);

const t1 = defaultTenantId(db);
const now = new Date().toISOString();
const orgId = (name) => db.prepare('SELECT id FROM organisations WHERE tenant_id = ? AND name = ?').get(t1, name).id;
const NB = orgId('Northbridge Asset Management');
const HW = orgId('Halden Wealth Partners');
const teamId = (name) => db.prepare('SELECT id FROM teams WHERE tenant_id = ? AND name = ?').get(t1, name).id;
const choose = (org, input, extra = {}) => checkTicketChoice(db, {
  tenantId: t1, orgId: org, input: { priority: 'Low', ...input }, creating: true, canReassign: false, ...extra,
});

// Halden-only product, linked to a default category, so that it is usable.
function addOrgProduct(org, name, key = keyFromName(name)) {
  const info = db.prepare(
    'INSERT INTO tenant_products (tenant_id, organisation_id, record_key, name, active, sort_order, created_at, updated_at) VALUES (?,?,?,?,1,99,?,?)'
  ).run(t1, org, key, name, now, now);
  return Number(info.lastInsertRowid);
}
function linkOrgProduct(org, productId, categoryName) {
  const categoryId = db.prepare('SELECT id FROM tenant_categories WHERE tenant_id = ? AND name = ? AND organisation_id IS NULL').get(t1, categoryName).id;
  db.prepare('INSERT INTO product_categories (tenant_id, product_id, category_id, organisation_id, active, created_at) VALUES (?,?,?,?,1,?)')
    .run(t1, productId, categoryId, org, now);
}
function setSettings(org, inherit, restrict) {
  db.prepare(
    `INSERT INTO organisation_settings (organisation_id, tenant_id, inherit_defaults, restrict_teams, updated_at) VALUES (?,?,?,?,?)
     ON CONFLICT(organisation_id) DO UPDATE SET inherit_defaults = excluded.inherit_defaults, restrict_teams = excluded.restrict_teams`
  ).run(org, t1, inherit, restrict, now);
}
function clearSettings(org) {
  db.prepare('DELETE FROM organisation_settings WHERE organisation_id = ?').run(org);
}

test('two organisations under one tenant see different products', () => {
  const productId = addOrgProduct(HW, 'Halden Analytics');
  linkOrgProduct(HW, productId, 'Data issue');
  try {
    assert.ok(effectiveCatalogue(db, t1, HW).productNames.includes('Halden Analytics'));
    assert.ok(!effectiveCatalogue(db, t1, NB).productNames.includes('Halden Analytics'), 'no leakage to the other organisation');
  } finally {
    db.prepare('DELETE FROM product_categories WHERE product_id = ?').run(productId);
    db.prepare('DELETE FROM tenant_products WHERE id = ?').run(productId);
  }
});

test('an organisation inherits the tenant defaults unless it opts out', () => {
  const defaults = effectiveCatalogue(db, t1, NB).productNames;
  assert.ok(defaults.includes('Benchmarks'));
  setSettings(NB, 0, 0);
  try {
    const opted = effectiveCatalogue(db, t1, NB).productNames;
    assert.ok(!opted.includes('Benchmarks'), 'tenant defaults are not used once opted out');
  } finally {
    clearSettings(NB);
  }
  assert.ok(effectiveCatalogue(db, t1, NB).productNames.includes('Benchmarks'), 'inheritance is back after clearing the opt-out');
});

test('an organisation record with the same key overrides the tenant default', () => {
  const productId = addOrgProduct(HW, 'Benchmarks (Halden)', keyFromName('Benchmarks'));
  linkOrgProduct(HW, productId, 'Data issue');
  try {
    const halden = effectiveCatalogue(db, t1, HW).productNames;
    assert.ok(halden.includes('Benchmarks (Halden)'));
    assert.ok(!halden.includes('Benchmarks'), 'the overridden default is not offered to this organisation');
    assert.ok(effectiveCatalogue(db, t1, NB).productNames.includes('Benchmarks'), 'the other organisation keeps the default');
    const choice = choose(HW, { product: 'Benchmarks (Halden)', category: 'Data issue' });
    assert.equal(choice.productId, productId);
  } finally {
    db.prepare('DELETE FROM product_categories WHERE product_id = ?').run(productId);
    db.prepare('DELETE FROM tenant_products WHERE id = ?').run(productId);
  }
});

test('an organisation cannot raise a ticket with another organisation\'s product', () => {
  const productId = addOrgProduct(HW, 'Halden Analytics');
  linkOrgProduct(HW, productId, 'Data issue');
  try {
    assert.throws(() => choose(NB, { product: 'Halden Analytics', category: 'Data issue' }), /not a valid option/);
  } finally {
    db.prepare('DELETE FROM product_categories WHERE product_id = ?').run(productId);
    db.prepare('DELETE FROM tenant_products WHERE id = ?').run(productId);
  }
});

test('the organisation rule wins over the tenant default rule, and a missing rule leaves the ticket unassigned', () => {
  const reporting = keyFromName('Reporting');
  const insertRule = (org, productKey, teamName) => Number(db.prepare(
    'INSERT INTO assignment_rules (tenant_id, organisation_id, product_key, category_key, team_id, active, created_at, updated_at) VALUES (?,?,?,NULL,?,1,?,?)'
  ).run(t1, org, productKey, teamId(teamName), now, now).lastInsertRowid);
  const defaultRule = insertRule(null, reporting, 'Support');
  const orgRule = insertRule(HW, reporting, 'Advisory');
  try {
    const nb = choose(NB, { product: 'Reporting', category: 'Data issue' });
    assert.equal(nb.responsibleTeam, 'Support');
    assert.equal(nb.teamSource, 'tenant');
    const hw = choose(HW, { product: 'Reporting', category: 'Data issue' });
    assert.equal(hw.responsibleTeam, 'Advisory');
    assert.equal(hw.teamSource, 'organisation');
    const none = choose(NB, { product: 'Benchmarks', category: 'Data issue' });
    assert.equal(none.responsibleTeam, '', 'no rule: unassigned, never a silent team');
    assert.equal(none.teamSource, 'unassigned');
  } finally {
    db.prepare('DELETE FROM assignment_rules WHERE id IN (?, ?)').run(defaultRule, orgRule);
  }
});

test('a different team needs the reassign permission', () => {
  assert.throws(() => choose(NB, { product: 'Benchmarks', category: 'Data issue', responsibleTeam: 'Advisory' }), /cannot choose a different responsible team/);
  const ok = choose(NB, { product: 'Benchmarks', category: 'Data issue', responsibleTeam: 'Advisory' }, { canReassign: true });
  assert.equal(ok.responsibleTeam, 'Advisory');
});

test('a restricted organisation can only use the teams it was given', () => {
  setSettings(NB, 1, 1);
  db.prepare('INSERT INTO organisation_team_access (tenant_id, organisation_id, team_id, granted_at) VALUES (?,?,?,?)').run(t1, NB, teamId('Support'), now);
  try {
    assert.deepEqual(effectiveCatalogue(db, t1, NB).teams.map((t) => t.name), ['Support']);
    assert.throws(() => choose(NB, { product: 'Benchmarks', category: 'Data issue', responsibleTeam: 'Advisory' }, { canReassign: true }), /cannot handle/);
    assert.ok(effectiveCatalogue(db, t1, HW).teams.length > 1, 'the other organisation keeps all tenant teams');
  } finally {
    db.prepare('DELETE FROM organisation_team_access WHERE organisation_id = ?').run(NB);
    clearSettings(NB);
  }
});

test('an organisation can make a field mandatory, and a hidden field cannot carry a value', () => {
  const setField = (org, key, visible, mandatory) => db.prepare(
    'INSERT INTO field_settings (tenant_id, organisation_id, field_key, visible, mandatory, updated_at) VALUES (?,?,?,?,?,?)'
  ).run(t1, org, key, visible, mandatory, now);
  setField(HW, 'impact', 1, 1);
  setField(NB, 'clientRef', 0, 0);
  try {
    assert.throws(() => choose(HW, { product: 'Benchmarks', category: 'Data issue' }), /required/);
    assert.doesNotThrow(() => choose(HW, { product: 'Benchmarks', category: 'Data issue', impact: 'Reporting deadline' }));
    assert.throws(() => choose(NB, { product: 'Benchmarks', category: 'Data issue', clientRef: 'REF-1' }), /not available/);
    assert.doesNotThrow(() => choose(HW, { product: 'Benchmarks', category: 'Data issue', impact: 'Deadline', clientRef: 'REF-1' }), 'the rule is per organisation');
  } finally {
    db.prepare('DELETE FROM field_settings WHERE tenant_id = ?').run(t1);
  }
});

test('critical fields can never be hidden or made optional', () => {
  for (const key of ['title', 'description', 'product', 'category', 'priority']) {
    assert.throws(() => db.prepare(
      'INSERT INTO field_settings (tenant_id, organisation_id, field_key, visible, mandatory, updated_at) VALUES (?,?,?,0,0,?)'
    ).run(t1, HW, key, now), /must stay visible and mandatory/, `${key} must not be hideable`);
  }
});
