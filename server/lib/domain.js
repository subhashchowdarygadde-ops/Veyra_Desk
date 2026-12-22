'use strict';
// Business rules, reference lists and read-side serializers.
// The most important rule lives in issueView/commentView: client users never receive
// internal comments, internal attachments, internal status reasons or audit data.

const ROLE_LABELS = {
  administrator: 'Administrator',
  team_lead: 'Team Lead',
  staff: 'Staff',
  client: 'Client User',
};
const ROLES = Object.keys(ROLE_LABELS);

// Default workflow (decision D5). Tenant overrides are read through server/services/tenant-config.js.
const { DEFAULT_WORKFLOW } = require('../config/workflow');
const STATUSES = [...DEFAULT_WORKFLOW.statuses];
const CLOSED_STATUSES = [...DEFAULT_WORKFLOW.closedStatuses];
const CLIENT_REOPENABLE = [...DEFAULT_WORKFLOW.clientReopenable];
const PRIORITIES = [...DEFAULT_WORKFLOW.priorities];
const COMMENT_KINDS = ['message', 'finding', 'decision', 'action'];

// Target hours for first response and full resolution, by priority.
const SLA_HOURS = {
  Critical: { response: 4, resolve: 48 },
  High: { response: 8, resolve: 120 },
  Medium: { response: 24, resolve: 240 },
  Low: { response: 48, resolve: 480 },
};
const FOLLOW_UP_DAYS = 3;

const DEFAULT_NOTIFY_PREFS = { mention: true, assignment: true, clientReply: true, sla: true };

const isStaff = (u) => !!u && u.role !== 'client';
const isAdmin = (u) => !!u && u.role === 'administrator';
const canLead = (u) => !!u && (u.role === 'administrator' || u.role === 'team_lead');
const isClosedStatus = (s) => CLOSED_STATUSES.includes(s);

const issueKey = (id) => `ISS-${String(id).padStart(4, '0')}`;
function parseIssueRef(value) {
  const m = /^(?:ISS-)?(\d{1,9})$/i.exec(String(value == null ? '' : value).trim());
  return m ? Number(m[1]) : null;
}

const nowIso = () => new Date().toISOString();
const todayIso = () => new Date().toISOString().slice(0, 10);
const addHours = (iso, hours) => new Date(Date.parse(iso) + hours * 3600000).toISOString();
const hoursBetween = (from, to) => (Date.parse(to) - Date.parse(from)) / 3600000;

function parsePrefs(json) {
  let stored = {};
  try { stored = JSON.parse(json || '{}') || {}; } catch { stored = {}; }
  const out = { ...DEFAULT_NOTIFY_PREFS };
  for (const key of Object.keys(DEFAULT_NOTIFY_PREFS)) {
    if (typeof stored[key] === 'boolean') out[key] = stored[key];
  }
  return out;
}

// SLA state for an issue row (needs reported_at, priority, status, first_response_at, resolved_at).
function slaFor(row, now = Date.now()) {
  const target = SLA_HOURS[row.priority] || SLA_HOURS.Medium;
  const responseDue = addHours(row.reported_at, target.response);
  const resolveDue = addHours(row.reported_at, target.resolve);
  const responseBreached = row.first_response_at
    ? Date.parse(row.first_response_at) > Date.parse(responseDue)
    : now > Date.parse(responseDue);
  let resolveState;
  if (isClosedStatus(row.status)) {
    resolveState = row.resolved_at && Date.parse(row.resolved_at) <= Date.parse(resolveDue) ? 'met' : 'missed';
  } else if (now > Date.parse(resolveDue)) {
    resolveState = 'breached';
  } else if (Date.parse(resolveDue) - now < 24 * 3600000) {
    resolveState = 'at_risk';
  } else {
    resolveState = 'on_track';
  }
  return { responseDue, resolveDue, responseBreached, resolveState };
}

function isOverdue(row) {
  return !isClosedStatus(row.status) && !!row.target_date && row.target_date < todayIso();
}

