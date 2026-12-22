'use strict';
// Client appreciation of employees. Rules that matter for integrity:
// - Only client users of the issue's organisation can appreciate, and only after the ticket is solved.
// - Only employees who actually worked the ticket (assigned, commented, or changed its status) are eligible.
// - Appreciation records and ledger entries are immutable (see db.js triggers). Corrections are reversals.
// - Points come from the category at the time of the award; later category changes do not rewrite history.
const D = require('../lib/domain');
const { HttpError } = require('../lib/http');
const { orgScope } = require('../auth/access');
const { tenantOf } = require('../auth/tenant');

const APPRECIABLE_STATUSES = ['Solution Provided', 'Resolved', 'Closed'];
const DAILY_LIMIT = 20; // appreciations per client user per 24 hours
const MAX_MESSAGE = 1000;

// The duplicate policy is a tenant setting; a tenant that never changed it gets once per ticket.
function getPolicy(db, tenantId) {
  const row = db.prepare("SELECT value FROM tenant_settings WHERE tenant_id = ? AND key = 'recognition.duplicate_policy'").get(tenantId);
  return row && row.value === '"unlimited"' ? 'unlimited' : 'once_per_ticket';
}

function categories(db, tenantId, { activeOnly = true } = {}) {
  return db.prepare(
    `SELECT id, name, description, points, active, sort_order FROM appreciation_categories
      WHERE tenant_id = ?${activeOnly ? ' AND active = 1' : ''} ORDER BY sort_order, name`
  ).all(tenantId).map((c) => ({ id: c.id, name: c.name, description: c.description, points: c.points, active: !!c.active, sortOrder: c.sort_order }));
}

// Staff who worked on this ticket: assignee, anyone who commented, anyone who changed its status.
function eligibleEmployees(db, issueId) {
  return db.prepare(
    `SELECT u.id, u.full_name AS name, u.role
       FROM users u
      WHERE u.active = 1 AND u.role <> 'client' AND u.id IN (
        SELECT assignee_id FROM issues WHERE id = ? AND assignee_id IS NOT NULL
        UNION SELECT c.author_id FROM comments c JOIN users a ON a.id = c.author_id WHERE c.issue_id = ? AND a.role <> 'client'
        UNION SELECT changed_by FROM status_history WHERE issue_id = ?
        UNION SELECT user_id FROM issue_collaborators WHERE issue_id = ?
      )
      ORDER BY u.full_name`
  ).all(issueId, issueId, issueId, issueId).map((u) => ({ id: u.id, name: u.name, roleLabel: D.ROLE_LABELS[u.role] || '' }));
}

// Appreciations on one ticket. Clients see only active awards; staff also see withdrawn ones.
function forIssue(db, issueId, { staff }) {
  return db.prepare(
    `SELECT a.id, a.employee_id, u.full_name AS employee_name, a.category_name, a.points, a.message,
            a.client_name, a.created_at,
            (SELECT COALESCE(SUM(points), 0) FROM point_ledger l WHERE l.appreciation_id = a.id AND l.entry_type = 'reversal') AS reversed_points
       FROM appreciations a JOIN users u ON u.id = a.employee_id
      WHERE a.issue_id = ? ORDER BY a.id`
  ).all(issueId)
    .map((r) => ({
      id: r.id, employeeId: r.employee_id, employeeName: r.employee_name, categoryName: r.category_name,
      points: r.points, netPoints: r.points + r.reversed_points, withdrawn: r.reversed_points !== 0,
      message: r.message, clientName: r.client_name, createdAt: r.created_at,
    }))
    .filter((r) => staff || !r.withdrawn);
}

// Everything the client's ticket page needs to offer an appreciation.
function appreciationOptions(db, issue, viewer) {
  const solved = APPRECIABLE_STATUSES.includes(issue.status);
  const mine = db.prepare(
    `SELECT employee_id, category_name, points, created_at FROM appreciations
      WHERE issue_id = ? AND client_user_id = ?`
  ).all(issue.id, viewer.id);
  return {
    available: D.isStaff(viewer) ? false : solved,
    policy: getPolicy(db, issue.tenant_id),
    categories: categories(db, issue.tenant_id),
    employees: solved ? eligibleEmployees(db, issue.id) : [],
    submittedByMe: mine.map((m) => ({ employeeId: m.employee_id, categoryName: m.category_name, points: m.points, createdAt: m.created_at })),
  };
}

