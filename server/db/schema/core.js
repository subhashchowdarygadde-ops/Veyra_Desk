'use strict';
// Core schema: tenant-independent application tables (users, issues, comments, attachments, teams and the rest).
// Applied with CREATE TABLE IF NOT EXISTS on every start, so it is safe to run again. The other schemas have
// their own modules: tenancy.js, catalogue.js, rbac.js (roles and memberships), platform-schema.js, and
// migrations.js for columns added after the first release.

const CORE_TABLES = [
  'platform_audit', 'platform_sessions', 'platform_accounts',
  'configuration_overrides', 'subcategory_moves', 'legacy_seed_runs',
  'product_categories', 'tenant_subcategories', 'tenant_categories', 'tenant_products',
  'tenant_workflows', 'tenant_settings', 'tenant_entitlement_overrides', 'tenant_subscriptions', 'plan_entitlements', 'plans',
  'tenant_memberships', 'tenants',
  'user_roles', 'role_permissions', 'role_history', 'membership_history', 'team_managers', 'team_memberships', 'roles', 'teams',
  'issue_collaborators', 'employee_milestones', 'point_ledger', 'appreciations', 'appreciation_categories', 'settings', 'org_access',
  'audit_log', 'notifications', 'attachments', 'status_history', 'comments',
  'issue_links', 'issues', 'sessions', 'templates', 'users', 'organisations',
];

// Tenant-owned tables that earlier releases shared between companies. Their DDL is a function of the
// table name so the one-time rebuild in tenant-scope.js creates exactly the same shape.
function templatesDdl(table) {
  return `CREATE TABLE IF NOT EXISTS ${table} (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id   TEXT NOT NULL REFERENCES tenants(id),
  name        TEXT NOT NULL,
  subject     TEXT NOT NULL,
  body        TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  updated_by  INTEGER REFERENCES users(id),
  UNIQUE (tenant_id, name)
);`;
}

function categoriesDdl(table) {
  return `CREATE TABLE IF NOT EXISTS ${table} (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id    TEXT NOT NULL REFERENCES tenants(id),
  name         TEXT NOT NULL COLLATE NOCASE,
  description  TEXT NOT NULL DEFAULT '',
  points       INTEGER NOT NULL CHECK (points BETWEEN 1 AND 100),
  active       INTEGER NOT NULL DEFAULT 1,
  sort_order   INTEGER NOT NULL DEFAULT 0,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL,
  UNIQUE (tenant_id, name)
);`;
}

