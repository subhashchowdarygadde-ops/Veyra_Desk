'use strict';
// Configuration storage: products, categories, subcategories, product-to-category links, teams, team access,
// assignment rules, field settings and the configuration audit trail.
//
// Scope. Every product, category, subcategory and link has an organisation_id:
//   NULL  -> tenant default, inherited by every organisation of the tenant unless it opts out
//   an id -> organisation-specific, which takes precedence over the tenant default with the same record_key
// Teams are tenant-owned. Organisations restrict which teams may handle their tickets, and may add their own
// assignment rules, which take precedence over tenant rules.
//
// Identity. record_key is chosen when a record is created and never changes, so an organisation's override
// and the tenant default it replaces are recognised as the same item. Tickets keep name snapshots (the text
// columns on issues) and reference the record they were raised with, so configuration edits never rewrite them.
const { defaultTenantId } = require('./tenancy');

// Teams, products and categories are never seeded for a new tenant: its administrator creates them.

// Fields that can be configured per tenant or organisation.
const CONFIGURABLE_FIELDS = ['subcategory', 'impact', 'clientRef', 'targetDate'];
// Fields that can never be hidden or made optional: issue processing depends on them.
const CRITICAL_FIELDS = ['title', 'description', 'product', 'category', 'priority'];
// Shown always, but a ticket may stay unassigned, so never mandatory.
const VISIBLE_ONLY_FIELDS = ['responsibleTeam'];

const TEAMS_TABLE = `
CREATE TABLE teams (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id   TEXT NOT NULL REFERENCES tenants(id),
  key         TEXT NOT NULL CHECK (length(trim(key)) BETWEEN 1 AND 60),
  name        TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 80),
  active      INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  created_at  TEXT NOT NULL,
  UNIQUE (tenant_id, key),
  UNIQUE (tenant_id, name COLLATE NOCASE),
  UNIQUE (tenant_id, id)
);`;

// Names and keys are unique once among the tenant defaults and once within each organisation.
function recordTable(name, extraColumns = '', extraConstraints = '') {
  return `
CREATE TABLE IF NOT EXISTS ${name} (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id       TEXT NOT NULL REFERENCES tenants(id),
  organisation_id INTEGER REFERENCES organisations(id),
  record_key      TEXT NOT NULL CHECK (length(trim(record_key)) BETWEEN 1 AND 60),
  name            TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 80),
  active          INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  sort_order      INTEGER NOT NULL DEFAULT 0,${extraColumns}
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  UNIQUE (tenant_id, id)${extraConstraints}
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_${name}_default_key ON ${name}(tenant_id, record_key) WHERE organisation_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_${name}_default_name ON ${name}(tenant_id, name COLLATE NOCASE) WHERE organisation_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_${name}_org_key ON ${name}(tenant_id, organisation_id, record_key) WHERE organisation_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_${name}_org_name ON ${name}(tenant_id, organisation_id, name COLLATE NOCASE) WHERE organisation_id IS NOT NULL;`;
}

