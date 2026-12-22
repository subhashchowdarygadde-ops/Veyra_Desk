'use strict';
const D = require('../lib/domain');
const { orgScope, canSeeOrg } = require('../auth/access');
const S = require('../services/actions');
const RC = require('../services/recognition');
const { HttpError } = require('../lib/http');
const { bad, toInt } = require('../lib/input');

const USER_COLUMNS = 'id, username, full_name, email, org_id, role, active, notify_prefs, must_change_password, created_at, updated_at, last_login_at, all_orgs';
// Shared issue query parts. Every issue list or card query starts from these, so a new issue column is added once.

const ISSUE_COLUMNS = 'SELECT i.*, o.name AS org_name, a.full_name AS assignee_name, cb.full_name AS created_by_name';

const ISSUE_JOINS = `FROM issues i
  JOIN organisations o ON o.id = i.org_id
  LEFT JOIN users a ON a.id = i.assignee_id
  JOIN users cb ON cb.id = i.created_by`;

const ISSUE_SELECT = `${ISSUE_COLUMNS}\n  ${ISSUE_JOINS}`;

const SORTS = {
  updated: 'i.updated_at DESC',
  reported: 'i.reported_at DESC',
  target: 'CASE WHEN i.target_date IS NULL THEN 1 ELSE 0 END, i.target_date ASC',
  priority: "CASE i.priority WHEN 'Critical' THEN 0 WHEN 'High' THEN 1 WHEN 'Medium' THEN 2 ELSE 3 END, i.reported_at DESC",
};

const STOP_WORDS = new Set(['with', 'from', 'that', 'this', 'issue', 'error', 'problem', 'when', 'after', 'there', 'have', 'still', 'does', 'users', 'client', 'please']);

// ---- validation helpers -------------------------------------------------------

const NARRATIVE_COLUMNS = {
  expectedBehaviour: 'expected_behaviour', actualBehaviour: 'actual_behaviour', environment: 'environment',
  resolutionSteps: 'resolution_steps', finalOutcome: 'final_outcome', rootCause: 'root_cause', investigationSummary: 'investigation_summary',
};

// Milestone report content: recorded fields only; blanks are marked "Not recorded".

const MINE_SQL = '(i.assignee_id = ? OR i.id IN (SELECT issue_id FROM issue_collaborators WHERE user_id = ?))';

const QUICK_GROUPS = {
  open: "i.status NOT IN ('Resolved','Closed')",
  in_progress: "i.status IN ('Acknowledged','Under Investigation')",
  waiting_client: "i.status = 'Awaiting Client'",
  waiting_internal: "i.status IN ('Awaiting Internal Team','Awaiting Product Team')",
  done: "i.status IN ('Resolved','Closed')",
  resolved: "i.status = 'Resolved'",
  closed: "i.status = 'Closed'",
};

const LATEST_AUTHOR_ROLE = '(SELECT u.role FROM comments c JOIN users u ON u.id = c.author_id WHERE c.issue_id = i.id ORDER BY c.id DESC LIMIT 1)';

function loadIssue(db, id) {
  return db.prepare(`${ISSUE_SELECT} WHERE i.id = ?`).get(id);
}

function requireVisibleIssue(db, user, id) {
  const row = loadIssue(db, id);
  if (!row || !canSeeOrg(db, user, row.org_id)) throw new HttpError(404, 'Issue not found.');
  return row;
}

function requireStaffUser(db, id) {
  const u = db.prepare('SELECT id, full_name, role, active FROM users WHERE id = ?').get(id);
  if (!u || !u.active || u.role === 'client') throw bad('Assignee must be an active team member.');
  return u;
}

