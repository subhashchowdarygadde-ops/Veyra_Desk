'use strict';
// What the bulk onboarding screens read: the import list, one import with a page of its rows, and the downloads.
// Rows show the normalised fields the administrator can see and correct, never the password or invitation material,
// which is not stored in readable form anywhere.
const B = require('./bulk-import');
const { STAFF_TEMPLATE_KEYS, TEMPLATES } = require('../auth/permissions');
const { isRunning } = require('./bulk-import-run');

const PAGE = 50;
const FILTERS = ['all', 'new', 'add_org', 'existing', 'duplicate', 'invalid', 'excluded', 'failed'];
const escapeLike = (text) => text.replace(/[\\%_]/g, (c) => `\\${c}`);

function listJobs(db, tenantId) {
  return db.prepare(`SELECT id, filename, kind, status, total_rows, created_by_name, created_at, finished_at
                     FROM import_jobs WHERE tenant_id = ? ORDER BY id DESC LIMIT 50`).all(tenantId)
    .map((j) => ({ ...j, running: isRunning(j.id) }));
}

// One import: its status, mapping, choices, plan summary, teams, and one page of rows.
function jobView(db, tenantId, jobId, query = {}) {
  const job = B.readJob(db, tenantId, jobId);
  const org = db.prepare('SELECT name FROM organisations WHERE id = ?').get(job.organisation_id);
  const view = {
    id: job.id, filename: job.filename, kind: job.kind, status: job.status, organisation: { id: job.organisation_id, name: org ? org.name : '' },
    totalRows: job.total_rows, error: job.error, createdByName: job.created_by_name, createdAt: job.created_at, finishedAt: job.finished_at,
    running: isRunning(job.id),
    mapping: { headers: job.mapping.headers, fields: job.mapping.fields, required: B.FIELD_KEYS.filter((k) => B.FIELDS[k].required) },
    fieldLabels: Object.fromEntries(B.FIELD_KEYS.map((k) => [k, B.FIELDS[k].label])),
    options: job.options,
    templates: STAFF_TEMPLATE_KEYS.map((key) => ({ key, name: TEMPLATES.get(key) && TEMPLATES.get(key).name ? TEMPLATES.get(key).name : key })),
  };
  if (job.status === 'mapping') {
    view.sample = db.prepare('SELECT row_no, raw FROM import_rows WHERE job_id = ? ORDER BY row_no LIMIT 5').all(jobId)
      .map((r) => ({ rowNo: r.row_no, cells: JSON.parse(r.raw) }));
    return view;
  }
  const summary = B.summaryFor(db, jobId);
  view.counts = summary.counts;
  view.capacity = B.capacityFor(db, tenantId);
  view.teamCounts = summary.teamCounts;
  view.teams = summary.teams;
  view.results = Object.fromEntries(db.prepare('SELECT result, COUNT(*) AS n FROM import_rows WHERE job_id = ? GROUP BY result').all(jobId).map((r) => [r.result, r.n]));

  const filter = FILTERS.includes(query.filter) ? query.filter : 'all';
  const q = String(query.q || '').trim().slice(0, 100);
  const where = ['job_id = ?'];
  const args = [jobId];
  if (filter === 'failed') where.push("result = 'failed'");
  else if (filter !== 'all') { where.push('classification = ?'); args.push(filter); }
  if (q) { where.push("data LIKE ? ESCAPE '\\'"); args.push(`%${escapeLike(q)}%`); }
  const total = db.prepare(`SELECT COUNT(*) AS n FROM import_rows WHERE ${where.join(' AND ')}`).get(...args).n;
  const page = Math.max(1, Math.min(10000, Number(query.page) || 1));
  const rows = db.prepare(`SELECT id, row_no, data, username, classification, messages, result, error FROM import_rows
                           WHERE ${where.join(' AND ')} ORDER BY row_no LIMIT ? OFFSET ?`).all(...args, PAGE, (page - 1) * PAGE);
  view.rows = {
    filter, q, page, pages: Math.max(1, Math.ceil(total / PAGE)), total,
    items: rows.map((r) => {
      const d = JSON.parse(r.data);
      return {
        id: r.id, rowNo: r.row_no, fields: { fullName: d.fullName, email: d.email, team: d.team, employeeId: d.employeeId, jobTitle: d.jobTitle,
          role: d.role, permissionTemplate: d.permissionTemplate, additionalTeams: d.additionalTeams },
        excluded: d.excluded === true, username: r.username, classification: r.classification, messages: JSON.parse(r.messages),
        result: r.result, error: r.error,
      };
    }),
  };
  return view;
}

module.exports = { listJobs, jobView };
