// Routes: delivery webhooks from the mail provider. Public, because the provider calls it without a session. Every
// request must carry a valid signature for the configured secret, and each event id is applied at most once.
const { HttpError } = require('../lib/http');
const { verifySignature, applyEvent } = require('../services/mail/webhook');

module.exports = function register(router, { db, config }) {
  router.post('/api/webhooks/mail', (ctx) => {
    const verdict = verifySignature({ secret: config.resendWebhookSecret, headers: ctx.headers, body: ctx.raw || Buffer.alloc(0) });
    if (!verdict.ok) throw new HttpError(401, 'The webhook signature could not be verified.');
    let event;
    try {
      event = JSON.parse(ctx.raw.toString('utf8'));
    } catch {
      throw new HttpError(400, 'The webhook body is not valid JSON.');
    }
    const result = applyEvent(db, { svixId: String(ctx.headers['svix-id']), event });
    return { body: { received: true, duplicate: result.duplicate } };
  }, { public: true, raw: true });
};
