'use strict';
const D = require('../lib/domain');
const { bad, str, oneOf, toInt, dateStr } = require('../lib/input');

function validateIssueFields(b, { create = false, workflow } = {}) {
  if (!workflow) throw new Error('validateIssueFields needs the tenant workflow.');
  const has = (k) => Object.prototype.hasOwnProperty.call(b, k) && b[k] !== undefined;
  const f = {};
  if (create || has('title')) f.title = str(b.title, 'Title', 3, 200);
  if (create || has('description')) f.description = str(b.description, 'Description', 10, 10000);
  if (create || has('priority')) f.priority = oneOf(b.priority, workflow.priorities, 'Priority');
  if (has('impact')) f.impact = str(b.impact, 'Impact', 0, 2000);
  if (has('clientRef')) f.clientRef = str(b.clientRef, 'Client reference', 0, 100);
  if (has('targetDate')) f.targetDate = b.targetDate ? dateStr(b.targetDate, 'Target date') : null;
  if (has('reportedAt') && b.reportedAt) {
    f.reportedAt = dateStr(b.reportedAt, 'Reported date');
    if (f.reportedAt > D.todayIso()) throw bad('Reported date cannot be in the future.');
  }
  if (has('assigneeId')) f.assigneeId = b.assigneeId ? toInt(b.assigneeId) : null;
  for (const key of NARRATIVE_KEYS) if (has(key)) f[key] = str(b[key], NARRATIVE_LABELS[key], 0, 5000);
  return f;
}

const NARRATIVE_KEYS = ['expectedBehaviour', 'actualBehaviour', 'environment', 'resolutionSteps', 'finalOutcome', 'rootCause', 'investigationSummary'];

const NARRATIVE_LABELS = {
  expectedBehaviour: 'Expected behaviour', actualBehaviour: 'Actual behaviour', environment: 'Environment',
  resolutionSteps: 'Resolution steps', finalOutcome: 'Final outcome', rootCause: 'Root cause', investigationSummary: 'Investigation summary',
};
// Only the support team may record these; client requests that include them are ignored.

const STAFF_ONLY_KEYS = new Set(['rootCause', 'investigationSummary']);

module.exports = { validateIssueFields, NARRATIVE_KEYS, NARRATIVE_LABELS, STAFF_ONLY_KEYS };
