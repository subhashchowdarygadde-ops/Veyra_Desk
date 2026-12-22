'use strict';
// Default workflow (decision D5): the statuses, priorities and closing rules every tenant starts
// with. A tenant may override them (tenant_workflows); the application reads them only through
// server/services/tenant-config.js, never from these constants directly.

const DEFAULT_WORKFLOW = Object.freeze({
  statuses: Object.freeze([
    'New', 'Acknowledged', 'Under Investigation', 'Awaiting Internal Team', 'Awaiting Product Team',
    'Awaiting Client', 'Solution Provided', 'Monitoring', 'Resolved', 'Closed',
  ]),
  closedStatuses: Object.freeze(['Resolved', 'Closed']),
  clientReopenable: Object.freeze(['Solution Provided', 'Monitoring', 'Resolved', 'Closed']),
  priorities: Object.freeze(['Critical', 'High', 'Medium', 'Low']),
});

// Checks a workflow definition. Returns a message describing the first problem, or null.
function workflowProblem(def) {
  if (!def || typeof def !== 'object') return 'The workflow must be an object.';
  const list = (key) => (Array.isArray(def[key]) ? def[key] : null);
  const statuses = list('statuses');
  const closed = list('closedStatuses');
  const reopenable = list('clientReopenable');
  const priorities = list('priorities');
  if (!statuses || !statuses.length) return 'A workflow needs at least one status.';
  if (new Set(statuses).size !== statuses.length) return 'Status names must be unique.';
  if (statuses.some((s) => typeof s !== 'string' || !s.trim() || s.length > 60)) return 'Status names must be short text.';
  if (!closed || closed.some((s) => !statuses.includes(s))) return 'Closed statuses must be statuses of this workflow.';
  if (!reopenable || reopenable.some((s) => !statuses.includes(s))) return 'Reopenable statuses must be statuses of this workflow.';
  if (!priorities || !priorities.length || new Set(priorities).size !== priorities.length) return 'Priorities must be a non-empty list of unique names.';
  if (priorities.some((p) => typeof p !== 'string' || !p.trim() || p.length > 40)) return 'Priority names must be short text.';
  return null;
}

module.exports = { DEFAULT_WORKFLOW, workflowProblem };