function submit(db, { issue, client, employeeId, categoryId, message, ip }) {
  if (client.role !== 'client' || client.org_id !== issue.org_id) throw new HttpError(404, 'Issue not found.');
  if (!APPRECIABLE_STATUSES.includes(issue.status)) {
    throw new HttpError(409, 'Appreciation opens once the support team has provided a solution.');
  }
  const eligible = eligibleEmployees(db, issue.id).find((e) => e.id === Number(employeeId));
  if (!eligible) throw new HttpError(400, 'That person did not work on this ticket, so they cannot be appreciated for it.');

  const category = db.prepare('SELECT id, name, points, active FROM appreciation_categories WHERE id = ? AND tenant_id = ?').get(Number(categoryId), issue.tenant_id);
  if (!category || !category.active) throw new HttpError(400, 'Choose an appreciation category.');

  const text = String(message || '').trim();
  if (text.length > MAX_MESSAGE) throw new HttpError(400, `Message must be ${MAX_MESSAGE} characters or fewer.`);

  if (getPolicy(db, issue.tenant_id) === 'once_per_ticket') {
    const dup = db.prepare(
      'SELECT 1 FROM appreciations WHERE issue_id = ? AND employee_id = ? AND client_user_id = ?'
    ).get(issue.id, eligible.id, client.id);
    if (dup) throw new HttpError(409, 'You have already appreciated this person for this ticket.');
  }

  const since = new Date(Date.now() - 24 * 3600000).toISOString();
  const recent = db.prepare('SELECT COUNT(*) AS n FROM appreciations WHERE client_user_id = ? AND created_at >= ?').get(client.id, since).n;
  if (recent >= DAILY_LIMIT) throw new HttpError(429, 'Too many appreciations today. Please try again tomorrow.');

  const now = D.nowIso();
  const info = db.prepare(
    `INSERT INTO appreciations (issue_id, org_id, employee_id, category_id, category_name, points, message,
                                client_user_id, client_name, client_org_name, created_at, tenant_id)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,(SELECT tenant_id FROM issues WHERE id = ?))`
  ).run(issue.id, issue.org_id, eligible.id, category.id, category.name, category.points, text,
    client.id, client.full_name, issue.org_name, now, issue.id);
  const id = Number(info.lastInsertRowid);
  db.prepare(
    `INSERT INTO point_ledger (appreciation_id, employee_id, entry_type, points, reason, actor_id, actor_name, created_at)
     VALUES (?,?, 'award', ?, ?, ?, ?, ?)`
  ).run(id, eligible.id, category.points, category.name, client.id, client.full_name, now);
  return { id, employee: eligible, category, ip };
}

// Corrections never edit a record: they add a negative ledger entry tied to the original award.
function reverse(db, tenantId, actor, appreciationId, reason) {
  const row = db.prepare('SELECT id, points, employee_id, issue_id FROM appreciations WHERE id = ? AND tenant_id = ?').get(appreciationId, tenantId);
  if (!row) throw new HttpError(404, 'Appreciation not found.');
  const text = String(reason || '').trim();
  if (text.length < 5) throw new HttpError(400, 'Give a reason for withdrawing this appreciation (at least 5 characters).');
  const exists = db.prepare("SELECT 1 FROM point_ledger WHERE appreciation_id = ? AND entry_type = 'reversal'").get(row.id);
  if (exists) throw new HttpError(409, 'This appreciation has already been withdrawn.');
  db.prepare(
    `INSERT INTO point_ledger (appreciation_id, employee_id, entry_type, points, reason, actor_id, actor_name, created_at)
     VALUES (?,?, 'reversal', ?, ?, ?, ?, ?)`
  ).run(row.id, row.employee_id, -row.points, text, actor.id, actor.full_name, D.nowIso());
  return { appreciationId: row.id, issueId: row.issue_id, employeeId: row.employee_id, points: -row.points };
}

