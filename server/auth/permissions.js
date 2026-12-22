// Permission engine. The single place that answers "may this user do this?".
//
// Step 1 of the RBAC plan (docs/RBAC_DESIGN.md): the catalogue, the template matrix and the engine exist,
// but routes still use the older checks (isStaff, canLead, ACCESS levels). Nothing here changes behaviour yet.
//
// - The permission catalogue below is a closed list. Adding a permission means adding it here and a test.
// - Role templates live in config/roles.js and are editable.
// - Account types (administrator, team_lead, client) map to a template by type (ACCOUNT_ROLE_TEMPLATE).
//   Staff members hold their template explicitly in user_roles. No team name ever decides a permission.

const { accessibleOrgIds, canSeeOrg } = require('./access');
const ROLE_TEMPLATES = require('../../config/roles');

const PERMISSIONS = [
  // Tickets
  'tickets.view.own', 'tickets.view.team', 'tickets.view.org', 'tickets.create', 'tickets.edit',
  'tickets.assign', 'tickets.reassign', 'tickets.set_priority', 'tickets.set_status', 'tickets.note.internal',
  'tickets.reply.client', 'tickets.collaborators.manage', 'tickets.escalate', 'tickets.close', 'tickets.reopen',
  'tickets.review_resolution',
  // Organisations and clients
  'org.view', 'org.manage_users', 'org.settings',
  // Teams
  'teams.view', 'teams.manage_members', 'teams.manage_managers',
  // Administration
  'users.manage', 'roles.manage', 'audit.view', 'system.config',
  // Reports
  'reports.view.team', 'reports.view.org', 'reports.export',
  // People
  'milestones.own', 'milestones.review', 'recognition.review', 'achievements.approve',
];

const PERMISSION_SET = new Set(PERMISSIONS);

// Account type (users.role) -> the template it always carries. Staff are not listed: they choose one.
const ACCOUNT_ROLE_TEMPLATE = {
  administrator: 'system_administrator',
  team_lead: 'team_leader',
  client: 'client_user',
};

// Fail at startup if a template uses a permission that is not in the catalogue.
function validateTemplates(templates) {
  const keys = new Set();
  for (const template of templates) {
    if (keys.has(template.key)) throw new Error(`Duplicate role template key: ${template.key}`);
    keys.add(template.key);
    for (const permission of template.permissions) {
      if (!PERMISSION_SET.has(permission)) {
        throw new Error(`Role template "${template.key}" uses unknown permission "${permission}"`);
      }
    }
  }
  return new Map(templates.map((t) => [t.key, t]));
}

const TEMPLATES = validateTemplates(ROLE_TEMPLATES);

// Templates a staff member may be given: everything that is not an account template or a client template.
const ACCOUNT_TEMPLATES = new Set(Object.values(ACCOUNT_ROLE_TEMPLATE));
const STAFF_TEMPLATE_KEYS = [...TEMPLATES.keys()].filter((k) => !ACCOUNT_TEMPLATES.has(k) && !k.startsWith('client_'));

function templatePermissions(templateKey) {
  const template = TEMPLATES.get(templateKey);
  if (!template) throw new Error(`Unknown role template: ${templateKey}`);
  return new Set(template.permissions);
}

// The permissions a user holds from their account type, or from the staff template passed as user.templateKey.
function permissionsFor(user) {
  if (!user) return new Set();
  const templateKey = ACCOUNT_ROLE_TEMPLATE[user.role] || user.templateKey;
  if (!templateKey) return new Set();
  return templatePermissions(templateKey);
}

function can(user, permission) {
  if (!PERMISSION_SET.has(permission)) throw new Error(`Unknown permission: ${permission}`);
  return permissionsFor(user).has(permission);
}

// Ticket visibility. Step 1 keeps today's rule exactly: clients see their organisation's tickets, staff see
// the organisations in their scope (access.js). Step 3 replaces the staff branch with the team-aware rule
// in docs/RBAC_DESIGN.md §6.
function canViewIssue(db, user, issue) {
  if (!user || !issue) return false;
  if (user.role === 'client') return issue.org_id === user.org_id;
  return canSeeOrg(db, user, issue.org_id);
}

// ---- Database-backed rules (RBAC step 3, shadow mode) ----------------------------------
// These read the role, team and membership tables. No route uses them yet: the legacy rules above still
// decide access. tests/data/permissions-shadow.test.js compares the two.

// Permission keys the user holds through active role assignments in the database.
function permissionsFromDb(db, user) {
  if (!user) return new Set();
  const rows = db.prepare(`
    SELECT DISTINCT rp.permission_key AS permission
    FROM user_roles ur
    JOIN roles r ON r.id = ur.role_id AND r.active = 1
    JOIN role_permissions rp ON rp.role_id = ur.role_id
    WHERE ur.user_id = ? AND ur.revoked_at IS NULL`).all(user.id);
  return new Set(rows.map((r) => r.permission));
}

// Where the user may act: organisations (null = all), teams they belong to, and teams they manage.
function scopeFor(db, user) {
  return {
    orgIds: accessibleOrgIds(db, user),
    teamIds: db.prepare('SELECT team_id FROM team_memberships WHERE user_id = ? AND removed_at IS NULL').all(user.id).map((r) => r.team_id),
    managedTeamIds: db.prepare('SELECT team_id FROM team_managers WHERE user_id = ? AND revoked_at IS NULL').all(user.id).map((r) => r.team_id),
  };
}

function isAssignedOrCollaborating(db, user, issue) {
  if (issue.assignee_id === user.id) return true;
  return !!db.prepare('SELECT 1 FROM issue_collaborators WHERE issue_id = ? AND user_id = ?').get(issue.id, user.id);
}

// The central ticket visibility rule (docs/RBAC_DESIGN.md §6).
function canViewIssueByRules(db, user, issue) {
  if (!user || !issue) return false;
  const perms = permissionsFromDb(db, user);
  if (user.role === 'client') return perms.has('tickets.view.org') && issue.org_id === user.org_id;
  const scope = scopeFor(db, user);
  if (!scope.orgIds.includes(issue.org_id)) return false;
  if (perms.has('tickets.view.own') && isAssignedOrCollaborating(db, user, issue)) return true;
  if (issue.responsible_team_id != null) {
    if (perms.has('tickets.view.team') && scope.teamIds.includes(issue.responsible_team_id)) return true;
    if (scope.managedTeamIds.includes(issue.responsible_team_id)) return true;
  }
  return perms.has('tickets.view.org');
}

module.exports = {
  PERMISSIONS,
  ACCOUNT_ROLE_TEMPLATE,
  STAFF_TEMPLATE_KEYS,
  TEMPLATES,
  validateTemplates,
  templatePermissions,
  permissionsFor,
  can,
  canViewIssue,
  permissionsFromDb,
  scopeFor,
  canViewIssueByRules,
};
