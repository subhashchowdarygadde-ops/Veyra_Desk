'use strict';
// Tenant isolation for shared configuration: message templates, appreciation categories, the recognition
// duplicate policy and points. A second company's administrator must not see, change or reverse anything
// that belongs to the pilot tenant, and the other way round.
//   node --test tests/api/tenant-scope.test.js
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { useServer, request, as, dbHandle, DEMO_PASSWORD } = require('../helpers/harness');
const { hashPassword } = require('../../server/auth/security');
const { syncUserRbac } = require('../../server/db/rbac');
const { defaultTenantId } = require('../../server/db/tenancy');
const { provisionTenant } = require('../../server/services/tenant-provisioning');
const { totalsFor } = require('../../server/services/recognition');

useServer();

const OTHER = { admin: 'scope.admin', name: 'Scope Co', slug: 'scope-co' };
let ready = null;
const setup = () => (ready ||= (async () => {
  const db = dbHandle();
  const now = new Date().toISOString();
  OTHER.tenantId = provisionTenant(db, { name: OTHER.name, slug: OTHER.slug }).id;
  const info = db.prepare(
    `INSERT INTO users (username, full_name, email, org_id, role, password_hash, must_change_password, active, created_at, updated_at)
     VALUES (?,?,?,?,?,?,0,1,?,?)`
  ).run(OTHER.admin, 'Scope Admin', 'scope.admin@other.example', null, 'administrator', hashPassword(DEMO_PASSWORD), now, now);
  const id = Number(info.lastInsertRowid);
  db.prepare("INSERT INTO tenant_memberships (user_id, tenant_id, status, created_at) VALUES (?,?,'active',?)").run(id, OTHER.tenantId, now);
  syncUserRbac(db, id, now);
})());

test('message templates are listed, created and edited per tenant', async () => {
  await setup();
  const pilotAdmin = await as('admin');
  const otherAdmin = await as(OTHER.admin);

  const pilotList = await request('GET', '/api/templates', { session: pilotAdmin });
  assert.ok(pilotList.body.items.some((t) => t.name === 'Issue acknowledgement'));
  const otherList = await request('GET', '/api/templates', { session: otherAdmin });
  assert.deepEqual(otherList.body.items, []);

  // The other tenant may use a name the pilot already uses: names are unique per tenant.
  const created = await request('POST', '/api/templates', {
    session: otherAdmin,
    body: { name: 'Issue acknowledgement', subject: 'Other acknowledgement', body: 'Other tenant body text.' },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));

  const otherAfter = await request('GET', '/api/templates', { session: otherAdmin });
  assert.deepEqual(otherAfter.body.items.map((t) => t.name), ['Issue acknowledgement']);
  assert.equal(otherAfter.body.items[0].subject, 'Other acknowledgement');

  // The pilot's template with the same name is untouched by the other tenant's copy.
  const pilotAfter = await request('GET', '/api/templates', { session: pilotAdmin });
  assert.notEqual(pilotAfter.body.items.find((t) => t.name === 'Issue acknowledgement').subject, 'Other acknowledgement');

  // The pilot administrator cannot edit the other tenant's template by id.
  const pilotEdit = await request('PUT', `/api/templates/${created.body.id}`, {
    session: pilotAdmin,
    body: { name: 'Hijacked', subject: 'Hijacked subject', body: 'Hijacked body text.' },
  });
  assert.equal(pilotEdit.status, 404);
  const stillOther = await request('GET', '/api/templates', { session: otherAdmin });
  assert.equal(stillOther.body.items[0].subject, 'Other acknowledgement');
});