function userView(row) {
  return {
    id: row.id,
    username: row.username,
    fullName: row.full_name,
    email: row.email,
    role: row.role,
    roleLabel: ROLE_LABELS[row.role],
    orgId: row.org_id,
    active: !!row.active,
    allOrgs: !!row.all_orgs,
    notifyPrefs: parsePrefs(row.notify_prefs),
    mustChangePassword: !!row.must_change_password,
    createdAt: row.created_at,
    lastLoginAt: row.last_login_at || null,
  };
}

function staffRef(row) {
  return { id: row.id, name: row.full_name || row.assignee_name, username: row.username, role: row.role, roleLabel: ROLE_LABELS[row.role] };
}

// Issue shape returned to a viewer. Client viewers get no SLA internals beyond due dates.
function issueView(row, viewer) {
  const sla = slaFor(row);
  const view = {
    id: row.id,
    key: issueKey(row.id),
    orgId: row.org_id,
    orgName: row.org_name,
    clientRef: row.client_ref || '',
    title: row.title,
    description: row.description,
    product: row.product,
    category: row.category,
    priority: row.priority,
    impact: row.impact || '',
    status: row.status,
    responsibleTeam: row.responsible_team,
    assignee: row.assignee_id ? { id: row.assignee_id, name: row.assignee_name } : null,
    reportedAt: row.reported_at,
    targetDate: row.target_date || null,
    resolutionSummary: row.resolution_summary || '',
    createdBy: { id: row.created_by, name: row.created_by_name },
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    statusChangedAt: row.status_changed_at || null,
    firstResponseAt: row.first_response_at || null,
    resolvedAt: row.resolved_at || null,
    closedAt: row.closed_at || null,
    reopenCount: row.reopen_count,
    overdue: isOverdue(row),
    closed: isClosedStatus(row.status),
    responseDue: sla.responseDue,
    resolveDue: sla.resolveDue,
  };
  // Ticket narrative. Root cause and investigation notes are team-only; the rest is shared with the client.
  Object.assign(view, {
    expectedBehaviour: row.expected_behaviour || '',
    actualBehaviour: row.actual_behaviour || '',
    environment: row.environment || '',
    resolutionSteps: row.resolution_steps || '',
    finalOutcome: row.final_outcome || '',
    clientConfirmedAt: row.client_confirmed_at || null,
  });
  if (isStaff(viewer)) {
    view.sla = { responseBreached: sla.responseBreached, resolveState: sla.resolveState };
    Object.assign(view, {
      rootCause: row.root_cause || '',
      investigationSummary: row.investigation_summary || '',
      resolvedBy: row.resolved_by || null,
    });
  }
  return view;
}

function commentView(row) {
  return {
    id: row.id,
    kind: row.kind,
    visibility: row.visibility,
    body: row.body,
    parentId: row.parent_id || null,
    createdAt: row.created_at,
    author: {
      id: row.author_id,
      name: row.author_name,
      role: row.author_role,
      roleLabel: ROLE_LABELS[row.author_role] || '',
      isClient: row.author_role === 'client',
    },
    actionDone: row.action_done_at ? { at: row.action_done_at, by: row.action_done_by_name || '' } : null,
    attachments: [],
  };
}

function attachmentView(row) {
  return {
    id: row.id,
    commentId: row.comment_id || null,
    visibility: row.visibility,
    name: row.original_name,
    size: row.size_bytes,
    mimeType: row.mime_type,
    uploadedBy: row.uploaded_by_name,
    createdAt: row.created_at,
    url: `/api/attachments/${row.id}`,
  };
}

module.exports = {
  ROLE_LABELS, ROLES, STATUSES, CLOSED_STATUSES, CLIENT_REOPENABLE, PRIORITIES,
  COMMENT_KINDS, SLA_HOURS, FOLLOW_UP_DAYS, DEFAULT_NOTIFY_PREFS,
  isStaff, isAdmin, canLead, isClosedStatus, issueKey, parseIssueRef, nowIso, todayIso,
  addHours, hoursBetween, parsePrefs, slaFor, isOverdue, userView, staffRef, issueView,
  commentView, attachmentView,
};
