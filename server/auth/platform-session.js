'use strict';
// Platform sessions: resolved from the platform cookie and the platform_sessions table only. A tenant
// session cookie (sid) is never accepted here, and a platform cookie (psid) is never accepted for tenant routes.
const D = require('../lib/domain');
const { parseCookies, sha256 } = require('./security');

const PLATFORM_COOKIE = 'psid';

function authenticatePlatform(db, config, req) {
  const token = parseCookies(req.headers.cookie)[PLATFORM_COOKIE];
  if (!token || token.length > 128) return null;
  const hash = sha256(token);
  const row = db.prepare(
    `SELECT a.id, a.username, a.full_name, a.email, a.platform_role, a.must_change_password, a.active,
            a.created_at, a.updated_at, a.last_login_at,
            s.csrf_token, s.expires_at
       FROM platform_sessions s JOIN platform_accounts a ON a.id = s.platform_account_id
      WHERE s.token_hash = ?`
  ).get(hash);
  if (!row) return null;
  if (row.expires_at < D.nowIso() || !row.active) {
    db.prepare('DELETE FROM platform_sessions WHERE token_hash = ?').run(hash);
    return null;
  }
  const now = D.nowIso();
  const expires = new Date(Date.now() + config.sessionHours * 3600000).toISOString();
  db.prepare('UPDATE platform_sessions SET last_seen_at = ?, expires_at = ? WHERE token_hash = ?').run(now, expires, hash);
  const { csrf_token, expires_at, ...account } = row;
  return { account, session: { tokenHash: hash, csrfToken: csrf_token } };
}

module.exports = { authenticatePlatform, PLATFORM_COOKIE };
