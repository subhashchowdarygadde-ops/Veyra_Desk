'use strict';
// Personal milestones: an employee's private record of their own contribution to a ticket.
// Rules:
// - Only the owner can see, edit, submit or remove a milestone. Team leads and administrators see
//   a milestone only after the owner submits it, and only within their organisation access.
// - Adding a ticket requires evidence of the employee's own work on it (a comment or a status change).
//   Being assigned alone is not enough.
// - Removing a milestone deletes only the employee's private record. The ticket is never changed.
// - No generated text is invented: reports use recorded fields and mark missing ones.
const D = require('../lib/domain');
const { HttpError } = require('../lib/http');
const { orgScope } = require('../auth/access');

const CATEGORIES = [
  ['complex_investigation', 'Complex technical investigation'],
  ['client_resolution', 'Client issue resolution'],
  ['production_support', 'Production support'],
  ['process_improvement', 'Process improvement'],
  ['operational_efficiency', 'Operational efficiency'],
  ['client_appreciation', 'Client appreciation'],
  ['cross_team', 'Cross-team collaboration'],
  ['product_expertise', 'Product knowledge and expertise'],
  ['initiative', 'Initiative and ownership'],
  ['leadership', 'Leadership and mentoring'],
];
const SIGNIFICANCE = ['Low', 'Medium', 'High', 'Critical'];
const TEXT_FIELDS = { title: 120, contribution: 3000, challenge: 2000, actions: 3000, impact: 2000 };
const REQUIRED_FOR_SUBMIT = [['contribution', 'Description of my contribution'], ['actions', 'Actions taken and solution delivered'], ['impact', 'Business or client impact']];

const today = () => D.todayIso();

function evidenceCount(db, issueId, employeeId) {
  const c = db.prepare('SELECT COUNT(*) AS n FROM comments WHERE issue_id = ? AND author_id = ?').get(issueId, employeeId).n;
  const s = db.prepare('SELECT COUNT(*) AS n FROM status_history WHERE issue_id = ? AND changed_by = ?').get(issueId, employeeId).n;
  return c + s;
}

function cleanText(value, field, max) {
  const text = String(value ?? '').trim();
  if (text.length > max) throw new HttpError(400, `${field} must be ${max} characters or fewer.`);
  return text;
}

function parseFields(body, { partial = false } = {}) {
  const out = {};
  for (const [key, max] of Object.entries(TEXT_FIELDS)) {
    if (!partial || body[key] !== undefined) out[key] = cleanText(body[key], key, max);
  }
  if (!partial || body.category !== undefined) {
    if (!CATEGORIES.some(([code]) => code === body.category)) throw new HttpError(400, 'Choose a milestone category.');
    out.category = body.category;
  }
  if (!partial || body.significance !== undefined) {
    if (!SIGNIFICANCE.includes(body.significance)) throw new HttpError(400, 'Choose the significance of this milestone.');
    out.significance = body.significance;
  }
  if (!partial || body.achievementDate !== undefined) {
    const d = String(body.achievementDate || today()).slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) throw new HttpError(400, 'Enter the achievement date as YYYY-MM-DD.');
    out.achievement_date = d;
  }
  if (!partial && !out.title) throw new HttpError(400, 'Give the milestone a short title.');
  return out;
}

function missingFields(row) {
  return REQUIRED_FOR_SUBMIT.filter(([key]) => !row[key] || !String(row[key]).trim()).map(([, label]) => label);
}

function view(row) {
  return {
    id: row.id,
    issue: { id: row.issue_id, key: D.issueKey(row.issue_id), title: row.issue_title, status: row.issue_status },
    orgId: row.org_id,
    orgName: row.org_name,
    category: row.category,
    categoryLabel: (CATEGORIES.find(([c]) => c === row.category) || [null, row.category])[1],
    title: row.title,
    contribution: row.contribution,
    challenge: row.challenge,
    actions: row.actions,
    impact: row.impact,
    significance: row.significance,
    achievementDate: row.achievement_date,
    status: row.status,
    submittedAt: row.submitted_at || null,
    employeeName: row.employee_name,
    appreciations: row.appreciations,
    missing: missingFields(row),
    updatedAt: row.updated_at,
  };
}

