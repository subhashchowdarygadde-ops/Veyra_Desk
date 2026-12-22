'use strict';
// Invitation email. Chooses the provider from configuration, sends one invitation with bounded retries, and records
// the outcome in the audit trail. Delivery status for an invitation is read back from those audit rows.
//
// Decisions:
// - The link is never stored or logged: the audit trail holds the provider message id and the outcome only.
// - Retries happen during the request (2 attempts, transient errors only). A background queue would need the link
//   stored, which the approved rules do not allow. An administrator's resend is the way to try again later.
// - When no provider is configured (the default), nothing is sent and the link is returned to the administrator,
//   exactly as before, so a workspace without email still works.
const { MailError, safeReason } = require('./provider');
const { createResendProvider } = require('./resend');
const { audit } = require('../actions');

const MAX_ATTEMPTS = 2;

// The provider in use, or null when email is off. config.mailer lets tests and custom deployments supply one.
function mailerFromConfig(config) {
  if (config.mailer) return config.mailer;
  if (config.mailProvider === 'resend') {
    try {
      return createResendProvider({ apiKey: config.resendApiKey, from: config.mailFrom });
    } catch (err) {
      console.warn(`Email delivery is off: ${err.message}`);
      return null;
    }
  }
  return null;
}

function linkFor(publicUrl, inviteUrl) {
  return `${String(publicUrl || '').replace(/\/+$/, '')}/${String(inviteUrl).replace(/^\/+/, '')}`;
}

function messageFor({ fullName, tenantName, link, expiresAt }) {
  const when = expiresAt ? new Date(expiresAt).toUTCString() : 'in 7 days';
  return {
    subject: `You are invited to ${tenantName} on Veyra`,
    text: [
      `Hello ${fullName},`,
      '',
      `You have been invited to ${tenantName} on Veyra.`,
      'Open the link below to choose your password and sign in:',
      '',
      link,
      '',
      `The link can be used once and expires on ${when}.`,
      'If you did not expect this invitation, you can ignore this message.',
    ].join('\n'),
  };
}

// Sends the invitation. Returns { status: 'sent' | 'failed' | 'not_configured', reason? }. Never throws for a
// provider problem; the outcome is recorded instead.
async function deliverInvitation(db, mailer, { tenantId, invitationId, sendCount, to, fullName, tenantName, inviteUrl, expiresAt, publicUrl, actor = null, ip = null }) {
  if (!mailer) return { status: 'not_configured' };
  const message = messageFor({ fullName, tenantName, link: linkFor(publicUrl, inviteUrl), expiresAt });
  let attempts = 0;
  let lastError = null;
  while (attempts < MAX_ATTEMPTS) {
    attempts += 1;
    try {
      const sent = await mailer.send({
        to,
        subject: message.subject,
        text: message.text,
        idempotencyKey: `invitation-${invitationId}-${sendCount}`,
      });
      audit(db, {
        actor, ip, action: 'invitation.email_sent', entity: 'invitation', entityId: invitationId, tenantId,
        detail: { provider: mailer.name, providerMessageId: sent.id, attempts },
      });
      return { status: 'sent', messageId: sent.id };
    } catch (err) {
      lastError = err instanceof MailError ? err : new MailError('The mail provider failed unexpectedly.', { retryable: false });
      if (!lastError.retryable) break;
    }
  }
  const reason = safeReason(lastError && lastError.message);
  audit(db, {
    actor, ip, action: 'invitation.email_failed', entity: 'invitation', entityId: invitationId, tenantId,
    detail: { provider: mailer.name, reason, retryable: !!(lastError && lastError.retryable), attempts },
  });
  return { status: 'failed', reason };
}

// Adds a delivery summary to each invitation in a list, from the latest audit row about it.
function attachDelivery(db, items) {
  if (!items.length) return items;
  const ids = items.map((i) => i.id);
  const marks = ids.map(() => '?').join(',');
  const rows = db.prepare(
    `SELECT entity_id, action, detail FROM audit_log
      WHERE entity = 'invitation' AND action IN ('invitation.email_sent','invitation.email_failed','invitation.email_status')
        AND entity_id IN (${marks}) ORDER BY id ASC`
  ).all(...ids.map(String));
  const latest = new Map();
  for (const r of rows) latest.set(Number(r.entity_id), r);
  for (const item of items) {
    const row = latest.get(item.id);
    if (!row) { item.delivery = { status: 'not_sent' }; continue; }
    const detail = JSON.parse(row.detail || '{}');
    if (row.action === 'invitation.email_status') item.delivery = { status: detail.status };
    else if (row.action === 'invitation.email_sent') item.delivery = { status: 'sent' };
    else item.delivery = { status: 'failed', reason: detail.reason || 'The email could not be sent.' };
  }
  return items;
}


// Sends the invitation email for a result from createInvitation / resendInvitation / issueInvitation and returns the
// response body. The link is included only when it was not emailed (no provider, or sending failed), so the
// administrator still has a way to hand it over.
async function emailInvitation(db, mailer, { publicUrl, tenantId, actor = null, ip = null }, result) {
  const tenantName = db.prepare('SELECT name FROM tenants WHERE id = ?').get(tenantId).name;
  const delivery = await deliverInvitation(db, mailer, {
    tenantId,
    invitationId: result.invitation.id,
    sendCount: result.invitation.sentCount,
    to: result.invitation.email,
    fullName: result.invitation.fullName,
    tenantName,
    inviteUrl: result.inviteUrl,
    expiresAt: result.invitation.expiresAt,
    publicUrl,
    actor,
    ip,
  });
  const { inviteUrl, ...rest } = result;
  const body = { ...rest, delivery: { status: delivery.status, reason: delivery.reason || null } };
  if (delivery.status !== 'sent') body.inviteUrl = inviteUrl;
  return body;
}

module.exports = { mailerFromConfig, deliverInvitation, emailInvitation, attachDelivery, linkFor, MAX_ATTEMPTS };
