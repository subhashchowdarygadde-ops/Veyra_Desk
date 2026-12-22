// Routes: organisation overrides, product-category pairs, team availability and subcategory moves.
// Administrator only, and always within the caller's tenant. Rules live in services/config-overrides.js and
// services/config-resolution.js; these handlers only pass the request through.
// Restores and moves need `confirm: true` in the body, so a stray request cannot change configuration.
const { tenantAdminScope, organisationScope } = require('../auth/configuration-access');
const R = require('../services/config-resolution');
const O = require('../services/config-overrides');
const { toInt, bad } = require('../lib/input');
const { HttpError } = require('../lib/http');

module.exports = function register(router, { db }) {
  const ctxOf = (ctx) => ({ tenantId: tenantAdminScope(db, ctx.user).tenantId, actor: ctx.user, ip: ctx.ip, at: new Date().toISOString() });
  // The organisation named in the URL, after the central check that the caller may change it (404 if not theirs).
  const orgOf = (ctx) => organisationScope(db, ctx.user, idParam(ctx, 'orgId')).org.id;
  const idParam = (ctx, name) => {
    const id = toInt(ctx.params[name]);
    if (!id) throw bad('Choose a valid record.');
    return id;
  };
  const body = (ctx) => (ctx.body && typeof ctx.body === 'object' ? ctx.body : {});

  // What the organisation sees, with tenant defaults and overrides marked.
  router.get('/api/config/organisations/:orgId/effective', (ctx) => {
    const { tenantId, org } = organisationScope(db, ctx.user, idParam(ctx, 'orgId'));
    const view = R.organisationView(db, tenantId, org.id);
    if (!view) throw new HttpError(404, 'Organisation not found.');
    return { body: view };
  }, { access: 'admin' });

  // Set the name and/or active state of one tenant record for one organisation.
  router.put('/api/config/organisations/:orgId/overrides/:entity/:id', (ctx) => ({
    body: O.setRecordOverride(db, ctxOf(ctx), orgOf(ctx), ctx.params.entity, idParam(ctx, 'id'), body(ctx)),
  }), { access: 'admin' });

  // Restore the tenant default for one record of one organisation.
  router.post('/api/config/organisations/:orgId/overrides/:entity/:id/restore', (ctx) => ({
    body: O.restoreRecordOverride(db, ctxOf(ctx), orgOf(ctx), ctx.params.entity, idParam(ctx, 'id'), body(ctx)),
  }), { access: 'admin' });

  // Switch one product-to-category pair on or off for one organisation.
  router.put('/api/config/organisations/:orgId/product-categories', (ctx) => ({
    body: O.setPairOverride(db, ctxOf(ctx), orgOf(ctx), toInt(body(ctx).productId), toInt(body(ctx).categoryId), body(ctx).offered),
  }), { access: 'admin' });

  router.post('/api/config/organisations/:orgId/product-categories/restore', (ctx) => ({
    body: O.restorePairOverride(db, ctxOf(ctx), orgOf(ctx), toInt(body(ctx).productId), toInt(body(ctx).categoryId), body(ctx)),
  }), { access: 'admin' });

  // Limit the teams an organisation may use. `teamIds` null restores the tenant default (needs confirm).
  router.put('/api/config/organisations/:orgId/team-availability', (ctx) => ({
    body: O.setTeamAvailability(db, ctxOf(ctx), orgOf(ctx), body(ctx).teamIds, body(ctx)),
  }), { access: 'admin' });

  router.post('/api/config/organisations/:orgId/team-availability/restore', (ctx) => ({
    body: O.setTeamAvailability(db, ctxOf(ctx), orgOf(ctx), null, body(ctx)),
  }), { access: 'admin' });

  // Organisations whose overrides block a subcategory move, for the administrator to review.
  router.get('/api/config/subcategories/:id/move-blockers', (ctx) => ({
    body: { items: O.moveBlockers(db, tenantAdminScope(db, ctx.user).tenantId, idParam(ctx, 'id')) },
  }), { access: 'admin' });

  // Move a subcategory under another category. Blocked while any organisation overrides it.
  router.post('/api/config/subcategories/:id/move', (ctx) => ({
    body: O.moveSubcategory(db, ctxOf(ctx), idParam(ctx, 'id'), toInt(body(ctx).categoryId), body(ctx)),
  }), { access: 'admin' });
};
