'use strict';
// Resend adapter for the mail provider contract (see provider.js). It calls the Resend REST API over HTTPS.
// The API key is sent only in the Authorization header. It is never logged, stored or returned to a browser.
// fetchImpl can be replaced in tests; no test calls the real service.
const { MailError, safeReason } = require('./provider');

const API_URL = 'https://api.resend.com/emails';
const TIMEOUT_MS = 8000;

function createResendProvider({ apiKey, from, fetchImpl = globalThis.fetch, timeoutMs = TIMEOUT_MS }) {
  if (!apiKey || !from) throw new MailError('Resend needs RESEND_API_KEY and MAIL_FROM to be set.');
  return {
    name: 'resend',
    async send({ to, subject, text, html, idempotencyKey }) {
      let res;
      try {
        res = await fetchImpl(API_URL, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
            // Resend returns the first result for a repeated key, so a retried send cannot deliver twice.
            'Idempotency-Key': idempotencyKey,
          },
          body: JSON.stringify({ from, to: [to], subject, text, html }),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (err) {
        throw new MailError(`Could not reach the mail service (${err && err.name ? err.name : 'network error'}).`, { retryable: true });
      }
      if (res.ok) {
        const data = await res.json().catch(() => ({}));
        if (!data || !data.id) throw new MailError('The mail service accepted the request but returned no message id.', { retryable: true, status: res.status });
        return { id: String(data.id) };
      }
      let detail = '';
      try {
        detail = safeReason((await res.json()).message);
      } catch {
        // No readable body: the status code is enough.
      }
      const retryable = res.status === 429 || res.status >= 500;
      throw new MailError(`The mail service refused the message (HTTP ${res.status}${detail ? `: ${detail}` : ''}).`, { retryable, status: res.status });
    },
  };
}

module.exports = { createResendProvider, API_URL };