const CATALOGUE_SCHEMA = `
CREATE TABLE IF NOT EXISTS teams (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id   TEXT NOT NULL REFERENCES tenants(id),
  key         TEXT NOT NULL CHECK (length(trim(key)) BETWEEN 1 AND 60),
  name        TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 80),
  active      INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  created_at  TEXT NOT NULL,
  UNIQUE (tenant_id, key),
  UNIQUE (tenant_id, name COLLATE NOCASE),
  UNIQUE (tenant_id, id)
);
${recordTable('tenant_products')}
${recordTable('tenant_categories')}
${recordTable('tenant_subcategories',
  `\n  category_id     INTEGER NOT NULL,`,
  `,\n  FOREIGN KEY (tenant_id, category_id) REFERENCES tenant_categories(tenant_id, id)`)}
CREATE UNIQUE INDEX IF NOT EXISTS uq_subcat_default_key ON tenant_subcategories(tenant_id, category_id, record_key) WHERE organisation_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_subcat_org_key ON tenant_subcategories(tenant_id, organisation_id, category_id, record_key) WHERE organisation_id IS NOT NULL;

-- Which categories a product offers, at tenant or organisation scope.
CREATE TABLE IF NOT EXISTS product_categories (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id       TEXT NOT NULL REFERENCES tenants(id),
  organisation_id INTEGER REFERENCES organisations(id),
  product_id      INTEGER NOT NULL,
  category_id     INTEGER NOT NULL,
  active          INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  created_at      TEXT NOT NULL,
  FOREIGN KEY (tenant_id, product_id) REFERENCES tenant_products(tenant_id, id),
  FOREIGN KEY (tenant_id, category_id) REFERENCES tenant_categories(tenant_id, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_pc_default ON product_categories(tenant_id, product_id, category_id) WHERE organisation_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_pc_org ON product_categories(tenant_id, organisation_id, product_id, category_id) WHERE organisation_id IS NOT NULL;

-- Organisation settings. A row is optional: without one the defaults below apply.
CREATE TABLE IF NOT EXISTS organisation_settings (
  organisation_id  INTEGER PRIMARY KEY REFERENCES organisations(id),
  tenant_id        TEXT NOT NULL REFERENCES tenants(id),
  inherit_defaults INTEGER NOT NULL DEFAULT 1 CHECK (inherit_defaults IN (0,1)),
  restrict_teams   INTEGER NOT NULL DEFAULT 0 CHECK (restrict_teams IN (0,1)),
  updated_at       TEXT NOT NULL,
  UNIQUE (tenant_id, organisation_id)
);

-- The teams an organisation may be handled by, used when restrict_teams = 1.
CREATE TABLE IF NOT EXISTS organisation_team_access (
  tenant_id       TEXT NOT NULL REFERENCES tenants(id),
  organisation_id INTEGER NOT NULL REFERENCES organisations(id),
  team_id         INTEGER NOT NULL,
  granted_at      TEXT NOT NULL,
  PRIMARY KEY (organisation_id, team_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES teams(tenant_id, id)
);

-- Automatic team suggestions. A NULL product_key or category_key matches any value.
CREATE TABLE IF NOT EXISTS assignment_rules (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id       TEXT NOT NULL REFERENCES tenants(id),
  organisation_id INTEGER REFERENCES organisations(id),
  product_key     TEXT,
  category_key    TEXT,
  team_id         INTEGER NOT NULL,
  active          INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  FOREIGN KEY (tenant_id, team_id) REFERENCES teams(tenant_id, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_assignment_rules ON assignment_rules(
  tenant_id, IFNULL(organisation_id, 0), IFNULL(product_key, ''), IFNULL(category_key, '')) WHERE active = 1;

-- Field visibility and mandatory settings. A NULL organisation_id is the tenant default.
CREATE TABLE IF NOT EXISTS field_settings (
  tenant_id       TEXT NOT NULL REFERENCES tenants(id),
  organisation_id INTEGER REFERENCES organisations(id),
  field_key       TEXT NOT NULL,
  visible         INTEGER NOT NULL DEFAULT 1 CHECK (visible IN (0,1)),
  mandatory       INTEGER NOT NULL DEFAULT 0 CHECK (mandatory IN (0,1)),
  updated_at      TEXT NOT NULL,
  CHECK (visible = 1 OR mandatory = 0)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_field_settings ON field_settings(tenant_id, IFNULL(organisation_id, 0), field_key);

-- Configuration history. Separate from audit_log, which records ticket activity.
CREATE TABLE IF NOT EXISTS configuration_audit (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id       TEXT NOT NULL REFERENCES tenants(id),
  organisation_id INTEGER,
  entity          TEXT NOT NULL,
  entity_key      TEXT,
  action          TEXT NOT NULL,
  field           TEXT,
  old_value       TEXT,
  new_value       TEXT,
  actor_id        INTEGER REFERENCES users(id),
  actor_name      TEXT NOT NULL,
  ip              TEXT,
  at              TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_config_audit_tenant ON configuration_audit(tenant_id, id);
-- One row per explicit legacy pilot seed run. UNIQUE per tenant and seed: the seed can be applied once.
CREATE TABLE IF NOT EXISTS legacy_seed_runs (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id    TEXT NOT NULL REFERENCES tenants(id),
  seed_id      TEXT NOT NULL,
  operator     TEXT NOT NULL,
  approval_ref TEXT NOT NULL,
  host         TEXT,
  backup_path  TEXT,
  run_at       TEXT NOT NULL,
  changes      TEXT NOT NULL,
  UNIQUE (tenant_id, seed_id)
);

-- Organisation overrides (sparse). A row holds only the fields an organisation has changed. A NULL field inherits
-- the tenant default, and restoring the default deletes the row. Tickets reference the tenant record itself, so
-- removing a row never touches a ticket.
CREATE TABLE IF NOT EXISTS configuration_overrides (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id       TEXT NOT NULL REFERENCES tenants(id),
  organisation_id INTEGER NOT NULL REFERENCES organisations(id),
  entity          TEXT NOT NULL CHECK (entity IN ('product','category','subcategory')),
  target_id       INTEGER NOT NULL,
  name            TEXT CHECK (name IS NULL OR length(trim(name)) BETWEEN 1 AND 80),
  active          INTEGER CHECK (active IS NULL OR active IN (0,1)),
  created_by      INTEGER REFERENCES users(id),
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  CHECK (name IS NOT NULL OR active IS NOT NULL),
  UNIQUE (tenant_id, organisation_id, entity, target_id)
);
CREATE INDEX IF NOT EXISTS idx_config_overrides_org ON configuration_overrides(tenant_id, organisation_id, entity);

-- One row per subcategory move. The subcategory keeps its id, so existing tickets still point at it, and each
-- ticket keeps the category it was raised with.
CREATE TABLE IF NOT EXISTS subcategory_moves (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id        TEXT NOT NULL REFERENCES tenants(id),
  subcategory_id   INTEGER NOT NULL REFERENCES tenant_subcategories(id),
  from_category_id INTEGER NOT NULL REFERENCES tenant_categories(id),
  to_category_id   INTEGER NOT NULL REFERENCES tenant_categories(id),
  actor_id         INTEGER REFERENCES users(id),
  actor_name       TEXT NOT NULL,
  at               TEXT NOT NULL,
  CHECK (from_category_id <> to_category_id)
);
CREATE INDEX IF NOT EXISTS idx_subcategory_moves ON subcategory_moves(subcategory_id, id);
`;

