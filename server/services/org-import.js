'use strict';
// Bulk organisation onboarding. The file is parsed on the server; the browser never decides what is valid.
// Flow: upload (parse, keep the cells, suggest a mapping, classify) -> preview (paged, searchable) -> map or
// correct -> remove rows -> confirm (explicit, with the expected count of new organisations) -> create in one
// transaction. Existing organisations are never changed. Every query is scoped to the caller's tenant.
const S = require('./spreadsheet');
const { HttpError } = require('../lib/http');
const { transaction } = require('../db/database');
const { audit } = require('./actions');
const { grantOrgAccess } = require('../auth/access');
const { assertWithinLimit } = require('./entitlements');
const { attachmentFileName } = require('../lib/input');
const COLUMNS = require('./org-import-columns');

const MAX_BYTES = 5 * 1024 * 1024;
const MAX_ROWS = 1000;
const CLASSES = ['new', 'existing', 'duplicate_in_file', 'invalid', 'excluded'];

const clean = (v) => String(v == null ? '' : v).trim();
const lower = (v) => clean(v).toLowerCase();

// Maps the headings of an uploaded file onto the columns, by name first and then by known synonym, so a workspace's
// own column name wins over a synonym of another column. Returns { key: columnIndex }.
function suggestMapping(columns, headers) {
  const mapping = {};
  const used = new Set();
  for (const matches of [(f, text) => text === lower(f.label), (f, text) => f.synonyms.includes(text)]) {
    headers.forEach((h, index) => {
      const f = used.has(index) ? null : columns.find((c) => mapping[c.key] === undefined && matches(c, lower(h)));
      if (f) { mapping[f.key] = index; used.add(index); }
    });
  }
  return mapping;
}

function checkMapping(columns, mapping, headerCount) {
  const known = new Map(columns.map((c) => [c.key, c]));
  if (mapping.name === undefined) throw new HttpError(400, `Map a column to ${known.get('name').label}.`);
  const seen = new Set();
  for (const [key, index] of Object.entries(mapping)) {
    if (!known.has(key)) throw new HttpError(400, 'The mapping names an unknown field.');
    if (!Number.isInteger(index) || index < 0 || index >= headerCount) throw new HttpError(400, 'The mapping points at a column that is not in the file.');
    if (seen.has(index)) throw new HttpError(400, 'Each column can be mapped to one field only.');
    seen.add(index);
  }
}

// Effective values of a row: the mapped cells, with the administrator's corrections on top.
function effectiveRaw(columns, cells, mapping, overrides) {
  const raw = {};
  for (const f of columns) raw[f.key] = overrides[f.key] !== undefined ? overrides[f.key] : mapping[f.key] === undefined ? '' : clean(cells[mapping[f.key]]);
  return raw;
}

// Checks one row's effective values. Returns the normalised values and the messages (empty when valid).
function validateValues(columns, raw) {
  const values = {};
  const errors = [];
  for (const f of columns) {
    let v = clean(raw[f.key]);
    if (f.enum) {
      if (!v && f.required) { errors.push(`${f.label} is required.`); values[f.key] = null; continue; }
      if (!v) v = f.default;
      if (!f.enum.includes(v.toLowerCase())) { errors.push(`${f.label}: choose ${f.enum.join(' or ')}.`); values[f.key] = null; continue; }
      values[f.key] = v.toLowerCase();
      continue;
    }
    if (!v) {
      if (f.required) errors.push(`${f.label} is required.`);
      values[f.key] = null;
      continue;
    }
    values[f.key] = v;
    if (v.length > f.max) errors.push(`${f.label} is longer than ${f.max} characters.`);
    else if (f.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v)) errors.push(`${f.label} is not a valid email address.`);
    else if (f.pattern && !f.pattern.test(v)) errors.push(`${f.label}: ${f.patternText}.`);
  }
  return { values, errors };
}

