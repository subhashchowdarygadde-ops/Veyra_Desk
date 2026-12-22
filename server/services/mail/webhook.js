'use strict';
// Delivery webhooks from the mail provider (Resend signs them in the Svix format).
//
// Verification: the signed content is "<svix-id>.<svix-timestamp>.<raw body>", HMAC-SHA256 with the base64 key after
// "whsec_". Any "v1" signature in the header that matches is accepted. Timestamps more than five minutes away from
// now are refused, which stops replays of captured requests.
//
// Idempotency: each event id is recorded once in the audit trail (action "mail.webhook"). A redelivered event is
// acknowledged and changes nothing. No email address or link is stored from the event.
const crypto = require('node:crypto');
const { transaction } = require('../../db/database');
const { audit } = require('../actions');

const TOLERANCE_SECONDS = 300;
const STATUS_BY_EVENT = {
  'email.delivered': 'delivered',
  'email.bounced': 'bounced',
  'email.complained': 'complained',
  'email.delivery_delayed': 'delayed',
};

// Returns { ok: true } or { ok: false, reason }. body must be the exact bytes received.
function verifySignature({ secret, headers, body, now = Date.now() }) {
  if (!secret) return { ok: false, reason: 'Webhook verification is not configured.' };
  const id = headers['svix-id'];
  const timestamp = headers['svix-timestamp'];
  const signatures = headers['svix-signature'];
  if (!id || !timestamp || !signatures) return { ok: false, reason: 'Missing signature headers.' };
  const seconds = Number(timestamp);
  if (!Number.isFinite(seconds) || Math.abs(now / 1000 - seconds) > TOLERANCE_SECONDS) {
    return { ok: false, reason: 'Timestamp outside the allowed window.' };
  }
  const keyText = secret.startsWith('whsec_') ? secret.slice('whsec_'.length) : secret;
  const key = Buffer.from(keyText, 'base64');
  const signed = Buffer.concat([Buffer.from(`${id}.${timestamp}.`), Buffer.isBuffer(body) ? body : Buffer.from(String(body))]);
  const expected = crypto.createHmac('sha256', key).update(signed).digest();
  const matched = String(signatures).split(' ').some((pair) => {
    const [version, value] = pair.split(',');
    if (version !== 'v1' || !value) return false;
    const given = Buffer.from(value, 'base64');
    return given.length === expected.length && crypto.timingSafeEqual(given, expected);
  });
  return matched ? { ok: true } : { ok: false, reason: 'Signature does not match.' };
}

// Applies one verified event. Returns { duplicate, matched, status }.
function applyEvent(db, { svixId, event }) {
  return transaction(db, () => {
    const seen = db.prepare("SELECT 1 FROM audit_log WHERE action = 'mail.webhook' AND entity_id = ?").get(svixId);
    if (seen) return { duplicate: true, matched: false, status: null };
    const messageId = event && event.data && event.data.email_id ? String(event.data.email_id) : null;
    const sent = messageId
      ? db.prepare("SELECT entity_id, tenant_id FROM audit_log WHERE action = 'invitation.email_sent' AND json_extract(detail, '$.providerMessageId') = ? LIMIT 1").get(messageId)
      : null;
    const status = STATUS_BY_EVENT[event && event.type] || null;
    if (sent && status) {
      audit(db, {
        actor: null,
        action: 'invitation.email_status',
        entity: 'invitation',
        entityId: sent.entity_id,
        detail: { status, event: event.type },
        tenantId: sent.tenant_id,
      });
    }
    audit(db, { actor: null, action: 'mail.webhook', entity: 'mail', entityId: svixId, detail: { event: event && event.type ? String(event.type) : 'unknown', matched: !!sent } });
    return { duplicate: false, matched: !!sent, status };
  });
}

module.exports = { verifySignature, applyEvent, TOLERANCE_SECONDS };
