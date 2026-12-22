'use strict';
// Platform identity: accounts that run Veyra itself. Deliberately separate from the users table, from
// tenant memberships and from the tenant sessions table. A platform account has no tenant, so nothing
// that is granted to a tenant user (organisation access, team membership, ticket visibility) applies to it.
// Additive only: creating these tables changes no existing data.

const PLATFORM_SCHEMA = `
CREATE TABLE IF NOT EXISTS platform_accounts (
  id                   INTEGER PRIMARY KEY AUTOINCREMENT,
  username             TEXT NOT NULL UNIQUE COLLATE NOCASE,
  full_name            TEXT NOT NULL,
  email                TEXT NOT NULL,
  platform_role        TEXT NOT NULL CHECK (platform_role IN ('owner','operator')),
  password_hash        TEXT NOT NULL,
  must_change_password INTEGER NOT NULL DEFAULT 0 CHECK (must_change_password IN (0,1)),
  active               INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  created_at           TEXT NOT NULL,
  updated_at           TEXT NOT NULL,
  last_login_at        TEXT
);

CREATE TABLE IF NOT EXISTS platform_sessions (
  token_hash          TEXT PRIMARY KEY,
  platform_account_id INTEGER NOT NULL REFERENCES platform_accounts(id) ON DELETE CASCADE,
  csrf_token          TEXT NOT NULL,
  created_at          TEXT NOT NULL,
  last_seen_at        TEXT NOT NULL,
  expires_at          TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_platform_sessions_account ON platform_sessions(platform_account_id);

-- Audit history for platform-level administrative actions. Kept apart from the tenant audit_log.
CREATE TABLE IF NOT EXISTS platform_audit (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_id    INTEGER REFERENCES platform_accounts(id),
  action      TEXT NOT NULL,
  entity      TEXT NOT NULL,
  entity_id   TEXT,
  detail      TEXT NOT NULL DEFAULT '{}',
  ip          TEXT,
  at          TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_platform_audit_at ON platform_audit(at);
`;

// Tables dropped by a reset, children first.
const PLATFORM_TABLES = ['platform_audit', 'platform_sessions', 'platform_accounts'];

module.exports = { PLATFORM_SCHEMA, PLATFORM_TABLES };
