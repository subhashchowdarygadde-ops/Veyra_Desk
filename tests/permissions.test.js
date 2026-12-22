// Permission catalogue, role templates and engine rules (no HTTP, no database).
const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../server/auth/permissions');
const ROLE_TEMPLATES = require('../config/roles');

const admin = { role: 'administrator' };
const lead = { role: 'team_lead' };
const engineer = { role: 'staff', templateKey: 'support_engineer' };
const client = { role: 'client' };
const clientTemplates = ['client_user', 'client_administrator', 'client_manager'];

test('the catalogue has no duplicates and every template permission is in it', () => {
  assert.equal(new Set(P.PERMISSIONS).size, P.PERMISSIONS.length, 'duplicate permission in catalogue');
  for (const template of ROLE_TEMPLATES) {
    for (const permission of template.permissions) {
      assert.ok(P.PERMISSIONS.includes(permission), `${template.key} uses ${permission}`);
    }
  }
});

test('starting with an unknown permission or a duplicate template key is refused', () => {
  assert.throws(() => P.validateTemplates([{ key: 'x', permissions: ['tickets.fly'] }]), /unknown permission/);
  assert.throws(() => P.validateTemplates([{ key: 'x', permissions: [] }, { key: 'x', permissions: [] }]), /Duplicate/);
});

test('every template has a name, a description and a unique key', () => {
  const keys = ROLE_TEMPLATES.map((t) => t.key);
  assert.equal(new Set(keys).size, keys.length);
  for (const template of ROLE_TEMPLATES) {
    assert.ok(template.name && template.description, `${template.key} needs a name and description`);
  }
});

test('every account type maps to an existing template, and staff templates are never account or client templates', () => {
  for (const [accountType, templateKey] of Object.entries(P.ACCOUNT_ROLE_TEMPLATE)) {
    assert.ok(P.TEMPLATES.has(templateKey), `${accountType} -> ${templateKey}`);
  }
  const accountTemplates = Object.values(P.ACCOUNT_ROLE_TEMPLATE);
  assert.ok(P.STAFF_TEMPLATE_KEYS.includes('support_engineer'));
  for (const key of P.STAFF_TEMPLATE_KEYS) {
    assert.ok(!accountTemplates.includes(key) && !key.startsWith('client_'), key);
  }
});

test('a staff member with no template holds no permissions', () => {
  assert.equal(P.can({ role: 'staff' }, 'tickets.view.own'), false);
});

test('system administrators manage configuration and can do everything on tickets (decision D1 revised)', () => {
  assert.equal(P.can(admin, 'users.manage'), true);
  assert.equal(P.can(admin, 'roles.manage'), true);
  assert.equal(P.can(admin, 'audit.view'), true);
  assert.equal(P.can(admin, 'tickets.view.org'), true);
  assert.equal(P.can(admin, 'tickets.note.internal'), true);
  assert.equal(P.can(admin, 'tickets.close'), true);
});

test('support engineers work tickets, as they can today, but cannot manage users', () => {
  assert.equal(P.can(engineer, 'tickets.note.internal'), true);
  assert.equal(P.can(engineer, 'tickets.reply.client'), true);
  assert.equal(P.can(engineer, 'users.manage'), false);
  assert.equal(P.can(engineer, 'tickets.close'), true, 'decision A: support keeps closing tickets');
  assert.equal(P.can(engineer, 'tickets.view.team'), false, 'team view is not granted by decision A');
});

test('team leaders see their team tickets but cannot change team membership', () => {
  assert.equal(P.can(lead, 'tickets.view.team'), true);
  assert.equal(P.can(lead, 'teams.manage_members'), false);
});

test('senior and team manager roles extend the roles below them', () => {
  const senior = P.templatePermissions('senior_support_engineer');
  const engineerSet = P.templatePermissions('support_engineer');
  for (const permission of engineerSet) assert.ok(senior.has(permission), `senior lacks ${permission}`);
  const manager = P.templatePermissions('team_manager');
  for (const permission of P.templatePermissions('team_leader')) assert.ok(manager.has(permission), `manager lacks ${permission}`);
});

test('client roles never receive internal or staff-only permissions', () => {
  const forbidden = ['tickets.note.internal', 'tickets.assign', 'tickets.set_status', 'tickets.set_priority',
    'tickets.close', 'users.manage', 'roles.manage', 'audit.view', 'system.config', 'teams.view'];
  for (const key of clientTemplates) {
    const permissions = P.templatePermissions(key);
    for (const permission of forbidden) assert.equal(permissions.has(permission), false, `${key} has ${permission}`);
  }
});

test('client administrators manage only their own organisation\'s users', () => {
  assert.equal(P.can(client, 'org.manage_users'), false, 'plain client user cannot manage users');
  assert.ok(P.templatePermissions('client_administrator').has('org.manage_users'));
  assert.equal(P.templatePermissions('client_user').has('org.manage_users'), false);
});

test('an unknown permission name is an error, not a silent refusal', () => {
  assert.throws(() => P.can(admin, 'tickets.teleport'), /Unknown permission/);
});

test('users without a known role hold no permissions', () => {
  assert.equal(P.can({ role: 'stranger' }, 'tickets.view.own'), false);
  assert.equal(P.can(null, 'tickets.view.own'), false);
});
