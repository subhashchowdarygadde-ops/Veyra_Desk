'use strict';
// Tenancy foundation (Phase 1): tenants, memberships, plans and entitlements, tenant settings and
// workflow overrides. One shared database; every tenant-owned row carries tenant_id, and triggers
// refuse rows whose tenant does not match their parent.
//
// Migration: the first tenant is created on first start, and every existing row is assigned to it. A database
// that already holds organisations is the original pilot and keeps its name and data; a fresh install gets a
// neutral, empty workspace. New tenants never inherit pilot data (see db/legacy/pilot.js).
const crypto = require('node:crypto');
const { PILOT_TENANT } = require('./legacy/pilot');

// Tables created on every start (idempotent). Referenced by database.js.
const TENANCY_SCHEMA = `
CREATE TABLE IF NOT EXISTS tenants (
  id          TEXT PRIMARY KEY,
  slug        TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name        TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('trial','active','suspended','closed')),
  created_at  TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS tenant_memberships (
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  tenant_id   TEXT NOT NULL REFERENCES tenants(id),
  status      TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended')),
  created_at  TEXT NOT NULL,
  PRIMARY KEY (user_id, tenant_id)
);
CREATE INDEX IF NOT EXISTS idx_memberships_tenant ON tenant_memberships(tenant_id);
CREATE TABLE IF NOT EXISTS plans (
  id           TEXT PRIMARY KEY,
  name         TEXT NOT NULL,
  description  TEXT NOT NULL DEFAULT '',
  active       INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS plan_entitlements (
  plan_id  TEXT NOT NULL REFERENCES plans(id) ON DELETE CASCADE,
  key      TEXT NOT NULL,
  value    TEXT NOT NULL,
  PRIMARY KEY (plan_id, key)
);
CREATE TABLE IF NOT EXISTS tenant_subscriptions (
  tenant_id   TEXT PRIMARY KEY REFERENCES tenants(id),
  plan_id     TEXT NOT NULL REFERENCES plans(id),
  status      TEXT NOT NULL CHECK (status IN ('trial','active','past_due','suspended','cancelled')),
  started_at  TEXT NOT NULL,
  ends_at     TEXT,
  updated_at  TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS tenant_entitlement_overrides (
  tenant_id  TEXT NOT NULL REFERENCES tenants(id),
  key        TEXT NOT NULL,
  value      TEXT NOT NULL,
  PRIMARY KEY (tenant_id, key)
);
CREATE TABLE IF NOT EXISTS tenant_settings (
  tenant_id  TEXT NOT NULL REFERENCES tenants(id),
  key        TEXT NOT NULL,
  value      TEXT NOT NULL,
  PRIMARY KEY (tenant_id, key)
);
CREATE TABLE IF NOT EXISTS tenant_workflows (
  tenant_id   TEXT PRIMARY KEY REFERENCES tenants(id),
  definition  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
`;

// Pilot plan: every feature on, generous limits. Real plans are set by platform administration later.
const PILOT_PLAN = {
  id: 'pilot',
  name: 'Pilot',
  description: 'Pilot tenant with every feature enabled.',
  entitlements: {
    'users.max': '500',
    'organisations.max': '500',
    'feature.milestones': 'true',
    'feature.recognition': 'true',
    'feature.reporting_export': 'true',
  },
};

// Tenant-owned tables whose rows must all carry a tenant after migration.
const TENANT_OWNED = ['organisations', 'issues', 'comments', 'attachments', 'appreciations', 'notifications', 'employee_milestones'];

