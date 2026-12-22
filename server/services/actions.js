'use strict';
// Write-side business logic shared by the API routes: audit trail, notifications,
// status transitions and issue field updates. None of these functions open their own
// transaction; callers wrap them with db.transaction() so a request is all-or-nothing.
const { HttpError } = require('../lib/http');
const D = require('../lib/domain');
const { activeMembership } = require('../auth/tenant');
const { workflowFor } = require('../services/tenant-config');

// The tenant an audit entry belongs to: the issue's tenant when it concerns an issue, otherwise the
// actor's tenant. Platform events with neither stay unassigned (NULL).
// A caller that knows the tenant (for example a failed sign-in against a known account) passes it explicitly.
function auditTenant(db, actor, issueId, explicitTenantId) {
  if (explicitTenantId !== undefined) return explicitTenantId;
  if (issueId != null) {
    const row = db.prepare('SELECT tenant_id FROM issues WHERE id = ?').get(issueId);
    if (row) return row.tenant_id;
  }
  return actor ? (actor.tenantId || activeMembership(db, actor.id)) : null;
}

function audit(db, { actor, action, entity, entityId = null, issueId = null, detail = null, ip = null, tenantId = undefined }) {
  db.prepare(
    'INSERT INTO audit_log (at, actor_id, actor_name, action, entity, entity_id, issue_id, detail, ip, tenant_id) VALUES (?,?,?,?,?,?,?,?,?,?)'
  ).run(
    D.nowIso(),
    actor ? actor.id : null,
    actor ? actor.full_name : 'Anonymous',
    action,
    entity,
    entityId == null ? null : String(entityId),
    issueId,
    detail ? JSON.stringify(detail) : null,
    ip,
    auditTenant(db, actor, issueId, tenantId),
  );
}

const PREF_KEY = {
  mention: 'mention',
  assignment: 'assignment',
  client_reply: 'clientReply',
  sla_breach: 'sla',
  appreciation: 'appreciation',
  overdue: 'sla',
  followup: 'sla',
};

function notify(db, userId, { issueId = null, type, message }) {
  const user = db.prepare('SELECT notify_prefs, active FROM users WHERE id = ?').get(userId);
  if (!user || !user.active) return;
  const prefs = D.parsePrefs(user.notify_prefs);
  const key = PREF_KEY[type];
  if (key && prefs[key] === false) return;
  // A notification belongs to the issue's tenant when it concerns an issue; the recipient must be a member.
  const issue = issueId != null ? db.prepare('SELECT tenant_id FROM issues WHERE id = ?').get(issueId) : null;
  const tenantId = issue ? issue.tenant_id : activeMembership(db, userId);
  db.prepare('INSERT INTO notifications (user_id, issue_id, type, message, created_at, tenant_id) VALUES (?,?,?,?,?,?)')
    .run(userId, issueId, type, message, D.nowIso(), tenantId);
}

// Same as notify(), but skips if the same alert was already sent within `windowHours`.
function notifyOnce(db, userId, issueId, type, message, windowHours) {
  const since = new Date(Date.now() - windowHours * 3600000).toISOString();
  const exists = db.prepare(
    'SELECT 1 FROM notifications WHERE user_id = ? AND issue_id = ? AND type = ? AND created_at >= ?'
  ).get(userId, issueId, type, since);
  if (!exists) notify(db, userId, { issueId, type, message });
}

// Alerts: SLA breaches, overdue issues and client follow-up reminders.
// The scheduler calls this with no tenant and sweeps every workspace. A request passes its own workspace,
// so one workspace's request never writes alerts into another workspace.
function sweepAlerts(db, tenantId = null) {
  const now = Date.now();
  const scope = tenantId == null ? '' : ' AND tenant_id = ?';
  const rows = db.prepare(
    `SELECT id, title, priority, reported_at, status, status_changed_at, target_date,
            first_response_at, resolved_at, assignee_id
       FROM issues
      WHERE status NOT IN ('Resolved','Closed') AND assignee_id IS NOT NULL${scope}`
  ).all(...(tenantId == null ? [] : [tenantId]));
  for (const r of rows) {
    const label = D.issueKey(r.id);
    if (D.slaFor(r, now).resolveState === 'breached') {
      notifyOnce(db, r.assignee_id, r.id, 'sla_breach', `SLA breached on ${label}: ${r.title}`, 24);
    } else if (D.isOverdue(r)) {
      notifyOnce(db, r.assignee_id, r.id, 'overdue', `${label} is overdue (target ${r.target_date}): ${r.title}`, 24);
    }
    if (r.status === 'Awaiting Client' && r.status_changed_at) {
      const days = Math.floor((now - Date.parse(r.status_changed_at)) / 86400000);
      if (days >= D.FOLLOW_UP_DAYS) {
        notifyOnce(db, r.assignee_id, r.id, 'followup',
          `Follow up with the client on ${label}: waiting ${days} days for a reply`, D.FOLLOW_UP_DAYS * 24);
      }
    }
  }
}