// Classifies every row against the workspace's current organisations and against the rest of the file.
// 'existing': the name matches an organisation of this workspace (never changed). 'invalid': the code belongs to
// another organisation of this workspace. 'duplicate_in_file': a later copy of a name or code. Excluded rows stay so.
function classify(db, tenantId, columns, rows) {
  const orgs = db.prepare('SELECT id, name, code FROM organisations WHERE tenant_id = ?').all(tenantId);
  const byName = new Map(orgs.map((o) => [lower(o.name), o]));
  const byCode = new Map(orgs.filter((o) => o.code).map((o) => [lower(o.code), o]));
  const seenNames = new Set();
  const seenCodes = new Set();
  return rows.map((row) => {
    if (row.classification === 'excluded') return { ...row, values: validateValues(columns, row.raw).values, messages: [] };
    const { values, errors } = validateValues(columns, row.raw);
    if (errors.length) return { ...row, values, classification: 'invalid', messages: errors };
    const nameKey = lower(values.name);
    const codeKey = values.code ? lower(values.code) : null;
    if (seenNames.has(nameKey) || (codeKey && seenCodes.has(codeKey))) {
      return { ...row, values, classification: 'duplicate_in_file', messages: ['The same name or code appears earlier in this file.'] };
    }
    seenNames.add(nameKey);
    if (codeKey) seenCodes.add(codeKey);
    if (byName.has(nameKey)) return { ...row, values, classification: 'existing', messages: ['An organisation with this name already exists in this workspace. It will not be changed.'] };
    if (codeKey && byCode.has(codeKey)) return { ...row, values, classification: 'invalid', messages: ['This code belongs to another organisation in this workspace.'] };
    return { ...row, values, classification: 'new', messages: [] };
  });
}

function jobOf(db, tenantId, jobId) {
  const job = db.prepare('SELECT * FROM org_import_jobs WHERE id = ? AND tenant_id = ?').get(jobId, tenantId);
  if (!job) throw new HttpError(404, 'Import not found.');
  return job;
}

function openJob(db, tenantId, jobId) {
  const job = jobOf(db, tenantId, jobId);
  if (job.status !== 'ready' && job.status !== 'mapping') throw new HttpError(409, 'This import is finished and can no longer be changed.');
  return job;
}

// Reads the stored rows, applies the mapping and corrections, classifies, and writes the results back.
function refresh(db, job) {
  const columns = COLUMNS.activeColumns(db, job.tenant_id);
  const mapping = JSON.parse(job.mapping);
  const stored = db.prepare('SELECT id, row_number, cells, overrides, classification FROM org_import_rows WHERE job_id = ? ORDER BY row_number').all(job.id);
  const rows = stored.map((r) => {
    const cells = JSON.parse(r.cells);
    const overrides = JSON.parse(r.overrides);
    return { id: r.id, rowNumber: r.row_number, raw: effectiveRaw(columns, cells, mapping, overrides), classification: r.classification === 'excluded' ? 'excluded' : null };
  });
  const next = classify(db, job.tenant_id, columns, rows);
  const update = db.prepare('UPDATE org_import_rows SET data = ?, classification = ?, messages = ? WHERE id = ?');
  for (const r of next) update.run(JSON.stringify(r.raw), r.classification, JSON.stringify(r.messages), r.id);
}

function summaryOf(db, jobId) {
  const counts = Object.fromEntries(CLASSES.map((c) => [c, 0]));
  for (const r of db.prepare('SELECT classification, COUNT(*) AS n FROM org_import_rows WHERE job_id = ? GROUP BY classification').all(jobId)) counts[r.classification] = r.n;
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  return { total, valid: counts.new + counts.existing, ...counts };
}

