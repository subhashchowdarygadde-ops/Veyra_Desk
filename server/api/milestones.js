// Routes: milestones. Registered in server/api.js.
const S = require('../services/actions');
const MS = require('../services/milestones');
const { transaction } = require('../db/database');
const { toInt } = require('../lib/input');
const { requireVisibleIssue } = require('../services/issue-queries');
const { milestoneReportPdf } = require('../services/milestone-report');

module.exports = function register(router, { db, config, limiter, ipLimiter }) {
  const audit = (ctx, action, entity, entityId, issueId, detail) =>
    S.audit(db, { actor: ctx.user, action, entity, entityId, issueId, detail, ip: ctx.ip });

  // ---- personal milestones: private to the employee until they share one -----------
  router.post('/api/issues/:id/milestone', (ctx) => {
    const row = requireVisibleIssue(db, ctx.user, toInt(ctx.params.id));
    const id = transaction(db, () => {
      const newId = MS.add(db, ctx.user, row, ctx.body);
      audit(ctx, 'milestone.create', 'milestone', newId, row.id, { category: ctx.body.category || null });
      return newId;
    });
    return { status: 201, body: { milestone: MS.getOwned(db, ctx.user, id) } };
  }, { access: 'staff' });

  router.get('/api/milestones', (ctx) => ({ body: MS.listMine(db, ctx.user, ctx.query) }), { access: 'staff' });

  router.get('/api/milestones/shared', (ctx) => ({ body: { items: MS.listShared(db, ctx.user, ctx.query) } }), { access: 'lead' });

  router.get('/api/milestones/report.pdf', (ctx) => {
    const rows = MS.reportFor(db, ctx.user, ctx.query);
    audit(ctx, 'milestone.report', 'milestone', null, null, { year: ctx.query.get('year') || null, quarter: ctx.query.get('quarter') || null, count: rows.length });
    const label = [ctx.query.get('year') || 'all', ctx.query.get('quarter') ? 'Q' + ctx.query.get('quarter') : ''].filter(Boolean).join('-');
    return { file: { pdf: milestoneReportPdf(ctx.user, rows, ctx.query), name: `performance-review-${label}.pdf` } };
  }, { access: 'staff' });

  router.patch('/api/milestones/:id', (ctx) => {
    const id = toInt(ctx.params.id);
    const before = MS.getOwned(db, ctx.user, id);
    transaction(db, () => {
      MS.update(db, ctx.user, id, ctx.body);
      audit(ctx, 'milestone.update', 'milestone', id, before.issue.id, { fields: Object.keys(ctx.body).filter((k) => ['title','contribution','challenge','actions','impact','category','significance','achievementDate'].includes(k)) });
    });
    return { body: { milestone: MS.getOwned(db, ctx.user, id) } };
  }, { access: 'staff' });

  router.post('/api/milestones/:id/submit', (ctx) => {
    const id = toInt(ctx.params.id);
    const before = MS.getOwned(db, ctx.user, id);
    transaction(db, () => { MS.submit(db, ctx.user, id); audit(ctx, 'milestone.submit', 'milestone', id, before.issue.id, null); });
    return { body: { milestone: MS.getOwned(db, ctx.user, id) } };
  }, { access: 'staff' });

  router.post('/api/milestones/:id/unsubmit', (ctx) => {
    const id = toInt(ctx.params.id);
    const before = MS.getOwned(db, ctx.user, id);
    transaction(db, () => { MS.unsubmit(db, ctx.user, id); audit(ctx, 'milestone.unsubmit', 'milestone', id, before.issue.id, null); });
    return { body: { milestone: MS.getOwned(db, ctx.user, id) } };
  }, { access: 'staff' });

  router.delete('/api/milestones/:id', (ctx) => {
    const id = toInt(ctx.params.id);
    const before = MS.getOwned(db, ctx.user, id);
    transaction(db, () => { MS.remove(db, ctx.user, id); audit(ctx, 'milestone.remove', 'milestone', id, before.issue.id, null); });
    return { body: { ok: true } };
  }, { access: 'staff' });

};
