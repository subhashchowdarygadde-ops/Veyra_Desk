'use strict';
// Team leads (P3): organisation-wide visibility within the organisations they are explicitly granted, with no
// team memberships and no administrative rights. Drives the real HTTP server.
//   node --test tests/api/team-lead-visibility.test.js
const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const { useServer, dbHandle, request, login, orgIdByName, DEMO_PASSWORD } = require('../helpers/harness');
const { hashPassword } = require('../../server/auth/security');
const { grantOrgAccess } = require('../../server/auth/access');
const { syncUserRbac, syncTemplateRoles } = require('../../server/db/rbac');
const { defaultTenantId } = require('../../server/db/tenancy');
const { permissionsFromDb } = require('../../server/auth/permissions');

useServer();

const LEAD = 'lead.northbridge';
let leadId;
let northbridgeId;

before(() => {
  const db = dbHandle();
  const now = new Date().toISOString();
  const tenantId = defaultTenantId(db);
  leadId = Number(db.prepare(
    `INSERT INTO users (username, full_name, email, org_id, role, password_hash, must_change_password, active, created_at, updated_at)
     VALUES (?,?,?,NULL,'team_lead',?,0,1,?,?)`
  ).run(LEAD, 'Nora Team-Lead', 'nora@example.com', hashPassword(DEMO_PASSWORD), now, now).lastInsertRowid);
  db.prepare("INSERT INTO tenant_memberships (user_id, tenant_id, status, created_at) VALUES (?,?,'active',?)").run(leadId, tenantId, now);
  syncUserRbac(db, leadId, now);
  northbridgeId = db.prepare("SELECT id FROM organisations WHERE tenant_id = ? AND name LIKE 'Northbridge%'").get(tenantId).id;
  grantOrgAccess(db, leadId, [northbridgeId]);
});

async function listAll(session) {
  const res = await request('GET', '/api/issues?pageSize=100', { session });
  assert.equal(res.status, 200);
  return res.body.items;
}

test('a team lead holds organisation-wide visibility and no administrative rights, and belongs to no team', () => {
  const db = dbHandle();
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(leadId);
  const keys = permissionsFromDb(db, user);
  assert.ok(keys.has('tickets.view.org'));
  assert.ok(keys.has('reports.view.org'));
  for (const denied of ['users.manage', 'org.settings', 'system.config', 'roles.manage', 'audit.view']) {
    assert.ok(!keys.has(denied), `team lead must not hold ${denied}`);
  }
  assert.equal(db.prepare('SELECT COUNT(*) n FROM team_memberships WHERE user_id = ?').get(leadId).n, 0, 'no artificial team memberships');
});

test('a team lead sees every ticket in the granted organisation, across teams', async () => {
  const lead = await login(LEAD);
  const admin = await login('admin');
  const leadItems = await listAll(lead);
  const adminNorthbridge = (await listAll(admin)).filter((i) => i.orgName.startsWith('Northbridge'));
  assert.ok(leadItems.length > 0);
  assert.deepEqual(leadItems.map((i) => i.key).sort(), adminNorthbridge.map((i) => i.key).sort());
  assert.ok(leadItems.every((i) => i.orgName.startsWith('Northbridge')));
});

test('a team lead cannot see or open another organisation\'s tickets', async () => {
  const lead = await login(LEAD);
  const admin = await login('admin');
  const items = await listAll(lead);
  assert.ok(items.every((i) => !/^(Halden|Meridian)/.test(i.orgName)));
  const other = (await listAll(admin)).find((i) => /^(Halden|Meridian)/.test(i.orgName));
  assert.ok(other, 'the demo data has tickets in another organisation');
  const detail = await request('GET', `/api/issues/${other.id}`, { session: lead });
  assert.equal(detail.status, 404);
});

test('a team lead cannot use administration or configuration routes', async () => {
  const lead = await login(LEAD);
  // Staff get the assignee directory (id, name, role) only; the administrative list with emails and grants is refused.
  const directory = await request('GET', '/api/users?all=1', { session: lead });
  assert.equal(directory.status, 200);
  assert.ok(directory.body.items.every((u) => !('email' in u) && !('orgIds' in u) && !('allOrgs' in u)));
  const created = await request('POST', '/api/orgs', { session: lead, body: { name: 'Should Not Exist' } });
  assert.equal(created.status, 403);
});

test('a template upgrade adds organisation-wide visibility to an existing team leader role', () => {
  const db = dbHandle();
  const role = db.prepare("SELECT id FROM roles WHERE key = 'team_leader'").get();
  db.prepare("DELETE FROM role_permissions WHERE role_id = ? AND permission_key IN ('tickets.view.org','reports.view.org')").run(role.id);
  const before = db.prepare("SELECT COUNT(*) n FROM role_permissions WHERE role_id = ? AND permission_key = 'tickets.view.org'").get(role.id).n;
  assert.equal(before, 0, 'simulates a role created before this change');
  const changes = syncTemplateRoles(db, new Date().toISOString());
  const team = changes.find((c) => c.key === 'team_leader');
  assert.ok(team && team.added.includes('tickets.view.org') && team.added.includes('reports.view.org'));
  assert.equal(db.prepare("SELECT COUNT(*) n FROM role_permissions WHERE role_id = ? AND permission_key = 'tickets.view.org'").get(role.id).n, 1);
});