// Rules that the composite keys cannot express: scope, tenant and critical-field protection.
const CATALOGUE_TRIGGERS = `
DROP TRIGGER IF EXISTS trg_products_scope_insert;
CREATE TRIGGER trg_products_scope_insert BEFORE INSERT ON tenant_products
WHEN NEW.organisation_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM organisations o WHERE o.id = NEW.organisation_id AND o.tenant_id = NEW.tenant_id)
BEGIN SELECT RAISE(ABORT, 'organisation must belong to the tenant'); END;

DROP TRIGGER IF EXISTS trg_categories_scope_insert;
CREATE TRIGGER trg_categories_scope_insert BEFORE INSERT ON tenant_categories
WHEN NEW.organisation_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM organisations o WHERE o.id = NEW.organisation_id AND o.tenant_id = NEW.tenant_id)
BEGIN SELECT RAISE(ABORT, 'organisation must belong to the tenant'); END;

-- A subcategory may use a tenant category, or the category of its own organisation.
DROP TRIGGER IF EXISTS trg_subcategories_scope_insert;
CREATE TRIGGER trg_subcategories_scope_insert BEFORE INSERT ON tenant_subcategories
WHEN (NEW.organisation_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM organisations o WHERE o.id = NEW.organisation_id AND o.tenant_id = NEW.tenant_id))
  OR NOT EXISTS (SELECT 1 FROM tenant_categories c WHERE c.id = NEW.category_id AND (c.organisation_id IS NULL OR c.organisation_id IS NEW.organisation_id))
BEGIN SELECT RAISE(ABORT, 'subcategory scope must match its category'); END;

-- A link is only valid when both ends are visible in the same scope: tenant defaults, or that organisation.
DROP TRIGGER IF EXISTS trg_product_categories_scope_insert;
CREATE TRIGGER trg_product_categories_scope_insert BEFORE INSERT ON product_categories
WHEN NOT EXISTS (SELECT 1 FROM tenant_products p WHERE p.id = NEW.product_id AND (p.organisation_id IS NULL OR p.organisation_id IS NEW.organisation_id))
  OR NOT EXISTS (SELECT 1 FROM tenant_categories c WHERE c.id = NEW.category_id AND (c.organisation_id IS NULL OR c.organisation_id IS NEW.organisation_id))
  OR (NEW.organisation_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM organisations o WHERE o.id = NEW.organisation_id AND o.tenant_id = NEW.tenant_id))
BEGIN SELECT RAISE(ABORT, 'product category link must stay within one scope'); END;

DROP TRIGGER IF EXISTS trg_org_settings_tenant_insert;
CREATE TRIGGER trg_org_settings_tenant_insert BEFORE INSERT ON organisation_settings
WHEN NOT EXISTS (SELECT 1 FROM organisations o WHERE o.id = NEW.organisation_id AND o.tenant_id = NEW.tenant_id)
BEGIN SELECT RAISE(ABORT, 'organisation settings must match the organisation tenant'); END;

DROP TRIGGER IF EXISTS trg_org_team_access_insert;
CREATE TRIGGER trg_org_team_access_insert BEFORE INSERT ON organisation_team_access
WHEN NOT EXISTS (SELECT 1 FROM organisations o WHERE o.id = NEW.organisation_id AND o.tenant_id = NEW.tenant_id)
BEGIN SELECT RAISE(ABORT, 'organisation team access must match the organisation tenant'); END;

DROP TRIGGER IF EXISTS trg_assignment_rules_scope_insert;
CREATE TRIGGER trg_assignment_rules_scope_insert BEFORE INSERT ON assignment_rules
WHEN NEW.organisation_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM organisations o WHERE o.id = NEW.organisation_id AND o.tenant_id = NEW.tenant_id)
BEGIN SELECT RAISE(ABORT, 'rule organisation must belong to the tenant'); END;

DROP TRIGGER IF EXISTS trg_field_settings_scope_insert;
CREATE TRIGGER trg_field_settings_scope_insert BEFORE INSERT ON field_settings
WHEN (NEW.organisation_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM organisations o WHERE o.id = NEW.organisation_id AND o.tenant_id = NEW.tenant_id))
  OR NEW.field_key NOT IN ('subcategory','impact','clientRef','targetDate','title','description','product','category','priority','responsibleTeam')
BEGIN SELECT RAISE(ABORT, 'unknown field or field scope'); END;

DROP TRIGGER IF EXISTS trg_field_settings_critical_insert;
CREATE TRIGGER trg_field_settings_critical_insert BEFORE INSERT ON field_settings
WHEN NEW.field_key IN ('title','description','product','category','priority') AND (NEW.visible = 0 OR NEW.mandatory = 0)
BEGIN SELECT RAISE(ABORT, 'system-critical fields must stay visible and mandatory'); END;

DROP TRIGGER IF EXISTS trg_field_settings_critical_update;
CREATE TRIGGER trg_field_settings_critical_update BEFORE UPDATE ON field_settings
WHEN NEW.field_key IN ('title','description','product','category','priority') AND (NEW.visible = 0 OR NEW.mandatory = 0)
BEGIN SELECT RAISE(ABORT, 'system-critical fields must stay visible and mandatory'); END;

-- Tickets: their configuration must belong to the ticket's tenant and be visible to its organisation.
DROP TRIGGER IF EXISTS trg_issues_catalogue_insert;
CREATE TRIGGER trg_issues_catalogue_insert BEFORE INSERT ON issues
WHEN (NEW.product_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM tenant_products p WHERE p.id = NEW.product_id AND p.tenant_id = NEW.tenant_id AND (p.organisation_id IS NULL OR p.organisation_id = NEW.org_id)))
  OR (NEW.category_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM tenant_categories c WHERE c.id = NEW.category_id AND c.tenant_id = NEW.tenant_id AND (c.organisation_id IS NULL OR c.organisation_id = NEW.org_id)))
  OR (NEW.subcategory_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM tenant_subcategories s WHERE s.id = NEW.subcategory_id AND s.tenant_id = NEW.tenant_id AND (s.organisation_id IS NULL OR s.organisation_id = NEW.org_id)))
BEGIN SELECT RAISE(ABORT, 'ticket configuration must belong to the ticket tenant and organisation'); END;

DROP TRIGGER IF EXISTS trg_issues_catalogue_update;
CREATE TRIGGER trg_issues_catalogue_update BEFORE UPDATE OF product_id, category_id, subcategory_id, tenant_id, org_id ON issues
WHEN (NEW.product_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM tenant_products p WHERE p.id = NEW.product_id AND p.tenant_id = NEW.tenant_id AND (p.organisation_id IS NULL OR p.organisation_id = NEW.org_id)))
  OR (NEW.category_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM tenant_categories c WHERE c.id = NEW.category_id AND c.tenant_id = NEW.tenant_id AND (c.organisation_id IS NULL OR c.organisation_id = NEW.org_id)))
  OR (NEW.subcategory_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM tenant_subcategories s WHERE s.id = NEW.subcategory_id AND s.tenant_id = NEW.tenant_id AND (s.organisation_id IS NULL OR s.organisation_id = NEW.org_id)))
BEGIN SELECT RAISE(ABORT, 'ticket configuration must belong to the ticket tenant and organisation'); END;

DROP TRIGGER IF EXISTS trg_team_memberships_tenant_insert;
CREATE TRIGGER trg_team_memberships_tenant_insert BEFORE INSERT ON team_memberships
WHEN NOT EXISTS (SELECT 1 FROM teams t JOIN tenant_memberships m ON m.tenant_id = t.tenant_id
                  WHERE t.id = NEW.team_id AND m.user_id = NEW.user_id)
BEGIN SELECT RAISE(ABORT, 'team must belong to a tenant the person is a member of'); END;

DROP TRIGGER IF EXISTS trg_team_managers_tenant_insert;
CREATE TRIGGER trg_team_managers_tenant_insert BEFORE INSERT ON team_managers
WHEN NOT EXISTS (SELECT 1 FROM teams t JOIN tenant_memberships m ON m.tenant_id = t.tenant_id
                  WHERE t.id = NEW.team_id AND m.user_id = NEW.user_id)
BEGIN SELECT RAISE(ABORT, 'team manager must belong to the team tenant'); END;

-- An override must target a tenant default of the same tenant, for an organisation of that tenant.
DROP TRIGGER IF EXISTS trg_overrides_target_insert;
CREATE TRIGGER trg_overrides_target_insert BEFORE INSERT ON configuration_overrides
WHEN NOT EXISTS (SELECT 1 FROM organisations o WHERE o.id = NEW.organisation_id AND o.tenant_id = NEW.tenant_id)
  OR NOT (
    (NEW.entity = 'product' AND EXISTS (SELECT 1 FROM tenant_products p WHERE p.id = NEW.target_id AND p.tenant_id = NEW.tenant_id AND p.organisation_id IS NULL))
    OR (NEW.entity = 'category' AND EXISTS (SELECT 1 FROM tenant_categories c WHERE c.id = NEW.target_id AND c.tenant_id = NEW.tenant_id AND c.organisation_id IS NULL))
    OR (NEW.entity = 'subcategory' AND EXISTS (SELECT 1 FROM tenant_subcategories s WHERE s.id = NEW.target_id AND s.tenant_id = NEW.tenant_id AND s.organisation_id IS NULL))
  )
BEGIN SELECT RAISE(ABORT, 'an override must target a tenant default of the same tenant'); END;

-- A moved subcategory's new parent must be in its own tenant and scope.
DROP TRIGGER IF EXISTS trg_subcategories_move_check;
CREATE TRIGGER trg_subcategories_move_check BEFORE UPDATE OF category_id ON tenant_subcategories
WHEN NOT EXISTS (SELECT 1 FROM tenant_categories c WHERE c.id = NEW.category_id AND c.tenant_id = NEW.tenant_id AND (c.organisation_id IS NULL OR c.organisation_id IS NEW.organisation_id))
BEGIN SELECT RAISE(ABORT, 'a subcategory must stay under a category of its own tenant and scope'); END;
`;