// Totals per employee, always derived from the ledger.
function totalsFor(db, tenantId, employeeId) {
  const now = new Date();
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
  const yearStart = new Date(Date.UTC(now.getUTCFullYear(), 0, 1)).toISOString();
  // The ledger has no tenant column of its own, so every sum goes through the appreciation's tenant.
  const sum = (since) => db.prepare(
    `SELECT COALESCE(SUM(l.points), 0) AS p FROM point_ledger l JOIN appreciations a ON a.id = l.appreciation_id
      WHERE l.employee_id = ? AND a.tenant_id = ? AND l.created_at >= ?`
  ).get(employeeId, tenantId, since).p;
  const count = db.prepare(
    `SELECT COUNT(*) AS n FROM appreciations a WHERE a.employee_id = ? AND a.tenant_id = ?
       AND NOT EXISTS (SELECT 1 FROM point_ledger l WHERE l.appreciation_id = a.id AND l.entry_type = 'reversal')`
  ).get(employeeId, tenantId).n;
  return {
    totalPoints: sum('0000'),
    monthPoints: sum(monthStart),
    yearPoints: sum(yearStart),
    activeAppreciations: count,
  };
}

// Own profile: totals, history, which organisations appreciated the employee.
function profile(db, user) {
  const tenantId = tenantOf(db, user);
  const history = db.prepare(
    `SELECT a.id, a.issue_id, i.title AS issue_title, a.org_id, a.client_org_name, a.category_name, a.points,
            a.message, a.client_name, a.created_at,
            (SELECT COALESCE(SUM(points), 0) FROM point_ledger l WHERE l.appreciation_id = a.id AND l.entry_type = 'reversal') AS reversed_points
       FROM appreciations a JOIN issues i ON i.id = a.issue_id
      WHERE a.employee_id = ? AND a.tenant_id = ? ORDER BY a.created_at DESC, a.id DESC LIMIT 200`
  ).all(user.id, tenantId).map((r) => ({
    id: r.id, issue: { id: r.issue_id, key: D.issueKey(r.issue_id), title: r.issue_title },
    orgName: r.client_org_name, categoryName: r.category_name, points: r.points,
    netPoints: r.points + r.reversed_points, withdrawn: r.reversed_points !== 0,
    message: r.message, clientName: r.client_name, createdAt: r.created_at,
  }));
  const orgs = [...new Map(history.filter((h) => !h.withdrawn).map((h) => [h.orgName, h.orgName])).values()];
  return { ...totalsFor(db, tenantId, user.id), history, organisations: orgs };
}