const SELECT = `SELECT m.*, i.title AS issue_title, i.status AS issue_status, o.name AS org_name, u.full_name AS employee_name,
    (SELECT COUNT(*) FROM appreciations a WHERE a.issue_id = m.issue_id AND a.employee_id = m.employee_id
       AND NOT EXISTS (SELECT 1 FROM point_ledger l WHERE l.appreciation_id = a.id AND l.entry_type = 'reversal')) AS appreciations
  FROM employee_milestones m
  JOIN issues i ON i.id = m.issue_id
  JOIN organisations o ON o.id = m.org_id
  JOIN users u ON u.id = m.employee_id`;

function getOwned(db, user, id) {
  const row = db.prepare(`${SELECT} WHERE m.id = ? AND m.employee_id = ?`).get(id, user.id);
  if (!row) throw new HttpError(404, 'Milestone not found.');
  return row;
}

function add(db, user, issue, body) {
  if (evidenceCount(db, issue.id, user.id) === 0) {
    throw new HttpError(400, 'Only people who worked on this ticket (through a comment or a status change) can add it to their milestones.');
  }
  const exists = db.prepare('SELECT id FROM employee_milestones WHERE employee_id = ? AND issue_id = ?').get(user.id, issue.id);
  if (exists) throw new HttpError(409, 'This ticket is already in your milestones.');
  const f = parseFields({ title: issue.title.slice(0, 120), category: 'client_resolution', significance: 'Medium', ...body });
  const now = D.nowIso();
  const info = db.prepare(
    `INSERT INTO employee_milestones (employee_id, issue_id, org_id, category, title, contribution, challenge, actions, impact,
       significance, achievement_date, status, created_at, updated_at, tenant_id)
     VALUES (?,?,?,?,?,?,?,?,?,?,?, 'draft', ?, ?, (SELECT tenant_id FROM issues WHERE id = ?))`
  ).run(user.id, issue.id, issue.org_id, f.category, f.title, f.contribution || '', f.challenge || '', f.actions || '',
    f.impact || '', f.significance, f.achievement_date, now, now, issue.id);
  return Number(info.lastInsertRowid);
}

function update(db, user, id, body) {
  const row = getOwned(db, user, id);
  if (row.status === 'submitted') throw new HttpError(409, 'This milestone was shared with your manager. Return it to draft to edit it.');
  const f = parseFields(body, { partial: true });
  const sets = Object.keys(f).map((k) => `${k} = ?`);
  if (sets.length) db.prepare(`UPDATE employee_milestones SET ${sets.join(', ')}, updated_at = ? WHERE id = ?`).run(...Object.values(f), D.nowIso(), id);
  return row;
}

function submit(db, user, id) {
  const row = getOwned(db, user, id);
  if (row.status === 'submitted') throw new HttpError(409, 'Already shared with your manager.');
  const missing = missingFields(row);
  if (missing.length) throw new HttpError(400, `Add these before sharing: ${missing.join('; ')}.`);
  const now = D.nowIso();
  db.prepare("UPDATE employee_milestones SET status = 'submitted', submitted_at = ?, updated_at = ? WHERE id = ?").run(now, now, id);
  return row;
}

function unsubmit(db, user, id) {
  const row = getOwned(db, user, id);
  if (row.status !== 'submitted') throw new HttpError(409, 'This milestone is already a draft.');
  db.prepare("UPDATE employee_milestones SET status = 'draft', submitted_at = NULL, updated_at = ? WHERE id = ?").run(D.nowIso(), id);
  return row;
}

function remove(db, user, id) {
  getOwned(db, user, id);
  db.prepare('DELETE FROM employee_milestones WHERE id = ?').run(id);
}

