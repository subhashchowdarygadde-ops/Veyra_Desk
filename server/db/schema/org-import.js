'use strict';
// Bulk organisation onboarding. Additive only: new columns on organisations (contact and status details) and two
// import tables. Nothing existing is rewritten. Every row carries tenant_id and is queried only with it.
const ORG_IMPORT_TABLES = ['org_import_rows', 'org_import_jobs'];
// cells: the uploaded values as text, kept so that a different column mapping can be applied later.
// overrides: corrections made by the administrator, kept across remapping and revalidation.
// data: the effective values (cells through the mapping, then overrides), for display.

const ORG_COLUMNS = [
  ['organisations', 'code', 'TEXT'],
  ['organisations', 'contact_name', 'TEXT'],
  ['organisations', 'contact_email', 'TEXT'],
  ['organisations', 'contact_phone', 'TEXT'],
  ['organisations', 'address', 'TEXT'],
  ['organisations', 'status', "TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive'))"],
  ['organisations', 'notes', 'TEXT'],
  // Values of the workspace's own import columns, as JSON { columnKey: text }.
  ['organisations', 'custom_fields', 'TEXT'],
];

const ORG_IMPORT_DDL = `
CREATE TABLE IF NOT EXISTS org_import_jobs (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id       TEXT NOT NULL REFERENCES tenants(id),
  status          TEXT NOT NULL CHECK (status IN ('mapping','ready','completed','completed_with_errors','cancelled')),
  headers         TEXT NOT NULL DEFAULT '[]',
  mapping         TEXT NOT NULL DEFAULT '{}',
  total_rows      INTEGER NOT NULL DEFAULT 0,
  created_by      INTEGER REFERENCES users(id),
  created_by_name TEXT NOT NULL,
  confirmed_by    INTEGER REFERENCES users(id),
  created_at      TEXT NOT NULL,
  confirmed_at    TEXT
);
CREATE INDEX IF NOT EXISTS idx_org_import_jobs_tenant ON org_import_jobs(tenant_id, created_at);
CREATE TABLE IF NOT EXISTS org_import_rows (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id          INTEGER NOT NULL REFERENCES org_import_jobs(id) ON DELETE CASCADE,
  tenant_id       TEXT NOT NULL REFERENCES tenants(id),
  row_number      INTEGER NOT NULL,
  cells           TEXT NOT NULL DEFAULT '[]',
  overrides       TEXT NOT NULL DEFAULT '{}',
  data            TEXT NOT NULL DEFAULT '{}',
  classification  TEXT NOT NULL CHECK (classification IN ('new','existing','duplicate_in_file','invalid','excluded')),
  messages        TEXT NOT NULL DEFAULT '[]',
  result          TEXT,
  organisation_id INTEGER REFERENCES organisations(id)
);
CREATE INDEX IF NOT EXISTS idx_org_import_rows_job ON org_import_rows(job_id, classification);
`;

// Run after tenancy and the additive column migration, because the index refers to organisations.tenant_id and code.
function ensureOrgImport(db) {
  db.exec(ORG_IMPORT_DDL);
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_organisations_code_tenant ON organisations(tenant_id, code COLLATE NOCASE) WHERE code IS NOT NULL`);
}

module.exports = { ORG_IMPORT_TABLES, ORG_COLUMNS, ORG_IMPORT_DDL, ensureOrgImport };
