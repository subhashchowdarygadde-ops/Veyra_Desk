'use strict';
// The columns of the organisation import, per workspace. The built-in columns come from FIELDS; an administrator can
// rename, require, reorder or turn them off, and add text columns of their own. Only the workspace's list is stored
// (tenant_settings). A column is turned off, never removed, so values already imported keep their name.
const crypto = require('node:crypto');
const { HttpError } = require('../lib/http');

const SETTING = 'org_import.columns';
const MAX_COLUMNS = 40;
const MAX_LABEL = 60;
const CUSTOM_MAX = 500;

const FIELDS = [
  { key: 'name', label: 'Organisation Name', required: true, max: 120, synonyms: ['organisation name', 'organization name', 'name', 'organisation', 'organization', 'client'] },
  { key: 'code', label: 'Organisation Code', max: 40, pattern: /^[A-Za-z0-9._-]+$/, patternText: 'use letters, numbers, dots, dashes and underscores', synonyms: ['organisation code', 'organization code', 'code', 'org code', 'client code'] },
  { key: 'contactName', label: 'Contact Person', max: 120, synonyms: ['contact person', 'contact name', 'contact'] },
  { key: 'contactEmail', label: 'Contact Email', max: 200, email: true, synonyms: ['contact email', 'email', 'e-mail'] },
  { key: 'contactPhone', label: 'Contact Phone', max: 30, pattern: /^[0-9+()\-.\s]{6,30}$/, patternText: 'use digits and + ( ) - . spaces', synonyms: ['contact phone', 'phone', 'telephone', 'tel'] },
  { key: 'address', label: 'Address', max: 300, synonyms: ['address'] },
  { key: 'status', label: 'Status', enum: ['active', 'inactive'], default: 'active', synonyms: ['status'] },
  { key: 'notes', label: 'Notes', max: 500, synonyms: ['notes', 'note', 'comments'] },
];
const BUILT_IN = new Map(FIELDS.map((f) => [f.key, f]));

const text = (v) => String(v == null ? '' : v).trim().replace(/\s+/g, ' ');

// Every column of the workspace in order, including those turned off, with the rules of the built-in ones.
function allColumns(db, tenantId) {
  const row = db.prepare('SELECT value FROM tenant_settings WHERE tenant_id = ? AND key = ?').get(tenantId, SETTING);
  const stored = row ? JSON.parse(row.value) : FIELDS.map((f) => ({ key: f.key, label: f.label, required: !!f.required, active: true }));
  return stored.map((c) => {
    const base = BUILT_IN.get(c.key);
    return base ? { ...base, ...c, custom: false } : { max: CUSTOM_MAX, synonyms: [], ...c, custom: true };
  });
}

const activeColumns = (db, tenantId) => allColumns(db, tenantId).filter((c) => c.active);

// What the browser needs to show a column.
const columnView = (c) => ({ key: c.key, label: c.label, required: c.required, active: c.active, custom: c.custom });

// Checks a whole new list and stores it. A new column has no key; it gets one here. Every existing column must be in
// the list, so a page opened before someone else added a column cannot drop it.
function saveColumns(db, tenantId, input) {
  if (!Array.isArray(input) || input.length === 0) throw new HttpError(400, 'Send the list of columns.');
  if (input.length > MAX_COLUMNS) throw new HttpError(400, `An import can have at most ${MAX_COLUMNS} columns.`);
  const known = new Set(allColumns(db, tenantId).map((c) => c.key));
  const keys = new Set();
  const labels = new Set();
  const next = input.map((c) => {
    const item = c && typeof c === 'object' ? c : {};
    const label = text(item.label);
    if (!label) throw new HttpError(400, 'Every column needs a name.');
    if (label.length > MAX_LABEL) throw new HttpError(400, `Column names can have at most ${MAX_LABEL} characters.`);
    if (labels.has(label.toLowerCase())) throw new HttpError(400, `Two columns are called "${label}". Give each column its own name.`);
    labels.add(label.toLowerCase());
    if (item.key && (!known.has(item.key) || keys.has(item.key))) throw new HttpError(400, 'The list holds an unknown or repeated column.');
    const key = item.key || `c_${crypto.randomBytes(5).toString('hex')}`;
    keys.add(key);
    // An organisation cannot exist without a name.
    return { key, label, required: key === 'name' || item.required === true, active: key === 'name' || item.active !== false };
  });
  if ([...known].some((key) => !keys.has(key))) throw new HttpError(409, 'The columns were changed by someone else. Reload the page and try again.');
  db.prepare(`INSERT INTO tenant_settings (tenant_id, key, value) VALUES (?, ?, ?)
              ON CONFLICT(tenant_id, key) DO UPDATE SET value = excluded.value`).run(tenantId, SETTING, JSON.stringify(next));
}

module.exports = { allColumns, activeColumns, columnView, saveColumns };
