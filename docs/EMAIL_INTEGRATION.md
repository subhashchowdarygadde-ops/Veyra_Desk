# Invitation email (Resend)

Status: **implemented and tested against a mock provider only.** No real email has been sent, and real delivery has not
been verified. Staging credentials and a verified sending domain are required before it can be claimed to work.

## How it behaves

- `MAIL_PROVIDER=none` (the default): nothing is sent. Invitation links are shown once to the administrator, as before.
- `MAIL_PROVIDER=resend` with all required settings: the invitation is emailed. The response to the browser carries
  no link. If sending fails, the link is returned to the administrator, with the reason.
- A transient failure (rate limit, server error, timeout) is retried once in the same request. A refused message
  (for example an invalid address) is not retried.
- Resend does not receive the link through a queue: links are never stored, so there is no retry job. The administrator
  resends from the Invitations screen, which issues a new link and invalidates the old one.
- Delivery status comes back by webhook (`POST /api/webhooks/mail`). Each event is verified with the Svix signature
  scheme, refused if it is more than five minutes old, and applied once per event id.
- Nothing about an email is logged except counts and a provider message id. The address, the link and the keys are never
  written to the audit trail or to logs. Provider error text is cleaned of keys, addresses and links before it is shown.

## Configuration (environment only)

| Variable | Required for Resend | Notes |
|---|---|---|
| `MAIL_PROVIDER` | yes | Set to `resend`. Any other value, including unset, means no email. |
| `RESEND_API_KEY` | yes | Secret. Environment only. Never put it in a file in the repository. |
| `MAIL_FROM` | yes | A sender address on the verified domain, for example `Veyra <no-reply@your-domain>`. |
| `RESEND_WEBHOOK_SECRET` | for status updates | The signing secret of the webhook endpoint (`whsec_...`). |
| `PUBLIC_URL` | yes | The public HTTPS address of the installation. Links in emails are built from it. |

A Resend setup without its key is treated as off, and the server prints a warning at start-up.

## Steps to enable real delivery (not yet done)

1. Create a Resend account and verify the sending domain (DNS records supplied by Resend).
2. Create an API key with send permission only, and a webhook endpoint at `<PUBLIC_URL>/api/webhooks/mail`
   subscribed to delivered, delayed, bounced and complained events.
3. Set the variables above in the environment of the staging server only.
4. Send an invitation to a test mailbox owned by the team. Confirm the message arrives, the Invitations screen shows
   "Delivered", and the audit trail holds no address or link.
5. Only after step 4, repeat in production with the approval of the owner.

## What the automated tests prove

`tests/api/mail.test.js` (19 tests) and `tests/api/guided-users.test.js` cover, with a mocked provider and a mocked
HTTP client:

- success: the link is emailed, not returned; the message names the workspace and expiry;
- transient failure: retried once, and returned to the administrator if it still fails;
- refusal: not retried, and the reason is cleaned of keys, addresses and links;
- resend: new link, old link no longer works;
- webhook: missing or wrong signature refused; replayed event refused; a valid event applied once;
- the Resend adapter sends the key only in the authorisation header, and classifies rate limits and server errors as retryable;
- no provider: "not configured", nothing recorded;
- bulk onboarding and guided add user send one email per new person.

These tests do **not** contact Resend. They show the code handles the documented responses correctly. They do not show
that Resend accepts this sender, domain or payload in a real account.
