// Routes: invitation links. Administrators create, list, resend and revoke them. The two public routes let a person
// with a link check it and set their own password; the token travels in a request body, never in a URL.
// When an email provider is configured, the link is emailed and not returned; otherwise it is returned once, as before.
const { tenantOf } = require('../auth/tenant');
const INV = require('../services/invitations');
const { emailInvitation, attachDelivery, mailerFromConfig } = require('../services/mail');
const { str, toInt, bad } = require('../lib/input');

module.exports = function register(router, { db, config }) {
  const writeContext = (ctx) => ({ tenantId: tenantOf(db, ctx.user), actor: ctx.user, ip: ctx.ip, at: new Date().toISOString() });
  const mailer = mailerFromConfig(config);
  const sendLink = (result, ctx) => {
    const { tenantId, actor, ip } = writeContext(ctx);
    return emailInvitation(db, mailer, { publicUrl: config.publicUrl, tenantId, actor, ip }, result);
  };

  router.get('/api/invitations', (ctx) => {
    const list = INV.listInvitations(db, tenantOf(db, ctx.user), ctx.query.get('status') || 'all');
    attachDelivery(db, list.items);
    return { body: list };
  }, { access: 'admin' });
  router.post('/api/invitations', async (ctx) => ({
    status: 201,
    body: await sendLink(INV.createInvitation(db, writeContext(ctx), ctx.body || {}), ctx),
  }), { access: 'admin' });
  router.post('/api/invitations/:id/resend', async (ctx) => ({
    body: await sendLink(INV.resendInvitation(db, writeContext(ctx), toInt(ctx.params.id)), ctx),
  }), { access: 'admin' });
  router.post('/api/invitations/:id/revoke', (ctx) => ({ body: INV.revokeInvitation(db, writeContext(ctx), toInt(ctx.params.id)) }), { access: 'admin' });

  // Public: the person opening the link is not signed in yet. The token is checked on every call.
  router.post('/api/invitations/preview', (ctx) => ({ body: INV.previewInvitation(db, str(ctx.body && ctx.body.token, 'Invitation', 20, 200)) }), { public: true });
  router.post('/api/invitations/accept', (ctx) => {
    const b = ctx.body || {};
    const token = str(b.token, 'Invitation', 20, 200);
    if (typeof b.password !== 'string') throw bad('Choose a password.');
    return { body: INV.acceptInvitation(db, token, b.password) };
  }, { public: true });
};
