'use strict';
// Read-only analytics: dashboard summary, pending-action lists and CSV exports.
const D = require('../lib/domain');
const { workflowFor } = require('./tenant-config');
const { tenantOf } = require('../auth/tenant');
const { orgScope } = require('../auth/access');
const { HttpError } = require('../lib/http');

// Issue facts visible to the viewer (clients are limited to their own organisation).
function scopedIssues(db, user) {
  const scope = orgScope(db, user, 'i.org_id');
  return db.prepare(
    `SELECT i.id, i.org_id, o.name AS org_name, i.client_ref, i.title, i.product, i.category, i.priority,
            i.status, i.status_changed_at, i.responsible_team, i.reported_at, i.first_response_at,
            i.resolved_at, i.closed_at, i.target_date, i.reopen_count, i.assignee_id,
            a.full_name AS assignee_name
       FROM issues i
       JOIN organisations o ON o.id = i.org_id
       LEFT JOIN users a ON a.id = i.assignee_id
       WHERE 1 = 1${scope.sql}`
  ).all(...scope.params);
}

function monthKeys(count) {
  const out = [];
  const now = new Date();
  for (let i = count - 1; i >= 0; i--) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
    out.push({ month: d.toISOString().slice(0, 7), created: 0, resolved: 0 });
  }
  return out;
}

const round1 = (n) => Math.round(n * 10) / 10;
const average = (arr) => (arr.length ? round1(arr.reduce((a, b) => a + b, 0) / arr.length) : null);