// Upload: parse the file and keep its cells. Maps the columns when the name column is recognised; otherwise the job
// waits for a mapping (POST /mapping) before its rows are classified.
function createJob(db, ctx, { filename, buffer }) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) throw new HttpError(400, 'The file is empty.');
  if (buffer.length > MAX_BYTES) throw new HttpError(413, 'The file is larger than 5 MB. Split it into smaller files.');
  const parsed = S.parseUpload(attachmentFileName(filename), buffer);
  const [headers, ...body] = parsed.rows;
  if (!headers || headers.every((h) => clean(h) === '')) throw new HttpError(400, 'The first row must hold the column names.');
  const cellRows = body.filter((r) => r.some((c) => clean(c) !== ''));
  if (cellRows.length === 0) throw new HttpError(400, 'The file has no organisation rows under the column names.');
  if (cellRows.length > MAX_ROWS) throw new HttpError(400, `The file has more than ${MAX_ROWS} rows. Split it into smaller files.`);
  const headerText = headers.map(clean);
  const suggested = suggestMapping(COLUMNS.activeColumns(db, ctx.tenantId), headerText);
  const mapped = suggested.name !== undefined;
  return transaction(db, () => {
    const info = db.prepare(`INSERT INTO org_import_jobs (tenant_id, status, headers, mapping, total_rows, created_by, created_by_name, created_at)
                             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(ctx.tenantId, mapped ? 'ready' : 'mapping', JSON.stringify(headerText), JSON.stringify(suggested), cellRows.length, ctx.actor.id, ctx.actor.full_name, ctx.at);
    const jobId = Number(info.lastInsertRowid);
    const insert = db.prepare('INSERT INTO org_import_rows (job_id, tenant_id, row_number, cells, data, classification, messages) VALUES (?, ?, ?, ?, ?, ?, ?)');
    cellRows.forEach((cells, i) => insert.run(jobId, ctx.tenantId, i + 2, JSON.stringify(cells.map(clean)), '{}', 'invalid', '[]'));
    if (mapped) refresh(db, jobOf(db, ctx.tenantId, jobId));
    audit(db, { actor: ctx.actor, action: 'orgimport.upload', entity: 'org_import', entityId: jobId, ip: ctx.ip, tenantId: ctx.tenantId, detail: { rows: cellRows.length, mapped } });
    return jobId;
  });
}

// Sets the column mapping. Corrections made earlier are kept; the rows are classified again.
function setMapping(db, ctx, jobId, mapping) {
  const job = openJob(db, ctx.tenantId, jobId);
  const headers = JSON.parse(job.headers);
  checkMapping(COLUMNS.activeColumns(db, ctx.tenantId), mapping, headers.length);
  transaction(db, () => {
    db.prepare("UPDATE org_import_jobs SET mapping = ?, status = 'ready' WHERE id = ? AND tenant_id = ?").run(JSON.stringify(mapping), jobId, ctx.tenantId);
    refresh(db, jobOf(db, ctx.tenantId, jobId));
  });
  audit(db, { actor: ctx.actor, action: 'orgimport.map', entity: 'org_import', entityId: jobId, ip: ctx.ip, tenantId: ctx.tenantId, detail: { fields: Object.keys(mapping).length } });
  return jobView(db, ctx.tenantId, jobId);
}

// Corrects supported fields of one row, then classifies the whole job again.
function correctRow(db, ctx, jobId, rowId, changes) {
  const job = openJob(db, ctx.tenantId, jobId);
  if (job.status !== 'ready') throw new HttpError(409, 'Map the columns before correcting rows.');
  const row = db.prepare('SELECT id, overrides FROM org_import_rows WHERE id = ? AND job_id = ? AND tenant_id = ?').get(rowId, jobId, ctx.tenantId);
  if (!row) throw new HttpError(404, 'Row not found.');
  const overrides = JSON.parse(row.overrides);
  for (const f of COLUMNS.activeColumns(db, ctx.tenantId)) if (changes && changes[f.key] !== undefined) overrides[f.key] = changes[f.key] == null ? '' : String(changes[f.key]).slice(0, 1000);
  transaction(db, () => {
    db.prepare('UPDATE org_import_rows SET overrides = ? WHERE id = ?').run(JSON.stringify(overrides), rowId);
    refresh(db, jobOf(db, ctx.tenantId, jobId));
  });
  return rowView(db, ctx.tenantId, jobId, rowId);
}

// Removes a row from the import (it stays in the history as excluded), or brings it back.
function setRowExcluded(db, ctx, jobId, rowId, excluded) {
  const job = openJob(db, ctx.tenantId, jobId);
  if (job.status !== 'ready') throw new HttpError(409, 'Map the columns before changing rows.');
  transaction(db, () => {
    const row = db.prepare('SELECT id FROM org_import_rows WHERE id = ? AND job_id = ? AND tenant_id = ?').get(rowId, jobId, ctx.tenantId);
    if (!row) throw new HttpError(404, 'Row not found.');
    db.prepare('UPDATE org_import_rows SET classification = ? WHERE id = ?').run(excluded ? 'excluded' : 'invalid', rowId);
    refresh(db, jobOf(db, ctx.tenantId, jobId));
  });
  return rowView(db, ctx.tenantId, jobId, rowId);
}

function rowView(db, tenantId, jobId, rowId) {
  const r = db.prepare('SELECT id, row_number, data, classification, messages, result, organisation_id FROM org_import_rows WHERE id = ? AND job_id = ? AND tenant_id = ?').get(rowId, jobId, tenantId);
  if (!r) throw new HttpError(404, 'Row not found.');
  return { id: r.id, rowNumber: r.row_number, values: JSON.parse(r.data), classification: r.classification, messages: JSON.parse(r.messages), result: r.result, organisationId: r.organisation_id };
}

// Paged, searchable preview. The browser asks for one page at a time.
function listRows(db, tenantId, jobId, { page = 1, pageSize = 25, classification = '', q = '' } = {}) {
  jobOf(db, tenantId, jobId);
  const size = Math.min(Math.max(Number(pageSize) || 25, 1), 100);
  const where = ['job_id = ?', 'tenant_id = ?'];
  const args = [jobId, tenantId];
  if (classification) {
    if (!CLASSES.includes(classification)) throw new HttpError(400, 'Unknown filter.');
    where.push('classification = ?');
    args.push(classification);
  }
  if (q) {
    where.push("lower(data) LIKE ? ESCAPE '\\'");
    args.push(`%${String(q).toLowerCase().replace(/[\\%_]/g, (c) => '\\' + c)}%`);
  }
  const whereSql = where.join(' AND ');
  const total = db.prepare(`SELECT COUNT(*) AS n FROM org_import_rows WHERE ${whereSql}`).get(...args).n;
  const pages = Math.max(1, Math.ceil(total / size));
  const current = Math.min(Math.max(Number(page) || 1, 1), pages);
  const rows = db.prepare(`SELECT id, row_number, data, classification, messages, result, organisation_id FROM org_import_rows
                           WHERE ${whereSql} ORDER BY row_number LIMIT ? OFFSET ?`).all(...args, size, (current - 1) * size);
  return {
    items: rows.map((r) => ({ id: r.id, rowNumber: r.row_number, values: JSON.parse(r.data), classification: r.classification, messages: JSON.parse(r.messages), result: r.result, organisationId: r.organisation_id })),
    total, page: current, pages, pageSize: size,
  };
}

function jobView(db, tenantId, jobId) {
  const job = jobOf(db, tenantId, jobId);
  return {
    id: job.id, status: job.status, headers: JSON.parse(job.headers), mapping: JSON.parse(job.mapping), totalRows: job.total_rows,
    createdBy: job.created_by_name, createdAt: job.created_at, confirmedAt: job.confirmed_at,
    // Before the columns are mapped, no row has been classified, so there is no summary yet.
    columns: COLUMNS.activeColumns(db, tenantId).map(COLUMNS.columnView),
    summary: job.status === 'mapping' ? null : summaryOf(db, jobId),
  };
}

function listJobs(db, tenantId) {
  return db.prepare('SELECT id FROM org_import_jobs WHERE tenant_id = ? ORDER BY id DESC LIMIT 100').all(tenantId).map((r) => jobView(db, tenantId, r.id));
}

// Creates the new organisations. The caller must state how many new organisations the preview showed, so a stale
// page cannot confirm a different import. Repeating a finished import changes nothing. Names are re-checked in the
// transaction, and a name taken elsewhere in the system is reported without saying where.
function confirm(db, ctx, jobId, { confirm: sure, expectedNew }) {
  if (sure !== true) throw new HttpError(400, 'Confirm the import to create the organisations.');
  // Checked again and kept even when the confirmation is refused, so the preview then shows the current numbers.
  const before = jobOf(db, ctx.tenantId, jobId);
  if (before.status === 'ready') transaction(db, () => refresh(db, before));
  return transaction(db, () => {
    const job = jobOf(db, ctx.tenantId, jobId);
    if (job.status !== 'ready') return { ...jobView(db, ctx.tenantId, jobId), alreadyConfirmed: true, created: 0, failed: 0 };
    refresh(db, job);
    const rows = db.prepare('SELECT id, data, classification, messages FROM org_import_rows WHERE job_id = ? ORDER BY row_number').all(jobId)
      .map((r) => ({ id: r.id, raw: JSON.parse(r.data), classification: r.classification, messages: JSON.parse(r.messages) }));
    const newRows = rows.filter((r) => r.classification === 'new');
    if (Number(expectedNew) !== newRows.length) throw new HttpError(409, `The preview is out of date: ${newRows.length} new organisations now, not ${expectedNew}. Review the import again.`);
    // The plan's organisation limit is checked for the whole import before anything is written.
    const existingOrgs = db.prepare('SELECT COUNT(*) AS n FROM organisations WHERE tenant_id = ?').get(ctx.tenantId).n;
    assertWithinLimit(db, ctx.tenantId, 'organisations.max', existingOrgs + newRows.length, 'organisations');
    const admins = db.prepare(`SELECT u.id FROM users u JOIN tenant_memberships m ON m.user_id = u.id
                               WHERE m.tenant_id = ? AND u.role = 'administrator' AND u.active = 1`).all(ctx.tenantId);
    const columns = COLUMNS.activeColumns(db, ctx.tenantId);
    const custom = columns.filter((c) => c.custom);
    const insert = db.prepare(`INSERT INTO organisations (name, tenant_id, created_at, code, contact_name, contact_email, contact_phone, address, status, notes, custom_fields)
                               VALUES (?,?,?,?,?,?,?,?,?,?,?)`);
    const setRow = db.prepare('UPDATE org_import_rows SET result = ?, organisation_id = ?, messages = ? WHERE id = ?');
    let created = 0;
    let failed = 0;
    for (const r of rows) {
      if (r.classification !== 'new') { setRow.run(null, null, JSON.stringify(r.messages), r.id); continue; }
      const { values: v } = validateValues(columns, r.raw);
      const extra = Object.fromEntries(custom.filter((c) => v[c.key]).map((c) => [c.key, v[c.key]]));
      try {
        // A statement that fails inside the transaction is undone on its own; the other rows still commit.
        const info = insert.run(v.name, ctx.tenantId, ctx.at, v.code ?? null, v.contactName ?? null, v.contactEmail ?? null, v.contactPhone ?? null,
          v.address ?? null, v.status ?? 'active', v.notes ?? null, Object.keys(extra).length ? JSON.stringify(extra) : null);
        const orgId = Number(info.lastInsertRowid);
        for (const a of admins) grantOrgAccess(db, a.id, [orgId]);
        audit(db, { actor: ctx.actor, action: 'org.create', entity: 'organisation', entityId: orgId, ip: ctx.ip, tenantId: ctx.tenantId, detail: { importId: jobId, administratorsGranted: admins.length } });
        setRow.run('created', orgId, '[]', r.id);
        created += 1;
      } catch (err) {
        if (!/UNIQUE/.test(err.message)) throw err;
        setRow.run('failed', null, JSON.stringify(['This organisation name cannot be used. Choose another name.']), r.id);
        failed += 1;
      }
    }
    const status = failed ? 'completed_with_errors' : 'completed';
    db.prepare("UPDATE org_import_jobs SET status = ?, confirmed_by = ?, confirmed_at = ? WHERE id = ? AND status = 'ready'").run(status, ctx.actor.id, ctx.at, jobId);
    audit(db, { actor: ctx.actor, action: 'orgimport.confirm', entity: 'org_import', entityId: jobId, ip: ctx.ip, tenantId: ctx.tenantId, detail: { created, failed } });
    return { ...jobView(db, ctx.tenantId, jobId), created, failed };
  });
}

// The workspace's columns, for the screen that edits them.
const columnList = (db, tenantId) => ({ items: COLUMNS.allColumns(db, tenantId).map(COLUMNS.columnView) });

// Saves the columns and checks every open import against them, so no preview shows the old rules.
function saveColumns(db, ctx, input) {
  transaction(db, () => {
    COLUMNS.saveColumns(db, ctx.tenantId, input);
    for (const job of db.prepare("SELECT * FROM org_import_jobs WHERE tenant_id = ? AND status = 'ready'").all(ctx.tenantId)) refresh(db, job);
    const saved = COLUMNS.allColumns(db, ctx.tenantId);
    audit(db, { actor: ctx.actor, action: 'orgimport.columns', entity: 'org_import', entityId: null, ip: ctx.ip, tenantId: ctx.tenantId, detail: { columns: saved.filter((c) => c.active).map((c) => c.label) } });
  });
  return columnList(db, ctx.tenantId);
}

// What is stored about one organisation, under the workspace's column names. A column that is turned off is listed
// only when the organisation has a value for it. Returns null for an organisation of another workspace.
function organisationDetails(db, tenantId, orgId) {
  const o = db.prepare(`SELECT name, code, contact_name AS contactName, contact_email AS contactEmail, contact_phone AS contactPhone,
                               address, status, notes, custom_fields FROM organisations WHERE id = ? AND tenant_id = ?`).get(orgId, tenantId);
  if (!o) return null;
  const values = { ...o, ...JSON.parse(o.custom_fields || '{}') };
  return { items: COLUMNS.allColumns(db, tenantId).filter((c) => c.active || values[c.key]).map((c) => ({ key: c.key, label: c.label, value: values[c.key] || '' })) };
}

// Blank template: headings only, no sample organisations.
function templateFile(db, tenantId, kind) {
  const HEADINGS = COLUMNS.activeColumns(db, tenantId).map((c) => c.label);
  if (kind === 'xlsx') {
    return { bytes: S.writeXlsx([{ name: 'Organisations', rows: [HEADINGS] }]), contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', name: 'veyra-organisation-template.xlsx' };
  }
  if (kind === 'csv') return { csv: `﻿${S.writeCsv([HEADINGS])}`, name: 'veyra-organisation-template.csv' };
  throw new HttpError(400, 'Choose the Excel or CSV template.');
}

module.exports = { createJob, setMapping, correctRow, setRowExcluded, listRows, jobView, listJobs, confirm, templateFile, columnList, saveColumns, organisationDetails, MAX_ROWS, MAX_BYTES };