function filtersSql(q, alias = 'm') {
  const get = (name) => (q && typeof q.get === 'function' ? q.get(name) : q[name]) || '';
  const where = [];
  const params = [];
  const year = Number(get('year'));
  if (year) { where.push(`substr(${alias}.achievement_date, 1, 4) = ?`); params.push(String(year)); }
  const quarter = Number(get('quarter'));
  if (quarter >= 1 && quarter <= 4) {
    where.push(`CAST(substr(${alias}.achievement_date, 6, 2) AS INTEGER) BETWEEN ? AND ?`);
    params.push((quarter - 1) * 3 + 1, quarter * 3);
  }
  if (get('org') && Number(get('org'))) { where.push(`${alias}.org_id = ?`); params.push(Number(get('org'))); }
  if (get('category') && CATEGORIES.some(([c]) => c === get('category'))) { where.push(`${alias}.category = ?`); params.push(get('category')); }
  if (get('status') === 'draft' || get('status') === 'submitted') { where.push(`${alias}.status = ?`); params.push(get('status')); }
  return { where, params };
}

function listMine(db, user, q) {
  const f = filtersSql(q);
  const rows = db.prepare(`${SELECT} WHERE m.employee_id = ?${f.where.map((w) => ' AND ' + w).join('')} ORDER BY m.achievement_date DESC, m.id DESC`)
    .all(user.id, ...f.params);
  const items = rows.map(view);
  const byCategory = {};
  const byOrg = {};
  const byMonth = {};
  for (const m of items) {
    byCategory[m.categoryLabel] = (byCategory[m.categoryLabel] || 0) + 1;
    byOrg[m.orgName] = (byOrg[m.orgName] || 0) + 1;
    const month = m.achievementDate.slice(0, 7);
    byMonth[month] = (byMonth[month] || 0) + 1;
  }
  return {
    items,
    summary: {
      total: items.length,
      drafts: items.filter((m) => m.status === 'draft').length,
      submitted: items.filter((m) => m.status === 'submitted').length,
      appreciations: items.reduce((sum, m) => sum + (m.appreciations > 0 ? 1 : 0), 0),
      byCategory: Object.entries(byCategory).map(([name, count]) => ({ name, count })),
      byOrg: Object.entries(byOrg).map(([name, count]) => ({ name, count })),
      byMonth: Object.entries(byMonth).sort().map(([month, count]) => ({ month, count })),
    },
  };
}

// Managers see only milestones the employee has shared, within their organisation access.
function listShared(db, user, q) {
  const scope = orgScope(db, user, 'm.org_id');
  const f = filtersSql(q);
  const rows = db.prepare(`${SELECT} WHERE m.status = 'submitted'${scope.sql}${f.where.map((w) => ' AND ' + w).join('')}
    ORDER BY m.submitted_at DESC LIMIT 300`).all(...scope.params, ...f.params);
  return rows.map(view);
}

function getForManager(db, user, id) {
  const scope = orgScope(db, user, 'm.org_id');
  const row = db.prepare(`${SELECT} WHERE m.id = ? AND m.status = 'submitted'${scope.sql}`).get(id, ...scope.params);
  if (!row) throw new HttpError(404, 'Milestone not found.');
  return view(row);
}

// Report content for the owner's review period. Only recorded fields are used.
function reportFor(db, user, q) {
  const f = filtersSql(q);
  const rows = db.prepare(`${SELECT} WHERE m.employee_id = ?${f.where.map((w) => ' AND ' + w).join('')} ORDER BY m.achievement_date, m.id`)
    .all(user.id, ...f.params);
  return rows.map(view);
}

module.exports = {
  CATEGORIES, SIGNIFICANCE, REQUIRED_FOR_SUBMIT, evidenceCount, add, update, submit, unsubmit, remove,
  listMine, listShared, getForManager, reportFor, getOwned: (db, user, id) => view(getOwned(db, user, id)),
};