// Triggers: a row's tenant must match its parent. Installed after the backfill so existing rows pass.
const TRIGGERS = `
CREATE TRIGGER IF NOT EXISTS trg_organisations_tenant_required BEFORE INSERT ON organisations
WHEN NEW.tenant_id IS NULL
BEGIN SELECT RAISE(ABORT, 'organisation needs a tenant'); END;

CREATE TRIGGER IF NOT EXISTS trg_issues_tenant_insert BEFORE INSERT ON issues
WHEN NEW.tenant_id IS NULL OR NEW.tenant_id IS NOT (SELECT o.tenant_id FROM organisations o WHERE o.id = NEW.org_id)
BEGIN SELECT RAISE(ABORT, 'issue tenant must match its organisation'); END;

CREATE TRIGGER IF NOT EXISTS trg_issues_tenant_update BEFORE UPDATE OF org_id, tenant_id ON issues
WHEN NEW.tenant_id IS NULL OR NEW.tenant_id IS NOT (SELECT o.tenant_id FROM organisations o WHERE o.id = NEW.org_id)
BEGIN SELECT RAISE(ABORT, 'issue tenant must match its organisation'); END;

CREATE TRIGGER IF NOT EXISTS trg_comments_tenant_insert BEFORE INSERT ON comments
WHEN NEW.tenant_id IS NULL OR NEW.tenant_id IS NOT (SELECT i.tenant_id FROM issues i WHERE i.id = NEW.issue_id)
BEGIN SELECT RAISE(ABORT, 'comment tenant must match its issue'); END;

CREATE TRIGGER IF NOT EXISTS trg_attachments_tenant_insert BEFORE INSERT ON attachments
WHEN NEW.tenant_id IS NULL OR NEW.tenant_id IS NOT (SELECT i.tenant_id FROM issues i WHERE i.id = NEW.issue_id)
BEGIN SELECT RAISE(ABORT, 'attachment tenant must match its issue'); END;

CREATE TRIGGER IF NOT EXISTS trg_appreciations_tenant_insert BEFORE INSERT ON appreciations
WHEN NEW.tenant_id IS NULL OR NEW.tenant_id IS NOT (SELECT i.tenant_id FROM issues i WHERE i.id = NEW.issue_id)
BEGIN SELECT RAISE(ABORT, 'appreciation tenant must match its issue'); END;

CREATE TRIGGER IF NOT EXISTS trg_notifications_tenant_insert BEFORE INSERT ON notifications
WHEN NEW.tenant_id IS NULL OR NOT EXISTS (SELECT 1 FROM tenant_memberships m WHERE m.user_id = NEW.user_id AND m.tenant_id = NEW.tenant_id)
BEGIN SELECT RAISE(ABORT, 'notification recipient must belong to the tenant'); END;

CREATE TRIGGER IF NOT EXISTS trg_milestones_tenant_insert BEFORE INSERT ON employee_milestones
WHEN NEW.tenant_id IS NULL OR NOT EXISTS (SELECT 1 FROM tenant_memberships m WHERE m.user_id = NEW.employee_id AND m.tenant_id = NEW.tenant_id)
BEGIN SELECT RAISE(ABORT, 'milestone owner must belong to the tenant'); END;

CREATE TRIGGER IF NOT EXISTS trg_org_access_tenant_insert BEFORE INSERT ON org_access
WHEN NOT EXISTS (SELECT 1 FROM tenant_memberships m JOIN organisations o ON o.tenant_id = m.tenant_id WHERE m.user_id = NEW.user_id AND o.id = NEW.org_id)
BEGIN SELECT RAISE(ABORT, 'organisation access must be within the user tenant'); END;
`;

const now = () => new Date().toISOString();
const newTenantId = () => 't_' + crypto.randomBytes(6).toString('hex');

function ensurePlans(db) {
  db.prepare('INSERT OR IGNORE INTO plans (id, name, description, active) VALUES (?,?,?,1)').run(PILOT_PLAN.id, PILOT_PLAN.name, PILOT_PLAN.description);
  for (const [key, value] of Object.entries(PILOT_PLAN.entitlements)) {
    db.prepare('INSERT OR IGNORE INTO plan_entitlements (plan_id, key, value) VALUES (?,?,?)').run(PILOT_PLAN.id, key, value);
  }
}

// Returns the id of the first tenant. Creates it when none exists: the pilot when organisations already exist
// (an upgrade), otherwise a neutral workspace.
function ensureTenant(db, at) {
  const existing = db.prepare('SELECT id FROM tenants ORDER BY created_at, id LIMIT 1').get();
  if (existing) return existing.id;
  const id = newTenantId();
  const upgrade = db.prepare('SELECT 1 FROM organisations LIMIT 1').get();
  const { slug, name } = upgrade ? PILOT_TENANT : { slug: 'default', name: 'Default workspace' };
  db.prepare('INSERT INTO tenants (id, slug, name, status, created_at) VALUES (?,?,?,?,?)').run(id, slug, name, 'active', at);
  return id;
}

// Decision C1, one time only. Before C1, administrators and staff flagged all_orgs saw every organisation
// of their tenant implicitly. Those users now get one explicit org_access row per organisation, so their
// visibility is unchanged, and the legacy flag is cleared. The marker in settings stops this from running
// again, so a later revocation is never undone on restart. The triggers are already installed, so the new
// rows are checked against tenant membership as well.
function migrateExplicitOrgAccess(db, at) {
  if (db.prepare("SELECT 1 FROM settings WHERE key = 'access.explicit_org_grants'").get()) return;
  db.prepare(`INSERT OR IGNORE INTO org_access (user_id, org_id)
              SELECT DISTINCT u.id, o.id FROM users u
                JOIN tenant_memberships m ON m.user_id = u.id
                JOIN organisations o ON o.tenant_id = m.tenant_id
               WHERE u.role != 'client' AND (u.role = 'administrator' OR u.all_orgs = 1)`).run();
  db.prepare("UPDATE users SET all_orgs = 0 WHERE role != 'client'").run();
  db.prepare("INSERT INTO settings (key, value, updated_at) VALUES ('access.explicit_org_grants', 'v1', ?)").run(at);
}