function reportSummary(db, user) {
  const staff = D.isStaff(user);
  const wf = workflowFor(db, tenantOf(db, user));
  const rows = scopedIssues(db, user);
  const escalatedIds = new Set(
    db.prepare("SELECT DISTINCT issue_id FROM status_history WHERE to_status = 'Awaiting Product Team'")
      .all().map((r) => r.issue_id)
  );
  const now = Date.now();
  const kpi = {
    total: rows.length, open: 0, new: 0, underInvestigation: 0, awaitingClient: 0, awaitingInternal: 0,
    awaitingProduct: 0, resolved: 0, overdue: 0, nearSla: 0, breachedSla: 0, reopened: 0, escalated: 0,
  };
  const statusCount = Object.fromEntries(wf.statuses.map((s) => [s, 0]));
  const priorityCount = Object.fromEntries(wf.priorities.map((p) => [p, 0]));
  const monthly = monthKeys(12);
  const monthIndex = new Map(monthly.map((m) => [m.month, m]));
  const clients = new Map();
  const workload = new Map();
  const teams = new Map();
  const responseHours = [];
  const resolutionDays = [];
  let slaResolved = 0;
  let slaMet = 0;

  for (const r of rows) {
    statusCount[r.status] += 1;
    priorityCount[r.priority] += 1;
    const sla = D.slaFor(r, now);
    const closed = D.isClosedStatus(r.status);
    const bucket = (map, key, make) => {
      if (!map.has(key)) map.set(key, make());
      return map.get(key);
    };
    const client = bucket(clients, r.org_name, () => ({ name: r.org_name, total: 0, open: 0, resolved: 0, _days: [] }));
    client.total += 1;

    if (!closed) {
      kpi.open += 1;
      client.open += 1;
      if (r.status === 'New') kpi.new += 1;
      if (r.status === 'Under Investigation') kpi.underInvestigation += 1;
      if (r.status === 'Awaiting Client') kpi.awaitingClient += 1;
      if (r.status === 'Awaiting Internal Team') kpi.awaitingInternal += 1;
      if (r.status === 'Awaiting Product Team') kpi.awaitingProduct += 1;
      if (D.isOverdue(r)) kpi.overdue += 1;
      if (sla.resolveState === 'breached') kpi.breachedSla += 1;
      else if (sla.resolveState === 'at_risk') kpi.nearSla += 1;
      if (staff) {
        const w = bucket(workload, r.assignee_name || 'Unassigned', () => ({ name: r.assignee_name || 'Unassigned', open: 0, overdue: 0, awaitingClient: 0, breached: 0 }));
        w.open += 1;
        if (D.isOverdue(r)) w.overdue += 1;
        if (r.status === 'Awaiting Client') w.awaitingClient += 1;
        if (sla.resolveState === 'breached') w.breached += 1;
        const t = bucket(teams, r.responsible_team || 'Unassigned', () => ({ name: r.responsible_team || 'Unassigned', open: 0 }));
        t.open += 1;
      }
    }
    if (r.status === 'Resolved' || r.status === 'Closed') kpi.resolved += 1;
    if (r.reopen_count > 0) kpi.reopened += 1;
    // Escalated = the ticket has been in the escalation status. Team names never decide escalation.
    if (escalatedIds.has(r.id)) kpi.escalated += 1;

    if (r.first_response_at) responseHours.push(D.hoursBetween(r.reported_at, r.first_response_at));
    if (r.resolved_at) {
      const days = D.hoursBetween(r.reported_at, r.resolved_at) / 24;
      resolutionDays.push(days);
      client._days.push(days);
      client.resolved += 1;
      slaResolved += 1;
      if (sla.resolveState === 'met') slaMet += 1;
      const m = monthIndex.get(r.resolved_at.slice(0, 7));
      if (m) m.resolved += 1;
    }
    const cm = monthIndex.get(r.reported_at.slice(0, 7));
    if (cm) cm.created += 1;
  }

  const result = {
    generatedAt: D.nowIso(),
    scope: staff ? 'all' : 'organisation',
    kpi,
    averages: {
      responseHours: average(responseHours),
      resolutionDays: average(resolutionDays),
      slaCompliancePct: slaResolved ? Math.round((slaMet / slaResolved) * 100) : null,
    },
    byStatus: wf.statuses.map((s) => ({ label: s, count: statusCount[s] })),
    byPriority: wf.priorities.map((p) => ({ label: p, count: priorityCount[p] })),
    monthly,
  };
  if (staff) {
    result.byClient = [...clients.values()]
      .map(({ _days, ...c }) => ({ ...c, avgResolutionDays: average(_days) }))
      .sort((a, b) => b.total - a.total);
    result.workload = [...workload.values()].sort((a, b) => b.open - a.open);
    result.teams = [...teams.values()].sort((a, b) => b.open - a.open);
  }
  return result;
}

