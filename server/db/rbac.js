'use strict';
// Roles, teams and memberships in the database (docs/RBAC_DESIGN.md §3 and §8).
//
// users.role is the account type (administrator, team_lead, staff, client). This module:
//   - seeds the template roles and their permissions (never overwrites an existing role);
//   - gives account types their template in user_roles. Staff members get a template only when it is
//     chosen explicitly (assignStaffTemplate). Team membership is never inferred from a role: it is
//     managed explicitly (services/memberships.js).
// Routes do not read these tables yet. The sync runs at start-up for every user, and after every
// write that changes a user's role, organisation or active state, so the tables cannot drift.
const { ACCOUNT_ROLE_TEMPLATE, STAFF_TEMPLATE_KEYS, TEMPLATES } = require('../auth/permissions');

function ensureTemplateRoles(db, now) {
  for (const template of TEMPLATES.values()) {
    if (db.prepare('SELECT id FROM roles WHERE key = ?').get(template.key)) continue;
    const roleId = Number(db.prepare(
      'INSERT INTO roles (key, name, description, is_template, active, created_at, updated_at) VALUES (?,?,?,1,1,?,?)'
    ).run(template.key, template.name, template.description, now, now).lastInsertRowid);
    const insertPermission = db.prepare('INSERT INTO role_permissions (role_id, permission_key) VALUES (?, ?)');
    for (const permission of template.permissions) insertPermission.run(roleId, permission);
    db.prepare('INSERT INTO role_history (role_id, action, actor_id, detail, at) VALUES (?, ?, NULL, ?, ?)')
      .run(roleId, 'seed_template', JSON.stringify({ key: template.key, permissions: template.permissions.length }), now);
  }
}

function templateRoleId(db, templateKey) {
  const role = db.prepare('SELECT id FROM roles WHERE key = ?').get(templateKey);
  if (!role) throw new Error(`Role template not seeded: ${templateKey}`);
  return role.id;
}

// Makes an active grant of one role for one scope. The UNIQUE key does not treat NULL scopes as equal,
// so an earlier, revoked grant is re-activated rather than duplicated.
function grantRole(db, userId, roleId, scopeType, scopeId, now) {
  const earlier = db.prepare(
    'SELECT id, revoked_at FROM user_roles WHERE user_id = ? AND role_id = ? AND scope_type = ? AND scope_id IS ?'
  ).get(userId, roleId, scopeType, scopeId);
  if (!earlier) {
    db.prepare('INSERT INTO user_roles (user_id, role_id, scope_type, scope_id, granted_by, granted_at) VALUES (?, ?, ?, ?, NULL, ?)')
      .run(userId, roleId, scopeType, scopeId, now);
  } else if (earlier.revoked_at) {
    db.prepare('UPDATE user_roles SET revoked_at = NULL, granted_at = ? WHERE id = ?').run(now, earlier.id);
  }
}

// Makes an account's role assignment match its account type: revokes what no longer applies, grants what does.
// Staff are skipped: their template is their own explicit choice and only assignStaffTemplate changes it.
function syncRoleAssignment(db, user, now) {
  if (user.role === 'staff') return;
  const templateKey = ACCOUNT_ROLE_TEMPLATE[user.role];
  if (!templateKey) throw new Error(`No account template for role "${user.role}"`);
  const roleId = templateRoleId(db, templateKey);
  const scopeType = user.role === 'client' ? 'organisation' : 'global';
  const scopeId = scopeType === 'organisation' ? user.org_id : null;

  const active = db.prepare('SELECT id, role_id, scope_type, scope_id FROM user_roles WHERE user_id = ? AND revoked_at IS NULL').all(user.id);
  for (const row of active) {
    if (row.role_id === roleId && row.scope_type === scopeType && row.scope_id === scopeId) continue;
    db.prepare('UPDATE user_roles SET revoked_at = ? WHERE id = ?').run(now, row.id);
  }
  grantRole(db, user.id, roleId, scopeType, scopeId, now);
}

// The staff permission template a person holds, or null. Never inferred from a team or a legacy name.
function staffTemplateOf(db, userId) {
  const row = db.prepare(
    `SELECT r.key FROM user_roles ur JOIN roles r ON r.id = ur.role_id
      WHERE ur.user_id = ? AND ur.revoked_at IS NULL AND ur.scope_type = 'global' AND r.key IN (${STAFF_TEMPLATE_KEYS.map(() => '?').join(',')})`
  ).get(userId, ...STAFF_TEMPLATE_KEYS);
  return row ? row.key : null;
}

// Gives a staff member one permission template, replacing any they held. Only staff templates are accepted:
// account and client templates follow the account type.
function assignStaffTemplate(db, userId, templateKey, now = new Date().toISOString()) {
  if (!STAFF_TEMPLATE_KEYS.includes(templateKey)) throw new Error(`Not a staff permission template: ${templateKey}`);
  const user = db.prepare('SELECT id, role FROM users WHERE id = ?').get(userId);
  if (!user || user.role !== 'staff') throw new Error('Only staff members are given a permission template.');
  const roleId = templateRoleId(db, templateKey);
  const active = db.prepare("SELECT id, role_id FROM user_roles WHERE user_id = ? AND revoked_at IS NULL AND scope_type = 'global'").all(userId);
  for (const row of active) {
    if (row.role_id !== roleId) db.prepare('UPDATE user_roles SET revoked_at = ? WHERE id = ?').run(now, row.id);
  }
  grantRole(db, userId, roleId, 'global', null, now);
}