test('appreciation categories and the duplicate policy are per tenant', async () => {
  await setup();
  const pilotAdmin = await as('admin');
  const otherAdmin = await as(OTHER.admin);

  const otherConfig = await request('GET', '/api/recognition/config', { session: otherAdmin });
  assert.deepEqual(otherConfig.body.categories, []);
  assert.equal(otherConfig.body.policy, 'once_per_ticket');
  const pilotConfig = await request('GET', '/api/recognition/config', { session: pilotAdmin });
  assert.ok(pilotConfig.body.categories.length > 0);

  const created = await request('POST', '/api/recognition/categories', {
    session: otherAdmin, body: { name: 'Scope Category', description: 'Other tenant', points: 5 },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));

  // The pilot administrator cannot change the other tenant's category.
  const hijack = await request('PATCH', `/api/recognition/categories/${created.body.id}`, { session: pilotAdmin, body: { active: false } });
  assert.equal(hijack.status, 404);

  // Changing the policy in one tenant leaves the other alone.
  const policy = await request('PUT', '/api/recognition/policy', { session: otherAdmin, body: { duplicatePolicy: 'unlimited' } });
  assert.equal(policy.status, 200, JSON.stringify(policy.body));
  const pilotPolicy = await request('GET', '/api/recognition/config', { session: pilotAdmin });
  assert.equal(pilotPolicy.body.policy, 'once_per_ticket');

  // A category name the pilot already uses can be created in the other tenant, and a repeat within one tenant is refused.
  const sameName = await request('POST', '/api/recognition/categories', {
    session: otherAdmin, body: { name: pilotConfig.body.categories[0].name, description: '', points: 3 },
  });
  assert.equal(sameName.status, 201, JSON.stringify(sameName.body));
  const repeat = await request('POST', '/api/recognition/categories', {
    session: pilotAdmin, body: { name: pilotConfig.body.categories[0].name, description: '', points: 3 },
  });
  assert.equal(repeat.status, 400);
});

test('points and reversals never cross tenants', async () => {
  await setup();
  const db = dbHandle();
  const pilotAdmin = await as('admin');
  const otherAdmin = await as(OTHER.admin);
  const pilot = defaultTenantId(db);

  // The demo workspace has no appreciations, so the pilot tenant gets one award here (with its ledger entry).
  const issue = db.prepare('SELECT id, org_id FROM issues ORDER BY id LIMIT 1').get();
  const client = db.prepare("SELECT id, full_name FROM users WHERE role = 'client' AND org_id = ? LIMIT 1").get(issue.org_id);
  const employee = db.prepare("SELECT id FROM users WHERE username = 'support1'").get();
  const orgName = db.prepare('SELECT name FROM organisations WHERE id = ?').get(issue.org_id).name;
  const now = new Date().toISOString();
  const awardId = Number(db.prepare(
    `INSERT INTO appreciations (issue_id, org_id, employee_id, category_id, category_name, points, message, client_user_id, client_name, client_org_name, created_at, tenant_id)
     VALUES (?,?,?,NULL,'Teamwork',5,'Thanks',?,?,?,?,?)`
  ).run(issue.id, issue.org_id, employee.id, client.id, client.full_name, orgName, now, pilot).lastInsertRowid);
  db.prepare(
    `INSERT INTO point_ledger (appreciation_id, employee_id, entry_type, points, reason, actor_id, actor_name, created_at)
     VALUES (?,?, 'award', 5, 'Teamwork', ?, ?, ?)`
  ).run(awardId, employee.id, client.id, client.full_name, now);
  const award = { id: awardId, employee_id: employee.id };
  assert.ok(totalsFor(db, pilot, award.employee_id).activeAppreciations >= 1);
  assert.equal(totalsFor(db, OTHER.tenantId, award.employee_id).activeAppreciations, 0);
  assert.equal(totalsFor(db, OTHER.tenantId, award.employee_id).totalPoints, 0);

  const dashboardOther = await request('GET', '/api/recognition/dashboard', { session: otherAdmin });
  assert.equal(dashboardOther.body.totals.appreciations, 0);
  const dashboardPilot = await request('GET', '/api/recognition/dashboard', { session: pilotAdmin });
  assert.ok(dashboardPilot.body.totals.appreciations >= 1);

  const reversal = await request('POST', `/api/appreciations/${award.id}/reverse`, {
    session: otherAdmin, body: { reason: 'Cross-tenant attempt' },
  });
  assert.equal(reversal.status, 404);
  const ledger = db.prepare("SELECT COUNT(*) AS n FROM point_ledger WHERE appreciation_id = ? AND entry_type = 'reversal'").get(award.id).n;
  assert.equal(ledger, 0);
});
