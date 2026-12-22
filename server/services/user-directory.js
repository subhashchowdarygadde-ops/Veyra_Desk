'use strict';
// Administrator user directory. One page of tenant users is computed in SQL, so the browser never holds the whole
// directory. Scope is the administrator's tenant: every query joins tenant_memberships, so another tenant's users
// are never returned. Organisation and team filters only narrow that tenant. The detail of one user loads on demand.
const { HttpError } = require('../lib/http');
const D = require('../lib/domain');
const P = require('../auth/permissions');
const { staffTemplateOf } = require('../db/rbac');
const { seatsFor } = require('./entitlements');

const PAGE_SIZES = [10, 50, 100];
const SORTS = {
  name: 'u.full_name COLLATE NOCASE',
  email: 'u.email COLLATE NOCASE',
  role: 'u.role',
  status: 'u.active',
  lastLogin: 'u.last_login_at',
  created: 'u.created_at',
};
const STATUSES = ['all', 'active', 'inactive'];
const MAX_SEARCH = 100;

// Escapes LIKE wildcards so a search for "100%" matches that text and nothing broader.
const likeTerm = (text) => `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

function parseParams(query) {
  const get = (key) => (query && typeof query.get === 'function' ? query.get(key) : (query || {})[key]);
  const pageSize = Number(get('pageSize') || 10);
  if (!PAGE_SIZES.includes(pageSize)) throw new HttpError(400, 'Page size must be 10, 50 or 100.');
  const page = Number(get('page') || 1);
  if (!Number.isInteger(page) || page < 1) throw new HttpError(400, 'Page must be a whole number from 1.');
  const sort = get('sort') || 'name';
  if (!Object.prototype.hasOwnProperty.call(SORTS, sort)) throw new HttpError(400, 'Choose a valid sort.');
  const dir = get('dir') === 'desc' ? 'DESC' : 'ASC';
  const status = get('status') || 'all';
  if (!STATUSES.includes(status)) throw new HttpError(400, 'Choose a valid status.');
  const role = get('role') || '';
  if (role && !D.ROLES.includes(role)) throw new HttpError(400, 'Choose a valid role.');
  const q = String(get('q') || '').trim().slice(0, MAX_SEARCH);
  return { page, pageSize, sort, dir, status, role, q, team: get('team') || '', org: get('org') || '' };
}

// Builds the WHERE clause from the parsed filters. Every filter that names an id is checked against the tenant.
function whereFor(db, tenantId, f) {
  const clauses = [];
  const params = [];
  if (f.q) {
    const term = likeTerm(f.q);
    clauses.push("(u.full_name LIKE ? ESCAPE '\\' OR u.email LIKE ? ESCAPE '\\' OR u.username LIKE ? ESCAPE '\\')");
    params.push(term, term, term);
  }
  if (f.status === 'active') clauses.push('u.active = 1');
  if (f.status === 'inactive') clauses.push('u.active = 0');
  if (f.role) { clauses.push('u.role = ?'); params.push(f.role); }
  if (f.team) {
    const teamId = Number(f.team);
    if (!Number.isInteger(teamId) || !db.prepare('SELECT 1 FROM teams WHERE id = ? AND tenant_id = ?').get(teamId, tenantId)) {
      throw new HttpError(400, 'Choose a team of this tenant.');
    }
    clauses.push("EXISTS (SELECT 1 FROM team_memberships m WHERE m.user_id = u.id AND m.team_id = ? AND m.removed_at IS NULL)");
    params.push(teamId);
  }
  if (f.org) {
    const orgId = Number(f.org);
    if (!Number.isInteger(orgId) || !db.prepare('SELECT 1 FROM organisations WHERE id = ? AND tenant_id = ?').get(orgId, tenantId)) {
      throw new HttpError(400, 'Choose an organisation of this tenant.');
    }
    clauses.push('(u.org_id = ? OR EXISTS (SELECT 1 FROM org_access a WHERE a.user_id = u.id AND a.org_id = ?))');
    params.push(orgId, orgId);
  }
  return { where: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '', params };
}

// The tenant's members, shaped for the list. Counts are subqueries for the rows on this page only.
const FROM = 'FROM users u JOIN tenant_memberships tm ON tm.user_id = u.id AND tm.tenant_id = ?';

function listUsers(db, tenantId, query) {
  const f = parseParams(query);
  const { where, params: filterParams } = whereFor(db, tenantId, f);
  const total = db.prepare(`SELECT COUNT(*) AS n ${FROM} ${where}`).get(tenantId, ...filterParams).n;
  const pages = Math.max(1, Math.ceil(total / f.pageSize));
  const page = Math.min(f.page, pages);
  const rows = db.prepare(
    `SELECT u.id, u.username, u.full_name, u.email, u.role, u.active, u.must_change_password, u.last_login_at, u.created_at, u.org_id,
            (SELECT COUNT(*) FROM team_memberships m JOIN teams t ON t.id = m.team_id
              WHERE m.user_id = u.id AND m.removed_at IS NULL AND t.tenant_id = ?) AS team_count,
            (SELECT COUNT(*) FROM (SELECT org_id FROM org_access WHERE user_id = u.id
                                   UNION SELECT org_id FROM users WHERE id = u.id AND org_id IS NOT NULL) x
              JOIN organisations o ON o.id = x.org_id WHERE o.tenant_id = ?) AS org_count,
            (SELECT name FROM organisations WHERE id = u.org_id) AS home_org_name
     ${FROM} ${where}
     ORDER BY ${SORTS[f.sort]} ${f.dir}, u.id ${f.dir}
     LIMIT ? OFFSET ?`
  ).all(tenantId, tenantId, tenantId, ...filterParams, f.pageSize, (page - 1) * f.pageSize);

  const summary = db.prepare(
    `SELECT COUNT(*) AS total, COALESCE(SUM(u.active), 0) AS active,
            COALESCE(SUM(u.role = 'staff'), 0) AS staff, COALESCE(SUM(u.role = 'team_lead'), 0) AS teamLeads,
            COALESCE(SUM(u.role = 'administrator'), 0) AS administrators, COALESCE(SUM(u.role = 'client'), 0) AS clients,
            COALESCE(SUM(NOT EXISTS (SELECT 1 FROM team_memberships m WHERE m.user_id = u.id AND m.removed_at IS NULL)), 0) AS withoutTeam,
            COALESCE(SUM(EXISTS (SELECT 1 FROM user_invitations i WHERE i.user_id = u.id AND i.status = 'pending')), 0) AS pendingInvitations
       ${FROM}`
  ).get(tenantId);

  return {
    items: rows.map(rowView),
    total,
    page,
    pageSize: f.pageSize,
    pages,
    sort: f.sort,
    dir: f.dir.toLowerCase(),
    summary: {
      total: summary.total, active: summary.active, inactive: summary.total - summary.active,
      staff: summary.staff, teamLeads: summary.teamLeads, administrators: summary.administrators, clients: summary.clients,
      withoutTeam: summary.withoutTeam, pendingInvitations: summary.pendingInvitations,
    },
    seats: seatsFor(db, tenantId),
  };
}

function rowView(r) {
  return {
    id: r.id,
    username: r.username,
    fullName: r.full_name,
    email: r.email,
    role: r.role,
    roleLabel: D.ROLE_LABELS[r.role],
    active: !!r.active,
    mustChangePassword: !!r.must_change_password,
    lastLoginAt: r.last_login_at,
    createdAt: r.created_at,
    teamCount: r.team_count,
    orgCount: r.org_count,
    homeOrgName: r.home_org_name || null,
  };
}

// One user's details, loaded when a profile is opened. The user must belong to the tenant.
function userDetail(db, tenantId, userId) {
  const u = db.prepare(`SELECT u.* ${FROM} WHERE u.id = ?`).get(tenantId, userId);
  if (!u) throw new HttpError(404, 'That user was not found.');
  const templateKey = u.role === 'staff' ? staffTemplateOf(db, u.id) : null;
  const permissions = [...P.permissionsFor({ role: u.role, templateKey })].sort();
  const orgs = db.prepare(
    `SELECT o.id, o.name, CASE WHEN o.id = ? THEN 'home' ELSE 'granted' END AS via
       FROM organisations o
      WHERE o.tenant_id = ? AND (o.id = ? OR o.id IN (SELECT org_id FROM org_access WHERE user_id = ?))
      ORDER BY o.name`
  ).all(u.org_id, tenantId, u.org_id, u.id);
  const teams = db.prepare(
    `SELECT t.id, t.name, t.active, m.is_primary, m.added_at
       FROM team_memberships m JOIN teams t ON t.id = m.team_id
      WHERE m.user_id = ? AND m.removed_at IS NULL AND t.tenant_id = ?
      ORDER BY m.is_primary DESC, t.name`
  ).all(u.id, tenantId);
  // Account changes (audit_log) and team membership changes (membership_history), newest first, capped.
  const accountChanges = db.prepare(
    `SELECT at, actor_name AS by, action, detail FROM audit_log
      WHERE entity = 'user' AND entity_id = ? ORDER BY id DESC LIMIT 20`
  ).all(String(u.id)).map((a) => ({ at: a.at, by: a.by, action: a.action, detail: a.detail ? safeJson(a.detail) : null }));
  const membershipChanges = db.prepare(
    `SELECT h.at, COALESCE(a.full_name, 'System') AS by, h.action, h.reason, t.name AS team
       FROM membership_history h JOIN teams t ON t.id = h.team_id LEFT JOIN users a ON a.id = h.actor_id
      WHERE h.user_id = ? ORDER BY h.id DESC LIMIT 20`
  ).all(u.id).map((m) => ({ at: m.at, by: m.by, action: `membership.${m.action}`, detail: { team: m.team, reason: m.reason || null } }));
  const activity = [...accountChanges, ...membershipChanges].sort((x, y) => (x.at < y.at ? 1 : x.at > y.at ? -1 : 0)).slice(0, 20);
  return {
    user: {
      id: u.id, username: u.username, fullName: u.full_name, email: u.email, role: u.role, roleLabel: D.ROLE_LABELS[u.role],
      active: !!u.active, mustChangePassword: !!u.must_change_password, createdAt: u.created_at, lastLoginAt: u.last_login_at,
      permissionTemplate: templateKey,
    },
    organisations: orgs.map((o) => ({ id: o.id, name: o.name, via: o.via })),
    teams: teams.map((t) => ({ id: t.id, name: t.name, active: !!t.active, primary: !!t.is_primary, addedAt: t.added_at })),
    permissions: { count: permissions.length, keys: permissions },
    activity,
  };
}

function safeJson(text) {
  try { return JSON.parse(text); } catch { return null; }
}

module.exports = { listUsers, userDetail, parseParams, PAGE_SIZES, SORTS };
