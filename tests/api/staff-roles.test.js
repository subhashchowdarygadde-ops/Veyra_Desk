'use strict';
// Staff roles through the API: a staff member always holds an explicit permission template, which is never an
// account or client template, and never comes from a team. Account types carry their own template.
//   node --test tests/api/staff-roles.test.js
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { useServer, request, as, dbHandle } = require('../helpers/harness');

useServer();

const templatesOf = (userId) => dbHandle().prepare(
  'SELECT r.key AS key FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = ? AND ur.revoked_at IS NULL ORDER BY r.key'
).all(userId).map((r) => r.key);

test('a staff member must be given a staff permission template', async () => {
  const admin = await as('admin');
  const body = { username: 'staff-noTpl', fullName: 'No Template', email: 'no.template@example.com' };
  const missing = await request('POST', '/api/users', { session: admin, body: { ...body, role: 'staff' } });
  assert.equal(missing.status, 400);
  const accountTemplate = await request('POST', '/api/users', { session: admin, body: { ...body, role: 'staff', permissionTemplate: 'system_administrator' } });
  assert.equal(accountTemplate.status, 400, 'an account template cannot be given to staff');
  const clientTemplate = await request('POST', '/api/users', { session: admin, body: { ...body, role: 'staff', permissionTemplate: 'client_user' } });
  assert.equal(clientTemplate.status, 400, 'a client template cannot be given to staff');
});

test('a staff member created with a template holds exactly that template', async () => {
  const admin = await as('admin');
  const created = await request('POST', '/api/users', {
    session: admin, body: { username: 'staff-tpl', fullName: 'With Template', email: 'with.template@example.com', role: 'staff', permissionTemplate: 'team_manager' },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.deepEqual(templatesOf(created.body.user.id), ['team_manager']);
  assert.equal(created.body.user.role, 'staff');
});

test('an account type carries its own template and ignores any permission template sent with it', async () => {
  const admin = await as('admin');
  const created = await request('POST', '/api/users', {
    session: admin, body: { username: 'lead-new', fullName: 'New Lead', email: 'new.lead@example.com', role: 'team_lead', permissionTemplate: 'support_engineer' },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.deepEqual(templatesOf(created.body.user.id), ['team_leader']);
});

test('moving a staff member to an account type removes the staff template; moving back needs a template', async () => {
  const admin = await as('admin');
  const created = await request('POST', '/api/users', {
    session: admin, body: { username: 'staff-move', fullName: 'Moving Person', email: 'moving@example.com', role: 'staff', permissionTemplate: 'support_engineer' },
  });
  const id = created.body.user.id;
  const toAdmin = await request('PATCH', `/api/users/${id}`, { session: admin, body: { role: 'administrator' } });
  assert.equal(toAdmin.status, 200, JSON.stringify(toAdmin.body));
  assert.deepEqual(templatesOf(id), ['system_administrator']);

  const backWithout = await request('PATCH', `/api/users/${id}`, { session: admin, body: { role: 'staff' } });
  assert.equal(backWithout.status, 400, 'staff need a template again');
  const backWith = await request('PATCH', `/api/users/${id}`, { session: admin, body: { role: 'staff', permissionTemplate: 'support_engineer' } });
  assert.equal(backWith.status, 200, JSON.stringify(backWith.body));
  assert.deepEqual(templatesOf(id), ['support_engineer']);
});

test('the user list shows each staff member\'s template, and the metadata lists the choices', async () => {
  const admin = await as('admin');
  const list = await request('GET', '/api/users?all=1', { session: admin });
  const support1 = list.body.items.find((u) => u.username === 'support1');
  assert.equal(support1.role, 'staff');
  assert.equal(support1.permissionTemplate, 'support_engineer');
  const lead = list.body.items.find((u) => u.username === 'lead');
  assert.equal(lead.permissionTemplate, null);
  const meta = await request('GET', '/api/meta', { session: admin });
  const keys = meta.body.permissionTemplates.map((t) => t.key);
  assert.ok(keys.includes('support_engineer'));
  assert.ok(!keys.includes('system_administrator') && !keys.some((k) => k.startsWith('client_')));
});

test('a staff member cannot manage users, whatever their template', async () => {
  const support = await as('support1');
  const attempt = await request('POST', '/api/users', {
    session: support, body: { username: 'sneaky', fullName: 'Sneaky', email: 'sneaky@example.com', role: 'staff', permissionTemplate: 'support_engineer' },
  });
  assert.equal(attempt.status, 403);
});
