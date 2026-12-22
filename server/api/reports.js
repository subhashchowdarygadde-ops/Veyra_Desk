// Routes: reports. Registered in server/api.js.
const D = require('../lib/domain');
const { tenantOf } = require('../auth/tenant');
const S = require('../services/actions');
const R = require('../services/reports');
const { toInt } = require('../lib/input');

module.exports = function register(router, { db, config, limiter, ipLimiter }) {
  const audit = (ctx, action, entity, entityId, issueId, detail) =>
    S.audit(db, { actor: ctx.user, action, entity, entityId, issueId, detail, ip: ctx.ip });

  // -- reports & audit --
  router.get('/api/reports/summary', (ctx) => ({ body: R.reportSummary(db, ctx.user) }));

  router.get('/api/reports/export', (ctx) => {
    const out = R.exportCsv(db, ctx.query.get('type') || '', ctx.user);
    audit(ctx, 'report.export', 'report', null, null, { type: ctx.query.get('type') });
    return { file: { csv: out.csv, name: out.filename } };
  });

  router.get('/api/audit', (ctx) => {
    const limit = Math.min(500, toInt(ctx.query.get('limit')) || 200);
    const rows = db.prepare('SELECT id, at, actor_name, action, entity, entity_id, issue_id, detail, ip FROM audit_log WHERE tenant_id = ? ORDER BY id DESC LIMIT ?').all(tenantOf(db, ctx.user), limit);
    return {
      body: {
        items: rows.map((r) => ({
          id: r.id, at: r.at, actor: r.actor_name, action: r.action, entity: r.entity,
          entityId: r.entity_id, issueKey: r.issue_id ? D.issueKey(r.issue_id) : null,
          detail: r.detail ? JSON.parse(r.detail) : null, ip: r.ip,
        })),
      },
    };
  }, { access: 'lead' });
};