function issueDetail(db, row, user) {
  const staff = D.isStaff(user);
  const commentRows = db.prepare(
    `SELECT c.*, u.role AS author_role, ad.full_name AS action_done_by_name
       FROM comments c
       JOIN users u ON u.id = c.author_id
       LEFT JOIN users ad ON ad.id = c.action_done_by
      WHERE c.issue_id = ? ${staff ? '' : "AND c.visibility = 'client'"}
      ORDER BY c.id`
  ).all(row.id);
  const comments = commentRows.map(D.commentView);
  const byId = new Map(comments.map((c) => [c.id, c]));
  const issueAttachments = [];
  const attRows = db.prepare(
    `SELECT * FROM attachments WHERE issue_id = ? ${staff ? '' : "AND visibility = 'client'"} ORDER BY id`
  ).all(row.id);
  for (const a of attRows) {
    const view = D.attachmentView(a);
    const owner = a.comment_id && byId.get(a.comment_id);
    if (owner) owner.attachments.push(view);
    else issueAttachments.push(view);
  }
  const statusHistory = db.prepare('SELECT * FROM status_history WHERE issue_id = ? ORDER BY id').all(row.id).map((h) => ({
    id: h.id, from: h.from_status, to: h.to_status, by: h.changed_by_name, at: h.changed_at,
    reason: staff ? h.reason : null,
  }));
  const links = db.prepare(
    `SELECT i.id, i.title, i.status, i.priority, l.link_type
       FROM issue_links l
       JOIN issues i ON i.id = (CASE WHEN l.issue_id = ? THEN l.linked_issue_id ELSE l.issue_id END)
      WHERE l.issue_id = ? OR l.linked_issue_id = ?`
  ).all(row.id, row.id, row.id).map((l) => ({
    id: l.id, key: D.issueKey(l.id), title: l.title, status: l.status, priority: l.priority, type: l.link_type,
  }));
  const timeline = [
    ...comments.map((c) => ({ type: 'comment', at: c.createdAt, comment: c })),
    ...statusHistory.map((h) => ({ type: 'status', at: h.at, status: h })),
  ].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  const result = {
    issue: { ...D.issueView(row, user), collaborators: staff ? S.listCollaborators(db, row.id) : [] },
    timeline,
    issueAttachments,
    statusHistory,
    links,
    appreciations: RC.forIssue(db, row.id, { staff }),
  };
  if (staff) {
    result.activity = db.prepare(
      'SELECT at, action, actor_name, detail FROM audit_log WHERE issue_id = ? ORDER BY id DESC LIMIT 200'
    ).all(row.id).map((a) => ({ at: a.at, action: a.action, actor: a.actor_name, detail: a.detail ? JSON.parse(a.detail) : null }));
  }
  return result;
}

function conversationsQuery(db, user, query) {
  const { where, params } = issueFilters(db, user, query);
  const sql = `${ISSUE_COLUMNS},
      (SELECT c.body FROM comments c WHERE c.issue_id = i.id AND c.visibility = 'client' ORDER BY c.id DESC LIMIT 1) AS last_body,
      (SELECT c.author_name FROM comments c WHERE c.issue_id = i.id AND c.visibility = 'client' ORDER BY c.id DESC LIMIT 1) AS last_author,
      (SELECT u.role FROM comments c JOIN users u ON u.id = c.author_id WHERE c.issue_id = i.id AND c.visibility = 'client' ORDER BY c.id DESC LIMIT 1) AS last_role,
      (SELECT MAX(c.created_at) FROM comments c WHERE c.issue_id = i.id AND c.visibility = 'client') AS last_at
    ${ISSUE_JOINS}
    ${where}
    ORDER BY last_at DESC, i.updated_at DESC
    LIMIT 100`;
  return db.prepare(sql).all(...params).map((r) => ({
    ...D.issueView(r, user),
    lastMessage: r.last_body ? { body: r.last_body.slice(0, 240), author: r.last_author, role: r.last_role, at: r.last_at } : null,
    waitingOn: r.last_role === 'client' ? 'team' : (r.status === 'Awaiting Client' ? 'client' : (r.last_at ? 'client' : 'team')),
  }));
}

// Builds the WHERE clause for issue lists. Visibility is applied here, server-side.
// Quick filters shown above the issue list. Each maps to a fixed, server-side condition.
// "My issues": tickets I am primary assignee of, or collaborate on. Takes the user id twice.

