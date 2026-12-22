'use strict';
// Tenant configuration the application reads at run time: workflow (statuses, priorities, closing
// rules) and terminology (what a tenant calls its products). Defaults come from one place; a tenant
// only stores what it has changed.
const { HttpError } = require('../lib/http');
const { DEFAULT_WORKFLOW, workflowProblem } = require('../config/workflow');

// Terminology keys a tenant may change. The default is "Product" (decision D4).
const TERMINOLOGY_DEFAULTS = Object.freeze({ product: 'Product' });
const TERMINOLOGY_KEYS = Object.keys(TERMINOLOGY_DEFAULTS);

// The workflow in force for a tenant: its stored override if it has one, otherwise the default.
function workflowFor(db, tenantId) {
  const row = db.prepare('SELECT definition FROM tenant_workflows WHERE tenant_id = ?').get(tenantId);
  if (!row) return { ...DEFAULT_WORKFLOW, source: 'default' };
  const stored = JSON.parse(row.definition);
  return { ...DEFAULT_WORKFLOW, ...stored, source: 'tenant' };
}

// Stores a tenant workflow. Refuses a definition that is malformed or that drops a status or
// priority still used by the tenant's tickets (their history would otherwise point to nothing).
function setWorkflow(db, tenantId, definition, now = new Date().toISOString()) {
  const problem = workflowProblem({ ...DEFAULT_WORKFLOW, ...definition });
  if (problem) throw new HttpError(400, problem);
  const current = workflowFor(db, tenantId);
  const next = { ...DEFAULT_WORKFLOW, ...definition };
  const removedStatus = current.statuses.filter((s) => !next.statuses.includes(s));
  for (const status of removedStatus) {
    const inUse = db.prepare('SELECT COUNT(*) AS n FROM issues WHERE tenant_id = ? AND status = ?').get(tenantId, status).n;
    if (inUse) throw new HttpError(409, `The status "${status}" is used by ${inUse} ticket(s) and cannot be removed.`);
  }
  const removedPriority = current.priorities.filter((p) => !next.priorities.includes(p));
  for (const priority of removedPriority) {
    const inUse = db.prepare('SELECT COUNT(*) AS n FROM issues WHERE tenant_id = ? AND priority = ?').get(tenantId, priority).n;
    if (inUse) throw new HttpError(409, `The priority "${priority}" is used by ${inUse} ticket(s) and cannot be removed.`);
  }
  const stored = {
    statuses: next.statuses, closedStatuses: next.closedStatuses,
    clientReopenable: next.clientReopenable, priorities: next.priorities,
  };
  db.prepare(
    `INSERT INTO tenant_workflows (tenant_id, definition, updated_at) VALUES (?,?,?)
     ON CONFLICT(tenant_id) DO UPDATE SET definition = excluded.definition, updated_at = excluded.updated_at`
  ).run(tenantId, JSON.stringify(stored), now);
  return workflowFor(db, tenantId);
}

// Terminology for a tenant: defaults overlaid with the tenant's stored settings.
function terminologyFor(db, tenantId) {
  const labels = { ...TERMINOLOGY_DEFAULTS };
  const rows = db.prepare("SELECT key, value FROM tenant_settings WHERE tenant_id = ? AND key LIKE 'terminology.%'").all(tenantId);
  for (const row of rows) {
    const key = row.key.slice('terminology.'.length);
    if (TERMINOLOGY_KEYS.includes(key)) labels[key] = JSON.parse(row.value);
  }
  return labels;
}

function setTerminology(db, tenantId, key, label) {
  if (!TERMINOLOGY_KEYS.includes(key)) throw new HttpError(400, 'Unknown terminology.');
  const text = typeof label === 'string' ? label.trim() : '';
  if (text.length < 2 || text.length > 40) throw new HttpError(400, 'Terminology must be 2 to 40 characters.');
  db.prepare(
    `INSERT INTO tenant_settings (tenant_id, key, value) VALUES (?, ?, ?)
     ON CONFLICT(tenant_id, key) DO UPDATE SET value = excluded.value`
  ).run(tenantId, 'terminology.' + key, JSON.stringify(text));
  return terminologyFor(db, tenantId);
}

module.exports = { workflowFor, setWorkflow, terminologyFor, setTerminology, TERMINOLOGY_DEFAULTS };
