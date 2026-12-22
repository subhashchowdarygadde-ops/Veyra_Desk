'use strict';
// Additive migrations for existing databases. Every step is idempotent and runs on each start: a column is
// added only when it is missing. No business data is inserted here; tenant configuration is seeded in catalogue.js.
// Columns added after the first release. Applied to existing databases on start-up.
const { ORG_COLUMNS } = require('./schema/org-import');
const MIGRATIONS = [
  ['issues', 'responsible_team_id', 'INTEGER REFERENCES teams(id)'],
  ['issues', 'product_id', 'INTEGER REFERENCES tenant_products(id)'],
  ['issues', 'category_id', 'INTEGER REFERENCES tenant_categories(id)'],
  ['issues', 'subcategory_id', 'INTEGER REFERENCES tenant_subcategories(id)'],
  ['issues', 'subcategory', 'TEXT'],
  ['issues', 'expected_behaviour', 'TEXT'],
  ['issues', 'actual_behaviour', 'TEXT'],
  ['issues', 'environment', 'TEXT'],
  ['issues', 'root_cause', 'TEXT'],
  ['issues', 'investigation_summary', 'TEXT'],
  ['issues', 'resolution_steps', 'TEXT'],
  ['issues', 'final_outcome', 'TEXT'],
  ['issues', 'resolved_by', 'INTEGER'],
  ['issues', 'client_confirmed_at', 'TEXT'],
  ['users', 'all_orgs', 'INTEGER NOT NULL DEFAULT 1'],
  ['users', 'employee_id', 'TEXT'],
  ['users', 'job_title', 'TEXT'],
  // Tenant ownership (Phase 1). Backfilled and enforced by ensureTenancy().
  ['organisations', 'tenant_id', 'TEXT'],
  ['issues', 'tenant_id', 'TEXT'],
  ['comments', 'tenant_id', 'TEXT'],
  ['attachments', 'tenant_id', 'TEXT'],
  ['appreciations', 'tenant_id', 'TEXT'],
  ['notifications', 'tenant_id', 'TEXT'],
  ['employee_milestones', 'tenant_id', 'TEXT'],
  ['audit_log', 'tenant_id', 'TEXT'],
  ['sessions', 'tenant_id', 'TEXT'],
  ...ORG_COLUMNS,
];

function migrate(db) {
  for (const [table, column, type] of MIGRATIONS) {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
    if (!cols.includes(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type};`);
  }
}


module.exports = { migrate, MIGRATIONS };
