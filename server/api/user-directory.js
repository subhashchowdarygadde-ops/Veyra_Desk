// Routes: the administrator's user directory. One page at a time, with search, filters and sorting done by the
// server (services/user-directory.js). A profile's details are fetched only when it is opened.
const { tenantOf } = require('../auth/tenant');
const UD = require('../services/user-directory');
const BULK = require('../services/user-bulk');
const { toInt } = require('../lib/input');

module.exports = function register(router, { db }) {
  router.get('/api/admin/users', (ctx) => ({ body: UD.listUsers(db, tenantOf(db, ctx.user), ctx.query) }), { access: 'admin' });
  router.get('/api/admin/users/:id', (ctx) => ({ body: UD.userDetail(db, tenantOf(db, ctx.user), toInt(ctx.params.id)) }), { access: 'admin' });
  router.post('/api/admin/users/bulk', (ctx) => ({
    body: BULK.bulkUsers(db, { tenantId: tenantOf(db, ctx.user), actor: ctx.user, ip: ctx.ip, at: new Date().toISOString() }, ctx.body || {}),
  }), { access: 'admin' });
};
