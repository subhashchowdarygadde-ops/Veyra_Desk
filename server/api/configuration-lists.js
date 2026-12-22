// Routes for the configuration screens: searchable, paged lists and the per-team availability toggle.
// Every route is administrator only and goes through auth/configuration-access.js, which also confines the
// organisation to the caller's tenant. Lists are read-only; changes go through the routes in configuration.js and
// configuration-overrides.js.
const { tenantAdminScope, organisationScope } = require('../auth/configuration-access');
const L = require('../services/config-lists');
const O = require('../services/config-overrides');
const { toInt, bad } = require('../lib/input');

module.exports = function register(router, { db }) {
  const ctxOf = (ctx) => ({ tenantId: tenantAdminScope(db, ctx.user).tenantId, actor: ctx.user, ip: ctx.ip, at: new Date().toISOString() });
  const idParam = (ctx, name) => {
    const id = toInt(ctx.params[name]);
    if (!id) throw bad('Choose a valid record.');
    return id;
  };
  const body = (ctx) => (ctx.body && typeof ctx.body === 'object' ? ctx.body : {});
  // Optional organisation scope for a list: absent means the tenant defaults.
  const orgScope = (ctx) => {
    const raw = ctx.query.get('orgId');
    if (raw === null || raw === '') return { tenantId: tenantAdminScope(db, ctx.user).tenantId, orgId: null };
    const id = toInt(raw);
    if (!id) throw bad('Choose a valid organisation.');
    const { tenantId, org } = organisationScope(db, ctx.user, id);
    return { tenantId, orgId: org.id };
  };

  // Organisations of the tenant, searchable and paged, with override counts.
  router.get('/api/config/organisations', (ctx) => ({
    body: L.listOrganisations(db, tenantAdminScope(db, ctx.user).tenantId, ctx.query),
  }), { access: 'admin' });

  // A searchable, paged list of products, categories, subcategories or teams. Scope it to one organisation with orgId.
  router.get('/api/config/lists/:kind', (ctx) => {
    const { tenantId, orgId } = orgScope(ctx);
    return { body: L.listRecords(db, tenantId, ctx.params.kind, { orgId, query: ctx.query }) };
  }, { access: 'admin' });

  // Make one team available or unavailable for one organisation. Body: { available: true|false }.
  router.put('/api/config/organisations/:orgId/teams/:teamId', (ctx) => {
    const { org } = organisationScope(db, ctx.user, idParam(ctx, 'orgId'));
    return { body: O.setTeamOne(db, ctxOf(ctx), org.id, idParam(ctx, 'teamId'), body(ctx).available) };
  }, { access: 'admin' });
};
