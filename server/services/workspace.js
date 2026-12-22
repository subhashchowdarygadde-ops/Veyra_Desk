'use strict';
// Per-organisation ticket workspaces: counts, ageing, workload and priority lists.
// Every query is limited to organisations the viewer may access (see access.js).
const D = require('../lib/domain');
const { accessibleOrgIds, orgScope, canSeeOrg } = require('../auth/access');

const IN_PROGRESS = "('Acknowledged','Under Investigation')";
const WAITING_INTERNAL = "('Awaiting Internal Team','Awaiting Product Team')";
const OPEN = "('Resolved','Closed')";

// Organisation list for the navigation, with open and overdue counts per organisation.
function organisationList(db, user) {
  const scope = orgScope(db, user, 'o.id');
  return db.prepare(
    `SELECT o.id, o.name,
            COUNT(i.id) AS total,
            SUM(CASE WHEN i.status NOT IN ${OPEN} THEN 1 ELSE 0 END) AS open,
            SUM(CASE WHEN i.status NOT IN ${OPEN} AND i.target_date IS NOT NULL AND i.target_date < ? THEN 1 ELSE 0 END) AS overdue
       FROM organisations o
       LEFT JOIN issues i ON i.org_id = o.id
      WHERE 1 = 1${scope.sql}
      GROUP BY o.id ORDER BY o.name`
  ).all(D.todayIso(), ...scope.params).map((r) => ({
    id: r.id, name: r.name, total: r.total || 0, open: r.open || 0, overdue: r.overdue || 0,
  }));
}

function organisationSummary(db, user, orgId) {
  if (!canSeeOrg(db, user, orgId)) return null;
  const org = db.prepare('SELECT id, name FROM organisations WHERE id = ?').get(orgId);
  if (!org) return null;
  const today = D.todayIso();
  const count = (sql, ...params) => db.prepare(sql).get(orgId, ...params).n;

  const counts = {
    total: count('SELECT COUNT(*) AS n FROM issues WHERE org_id = ?'),
    open: count(`SELECT COUNT(*) AS n FROM issues WHERE org_id = ? AND status NOT IN ${OPEN}`),
    inProgress: count(`SELECT COUNT(*) AS n FROM issues WHERE org_id = ? AND status IN ${IN_PROGRESS}`),
    waitingClient: count("SELECT COUNT(*) AS n FROM issues WHERE org_id = ? AND status = 'Awaiting Client'"),
    waitingInternal: count(`SELECT COUNT(*) AS n FROM issues WHERE org_id = ? AND status IN ${WAITING_INTERNAL}`),
    resolved: count("SELECT COUNT(*) AS n FROM issues WHERE org_id = ? AND status = 'Resolved'"),
    closed: count("SELECT COUNT(*) AS n FROM issues WHERE org_id = ? AND status = 'Closed'"),
    overdue: count(`SELECT COUNT(*) AS n FROM issues WHERE org_id = ? AND status NOT IN ${OPEN} AND target_date IS NOT NULL AND target_date < ?`, today),
    escalated: count(`SELECT COUNT(DISTINCT i.id) AS n FROM issues i JOIN status_history h ON h.issue_id = i.id
                       WHERE i.org_id = ? AND h.to_status = 'Awaiting Product Team'`),
  };

  const avgRow = db.prepare(
    `SELECT AVG(julianday(COALESCE(resolved_at, closed_at)) - julianday(reported_at)) AS d
       FROM issues WHERE org_id = ? AND COALESCE(resolved_at, closed_at) IS NOT NULL`
  ).get(orgId);
  const avgResolutionDays = avgRow.d == null ? null : Math.round(avgRow.d * 10) / 10;

  // Ageing of open tickets, measured from the report date.
  const ageRows = db.prepare(
    `SELECT julianday('now') - julianday(reported_at) AS age FROM issues WHERE org_id = ? AND status NOT IN ${OPEN}`
  ).all(orgId);
  const buckets = [
    { label: '0-7 days', min: 0, max: 7, n: 0 },
    { label: '8-30 days', min: 8, max: 30, n: 0 },
    { label: '31-90 days', min: 31, max: 90, n: 0 },
    { label: 'Over 90 days', min: 91, max: Infinity, n: 0 },
  ];
  for (const r of ageRows) {
    const days = Math.floor(r.age);
    const b = buckets.find((x) => days >= x.min && days <= x.max);
    if (b) b.n += 1;
  }

  const workload = db.prepare(
    `SELECT COALESCE(u.full_name, 'Unassigned') AS name, COUNT(*) AS n
       FROM issues i LEFT JOIN users u ON u.id = i.assignee_id
      WHERE i.org_id = ? AND i.status NOT IN ${OPEN}
      GROUP BY i.assignee_id ORDER BY n DESC`
  ).all(orgId).map((r) => ({ name: r.name, open: r.n }));

  const priority = db.prepare(
    `SELECT i.id, i.title, i.status, i.priority, i.target_date, u.full_name AS assignee
       FROM issues i LEFT JOIN users u ON u.id = i.assignee_id
      WHERE i.org_id = ? AND i.status NOT IN ${OPEN} AND i.priority IN ('Critical','High')
      ORDER BY CASE i.priority WHEN 'Critical' THEN 0 ELSE 1 END, i.updated_at DESC LIMIT 8`
  ).all(orgId).map(issueRef);

  const recent = db.prepare(
    `SELECT i.id, i.title, i.status, i.priority, i.target_date, u.full_name AS assignee
       FROM issues i LEFT JOIN users u ON u.id = i.assignee_id
      WHERE i.org_id = ? ORDER BY i.updated_at DESC LIMIT 8`
  ).all(orgId).map(issueRef);

  return {
    organisation: { id: org.id, name: org.name },
    counts,
    avgResolutionDays,
    ageing: buckets.map(({ label, n }) => ({ label, count: n })),
    workload,
    priority,
    recent,
  };
}

