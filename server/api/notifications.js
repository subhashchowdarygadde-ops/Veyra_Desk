// Routes: notifications. Registered in server/api.js.
const D = require('../lib/domain');
const S = require('../services/actions');
const R = require('../services/reports');
const { toInt } = require('../lib/input');
const { tenantOf } = require('../auth/tenant');

module.exports = function register(router, { db, config, limiter, ipLimiter }) {
  const audit = (ctx, action, entity, entityId, issueId, detail) =>
    S.audit(db, { actor: ctx.user, action, entity, entityId, issueId, detail, ip: ctx.ip });

  // -- notifications & pending work --
  router.get('/api/notifications', (ctx) => {
    // Only this user's workspace is swept on a request; the scheduler covers every workspace.
    S.sweepAlerts(db, tenantOf(db, ctx.user));
    const rows = db.prepare(
      `SELECT n.id, n.type, n.message, n.created_at, n.read_at, n.issue_id, i.org_id
         FROM notifications n LEFT JOIN issues i ON i.id = n.issue_id
        WHERE n.user_id = ? ORDER BY n.id DESC LIMIT 50`
    ).all(ctx.user.id);
    const unread = db.prepare('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL').get(ctx.user.id).n;
    return {
      body: {
        unreadCount: unread,
        items: rows.map((r) => ({
          id: r.id, type: r.type, message: r.message, createdAt: r.created_at, read: !!r.read_at,
          issueId: r.issue_id, issueKey: r.issue_id ? D.issueKey(r.issue_id) : null,
        })),
      },
    };
  }, { access: 'staff' });

  router.post('/api/notifications/read', (ctx) => {
    const now = D.nowIso();
    if (ctx.body.all) {
      db.prepare('UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL').run(now, ctx.user.id);
    } else {
      const ids = Array.isArray(ctx.body.ids) ? ctx.body.ids.map(toInt).filter(Boolean) : [];
      for (const id of ids) {
        db.prepare('UPDATE notifications SET read_at = ? WHERE id = ? AND user_id = ? AND read_at IS NULL').run(now, id, ctx.user.id);
      }
    }
    return { body: { ok: true } };
  });

  router.get('/api/pending', (ctx) => ({
    body: R.pendingItems(db, ctx.user, ctx.query.get('mine') === '1'),
  }), { access: 'staff' });

};
