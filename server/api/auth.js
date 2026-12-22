// Routes: auth. Registered in server/api.js.
const D = require('../lib/domain');
const { activeMembership, isMember, tenantOf } = require('../auth/tenant');
const { assertEmailAvailable } = require('../services/accounts');
const S = require('../services/actions');
const SEC = require('../auth/security');
const { HttpError } = require('../lib/http');
const { transaction } = require('../db/database');
const { USER_COLUMNS } = require('../services/issue-queries');
const { bad, str } = require('../lib/input');

module.exports = function register(router, { db, config, limiter, ipLimiter }) {
  const audit = (ctx, action, entity, entityId, issueId, detail) =>
    S.audit(db, { actor: ctx.user, action, entity, entityId, issueId, detail, ip: ctx.ip });

  // -- health & auth --
  router.get('/api/health', () => ({ body: { ok: true } }), { public: true });

  router.post('/api/auth/login', (ctx) => {
    const username = str(ctx.body.username, 'Username', 0, 80);
    const password = typeof ctx.body.password === 'string' ? ctx.body.password : '';
    const key = 'user:' + username.toLowerCase();
    if (limiter.isBlocked(key) || ipLimiter.isBlocked(ctx.ip)) {
      throw new HttpError(429, 'Too many failed sign-in attempts. Try again in 15 minutes.');
    }
    const row = db.prepare(`SELECT ${USER_COLUMNS}, password_hash FROM users WHERE username = ?`).get(username);
    const valid = row ? SEC.verifyPassword(password, row.password_hash) : (SEC.verifyPassword(password, SEC.DUMMY_HASH), false);
    if (!row || !row.active || !valid) {
      limiter.fail(key);
      ipLimiter.fail(ctx.ip);
      // A failure against a known account belongs to that account's workspace; an unknown username is platform-level (no tenant).
      const failedTenant = row ? activeMembership(db, row.id) : null;
      S.audit(db, { actor: null, action: 'auth.login_failed', entity: 'user', entityId: row ? row.id : null, detail: { username }, ip: ctx.ip, tenantId: failedTenant });
      throw new HttpError(401, 'Invalid username or password.');
    }
    const tenantId = activeMembership(db, row.id);
    if (!tenantId) {
      // Signed in correctly, but the account has no usable workspace (for example its tenant is suspended).
      S.audit(db, { actor: row, action: 'auth.login_refused', entity: 'user', entityId: row.id, ip: ctx.ip });
      throw new HttpError(403, 'Your account has no active workspace. Contact your administrator.');
    }
    limiter.reset(key);
    const token = SEC.randomToken(32);
    const csrf = SEC.randomToken(24);
    const now = D.nowIso();
    const expires = new Date(Date.now() + config.sessionHours * 3600000).toISOString();
    db.prepare('INSERT INTO sessions (token_hash, user_id, csrf_token, created_at, last_seen_at, expires_at, tenant_id) VALUES (?,?,?,?,?,?,?)')
      .run(SEC.sha256(token), row.id, csrf, now, now, expires, tenantId);
    db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').run(now, row.id);
    S.audit(db, { actor: row, action: 'auth.login', entity: 'user', entityId: row.id, ip: ctx.ip });
    return {
      headers: { 'Set-Cookie': SEC.sessionCookie(token, { secure: config.secureCookies, maxAgeSeconds: config.sessionHours * 3600 }) },
      body: { user: D.userView(row), csrfToken: csrf, mustChangePassword: !!row.must_change_password },
    };
  }, { public: true });

  // Workspaces the signed-in person belongs to, for the workspace switcher.
  router.get('/api/me/tenants', (ctx) => {
    const rows = db.prepare(
      `SELECT t.id, t.name, t.slug, m.status AS membership_status, t.status AS tenant_status
         FROM tenant_memberships m JOIN tenants t ON t.id = m.tenant_id
        WHERE m.user_id = ? ORDER BY t.name`
    ).all(ctx.user.id);
    return { body: { active: ctx.user.tenantId, items: rows.map((r) => ({ id: r.id, name: r.name, slug: r.slug, active: r.id === ctx.user.tenantId, usable: r.membership_status === 'active' && r.tenant_status === 'active' })) } };
  });

  // Switch the active workspace. Only a usable membership can be chosen.
  router.post('/api/auth/tenant', (ctx) => {
    const tenantId = typeof ctx.body.tenantId === 'string' ? ctx.body.tenantId : '';
    if (!isMember(db, ctx.user.id, tenantId)) throw new HttpError(404, 'Workspace not found.');
    db.prepare('UPDATE sessions SET tenant_id = ? WHERE token_hash = ?').run(tenantId, ctx.session.tokenHash);
    const tenant = db.prepare('SELECT id, name FROM tenants WHERE id = ?').get(tenantId);
    audit(ctx, 'auth.switch_workspace', 'tenant', tenantId);
    return { body: { active: tenant.id, name: tenant.name } };
  });

  router.post('/api/auth/logout', (ctx) => {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(ctx.session.tokenHash);
    audit(ctx, 'auth.logout', 'user', ctx.user.id);
    return { headers: { 'Set-Cookie': SEC.clearSessionCookie({ secure: config.secureCookies }) }, body: { ok: true } };
  });

  router.get('/api/auth/me', (ctx) => {
    const org = ctx.user.org_id ? db.prepare('SELECT name FROM organisations WHERE id = ?').get(ctx.user.org_id) : null;
    const unread = db.prepare('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL').get(ctx.user.id).n;
    return {
      body: {
        user: { ...D.userView(ctx.user), orgName: org ? org.name : null },
        csrfToken: ctx.session.csrfToken,
        unreadCount: unread,
        mustChangePassword: !!ctx.user.must_change_password,
      },
    };
  });

  router.post('/api/me/password', (ctx) => {
    const row = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(ctx.user.id);
    const current = typeof ctx.body.currentPassword === 'string' ? ctx.body.currentPassword : '';
    const next = typeof ctx.body.newPassword === 'string' ? ctx.body.newPassword : '';
    if (!SEC.verifyPassword(current, row.password_hash)) throw bad('The current password is incorrect.');
    const problem = SEC.passwordPolicyError(next, ctx.user.username);
    if (problem) throw bad(problem);
    const now = D.nowIso();
    transaction(db, () => {
      db.prepare('UPDATE users SET password_hash = ?, must_change_password = 0, updated_at = ? WHERE id = ?')
        .run(SEC.hashPassword(next), now, ctx.user.id);
      db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?').run(ctx.user.id, ctx.session.tokenHash);
      audit(ctx, 'user.password_change', 'user', ctx.user.id);
    });
    return { body: { ok: true } };
  });

  router.patch('/api/me', (ctx) => {
    const b = ctx.body;
    const current = db.prepare(`SELECT ${USER_COLUMNS} FROM users WHERE id = ?`).get(ctx.user.id);
    const changes = {};
    if (b.fullName !== undefined) changes.full_name = str(b.fullName, 'Full name', 2, 120);
    if (b.email !== undefined) {
      const email = str(b.email, 'Email', 5, 200);
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw bad('Enter a valid email address.');
      assertEmailAvailable(db, tenantOf(db, ctx.user), email, ctx.user.id);
      changes.email = email;
    }
    if (b.notifyPrefs !== undefined) {
      if (!b.notifyPrefs || typeof b.notifyPrefs !== 'object') throw bad('Notification preferences are invalid.');
      changes.notify_prefs = JSON.stringify(D.parsePrefs(JSON.stringify({ ...D.parsePrefs(current.notify_prefs), ...b.notifyPrefs })));
    }
    const diff = {};
    for (const [k, v] of Object.entries(changes)) {
      if (k === 'notify_prefs') continue;
      if (current[k] !== v) diff[k] = { from: current[k], to: v };
    }
    transaction(db, () => {
      const sets = Object.keys(changes).map((k) => `${k} = ?`);
      if (sets.length) {
        db.prepare(`UPDATE users SET ${sets.join(', ')}, updated_at = ? WHERE id = ?`)
          .run(...Object.values(changes), D.nowIso(), ctx.user.id);
      }
      if (Object.keys(diff).length) audit(ctx, 'user.profile_update', 'user', ctx.user.id, null, diff);
    });
    const fresh = db.prepare(`SELECT ${USER_COLUMNS} FROM users WHERE id = ?`).get(ctx.user.id);
    return { body: { user: D.userView(fresh) } };
  });

};