const CORE_SCHEMA = `
CREATE TABLE IF NOT EXISTS organisations (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT NOT NULL UNIQUE COLLATE NOCASE,
  created_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  id                   INTEGER PRIMARY KEY AUTOINCREMENT,
  username             TEXT NOT NULL UNIQUE COLLATE NOCASE,
  full_name            TEXT NOT NULL,
  email                TEXT NOT NULL,
  org_id               INTEGER REFERENCES organisations(id),
  role                 TEXT NOT NULL CHECK (role IN ('administrator','team_lead','staff','client')),
  password_hash        TEXT NOT NULL,
  must_change_password INTEGER NOT NULL DEFAULT 0,
  active               INTEGER NOT NULL DEFAULT 1,
  notify_prefs         TEXT NOT NULL DEFAULT '{}',
  created_at           TEXT NOT NULL,
  updated_at           TEXT NOT NULL,
  last_login_at        TEXT,
  CHECK (role <> 'client' OR org_id IS NOT NULL)
);

-- Indexes for the user directory: filters by status and role, sorting by name and email, team and organisation lookups.
CREATE INDEX IF NOT EXISTS idx_users_active_role ON users(active, role);
CREATE INDEX IF NOT EXISTS idx_users_name ON users(full_name COLLATE NOCASE, id);
CREATE INDEX IF NOT EXISTS idx_users_email ON users(email COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS idx_users_org ON users(org_id);

-- Invitation links for new accounts. Only a hash of each token is stored; the link itself is shown once to the
-- administrator. A person has at most one pending invitation (the unique index); accepting or revoking ends it.
CREATE TABLE IF NOT EXISTS user_invitations (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id     TEXT NOT NULL REFERENCES tenants(id),
  user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash    TEXT NOT NULL UNIQUE,
  status        TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','revoked')),
  expires_at    TEXT NOT NULL,
  created_by    INTEGER REFERENCES users(id),
  created_at    TEXT NOT NULL,
  last_sent_at  TEXT NOT NULL,
  sent_count    INTEGER NOT NULL DEFAULT 1 CHECK (sent_count >= 1),
  resolved_at   TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_invitation_pending ON user_invitations(user_id) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_invitations_tenant ON user_invitations(tenant_id, status, id);

-- Bulk onboarding. A job is one uploaded file for one organisation. Each row keeps the raw cells, the normalised
-- editable fields, its classification and its result, so a retry processes only what is still pending.
CREATE TABLE IF NOT EXISTS import_jobs (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id       TEXT NOT NULL REFERENCES tenants(id),
  organisation_id INTEGER NOT NULL REFERENCES organisations(id),
  filename        TEXT NOT NULL,
  kind            TEXT NOT NULL CHECK (kind IN ('csv','xlsx')),
  status          TEXT NOT NULL CHECK (status IN ('mapping','ready','processing','completed','completed_with_errors','failed','cancelled')),
  mapping         TEXT NOT NULL DEFAULT '{}',
  options         TEXT NOT NULL DEFAULT '{}',
  total_rows      INTEGER NOT NULL DEFAULT 0,
  error           TEXT,
  created_by      INTEGER REFERENCES users(id),
  created_by_name TEXT NOT NULL,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  finished_at     TEXT
);
CREATE INDEX IF NOT EXISTS idx_import_jobs_tenant ON import_jobs(tenant_id, id);

CREATE TABLE IF NOT EXISTS import_teams (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id       INTEGER NOT NULL REFERENCES import_jobs(id) ON DELETE CASCADE,
  team_key     TEXT NOT NULL,
  display_name TEXT NOT NULL,
  action       TEXT NOT NULL CHECK (action IN ('use','grant','create','blocked')),
  team_id      INTEGER REFERENCES teams(id),
  approved     INTEGER NOT NULL DEFAULT 1 CHECK (approved IN (0,1)),
  result       TEXT NOT NULL DEFAULT 'pending' CHECK (result IN ('pending','done','failed')),
  UNIQUE (job_id, team_key)
);

CREATE TABLE IF NOT EXISTS import_rows (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id          INTEGER NOT NULL REFERENCES import_jobs(id) ON DELETE CASCADE,
  row_no          INTEGER NOT NULL,
  raw             TEXT NOT NULL,
  data            TEXT NOT NULL DEFAULT '{}',
  username        TEXT,
  classification  TEXT NOT NULL DEFAULT 'pending' CHECK (classification IN ('pending','new','add_org','existing','duplicate','invalid','excluded')),
  messages        TEXT NOT NULL DEFAULT '[]',
  result          TEXT NOT NULL DEFAULT 'pending' CHECK (result IN ('pending','created','joined','skipped','failed')),
  user_id         INTEGER REFERENCES users(id),
  error           TEXT,
  UNIQUE (job_id, row_no)
);
CREATE INDEX IF NOT EXISTS idx_import_rows_result ON import_rows(job_id, result, row_no);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash    TEXT PRIMARY KEY,
  user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  csrf_token    TEXT NOT NULL,
  created_at    TEXT NOT NULL,
  last_seen_at  TEXT NOT NULL,
  expires_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

CREATE TABLE IF NOT EXISTS issues (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  org_id              INTEGER NOT NULL REFERENCES organisations(id),
  client_ref          TEXT,
  title               TEXT NOT NULL,
  description         TEXT NOT NULL,
  product             TEXT NOT NULL,
  category            TEXT NOT NULL,
  priority            TEXT NOT NULL CHECK (priority IN ('Critical','High','Medium','Low')),
  impact              TEXT,
  status              TEXT NOT NULL,
  assignee_id         INTEGER REFERENCES users(id),
  responsible_team    TEXT,
  reported_at         TEXT NOT NULL,
  target_date         TEXT,
  resolution_summary  TEXT,
  created_by          INTEGER NOT NULL REFERENCES users(id),
  created_at          TEXT NOT NULL,
  updated_at          TEXT NOT NULL,
  status_changed_at   TEXT,
  first_response_at   TEXT,
  resolved_at         TEXT,
  closed_at           TEXT,
  reopen_count        INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_issues_org      ON issues(org_id);
CREATE INDEX IF NOT EXISTS idx_issues_status   ON issues(status);
CREATE INDEX IF NOT EXISTS idx_issues_assignee ON issues(assignee_id);
CREATE INDEX IF NOT EXISTS idx_issues_reported ON issues(reported_at);

-- Collaborators work on a ticket alongside its primary assignee (issues.assignee_id).
CREATE TABLE IF NOT EXISTS issue_collaborators (
  issue_id  INTEGER NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
  user_id   INTEGER NOT NULL REFERENCES users(id),
  added_by  INTEGER REFERENCES users(id),
  added_at  TEXT NOT NULL,
  PRIMARY KEY (issue_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_collaborators_user ON issue_collaborators(user_id);

CREATE TABLE IF NOT EXISTS issue_links (
  issue_id         INTEGER NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
  linked_issue_id  INTEGER NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
  link_type        TEXT NOT NULL CHECK (link_type IN ('related','duplicate')),
  created_by       INTEGER NOT NULL REFERENCES users(id),
  created_at       TEXT NOT NULL,
  PRIMARY KEY (issue_id, linked_issue_id),
  CHECK (issue_id <> linked_issue_id)
);

CREATE TABLE IF NOT EXISTS comments (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  issue_id        INTEGER NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
  author_id       INTEGER NOT NULL REFERENCES users(id),
  author_name     TEXT NOT NULL,            -- name as it was when written (audit accuracy)
  visibility      TEXT NOT NULL CHECK (visibility IN ('client','internal')),
  kind            TEXT NOT NULL CHECK (kind IN ('message','finding','decision','action')),
  body            TEXT NOT NULL,
  parent_id       INTEGER REFERENCES comments(id),
  action_done_at  TEXT,
  action_done_by  INTEGER REFERENCES users(id),
  created_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_comments_issue ON comments(issue_id, id);

CREATE TABLE IF NOT EXISTS attachments (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  issue_id          INTEGER NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
  comment_id        INTEGER REFERENCES comments(id) ON DELETE SET NULL,
  visibility        TEXT NOT NULL CHECK (visibility IN ('client','internal')),
  original_name     TEXT NOT NULL,
  stored_name       TEXT NOT NULL UNIQUE,
  mime_type         TEXT NOT NULL,
  size_bytes        INTEGER NOT NULL,
  sha256            TEXT NOT NULL,
  uploaded_by      INTEGER NOT NULL REFERENCES users(id),
  uploaded_by_name  TEXT NOT NULL,
  created_at        TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_attachments_issue ON attachments(issue_id);

CREATE TABLE IF NOT EXISTS status_history (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  issue_id         INTEGER NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
  from_status      TEXT,
  to_status        TEXT NOT NULL,
  changed_by       INTEGER NOT NULL REFERENCES users(id),
  changed_by_name  TEXT NOT NULL,
  reason           TEXT,                    -- internal explanation; never sent to client users
  changed_at       TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_status_issue ON status_history(issue_id, id);

CREATE TABLE IF NOT EXISTS notifications (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  issue_id    INTEGER REFERENCES issues(id) ON DELETE CASCADE,
  type        TEXT NOT NULL,
  message     TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  read_at     TEXT
);
CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, read_at);

${templatesDdl('templates')}

CREATE TABLE IF NOT EXISTS audit_log (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  at          TEXT NOT NULL,
  actor_id    INTEGER,
  actor_name  TEXT NOT NULL,
  action      TEXT NOT NULL,
  entity      TEXT NOT NULL,
  entity_id   TEXT,
  issue_id    INTEGER,
  detail      TEXT,
  ip          TEXT
);
CREATE INDEX IF NOT EXISTS idx_audit_at ON audit_log(at);
CREATE INDEX IF NOT EXISTS idx_audit_issue ON audit_log(issue_id, id);

-- Staff access to client organisations. Users with all_orgs = 1 (and administrators) see every organisation.
CREATE TABLE IF NOT EXISTS org_access (
  user_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  org_id   INTEGER NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, org_id)
);
CREATE INDEX IF NOT EXISTS idx_org_access_org ON org_access(org_id, user_id);

CREATE TABLE IF NOT EXISTS settings (
  key         TEXT PRIMARY KEY,
  value       TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  updated_by  INTEGER REFERENCES users(id)
);

-- Recognition: configurable categories and their points.
${categoriesDdl('appreciation_categories')}

-- Immutable appreciation records. Corrections are made through point_ledger reversals, never edits.
CREATE TABLE IF NOT EXISTS appreciations (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  issue_id          INTEGER NOT NULL REFERENCES issues(id),
  org_id            INTEGER NOT NULL REFERENCES organisations(id),
  employee_id       INTEGER NOT NULL REFERENCES users(id),
  category_id       INTEGER REFERENCES appreciation_categories(id) ON DELETE SET NULL,
  category_name    TEXT NOT NULL,
  points            INTEGER NOT NULL CHECK (points > 0),
  message           TEXT NOT NULL DEFAULT '',
  client_user_id    INTEGER NOT NULL REFERENCES users(id),
  client_name       TEXT NOT NULL,
  client_org_name   TEXT NOT NULL,
  created_at        TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_appr_employee ON appreciations(employee_id, created_at);
CREATE INDEX IF NOT EXISTS idx_appr_issue ON appreciations(issue_id, employee_id);
CREATE TRIGGER IF NOT EXISTS appreciations_no_update BEFORE UPDATE ON appreciations
BEGIN SELECT RAISE(ABORT, 'Appreciation records are immutable'); END;
CREATE TRIGGER IF NOT EXISTS appreciations_no_delete BEFORE DELETE ON appreciations
BEGIN SELECT RAISE(ABORT, 'Appreciation records are immutable'); END;

-- Points ledger: every award and every correction is a row. Totals are sums, never edited values.
CREATE TABLE IF NOT EXISTS point_ledger (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  appreciation_id INTEGER REFERENCES appreciations(id),
  employee_id     INTEGER NOT NULL REFERENCES users(id),
  entry_type      TEXT NOT NULL CHECK (entry_type IN ('award','reversal')),
  points          INTEGER NOT NULL,
  reason          TEXT NOT NULL DEFAULT '',
  actor_id        INTEGER REFERENCES users(id),
  actor_name      TEXT NOT NULL,
  created_at      TEXT NOT NULL,
  CHECK ((entry_type = 'award' AND points > 0) OR (entry_type = 'reversal' AND points < 0))
);
CREATE INDEX IF NOT EXISTS idx_ledger_employee ON point_ledger(employee_id, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS uq_ledger_reversal ON point_ledger(appreciation_id) WHERE entry_type = 'reversal';
CREATE TRIGGER IF NOT EXISTS ledger_no_update BEFORE UPDATE ON point_ledger
BEGIN SELECT RAISE(ABORT, 'Point ledger entries are immutable'); END;
CREATE TRIGGER IF NOT EXISTS ledger_no_delete BEFORE DELETE ON point_ledger
BEGIN SELECT RAISE(ABORT, 'Point ledger entries are immutable'); END;

-- Personal milestones: private to the employee until they share (submit) one with their manager.
CREATE TABLE IF NOT EXISTS employee_milestones (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  employee_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  issue_id         INTEGER NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
  org_id           INTEGER NOT NULL REFERENCES organisations(id),
  category         TEXT NOT NULL,
  title            TEXT NOT NULL,
  contribution     TEXT NOT NULL DEFAULT '',
  challenge        TEXT NOT NULL DEFAULT '',
  actions          TEXT NOT NULL DEFAULT '',
  impact           TEXT NOT NULL DEFAULT '',
  significance     TEXT NOT NULL DEFAULT 'Medium',
  achievement_date TEXT NOT NULL,
  status           TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','submitted')),
  submitted_at     TEXT,
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL,
  UNIQUE (employee_id, issue_id)
);
CREATE INDEX IF NOT EXISTS idx_milestones_employee ON employee_milestones(employee_id, achievement_date);
CREATE INDEX IF NOT EXISTS idx_milestones_shared ON employee_milestones(status, org_id);

-- Roles, teams and memberships (docs/RBAC_DESIGN.md §3). Added in Phase 1 of the RBAC work.
-- users.role stays the source of the role for now; server/db/rbac.js mirrors it into these tables.
CREATE TABLE IF NOT EXISTS roles (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  key          TEXT NOT NULL UNIQUE,
  name         TEXT NOT NULL,
  description  TEXT NOT NULL DEFAULT '',
  is_template  INTEGER NOT NULL DEFAULT 0,
  active       INTEGER NOT NULL DEFAULT 1,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS role_permissions (
  role_id         INTEGER NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  permission_key  TEXT NOT NULL,
  PRIMARY KEY (role_id, permission_key)
);

CREATE TABLE IF NOT EXISTS user_roles (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role_id     INTEGER NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  scope_type  TEXT NOT NULL CHECK (scope_type IN ('global','organisation','team')),
  scope_id    INTEGER,
  granted_by  INTEGER REFERENCES users(id),
  granted_at  TEXT NOT NULL,
  revoked_at  TEXT,
  CHECK ((scope_type = 'global') = (scope_id IS NULL)),
  UNIQUE (user_id, role_id, scope_type, scope_id)
);
CREATE INDEX IF NOT EXISTS idx_user_roles_user ON user_roles(user_id);

CREATE TABLE IF NOT EXISTS team_memberships (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  team_id     INTEGER NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  is_primary  INTEGER NOT NULL DEFAULT 0 CHECK (is_primary IN (0,1)),
  added_by    INTEGER REFERENCES users(id),
  added_at    TEXT NOT NULL,
  removed_at  TEXT,
  UNIQUE (user_id, team_id)
);
-- at most one primary team per user
CREATE UNIQUE INDEX IF NOT EXISTS uq_primary_team ON team_memberships(user_id) WHERE is_primary = 1 AND removed_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_team_memberships_team ON team_memberships(team_id, removed_at, user_id);

CREATE TABLE IF NOT EXISTS team_managers (
  team_id     INTEGER NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  granted_by  INTEGER REFERENCES users(id),
  granted_at  TEXT NOT NULL,
  revoked_at  TEXT,
  PRIMARY KEY (team_id, user_id)
);

CREATE TABLE IF NOT EXISTS membership_history (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id   INTEGER NOT NULL REFERENCES users(id),
  team_id   INTEGER NOT NULL REFERENCES teams(id),
  action    TEXT NOT NULL CHECK (action IN ('add','remove','set_primary')),
  actor_id  INTEGER REFERENCES users(id),
  reason    TEXT NOT NULL DEFAULT '',
  at        TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS role_history (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  role_id   INTEGER NOT NULL REFERENCES roles(id),
  action    TEXT NOT NULL,
  actor_id  INTEGER REFERENCES users(id),
  detail    TEXT NOT NULL DEFAULT '{}',
  at        TEXT NOT NULL
);
`;

module.exports = { CORE_SCHEMA, CORE_TABLES, templatesDdl, categoriesDdl };