// Spreadsheet-safe CSV: quotes fields, and neutralises values that Excel would treat as formulas.
function csvCell(value) {
  let s = value == null ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
const toCsv = (headers, rows) => '﻿' + [headers, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';

function exportCsv(db, type, user) {
  if (!D.isStaff(user)) throw new HttpError(403, 'Exports are available to team members only.');
  const rows = scopedIssues(db, user);
  const now = Date.now();
  const date = D.todayIso();
  if (type === 'issues') {
    return {
      filename: `issues-${date}.csv`,
      csv: toCsv(
        ['Issue ID', 'Client', 'Client reference', 'Title', 'Product', 'Category', 'Priority', 'Status', 'Assignee',
          'Responsible team', 'Reported', 'Target date', 'First response', 'Resolved', 'Closed', 'Reopen count',
          'Overdue', 'SLA resolution state'],
        rows.map((r) => [
          D.issueKey(r.id), r.org_name, r.client_ref, r.title, r.product, r.category, r.priority, r.status,
          r.assignee_name || 'Unassigned', r.responsible_team || 'Unassigned', r.reported_at, r.target_date, r.first_response_at,
          r.resolved_at, r.closed_at, r.reopen_count, D.isOverdue(r) ? 'Yes' : 'No', D.slaFor(r, now).resolveState,
        ])
      ),
    };
  }
  if (type === 'workload') {
    const rep = reportSummary(db, user);
    return {
      filename: `workload-${date}.csv`,
      csv: toCsv(['Person', 'Open issues', 'Overdue', 'Awaiting client', 'SLA breached'],
        rep.workload.map((w) => [w.name, w.open, w.overdue, w.awaitingClient, w.breached])),
    };
  }
  if (type === 'clients') {
    const rep = reportSummary(db, user);
    return {
      filename: `client-volumes-${date}.csv`,
      csv: toCsv(['Client', 'Total issues', 'Open', 'Resolved', 'Avg resolution (days)'],
        rep.byClient.map((c) => [c.name, c.total, c.open, c.resolved, c.avgResolutionDays])),
    };
  }
  if (type === 'sla') {
    return {
      filename: `sla-compliance-${date}.csv`,
      csv: toCsv(['Issue ID', 'Client', 'Priority', 'Status', 'Reported', 'Response due', 'First response',
        'Response breached', 'Resolve due', 'Resolved', 'Resolve state'],
      rows.map((r) => {
        const sla = D.slaFor(r, now);
        return [D.issueKey(r.id), r.org_name, r.priority, r.status, r.reported_at, sla.responseDue,
          r.first_response_at, sla.responseBreached ? 'Yes' : 'No', sla.resolveDue, r.resolved_at, sla.resolveState];
      })),
    };
  }
  throw new HttpError(400, 'Unknown export type.');
}

function pendingItems(db, user, mine) {
  const staff = D.isStaff(user);
  const scope = orgScope(db, user, 'i.org_id');
  const today = D.todayIso();
  const soon = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10);
  const issueRef = (r) => ({
    id: r.id, key: D.issueKey(r.id), title: r.title, status: r.status, priority: r.priority,
    orgName: r.org_name, assignee: r.assignee_name || null, targetDate: r.target_date || null,
  });
  const actions = staff ? db.prepare(
    `SELECT c.id, c.body, c.created_at, c.author_name, i.id AS issue_id, i.title, i.status, i.priority,
            i.org_id, o.name AS org_name, i.assignee_id, a.full_name AS assignee_name, i.target_date
       FROM comments c
       JOIN issues i ON i.id = c.issue_id
       JOIN organisations o ON o.id = i.org_id
       LEFT JOIN users a ON a.id = i.assignee_id
      WHERE c.kind = 'action' AND c.action_done_at IS NULL AND i.status NOT IN ('Resolved','Closed')
        ${mine ? 'AND (i.assignee_id = ? OR c.author_id = ?)' : ''}${scope.sql}
      ORDER BY c.id DESC LIMIT 200`
  ).all(...(mine ? [user.id, user.id] : []), ...scope.params) : [];

  const open = scopedIssues(db, user).filter((r) => !D.isClosedStatus(r.status) && (!mine || r.assignee_id === user.id));
  const now = Date.now();
  const awaitingClient = open
    .filter((r) => r.status === 'Awaiting Client')
    .map((r) => ({ ...issueRef(r), daysWaiting: Math.floor((now - Date.parse(r.status_changed_at || r.reported_at)) / 86400000) }))
    .sort((a, b) => b.daysWaiting - a.daysWaiting);
  const overdue = open.filter((r) => D.isOverdue(r)).map(issueRef);
  const dueSoon = open.filter((r) => r.target_date && r.target_date >= today && r.target_date <= soon).map(issueRef);
  const breached = open.filter((r) => D.slaFor(r, now).resolveState === 'breached').map(issueRef);

  return {
    openActions: actions.map((a) => ({
      id: a.id, body: a.body, createdAt: a.created_at, author: a.author_name,
      issue: { id: a.issue_id, key: D.issueKey(a.issue_id), title: a.title, status: a.status, orgName: a.org_name, assignee: a.assignee_name || null },
    })),
    awaitingClient,
    overdue,
    dueSoon,
    breached,
  };
}

module.exports = { reportSummary, exportCsv, pendingItems, scopedIssues };