function issueRef(r) {
  return {
    id: r.id, key: D.issueKey(r.id), title: r.title, status: r.status, priority: r.priority,
    assignee: r.assignee || null, targetDate: r.target_date || null, overdue: !!(r.target_date && !D.isClosedStatus(r.status) && r.target_date < D.todayIso()),
  };
}

// Organisation picker: a bounded search over the organisations the viewer may access, or a lookup
// of specific ids (for recent and pinned organisations). It never returns ticket data.
const PICKER_MAX = 50;
function organisationPicker(db, user, { q = '', limit = 20, ids = null } = {}) {
  const scope = orgScope(db, user, 'o.id');
  if (ids) {
    const wanted = [...new Set(ids)].slice(0, PICKER_MAX);
    if (!wanted.length) return { items: [], hasMore: false };
    const rows = db.prepare(`SELECT o.id, o.name FROM organisations o WHERE o.id IN (${wanted.map(() => '?').join(',')})${scope.sql}`)
      .all(...wanted, ...scope.params);
    const byId = new Map(rows.map((r) => [r.id, r]));
    return { items: wanted.filter((id) => byId.has(id)).map((id) => ({ id, name: byId.get(id).name })), hasMore: false };
  }
  const term = String(q).trim().slice(0, 100);
  const cap = Math.min(PICKER_MAX, Math.max(1, Number(limit) || 20));
  const where = term ? " AND o.name LIKE ? ESCAPE '\\'" : '';
  const params = term ? [`%${term.replace(/[\\%_]/g, (c) => '\\' + c)}%`] : [];
  const rows = db.prepare(`SELECT o.id, o.name FROM organisations o WHERE 1 = 1${scope.sql}${where} ORDER BY o.name LIMIT ?`)
    .all(...scope.params, ...params, cap + 1);
  return { items: rows.slice(0, cap).map((r) => ({ id: r.id, name: r.name })), hasMore: rows.length > cap };
}

// Client contacts of one organisation, for staff. Only name, role and active state are returned.
function organisationContacts(db, user, orgId) {
  if (!canSeeOrg(db, user, orgId)) return null;
  const org = db.prepare('SELECT id, name FROM organisations WHERE id = ?').get(orgId);
  if (!org) return null;
  const rows = db.prepare("SELECT full_name, active FROM users WHERE org_id = ? AND role = 'client' ORDER BY active DESC, full_name").all(orgId);
  return { organisation: org, items: rows.map((r) => ({ fullName: r.full_name, active: !!r.active })) };
}

module.exports = { organisationList, organisationSummary, organisationPicker, organisationContacts, accessibleOrgIds };