// Manager dashboard. Filters are applied on the server, and organisation scope applies as well.
function dashboard(db, user, q) {
  const get = (name) => (q && typeof q.get === 'function' ? q.get(name) : q[name]) || '';
  const tenantId = tenantOf(db, user);
  const scope = orgScope(db, user, 'a.org_id');
  const where = [`a.tenant_id = ? AND 1 = 1${scope.sql}`];
  const params = [tenantId, ...scope.params];
  if (get('employee') && Number(get('employee'))) { where.push('a.employee_id = ?'); params.push(Number(get('employee'))); }
  if (get('team')) { where.push('i.responsible_team = ?'); params.push(get('team')); }
  if (get('org') && Number(get('org'))) { where.push('a.org_id = ?'); params.push(Number(get('org'))); }
  if (get('category')) { where.push('a.category_name = ?'); params.push(get('category')); }
  if (get('from')) { where.push('a.created_at >= ?'); params.push(`${get('from').slice(0, 10)}T00:00:00.000Z`); }
  if (get('to')) { where.push('a.created_at <= ?'); params.push(`${get('to').slice(0, 10)}T23:59:59.999Z`); }
  const base = `FROM appreciations a
      JOIN issues i ON i.id = a.issue_id
      JOIN users u ON u.id = a.employee_id
      JOIN organisations o ON o.id = a.org_id
     WHERE ${where.join(' AND ')}`;
  const netExpr = `(a.points + (SELECT COALESCE(SUM(points), 0) FROM point_ledger l WHERE l.appreciation_id = a.id AND l.entry_type = 'reversal'))`;
  const withdrawnExpr = `EXISTS (SELECT 1 FROM point_ledger l WHERE l.appreciation_id = a.id AND l.entry_type = 'reversal')`;

  const totals = db.prepare(`SELECT COUNT(*) AS n, SUM(${netExpr}) AS points, SUM(CASE WHEN ${withdrawnExpr} THEN 1 ELSE 0 END) AS withdrawn ${base}`).get(...params);
  const leaders = db.prepare(
    `SELECT u.id, u.full_name AS name, SUM(${netExpr}) AS points, COUNT(*) AS n ${base}
      GROUP BY u.id ORDER BY points DESC, n DESC LIMIT 15`
  ).all(...params).map((r) => ({ id: r.id, name: r.name, points: r.points, appreciations: r.n }));
  const byOrg = db.prepare(`SELECT o.name AS name, SUM(${netExpr}) AS points, COUNT(*) AS n ${base} GROUP BY o.id ORDER BY points DESC`)
    .all(...params).map((r) => ({ name: r.name, points: r.points, appreciations: r.n }));
  const byCategory = db.prepare(`SELECT a.category_name AS name, SUM(${netExpr}) AS points, COUNT(*) AS n ${base} GROUP BY a.category_name ORDER BY n DESC`)
    .all(...params).map((r) => ({ name: r.name, points: r.points, appreciations: r.n }));
  const byTeam = db.prepare(`SELECT COALESCE(i.responsible_team, 'Unassigned') AS name, SUM(${netExpr}) AS points, COUNT(*) AS n ${base} GROUP BY name ORDER BY n DESC`)
    .all(...params).map((r) => ({ name: r.name, points: r.points, appreciations: r.n }));
  const recent = db.prepare(
    `SELECT a.id, a.message, a.category_name, a.points, a.created_at, a.client_name, o.name AS org_name,
            u.full_name AS employee_name, i.id AS issue_id, i.title AS issue_title, ${withdrawnExpr} AS withdrawn ${base}
      ORDER BY a.created_at DESC, a.id DESC LIMIT 15`
  ).all(...params).map((r) => ({
    id: r.id, message: r.message, categoryName: r.category_name, points: r.points, createdAt: r.created_at,
    clientName: r.client_name, orgName: r.org_name, employeeName: r.employee_name, withdrawn: !!r.withdrawn,
    issue: { id: r.issue_id, key: D.issueKey(r.issue_id), title: r.issue_title },
  }));
  // Monthly trend for the last 12 months (ignores the date filter so the trend is always comparable).
  const months = [];
  const now = new Date();
  for (let k = 11; k >= 0; k--) months.push(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - k, 1)).toISOString().slice(0, 7));
  const trendRows = db.prepare(
    `SELECT substr(a.created_at, 1, 7) AS m, SUM(${netExpr}) AS points, COUNT(*) AS n
       FROM appreciations a WHERE a.tenant_id = ? AND a.created_at >= ? ${scope.sql} GROUP BY m`
  ).all(tenantId, `${months[0]}-01T00:00:00.000Z`, ...scope.params);
  const trend = months.map((m) => {
    const r = trendRows.find((x) => x.m === m);
    return { month: m, points: r ? r.points : 0, appreciations: r ? r.n : 0 };
  });
  return {
    totals: { appreciations: totals.n || 0, points: totals.points || 0, withdrawn: totals.withdrawn || 0 },
    leaders, byOrg, byCategory, byTeam, recent, trend,
  };
}

module.exports = {
  APPRECIABLE_STATUSES, categories, eligibleEmployees, forIssue, appreciationOptions,
  submit, reverse, totalsFor, profile, dashboard, getPolicy,
};
