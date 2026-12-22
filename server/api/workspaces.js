// Routes: workspaces. Registered in server/api.js.
const S = require('../services/actions');
const WS = require('../services/workspace');
const { HttpError } = require('../lib/http');
const { toInt } = require('../lib/input');

module.exports = function register(router, { db, config, limiter, ipLimiter }) {
  const audit = (ctx, action, entity, entityId, issueId, detail) =>
    S.audit(db, { actor: ctx.user, action, entity, entityId, issueId, detail, ip: ctx.ip });

  // ---- organisation workspaces ------------------------------------------------
  router.get('/api/organisations', (ctx) => ({ body: { items: WS.organisationList(db, ctx.user) } }), { access: 'staff' });

  router.get('/api/organisations/:id/summary', (ctx) => {
    const summary = WS.organisationSummary(db, ctx.user, toInt(ctx.params.id));
    if (!summary) throw new HttpError(404, 'Organisation not found.');
    return { body: summary };
  }, { access: 'staff' });

  // Organisation picker: /api/organisations/picker?q=text&limit=20 or ?ids=1,2 (recent and pinned).
  router.get('/api/organisations/picker', (ctx) => {
    const raw = ctx.query.get('ids');
    if (raw !== null && raw !== '') {
      const ids = raw.split(',').map((x) => toInt(x)).filter((x) => x > 0);
      return { body: WS.organisationPicker(db, ctx.user, { ids }) };
    }
    return { body: WS.organisationPicker(db, ctx.user, { q: ctx.query.get('q') || '', limit: toInt(ctx.query.get('limit')) || 20 }) };
  }, { access: 'staff' });

  router.get('/api/organisations/:id/contacts', (ctx) => {
    const contacts = WS.organisationContacts(db, ctx.user, toInt(ctx.params.id));
    if (!contacts) throw new HttpError(404, 'Organisation not found.');
    return { body: contacts };
  }, { access: 'staff' });

};