const now = () => new Date().toISOString();

// A stable identifier from a display name: lower case, words joined by hyphens.
function keyFromName(name) {
  return String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'item';
}

// Rebuilds the teams table from the pre-tenant shape, keeping every id, so memberships, managers and ticket
// team ids stay valid. Foreign-key checks are off for the copy only, and the result is verified before use.
function rebuildTeams(db, tenantId) {
  if (db.prepare('PRAGMA table_info(teams)').all().some((c) => c.name === 'tenant_id')) return false;
  db.exec('PRAGMA foreign_keys = OFF;');
  try {
    db.exec('BEGIN IMMEDIATE');
    try {
      // SQLite refuses to rename a table while a trigger refers to a missing one. ensureIssueTeams (rbac.js)
      // recreates these straight after the rebuild.
      db.exec('DROP TRIGGER IF EXISTS issues_team_after_insert; DROP TRIGGER IF EXISTS issues_team_after_update;');
      db.exec(TEAMS_TABLE.replace('CREATE TABLE teams', 'CREATE TABLE teams_new'));
      db.prepare('INSERT INTO teams_new (id, tenant_id, key, name, active, created_at) SELECT id, ?, key, name, active, created_at FROM teams ORDER BY id')
        .run(tenantId);
      db.exec('DROP TABLE teams');
      db.exec('ALTER TABLE teams_new RENAME TO teams');
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  } finally {
    db.exec('PRAGMA foreign_keys = ON;');
  }
  const broken = db.prepare('PRAGMA foreign_key_check').all();
  if (broken.length) throw new Error(`Team rebuild left ${broken.length} broken reference(s); restore from backup.`);
  return true;
}

// Writes starter records (teams, products, categories) for one tenant and links every product to every category.
// Used only for the legacy pilot and the demo workspace, never for a new tenant.
function seedRecords(db, tenantId, { teams = [], products = [], categories = [] }, at) {
  for (const name of teams) {
    db.prepare('INSERT OR IGNORE INTO teams (tenant_id, key, name, active, created_at) VALUES (?,?,?,1,?)').run(tenantId, keyFromName(name), name, at);
  }
  products.forEach((name, i) => db.prepare(
    `INSERT INTO tenant_products (tenant_id, organisation_id, record_key, name, active, sort_order, created_at, updated_at)
     VALUES (?, NULL, ?, ?, 1, ?, ?, ?)`
  ).run(tenantId, keyFromName(name), name, i, at, at));
  categories.forEach((name, i) => db.prepare(
    `INSERT INTO tenant_categories (tenant_id, organisation_id, record_key, name, active, sort_order, created_at, updated_at)
     VALUES (?, NULL, ?, ?, 1, ?, ?, ?)`
  ).run(tenantId, keyFromName(name), name, i, at, at));
  db.prepare(`INSERT INTO product_categories (tenant_id, organisation_id, product_id, category_id, active, created_at)
              SELECT p.tenant_id, NULL, p.id, c.id, 1, ? FROM tenant_products p JOIN tenant_categories c ON c.tenant_id = p.tenant_id
               WHERE p.tenant_id = ? AND p.organisation_id IS NULL AND c.organisation_id IS NULL`).run(at, tenantId);
}

// Start-up step (schema only): rebuilds the team table if needed, installs the triggers, links existing tickets to
// configuration records that already exist by name, and verifies the result. It never creates configuration:
// legacy pilot seeding is an explicit operation (server/db/legacy-pilot-seed.js), never part of start-up.
function ensureCatalogue(db) {
  rebuildTeams(db, defaultTenantId(db));
  db.exec(CATALOGUE_TRIGGERS);
  // Link tickets whose configuration id is still unknown. Name snapshots are never changed here.
  db.exec(`
    UPDATE issues SET product_id = (SELECT p.id FROM tenant_products p WHERE p.tenant_id = issues.tenant_id AND p.organisation_id IS NULL AND p.name = issues.product COLLATE NOCASE)
     WHERE product_id IS NULL;
    UPDATE issues SET category_id = (SELECT c.id FROM tenant_categories c WHERE c.tenant_id = issues.tenant_id AND c.organisation_id IS NULL AND c.name = issues.category COLLATE NOCASE)
     WHERE category_id IS NULL;
  `);
  const bad = db.prepare(`SELECT COUNT(*) AS n FROM issues i WHERE
      (i.product_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM tenant_products p WHERE p.id = i.product_id AND p.tenant_id = i.tenant_id AND (p.organisation_id IS NULL OR p.organisation_id = i.org_id)))
   OR (i.category_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM tenant_categories c WHERE c.id = i.category_id AND c.tenant_id = i.tenant_id AND (c.organisation_id IS NULL OR c.organisation_id = i.org_id)))`).get().n;
  if (bad) throw new Error(`Catalogue migration left ${bad} ticket(s) pointing at configuration outside their organisation.`);
}

module.exports = {
  seedRecords, CONFIGURABLE_FIELDS, CRITICAL_FIELDS, VISIBLE_ONLY_FIELDS, CATALOGUE_SCHEMA, CATALOGUE_TRIGGERS,
  ensureCatalogue, rebuildTeams, keyFromName,
};
