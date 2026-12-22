'use strict';
// Downloads for bulk onboarding: the blank template (Excel or CSV, with an Instructions sheet) and the problem or
// full report of an import. Reports hold the row, its checks and its outcome; they never hold a password or a link.
const S = require('./spreadsheet');
const B = require('./bulk-import');
const { STAFF_TEMPLATE_KEYS, TEMPLATES } = require('../auth/permissions');
const { HttpError } = require('../lib/http');

const HEADINGS = B.FIELD_KEYS.map((k) => B.FIELDS[k].label);

function instructionLines() {
  const lines = [
    'Bulk employee onboarding: how to fill in this file',
    '',
    'Fill in one row per employee on the Employees sheet. The first row holds the column names; keep them.',
    'Required: Employee Name, Email Address, Team.',
    'Optional: Employee ID (unique in the workspace), Job Title, Role, Permission Template, Additional Teams.',
    'Role: Staff or Team Lead. Leave blank to use the default chosen on the import screen. Administrators cannot be imported.',
    'Permission Template: needed for Staff. Use one of the names below. Leave blank to use the default chosen on the import screen.',
    'Additional Teams: other teams separated by semicolons (for example "Finance; Payroll"). The Team column is the primary team.',
    'Team names match an existing team ignoring capitals and extra spaces. Unknown teams are proposed for creation on the review screen.',
    'Existing people are matched by email address. They are not changed unless you choose to add them to this organisation.',
    'Do not put passwords in this file. New people receive an invitation link to set their own password.',
    '',
    'Permission templates:',
  ];
  for (const key of STAFF_TEMPLATE_KEYS) {
    const t = TEMPLATES.get(key);
    lines.push(`  ${t && t.name ? t.name : key}`);
  }
  return lines;
}

// The blank template. Only headings on the Employees sheet, so no sample person is created or implied.
function templateFile(kind) {
  if (kind === 'xlsx') {
    return { bytes: S.writeXlsx([
      { name: 'Employees', rows: [HEADINGS] },
      { name: 'Instructions', rows: instructionLines().map((l) => [l]) },
    ]), contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', name: 'veyra-employee-template.xlsx' };
  }
  if (kind === 'csv') {
    return { csv: `\uFEFF${S.writeCsv([HEADINGS])}`, name: 'veyra-employee-template.csv' };
  }
  throw new HttpError(400, 'Choose the Excel or CSV template.');
}

// The report for an import: problems only (invalid, duplicate, failed) or every row, with the outcome of each.
function reportFile(db, tenantId, jobId, kind) {
  const job = B.readJob(db, tenantId, jobId);
  if (kind !== 'problems' && kind !== 'all') throw new HttpError(400, 'Choose the problems or the full report.');
  const where = kind === 'problems'
    ? "job_id = ? AND (classification IN ('invalid','duplicate') OR result = 'failed')"
    : 'job_id = ?';
  const rows = db.prepare(`SELECT * FROM import_rows WHERE ${where} ORDER BY row_no`).all(jobId);
  const header = ['Row', ...HEADINGS, 'Status', 'Result', 'Username', 'Details'];
  const body = rows.map((r) => {
    const d = JSON.parse(r.data);
    const messages = JSON.parse(r.messages);
    const details = [...messages, r.error].filter(Boolean).join(' ');
    return [r.row_no, d.fullName, d.email, d.team, d.employeeId, d.jobTitle, d.role, d.permissionTemplate, d.additionalTeams,
      r.classification, r.result, r.username || '', details];
  });
  return { csv: `\uFEFF${S.writeCsv([header, ...body])}`, name: `veyra-import-${job.id}-${kind}.csv` };
}

module.exports = { templateFile, reportFile };
