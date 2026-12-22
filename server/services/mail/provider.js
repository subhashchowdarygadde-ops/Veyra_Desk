'use strict';
// Mail provider contract. A provider sends one message and returns the provider's message id.
//
//   send({ to, subject, text, html, idempotencyKey }) -> Promise<{ id }>
//
// A failure is a MailError. `retryable` is true when a later attempt may succeed (network trouble, rate limits,
// server errors); false for a refusal that retrying will not fix (invalid address, rejected content).
// Provider messages are cleaned by safeReason() before they are stored or shown: no keys, addresses or links.
class MailError extends Error {
  constructor(message, { retryable = false, status = null } = {}) {
    super(message);
    this.name = 'MailError';
    this.retryable = retryable;
    this.status = status;
  }
}

// Text that is safe to store in the audit trail and show to an administrator.
function safeReason(text) {
  return String(text || 'unknown error')
    .replace(/re_[A-Za-z0-9_]{6,}/g, '[redacted]')
    .replace(/whsec_[A-Za-z0-9+/=]+/g, '[redacted]')
    .replace(/[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/g, '[address]')
    .replace(/https?:\/\/\S+/g, '[link]')
    .replace(/#\/invite\/\S+/g, '[link]')
    .slice(0, 200);
}

module.exports = { MailError, safeReason };
