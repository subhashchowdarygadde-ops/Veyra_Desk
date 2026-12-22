// Routes: guided "add a user". The review endpoint writes nothing. The create endpoint writes in one transaction
// and then sends the invitation email (or returns the link when no provider is configured or sending failed).
const { tenantOf } = require('../auth/tenant');
const GU = require('../services/guided-users');
const { emailInvitation, mailerFromConfig } = require('../services/mail');

module.exports = function register(router, { db, config }) {
  const writeContext = (ctx) => ({ tenantId: tenantOf(db, ctx.user), actor: ctx.user, ip: ctx.ip, at: new Date().toISOString() });
  const mailer = mailerFromConfig(config);

  router.post('/api/users/guided/review', (ctx) => ({
    body: GU.review(db, writeContext(ctx), ctx.body || {}),
  }), { access: 'admin' });

  router.post('/api/users/guided', async (ctx) => {
    const wc = writeContext(ctx);
    const result = GU.createGuided(db, wc, ctx.body || {});
    return { status: 201, body: await emailInvitation(db, mailer, { publicUrl: config.publicUrl, ...wc }, result) };
  }, { access: 'admin' });
};
