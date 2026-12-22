// Routes: tenant configuration (teams, products, categories, subcategories, links and assignment rules).
// Administrator only. Rules live in services/catalogue-admin.js; these handlers only pass the request through.
// Records are created, renamed and deactivated, never deleted: tickets keep their history.
const { tenantAdminScope } = require('../auth/configuration-access');
const L = require('../services/config-lists');
const CA = require('../services/catalogue-admin');
const MS = require('../services/memberships');
const { str, toInt, bad } = require('../lib/input');
const { HttpError } = require('../lib/http');

module.exports = function register(router, { db }) {
  const writeContext = (ctx) => ({
    tenantId: tenantAdminScope(db, ctx.user).tenantId, actor: ctx.user, ip: ctx.ip, at: new Date().toISOString(),
  });
  const create = (fn) => (ctx) => ({ status: 201, body: fn(db, writeContext(ctx), ctx.body) });

  router.get('/api/config/catalogue', (ctx) => ({ body: CA.listCatalogue(db, tenantAdminScope(db, ctx.user).tenantId) }), { access: 'admin' });
  router.post('/api/config/teams', create(CA.createTeam), { access: 'admin' });
  router.post('/api/config/products', create(CA.createProduct), { access: 'admin' });
  router.post('/api/config/categories', create(CA.createCategory), { access: 'admin' });
  router.post('/api/config/subcategories', create(CA.createSubcategory), { access: 'admin' });
  router.post('/api/config/product-categories', create(CA.linkProductCategory), { access: 'admin' });
  router.post('/api/config/assignment-rules', create(CA.createAssignmentRule), { access: 'admin' });

  // Rename and deactivate/reactivate. The body may carry a name, an active flag, or both.
  const KIND = { teams: 'team', products: 'product', categories: 'category', subcategories: 'subcategory' };
  router.patch('/api/config/:kind/:id', (ctx) => {
    const kind = KIND[ctx.params.kind];
    if (!kind) throw new HttpError(404, 'Unknown configuration type.');
    const meta = writeContext(ctx);
    const id = toInt(ctx.params.id);
    if (!id) throw bad('Choose a valid record.');
    const body = ctx.body || {};
    if (body.name === undefined && body.active === undefined) throw bad('Nothing to change.');
    if (body.active !== undefined && typeof body.active !== 'boolean') throw bad('Active must be true or false.');
    let result = { id };
    if (body.name !== undefined) result = { ...result, ...CA.renameRecord(db, meta, kind, id, body) };
    if (body.active !== undefined) result = { ...result, ...CA.setRecordActive(db, meta, kind, id, body.active) };
    return { body: result };
  }, { access: 'admin' });
  router.put('/api/config/product-categories', (ctx) => ({ body: CA.setProductCategory(db, writeContext(ctx), ctx.body || {}) }), { access: 'admin' });

  // Team membership is explicit: an administrator adds and removes people. A role never does.
  router.get('/api/config/teams/:id/members', (ctx) => ({
    body: L.teamMembers(db, tenantAdminScope(db, ctx.user).tenantId, toInt(ctx.params.id), ctx.query),
  }), { access: 'admin' });
  router.post('/api/config/teams/:id/members', (ctx) => {
    const userId = toInt(ctx.body.userId);
    if (!userId) throw bad('Choose a person.');
    const result = MS.addMember(db, writeContext(ctx), toInt(ctx.params.id), userId, {
      primary: ctx.body.primary === true, reason: str(ctx.body.reason, 'Reason', 0, 200),
    });
    return { status: 201, body: result };
  }, { access: 'admin' });
  router.delete('/api/config/teams/:id/members/:userId', (ctx) => ({
    body: MS.removeMember(db, writeContext(ctx), toInt(ctx.params.id), toInt(ctx.params.userId), { reason: '' }),
  }), { access: 'admin' });
};