// Idempotent: safe on every start. Backfills, then installs the triggers, then verifies.
function ensureTenancy(db) {
  const at = now();
  const tenantId = ensureTenant(db, at);
  ensurePlans(db);
  db.prepare(`INSERT OR IGNORE INTO tenant_subscriptions (tenant_id, plan_id, status, started_at, updated_at)
              SELECT id, ?, 'active', ?, ? FROM tenants`).run(PILOT_PLAN.id, at, at);
  db.prepare(`INSERT OR IGNORE INTO tenant_settings (tenant_id, key, value) SELECT id, 'terminology.product', '"Product"' FROM tenants`).run();

  // Backfill, parents before children.
  db.prepare('UPDATE organisations SET tenant_id = ? WHERE tenant_id IS NULL').run(tenantId);
  db.prepare(`INSERT OR IGNORE INTO tenant_memberships (user_id, tenant_id, status, created_at)
              SELECT u.id, COALESCE((SELECT o.tenant_id FROM organisations o WHERE o.id = u.org_id), ?), 'active', ? FROM users u`).run(tenantId, at);
  db.prepare('UPDATE issues SET tenant_id = (SELECT o.tenant_id FROM organisations o WHERE o.id = issues.org_id) WHERE tenant_id IS NULL').run();
  db.prepare('UPDATE comments SET tenant_id = (SELECT i.tenant_id FROM issues i WHERE i.id = comments.issue_id) WHERE tenant_id IS NULL').run();
  db.prepare('UPDATE attachments SET tenant_id = (SELECT i.tenant_id FROM issues i WHERE i.id = attachments.issue_id) WHERE tenant_id IS NULL').run();
  db.prepare('UPDATE appreciations SET tenant_id = (SELECT i.tenant_id FROM issues i WHERE i.id = appreciations.issue_id) WHERE tenant_id IS NULL').run();
  db.prepare(`UPDATE notifications SET tenant_id = (SELECT m.tenant_id FROM tenant_memberships m WHERE m.user_id = notifications.user_id ORDER BY m.created_at LIMIT 1)
              WHERE tenant_id IS NULL`).run();
  db.prepare(`UPDATE employee_milestones SET tenant_id = (SELECT m.tenant_id FROM tenant_memberships m WHERE m.user_id = employee_milestones.employee_id ORDER BY m.created_at LIMIT 1)
              WHERE tenant_id IS NULL`).run();
  db.prepare(`UPDATE sessions SET tenant_id = (SELECT m.tenant_id FROM tenant_memberships m WHERE m.user_id = sessions.user_id ORDER BY m.created_at LIMIT 1)
              WHERE tenant_id IS NULL`).run();
  db.prepare(`UPDATE audit_log SET tenant_id = (SELECT m.tenant_id FROM tenant_memberships m WHERE m.user_id = audit_log.actor_id ORDER BY m.created_at LIMIT 1)
              WHERE tenant_id IS NULL AND actor_id IS NOT NULL`).run();
  // Failed sign-ins recorded before the tenant rule: attribute them to the account's tenant. An unknown
  // username has no tenant and stays unassigned (a platform-level event).
  db.prepare(`UPDATE audit_log SET tenant_id = (SELECT m.tenant_id FROM tenant_memberships m WHERE m.user_id = CAST(audit_log.entity_id AS INTEGER) ORDER BY m.created_at LIMIT 1)
              WHERE tenant_id IS NULL AND action = 'auth.login_failed' AND entity = 'user' AND entity_id IS NOT NULL`).run();

  db.exec(TRIGGERS);
  migrateExplicitOrgAccess(db, at);

  // Verify: no tenant-owned row may be left without a tenant. Fails loudly rather than leaking rows.
  for (const table of TENANT_OWNED) {
    const { n } = db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE tenant_id IS NULL`).get();
    if (n) throw new Error(`Tenancy migration left ${n} row(s) in ${table} without a tenant.`);
  }
  return tenantId;
}

// The tenant that new platform-level records belong to during Phase 1 (the pilot).
function defaultTenantId(db) {
  const row = db.prepare('SELECT id FROM tenants ORDER BY created_at, id LIMIT 1').get();
  if (!row) throw new Error('No tenant exists. Run ensureTenancy first.');
  return row.id;
}

module.exports = { TENANCY_SCHEMA, TENANT_OWNED, ensureTenancy, defaultTenantId, newTenantId, PILOT_PLAN };