// Brings one user's role assignment in line with their account type. Safe to run repeatedly.
// Team membership is never changed here: it is managed explicitly (services/memberships.js).
function syncUserRbac(db, userId, now = new Date().toISOString()) {
  const user = db.prepare('SELECT id, role, org_id FROM users WHERE id = ?').get(userId);
  if (!user) return;
  syncRoleAssignment(db, user, now);
}

function syncAllUsers(db, now) {
  for (const { id } of db.prepare('SELECT id FROM users ORDER BY id').all()) syncUserRbac(db, id, now);
}

// issues.responsible_team stays as text for compatibility; responsible_team_id is the team the rules use (decision D5).
// The id is authoritative once set. The text is a snapshot: renaming a team leaves old tickets with the old text,
// so a name that no longer resolves keeps the existing id. Only an unassigned ticket (NULL text) clears it.
function ensureIssueTeams(db) {
  // Dropped and recreated so an older body is never kept. The lookup is scoped to the ticket's own tenant,
  // because two tenants can have a team with the same name.
  db.exec(`
    DROP TRIGGER IF EXISTS issues_team_after_insert;
    CREATE TRIGGER issues_team_after_insert AFTER INSERT ON issues
    BEGIN
      UPDATE issues SET responsible_team_id = CASE WHEN NEW.responsible_team IS NULL THEN NULL ELSE COALESCE((SELECT t.id FROM teams t WHERE t.tenant_id = NEW.tenant_id AND t.name = NEW.responsible_team COLLATE NOCASE), responsible_team_id) END WHERE id = NEW.id;
    END;
    DROP TRIGGER IF EXISTS issues_team_after_update;
    CREATE TRIGGER issues_team_after_update AFTER UPDATE OF responsible_team, tenant_id ON issues
    BEGIN
      UPDATE issues SET responsible_team_id = CASE WHEN NEW.responsible_team IS NULL THEN NULL ELSE COALESCE((SELECT t.id FROM teams t WHERE t.tenant_id = NEW.tenant_id AND t.name = NEW.responsible_team COLLATE NOCASE), responsible_team_id) END WHERE id = NEW.id;
    END;
  `);
  // Start-up repair: fills links that are missing and clears links on unassigned tickets. It never re-points an
  // existing link by name, so a renamed team keeps its tickets.
  db.exec(`
    UPDATE issues SET responsible_team_id = NULL WHERE responsible_team IS NULL AND responsible_team_id IS NOT NULL;
    UPDATE issues SET responsible_team_id = (SELECT t.id FROM teams t WHERE t.tenant_id = issues.tenant_id AND t.name = issues.responsible_team COLLATE NOCASE)
    WHERE responsible_team_id IS NULL AND responsible_team IS NOT NULL
      AND (SELECT t.id FROM teams t WHERE t.tenant_id = issues.tenant_id AND t.name = issues.responsible_team COLLATE NOCASE) IS NOT NULL;
  `);
}

// Applies config/roles.js to the template roles in the database: adds missing permissions, removes ones the
// template no longer lists, and records each change in role_history. Custom roles are never touched.
// Only the sync-roles command calls this, so template edits never change a role silently (docs/RBAC_DESIGN.md §5).
function syncTemplateRoles(db, now = new Date().toISOString()) {
  ensureTemplateRoles(db, now);
  const changes = [];
  for (const template of TEMPLATES.values()) {
    const role = db.prepare('SELECT id FROM roles WHERE key = ?').get(template.key);
    const current = new Set(db.prepare('SELECT permission_key AS p FROM role_permissions WHERE role_id = ?').all(role.id).map((r) => r.p));
    const wanted = new Set(template.permissions);
    const added = [...wanted].filter((p) => !current.has(p)).sort();
    const removed = [...current].filter((p) => !wanted.has(p)).sort();
    if (!added.length && !removed.length) continue;
    for (const p of removed) db.prepare('DELETE FROM role_permissions WHERE role_id = ? AND permission_key = ?').run(role.id, p);
    for (const p of added) db.prepare('INSERT INTO role_permissions (role_id, permission_key) VALUES (?, ?)').run(role.id, p);
    db.prepare('UPDATE roles SET name = ?, description = ?, updated_at = ? WHERE id = ?').run(template.name, template.description, now, role.id);
    db.prepare('INSERT INTO role_history (role_id, action, actor_id, detail, at) VALUES (?, ?, NULL, ?, ?)')
      .run(role.id, 'sync_template', JSON.stringify({ added, removed }), now);
    changes.push({ key: template.key, added, removed });
  }
  return changes;
}

// Seeds templates and teams, then syncs every user. Called when a database is opened and after a reset.
function ensureRbac(db, now = new Date().toISOString()) {
  ensureTemplateRoles(db, now);
  syncAllUsers(db, now);
  ensureIssueTeams(db);
}

module.exports = { ensureRbac, ensureIssueTeams, syncUserRbac, syncTemplateRoles, assignStaffTemplate, staffTemplateOf };
