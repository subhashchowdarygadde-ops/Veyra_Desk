'use strict';
// Organisation-level access rules, enforced on the server for every query that returns issues,
// attachments, reports or organisation data. The frontend never decides what a user may see.
//
// Decision C1: there is no "all organisations" access. Access is denied by default and granted only
// by explicit rows in org_access (staff) or by the user's own organisation (client users).
//
// - Client users: only their own organisation.
// - Staff (any role, including administrators): only the organisations listed in org_access, all of
//   which must belong to the user's tenant. Administrators get no implicit access; the migration and
//   the organisation-creation rule write explicit grants instead.
// - A membership in one tenant or organisation never grants access to another.

const D = require('../lib/domain');
const { tenantOf } = require('./tenant');

// The organisation ids the user may see, always an explicit list (possibly empty).
function accessibleOrgIds(db, user) {
  const tenantId = tenantOf(db, user);
  if (!tenantId) return [];
  if (!D.isStaff(user)) {
    const own = db.prepare('SELECT 1 FROM organisations WHERE id = ? AND tenant_id = ?').get(user.org_id, tenantId);
    return own ? [user.org_id] : [];
  }
  return db.prepare(
    `SELECT o.org_id AS org_id FROM org_access o JOIN organisations g ON g.id = o.org_id
      WHERE o.user_id = ? AND g.tenant_id = ? ORDER BY o.org_id`
  ).all(user.id, tenantId).map((r) => r.org_id);
}

function canSeeOrg(db, user, orgId) {
  return accessibleOrgIds(db, user).includes(Number(orgId));
}

// SQL fragment restricting `column` to the user's organisations, e.g. " AND i.org_id IN (?,?)".
// An empty list yields a fragment that matches nothing.
function orgScope(db, user, column = 'org_id') {
  const ids = accessibleOrgIds(db, user);
  if (!ids.length) return { sql: ' AND 0', params: [] };
  return { sql: ` AND ${column} IN (${ids.map(() => '?').join(',')})`, params: ids };
}

// Explicit, idempotent grant of organisation access to staff users. Only staff rows are granted;
// client users are never given org_access rows (they are limited to their own organisation).
function grantOrgAccess(db, userId, orgIds) {
  const staff = db.prepare('SELECT role FROM users WHERE id = ?').get(userId);
  if (!staff || staff.role === 'client') return 0;
  let added = 0;
  for (const orgId of orgIds) {
    added += db.prepare('INSERT OR IGNORE INTO org_access (user_id, org_id) VALUES (?, ?)').run(userId, orgId).changes;
  }
  return added;
}

// Every organisation of a tenant, as ids.
function tenantOrgIds(db, tenantId) {
  return db.prepare('SELECT id FROM organisations WHERE tenant_id = ? ORDER BY id').all(tenantId).map((r) => r.id);
}

module.exports = { accessibleOrgIds, canSeeOrg, orgScope, grantOrgAccess, tenantOrgIds };
