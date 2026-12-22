// Routes: platform administration (Veyra's own staff). Separate from tenant routes.
// Each route declares its platform permission (see auth/platform-permissions.js) or `platform: true` for any
// signed-in platform account. None of these routes read customer tickets, comments or attachments.
const { USERNAME_UNAVAILABLE } = require('../services/accounts');
const D = require('../lib/domain');
const SEC = require('../auth/security');
const { PLATFORM_COOKIE } = require('../auth/platform-session');
const { recordPlatformEvent } = require('../services/platform-audit');
const { HttpError } = require('../lib/http');
const { str, bad } = require('../lib/input');
const { provisionTenantWithAdmin } = require('../services/tenant-provisioning');

const PLATFORM_ROLES = ['owner', 'operator'];
const USERNAME_PATTERN = /^[a-zA-Z0-9._-]{3,40}$/;

module.exports = function register(router, { db, config, limiter, ipLimiter }) {
  const cookieOptions = { secure: config.secureCookies, maxAgeSeconds: config.sessionHours * 3600 };
  const event = (ctx, action, entity, entityId, detail) => recordPlatformEvent(db, {
    actorId: ctx.platform ? ctx.platform.id : null, action, entity, entityId, detail, ip: ctx.ip,
  });

  // -- sign-in and the signed-in account --
  router.post('/api/platform/login', (ctx) => {
    const username = str(ctx.body.username, 'Username', 0, 80);
    const password = typeof ctx.body.password === 'string' ? ctx.body.password : '';
    const key = 'platform:' + username.toLowerCase();
    if (limiter.isBlocked(key) || ipLimiter.isBlocked(ctx.ip)) {
      throw new HttpError(429, 'Too many failed sign-in attempts. Try again in 15 minutes.');
    }
    const row = db.prepare('SELECT * FROM platform_accounts WHERE username = ?').get(username);
    const valid = row ? SEC.verifyPassword(password, row.password_hash) : (SEC.verifyPassword(password, SEC.DUMMY_HASH), false);
    if (!row || !row.active || !valid) {
      limiter.fail(key);
      ipLimiter.fail(ctx.ip);
      recordPlatformEvent(db, { actorId: row ? row.id : null, action: 'platform.login_failed', entity: 'platform_account', entityId: row ? row.id : null, detail: { username }, ip: ctx.ip });
      throw new HttpError(401, 'Invalid username or password.');
    }
    limiter.reset(key);
    const token = SEC.randomToken(32);
    const csrf = SEC.randomToken(24);
    const now = D.nowIso();
    const expires = new Date(Date.now() + config.sessionHours * 3600000).toISOString();
    db.prepare('INSERT INTO platform_sessions (token_hash, platform_account_id, csrf_token, created_at, last_seen_at, expires_at) VALUES (?,?,?,?,?,?)')
      .run(SEC.sha256(token), row.id, csrf, now, now, expires);
    db.prepare('UPDATE platform_accounts SET last_login_at = ? WHERE id = ?').run(now, row.id);
    recordPlatformEvent(db, { actorId: row.id, action: 'platform.login', entity: 'platform_account', entityId: row.id, ip: ctx.ip });
    return {
      headers: { 'Set-Cookie': SEC.sessionCookie(token, { ...cookieOptions, name: PLATFORM_COOKIE }) },
      body: { account: platformView(row), csrfToken: csrf, mustChangePassword: !!row.must_change_password },
    };
  }, { public: true });

  router.post('/api/platform/logout', (ctx) => {
    db.prepare('DELETE FROM platform_sessions WHERE token_hash = ?').run(ctx.platformSession.tokenHash);
    event(ctx, 'platform.logout', 'platform_account', ctx.platform.id);
    return { headers: { 'Set-Cookie': SEC.clearSessionCookie({ secure: config.secureCookies, name: PLATFORM_COOKIE }) }, body: { ok: true } };
  }, { platform: true });

  router.get('/api/platform/me', (ctx) => ({ body: { account: platformView(ctx.platform) } }), { platform: true });

  router.post('/api/platform/me/password', (ctx) => {
    const row = db.prepare('SELECT password_hash FROM platform_accounts WHERE id = ?').get(ctx.platform.id);
    const current = typeof ctx.body.currentPassword === 'string' ? ctx.body.currentPassword : '';
    const next = typeof ctx.body.newPassword === 'string' ? ctx.body.newPassword : '';
    if (!SEC.verifyPassword(current, row.password_hash)) throw bad('The current password is incorrect.');
    const problem = SEC.passwordPolicyError(next, ctx.platform.username);
    if (problem) throw bad(problem);
    const now = D.nowIso();
    db.prepare('UPDATE platform_accounts SET password_hash = ?, must_change_password = 0, updated_at = ? WHERE id = ?')
      .run(SEC.hashPassword(next), now, ctx.platform.id);
    db.prepare('DELETE FROM platform_sessions WHERE platform_account_id = ? AND token_hash <> ?').run(ctx.platform.id, ctx.platformSession.tokenHash);
    event(ctx, 'platform.password_change', 'platform_account', ctx.platform.id);
    return { body: { ok: true } };
  }, { platform: true });

  // -- tenant overview: names, status and counts only --
  router.get('/api/platform/tenants', () => ({
    body: {
      items: db.prepare(`
        SELECT t.id, t.name, t.slug, t.status, t.created_at,
               (SELECT COUNT(*) FROM tenant_memberships m WHERE m.tenant_id = t.id AND m.status = 'active') AS member_count
          FROM tenants t ORDER BY t.name`).all(),
    },
  }), { platform: 'platform.tenants.view' });

  router.get('/api/platform/audit', (ctx) => {
    const limit = Math.min(Math.max(Number(ctx.query.get('limit')) || 100, 1), 500);
    return {
      body: {
        items: db.prepare(`
          SELECT p.id, p.action, p.entity, p.entity_id, p.detail, p.ip, p.at, a.username AS actor
            FROM platform_audit p LEFT JOIN platform_accounts a ON a.id = p.actor_id
           ORDER BY p.id DESC LIMIT ?`).all(limit).map((r) => ({ ...r, detail: JSON.parse(r.detail) })),
      },
    };
  }, { platform: 'platform.audit.view' });

  // -- tenant provisioning (owners only): a new, empty tenant with its first administrator --
  router.post('/api/platform/tenants', (ctx) => {
    const out = provisionTenantWithAdmin(db, { name: ctx.body.name, slug: ctx.body.slug, admin: ctx.body.admin });
    event(ctx, 'platform.tenant_provision', 'tenant', out.tenant.id, { slug: out.tenant.slug, administrator: out.administrator.username });
    return {
      status: 201,
      body: {
        tenant: { id: out.tenant.id, slug: out.tenant.slug, name: out.tenant.name },
        administrator: { id: out.administrator.id, username: out.administrator.username, fullName: out.administrator.fullName, mustChangePassword: true },
        temporaryPassword: out.temporaryPassword ?? null,
      },
    };
  }, { platform: 'platform.tenants.provision' });

  // -- platform accounts --
  router.get('/api/platform/accounts', () => ({
    body: { items: db.prepare('SELECT id, username, full_name, email, platform_role, active, last_login_at, created_at FROM platform_accounts ORDER BY username').all() },
  }), { platform: 'platform.accounts.manage' });

  router.post('/api/platform/accounts', (ctx) => {
    const username = str(ctx.body.username, 'Username', 3, 40);
    const fullName = str(ctx.body.fullName, 'Full name', 1, 120);
    const email = str(ctx.body.email, 'Email', 3, 200);
    const platformRole = str(ctx.body.platformRole, 'Platform role', 1, 20);
    const password = typeof ctx.body.password === 'string' ? ctx.body.password : '';
    if (!USERNAME_PATTERN.test(username)) throw bad('Username may contain only letters, numbers, dots, dashes and underscores (3-40 characters).');
    if (!PLATFORM_ROLES.includes(platformRole)) throw bad('Platform role must be owner or operator.');
    const problem = SEC.passwordPolicyError(password, username);
    if (problem) throw bad(problem);
    if (db.prepare('SELECT 1 FROM platform_accounts WHERE username = ?').get(username)) throw bad(USERNAME_UNAVAILABLE);
    // Platform and tenant usernames are separate namespaces, but a shared name would be confusing in the audit trail.
    if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) throw bad(USERNAME_UNAVAILABLE);
    const now = D.nowIso();
    const id = Number(db.prepare(
      'INSERT INTO platform_accounts (username, full_name, email, platform_role, password_hash, must_change_password, active, created_at, updated_at) VALUES (?,?,?,?,?,1,1,?,?)'
    ).run(username, fullName, email, platformRole, SEC.hashPassword(password), now, now).lastInsertRowid);
    event(ctx, 'platform.account_create', 'platform_account', id, { username, platformRole });
    return { status: 201, body: { id } };
  }, { platform: 'platform.accounts.manage' });
};

function platformView(row) {
  return {
    id: row.id, username: row.username, fullName: row.full_name, email: row.email,
    platformRole: row.platform_role, mustChangePassword: !!row.must_change_password, lastLoginAt: row.last_login_at,
  };
}