// Moves an issue to a new status, recording history and enforcing the resolution rule.
function transitionStatus(db, issue, to, actor, { reason = null, resolutionSummary, ip = null } = {}) {
  const wf = workflowFor(db, db.prepare('SELECT tenant_id FROM issues WHERE id = ?').get(issue.id).tenant_id);
  if (!wf.statuses.includes(to)) throw new HttpError(400, 'Unknown status.');
  if (to === issue.status) throw new HttpError(400, `The issue is already "${to}".`);
  const summary = resolutionSummary !== undefined ? String(resolutionSummary).trim() : (issue.resolution_summary || '');
  if (wf.closedStatuses.includes(to) && !summary) {
    throw new HttpError(400, 'A resolution summary is required before resolving or closing an issue.');
  }
  const now = D.nowIso();
  let resolvedAt = null;
  let closedAt = null;
  if (to === 'Resolved') resolvedAt = now;
  if (to === 'Closed') {
    resolvedAt = issue.resolved_at || now;
    closedAt = now;
  }
  db.prepare(
    `UPDATE issues SET status = ?, status_changed_at = ?, updated_at = ?, resolution_summary = ?,
            resolved_at = ?, closed_at = ? WHERE id = ?`
  ).run(to, now, now, summary || null, resolvedAt, closedAt, issue.id);
  db.prepare(
    `INSERT INTO status_history (issue_id, from_status, to_status, changed_by, changed_by_name, reason, changed_at)
     VALUES (?,?,?,?,?,?,?)`
  ).run(issue.id, issue.status, to, actor.id, actor.full_name, reason || null, now);
  audit(db, {
    actor, action: 'issue.status', entity: 'issue', entityId: issue.id, issueId: issue.id, ip,
    detail: { from: issue.status, to, reason: reason || null },
  });
  issue.status = to;
  issue.resolution_summary = summary || null;
  return to;
}

const UPDATABLE = {
  title: 'title', description: 'description', product: 'product', category: 'category',
  priority: 'priority', impact: 'impact', responsibleTeam: 'responsible_team',
  targetDate: 'target_date', clientRef: 'client_ref', assigneeId: 'assignee_id',
  expectedBehaviour: 'expected_behaviour', actualBehaviour: 'actual_behaviour', environment: 'environment',
  resolutionSteps: 'resolution_steps', finalOutcome: 'final_outcome',
  rootCause: 'root_cause', investigationSummary: 'investigation_summary',
  subcategory: 'subcategory',
};

// Configuration ids. They follow the names but are not audited separately: the name change is the audited fact.
const ID_COLUMNS = { productId: 'product_id', categoryId: 'category_id', subcategoryId: 'subcategory_id', teamId: 'responsible_team_id' };

// Applies validated field changes and records a before/after diff in the audit log.
function updateIssueFields(db, issue, changes, actor, ip = null) {
  const diff = {};
  const sets = [];
  const params = [];
  for (const [key, value] of Object.entries(changes)) {
    if (ID_COLUMNS[key]) {
      const idColumn = ID_COLUMNS[key];
      const idValue = value == null ? null : value;
      if ((issue[idColumn] ?? null) !== idValue) { sets.push(`${idColumn} = ?`); params.push(idValue); }
      continue;
    }
    const column = UPDATABLE[key];
    if (!column) continue;
    const oldValue = issue[column] == null ? null : issue[column];
    // A blank value means no value. An unassigned team is stored as NULL, like any other blank field.
    const newValue = value == null || value === '' ? null : value;
    if (oldValue === newValue) continue;
    diff[key] = { from: oldValue, to: newValue };
    sets.push(`${column} = ?`);
    params.push(newValue);
  }
  if (!sets.length) return diff;
  const now = D.nowIso();
  db.prepare(`UPDATE issues SET ${sets.join(', ')}, updated_at = ? WHERE id = ?`).run(...params, now, issue.id);
  audit(db, { actor, action: 'issue.update', entity: 'issue', entityId: issue.id, issueId: issue.id, ip, detail: diff });
  if ('assigneeId' in diff && diff.assigneeId.to && diff.assigneeId.to !== actor.id) {
    notify(db, diff.assigneeId.to, {
      issueId: issue.id, type: 'assignment',
      message: `${actor.full_name} assigned ${D.issueKey(issue.id)} to you: ${issue.title}`,
    });
  }
  return diff;
}

// ---- collaborators: people helping on a ticket, separate from the primary assignee ----
function listCollaborators(db, issueId) {
  return db.prepare(
    `SELECT u.id, u.full_name AS name FROM issue_collaborators c JOIN users u ON u.id = c.user_id
      WHERE c.issue_id = ? ORDER BY u.full_name`
  ).all(issueId).map((r) => ({ id: r.id, name: r.name }));
}

function addCollaborator(db, actor, issue, user, ip = null) {
  db.prepare('INSERT INTO issue_collaborators (issue_id, user_id, added_by, added_at) VALUES (?,?,?,?)')
    .run(issue.id, user.id, actor.id, D.nowIso());
  audit(db, { actor, action: 'issue.collaborator_add', entity: 'issue', entityId: issue.id, issueId: issue.id, ip, detail: { userId: user.id, name: user.full_name } });
  if (user.id !== actor.id) {
    notify(db, user.id, { issueId: issue.id, type: 'assignment', message: `${actor.full_name} added you as a collaborator on ${D.issueKey(issue.id)}: ${issue.title}` });
  }
}

function removeCollaborator(db, actor, issue, userId, ip = null) {
  const user = db.prepare('SELECT full_name FROM users WHERE id = ?').get(userId);
  db.prepare('DELETE FROM issue_collaborators WHERE issue_id = ? AND user_id = ?').run(issue.id, userId);
  audit(db, { actor, action: 'issue.collaborator_remove', entity: 'issue', entityId: issue.id, issueId: issue.id, ip, detail: { userId, name: user ? user.full_name : null } });
}

module.exports = {
  audit, notify, notifyOnce, sweepAlerts, transitionStatus, updateIssueFields,
  listCollaborators, addCollaborator, removeCollaborator,
};