function issueFilters(db, user, q) {
  const where = [];
  const params = [];
  const get = (name) => (q && typeof q.get === 'function' ? q.get(name) : q[name]) || '';
  const scope = orgScope(db, user, 'i.org_id');
  if (scope.sql) { where.push(scope.sql.replace(/^ AND /, '')); params.push(...scope.params); }
  if (D.isStaff(user) && get('client')) {
    where.push('i.org_id = ?');
    params.push(toInt(get('client')) || -1);
  }
  const status = get('status');
  if (status === 'open') where.push("i.status NOT IN ('Resolved','Closed')");
  else if (status === 'closed') where.push("i.status IN ('Resolved','Closed')");
  else if (status) { where.push('i.status = ?'); params.push(status); }
  const group = get('group');
  if (group === 'mine') { where.push(MINE_SQL); params.push(user.id, user.id); }
  else if (group === 'unassigned') where.push('i.assignee_id IS NULL');
  else if (group === 'open') where.push("i.status NOT IN ('Resolved','Closed')");
  else if (QUICK_GROUPS[group]) where.push(QUICK_GROUPS[group]);
  for (const [name, col] of [['priority', 'i.priority'], ['team', 'i.responsible_team'], ['product', 'i.product'], ['category', 'i.category']]) {
    if (get(name)) { where.push(`${col} = ?`); params.push(get(name)); }
  }
  const assignee = get('assignee');
  if (assignee === 'me') { where.push(MINE_SQL); params.push(user.id, user.id); }
  else if (assignee === 'none') where.push('i.assignee_id IS NULL');
  else if (assignee && toInt(assignee)) { where.push('i.assignee_id = ?'); params.push(toInt(assignee)); }
  if (get('overdue') === '1') {
    where.push("i.status NOT IN ('Resolved','Closed') AND i.target_date IS NOT NULL AND i.target_date < ?");
    params.push(D.todayIso());
  }
  // "Waiting on us": the newest comment is from the client and the issue is still open.
  if (get('pending') === 'employee') {
    where.push(`i.status NOT IN ('Resolved','Closed') AND ${LATEST_AUTHOR_ROLE} = 'client'`);
  } else if (get('pending') === 'client') {
    where.push("i.status = 'Awaiting Client'");
  }
  if (get('from')) { where.push('substr(i.reported_at, 1, 10) >= ?'); params.push(get('from').slice(0, 10)); }
  if (get('to')) { where.push('substr(i.reported_at, 1, 10) <= ?'); params.push(get('to').slice(0, 10)); }
  if (get('updatedFrom')) { where.push('substr(i.updated_at, 1, 10) >= ?'); params.push(get('updatedFrom').slice(0, 10)); }
  if (get('updatedTo')) { where.push('substr(i.updated_at, 1, 10) <= ?'); params.push(get('updatedTo').slice(0, 10)); }
  if (get('dueFrom')) { where.push('i.target_date >= ?'); params.push(get('dueFrom').slice(0, 10)); }
  if (get('dueTo')) { where.push('i.target_date <= ?'); params.push(get('dueTo').slice(0, 10)); }
  const term = get('q').trim();
  if (term) {
    const like = `%${term.replace(/[\\%_]/g, (m) => '\\' + m)}%`;
    const ref = D.parseIssueRef(term);
    const commentScope = D.isStaff(user) ? '' : " AND c.visibility = 'client'";
    where.push(`(i.title LIKE ? ESCAPE '\\' OR i.description LIKE ? ESCAPE '\\' OR i.client_ref LIKE ? ESCAPE '\\'
      OR i.id = ? OR EXISTS (SELECT 1 FROM comments c WHERE c.issue_id = i.id AND c.body LIKE ? ESCAPE '\\'${commentScope}))`);
    params.push(like, like, like, ref == null ? -1 : ref, like);
  }
  return { where: where.length ? 'WHERE ' + where.join(' AND ') : '', params };
}

module.exports = { USER_COLUMNS, ISSUE_COLUMNS, ISSUE_JOINS, ISSUE_SELECT, SORTS, STOP_WORDS, NARRATIVE_COLUMNS, MINE_SQL, QUICK_GROUPS, LATEST_AUTHOR_ROLE, loadIssue, requireVisibleIssue, requireStaffUser, issueDetail, conversationsQuery, issueFilters };
