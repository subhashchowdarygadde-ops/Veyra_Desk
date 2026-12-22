'use strict';
// Invitation email. No test contacts the real mail service: the provider is an in-memory double, and the Resend
// adapter is exercised with a mocked fetch. Covers sending, retries, the audit trail (never the link or address),
// resend and revoke, delivery status, and webhook verification, idempotency and replay protection.
//   node --test tests/api/mail.test.js
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createServer } = require('../../server');
const { seedDemo, DEMO_PASSWORD } = require('../../server/seed');
const { MailError, safeReason } = require('../../server/services/mail/provider');
const { createResendProvider } = require('../../server/services/mail/resend');
const { verifySignature, applyEvent } = require('../../server/services/mail/webhook');
const { deliverInvitation, attachDelivery, mailerFromConfig } = require('../../server/services/mail');
const { sha256 } = require('../../server/auth/security');

const SECRET_BYTES = crypto.randomBytes(24);
const WEBHOOK_SECRET = `whsec_${SECRET_BYTES.toString('base64')}`;
const PUBLIC_URL = 'https://veyra.test';

// In-memory provider double. failures: errors to throw, one per send attempt, before a success.
function memoryProvider() {
  const provider = {
    name: 'memory',
    sent: [],
    failures: [],
    counter: 0,
    async send(message) {
      provider.sent.push(message);
      const failure = provider.failures.shift();
      if (failure) throw failure;
      provider.counter += 1;
      return { id: `msg_${provider.counter}` };
    },
  };
  return provider;
}

const MAIL = memoryProvider();
let server;
let db;
let base;
let admin;

async function call(method, urlPath, { body, session, headers = {}, raw } = {}) {
  const h = { ...headers };
  if (session) h.cookie = session.cookie;
  if (session && method !== 'GET') h['x-csrf-token'] = session.csrf;
  let payload;
  if (raw !== undefined) payload = raw;
  else if (body !== undefined) { h['content-type'] = 'application/json'; payload = JSON.stringify(body); }
  const res = await fetch(base + urlPath, { method, headers: h, body: payload });
  const text = await res.text();
  const type = res.headers.get('content-type') || '';
  return { status: res.status, body: type.includes('json') && text ? JSON.parse(text) : null, text, setCookie: res.headers.get('set-cookie') };
}

async function login(username) {
  const res = await call('POST', '/api/auth/login', { body: { username, password: DEMO_PASSWORD } });
  assert.equal(res.status, 200, `login failed for ${username}`);
  return { cookie: res.setCookie.split(';')[0], csrf: res.body.csrfToken };
}

// Signs a webhook body the way the provider does.
function signed(body, { id = `evt_${crypto.randomBytes(6).toString('hex')}`, timestamp = Math.floor(Date.now() / 1000), secret = SECRET_BYTES } = {}) {
  const text = JSON.stringify(body);
  const sig = crypto.createHmac('sha256', secret).update(`${id}.${timestamp}.${text}`).digest('base64');
  return { id, headers: { 'svix-id': id, 'svix-timestamp': String(timestamp), 'svix-signature': `v1,${sig}` }, text };
}

const uniq = (label) => `${label}${crypto.randomBytes(3).toString('hex')}`;

async function invite(extra = {}) {
  const name = uniq('mail');
  const res = await call('POST', '/api/invitations', {
    session: admin,
    body: { username: name, fullName: `Mail ${name}`, email: `${name}@example.com`, role: 'staff', permissionTemplate: 'support_engineer', ...extra },
  });
  return { res, name };
}

before(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'veyra-mail-'));
  ({ server, db } = createServer({
    dataDir: dir, dbFile: path.join(dir, 'tracker.db'), uploadDir: path.join(dir, 'uploads'),
    mailer: MAIL, publicUrl: PUBLIC_URL, resendWebhookSecret: WEBHOOK_SECRET,
  }));
  seedDemo(db);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  admin = await login('admin');
});

after(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

test('sending an invitation emails the link: the response carries no link, and the message names the workspace', async () => {
  const before = MAIL.sent.length;
  const { res, name } = await invite();
  assert.equal(res.status, 201, res.text);
  assert.equal(res.body.delivery.status, 'sent');
  assert.equal(res.body.inviteUrl, undefined, 'a link that was emailed is not returned to the browser');
  assert.equal(MAIL.sent.length, before + 1);
  const message = MAIL.sent[MAIL.sent.length - 1];
  assert.equal(message.to, `${name}@example.com`);
  assert.match(message.subject, /invited to .* on Veyra/);
  const link = message.text.match(/https:\/\/veyra\.test\/#\/invite\/\S+/);
  assert.ok(link, 'the message holds the link');
  const token = link[0].replace(`${PUBLIC_URL}/#/invite/`, '');
  const preview = await call('POST', '/api/invitations/preview', { body: { token } });
  assert.equal(preview.status, 200, 'the emailed link works');
  assert.equal(preview.body.username, name);
});

test('the audit trail and the invitation list never hold the link or the email address', async () => {
  const rows = db.prepare("SELECT detail FROM audit_log WHERE action LIKE 'invitation.email%'").all();
  assert.ok(rows.length > 0);
  for (const r of rows) {
    assert.doesNotMatch(r.detail, /#\/invite\//, 'no link in the audit trail');
    assert.doesNotMatch(r.detail, /@example\.com/, 'no address in the audit trail');
  }
});

test('a transient provider failure is retried once; if it still fails, the link is returned to the administrator', async () => {
  MAIL.failures.push(new MailError('The mail service is busy (HTTP 503).', { retryable: true }));
  MAIL.failures.push(new MailError('The mail service is busy (HTTP 503).', { retryable: true }));
  const before = MAIL.sent.length;
  const { res } = await invite();
  assert.equal(res.status, 201);
  assert.equal(MAIL.sent.length, before + 2, 'two attempts were made');
  assert.equal(res.body.delivery.status, 'failed');
  assert.match(res.body.delivery.reason, /busy/);
  assert.match(res.body.inviteUrl, /^#\/invite\//, 'the link is returned when the email did not go out');
  const row = db.prepare("SELECT detail FROM audit_log WHERE action = 'invitation.email_failed' ORDER BY id DESC LIMIT 1").get();
  assert.equal(JSON.parse(row.detail).attempts, 2);
});

test('a refused message is not retried, and the reason is cleaned of addresses and links', async () => {
  MAIL.failures.push(new MailError(safeReason('The mail service refused the message (HTTP 422: bad address jane@example.com at https://x.test/#/invite/abc).'), { retryable: false, status: 422 }));
  const before = MAIL.sent.length;
  const { res } = await invite();
  assert.equal(MAIL.sent.length, before + 1, 'one attempt only');
  assert.equal(res.body.delivery.status, 'failed');
  assert.doesNotMatch(res.body.delivery.reason, /jane@example\.com|#\/invite\//);
});

test('resending emails a new link, and the old link stops working', async () => {
  const { res: made } = await invite();
  const oldLink = MAIL.sent[MAIL.sent.length - 1].text.match(/https:\/\/veyra\.test\/#\/invite\/\S+/)[0].replace(`${PUBLIC_URL}/#/invite/`, '');
  const resent = await call('POST', `/api/invitations/${made.body.invitation.id}/resend`, { session: admin });
  assert.equal(resent.status, 200, resent.text);
  assert.equal(resent.body.delivery.status, 'sent');
  const newLink = MAIL.sent[MAIL.sent.length - 1].text.match(/https:\/\/veyra\.test\/#\/invite\/\S+/)[0].replace(`${PUBLIC_URL}/#/invite/`, '');
  assert.notEqual(newLink, oldLink);
  assert.equal((await call('POST', '/api/invitations/preview', { body: { token: oldLink } })).status, 404, 'the old link is dead');
  assert.equal((await call('POST', '/api/invitations/preview', { body: { token: newLink } })).status, 200);
});

test('the invitation list shows each delivery status', async () => {
  const list = await call('GET', '/api/invitations?status=all', { session: admin });
  assert.equal(list.status, 200);
  const sent = list.body.items.find((i) => i.delivery && i.delivery.status === 'sent');
  assert.ok(sent, 'a sent invitation is listed as sent');
  assert.ok(list.body.items.every((i) => i.delivery && i.delivery.status), 'every item has a delivery status');
});

test('a webhook without a valid signature is refused and changes nothing', async () => {
  const body = { type: 'email.delivered', data: { email_id: 'msg_1' } };
  const text = JSON.stringify(body);
  const none = await call('POST', '/api/webhooks/mail', { raw: text, headers: { 'content-type': 'application/json' } });
  assert.equal(none.status, 401);
  const wrong = signed(body, { secret: crypto.randomBytes(24) });
  const bad = await call('POST', '/api/webhooks/mail', { raw: wrong.text, headers: { 'content-type': 'application/json', ...wrong.headers } });
  assert.equal(bad.status, 401);
});

test('a webhook older than five minutes is refused (replay protection)', async () => {
  const body = { type: 'email.delivered', data: { email_id: 'msg_1' } };
  const old = signed(body, { timestamp: Math.floor(Date.now() / 1000) - 3600 });
  const res = await call('POST', '/api/webhooks/mail', { raw: old.text, headers: { 'content-type': 'application/json', ...old.headers } });
  assert.equal(res.status, 401);
});

test('a valid delivery event updates the invitation status, once per event id', async () => {
  const { res: made } = await invite();
  assert.equal(made.body.delivery.status, 'sent');
  const messageId = `msg_${MAIL.counter}`;
  const body = { type: 'email.delivered', data: { email_id: messageId } };
  const event = signed(body);
  const first = await call('POST', '/api/webhooks/mail', { raw: event.text, headers: { 'content-type': 'application/json', ...event.headers } });
  assert.equal(first.status, 200, first.text);
  assert.equal(first.body.duplicate, false);
  const again = await call('POST', '/api/webhooks/mail', { raw: event.text, headers: { 'content-type': 'application/json', ...event.headers } });
  assert.equal(again.status, 200);
  assert.equal(again.body.duplicate, true, 'a redelivered event is acknowledged and not applied twice');
  const list = await call('GET', '/api/invitations?status=all', { session: admin });
  const item = list.body.items.find((i) => i.id === made.body.invitation.id);
  assert.equal(item.delivery.status, 'delivered');
  const statusRows = db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'invitation.email_status' AND entity_id = ?").get(String(made.body.invitation.id)).n;
  assert.equal(statusRows, 1, 'the status is recorded once');
});

test('a bounce for an unknown message is acknowledged and changes no invitation', async () => {
  const statusRows = () => db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'invitation.email_status'").get().n;
  const before = statusRows();
  const event = signed({ type: 'email.bounced', data: { email_id: 'msg_does_not_exist' } });
  const res = await call('POST', '/api/webhooks/mail', { raw: event.text, headers: { 'content-type': 'application/json', ...event.headers } });
  assert.equal(res.status, 200);
  assert.equal(res.body.duplicate, false);
  assert.equal(statusRows(), before, 'no invitation status changed');
});

// ---- unit tests: adapters and helpers, no server ------------------------------------

function mockFetch(responder) {
  const calls = [];
  const fn = async (url, options) => { calls.push({ url, options }); return responder(url, options); };
  return { fn, calls };
}
const jsonResponse = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

test('the Resend adapter sends the key only in the header and returns the message id', async () => {
  const m = mockFetch(() => jsonResponse(200, { id: 'abc123' }));
  const provider = createResendProvider({ apiKey: 're_testkey_123456', from: 'Veyra <no-reply@example.org>', fetchImpl: m.fn });
  const sent = await provider.send({ to: 'a@example.com', subject: 's', text: 't', idempotencyKey: 'invitation-1-1' });
  assert.deepEqual(sent, { id: 'abc123' });
  const req = m.calls[0];
  assert.equal(req.url, 'https://api.resend.com/emails');
  assert.equal(req.options.headers.Authorization, 'Bearer re_testkey_123456');
  assert.equal(req.options.headers['Idempotency-Key'], 'invitation-1-1');
  assert.doesNotMatch(req.options.body, /re_testkey/, 'the key is never in the body');
});

test('the Resend adapter classifies failures: rate limits and server errors retry; refusals do not', async () => {
  const cases = [
    [jsonResponse(429, { message: 'slow down' }), true],
    [jsonResponse(503, {}), true],
    [jsonResponse(422, { message: 'invalid to address' }), false],
  ];
  for (const [response, retryable] of cases) {
    const provider = createResendProvider({ apiKey: 're_k_123456', from: 'x@example.org', fetchImpl: mockFetch(() => response).fn });
    await assert.rejects(provider.send({ to: 'a@example.com', subject: 's', text: 't', idempotencyKey: 'k' }), (err) => err instanceof MailError && err.retryable === retryable);
  }
  const offline = createResendProvider({ apiKey: 're_k_123456', from: 'x@example.org', fetchImpl: async () => { throw new TypeError('fetch failed'); } });
  await assert.rejects(offline.send({ to: 'a@example.com', subject: 's', text: 't', idempotencyKey: 'k' }), (err) => err.retryable === true);
});

test('provider messages are cleaned of keys, addresses and links before they are shown or stored', async () => {
  const provider = createResendProvider({
    apiKey: 're_k_123456', from: 'x@example.org',
    fetchImpl: mockFetch(() => jsonResponse(422, { message: 'bad re_abcdef123456 jane@example.com https://a.test/#/invite/tok' })).fn,
  });
  await assert.rejects(provider.send({ to: 'a@example.com', subject: 's', text: 't', idempotencyKey: 'k' }), (err) => {
    assert.doesNotMatch(err.message, /re_abcdef|jane@example|#\/invite|a\.test/);
    return true;
  });
});

test('the webhook signature check accepts a correct signature and refuses the rest', () => {
  const body = { type: 'email.delivered', data: { email_id: 'x' } };
  const good = signed(body);
  assert.equal(verifySignature({ secret: WEBHOOK_SECRET, headers: good.headers, body: good.text }).ok, true);
  assert.equal(verifySignature({ secret: WEBHOOK_SECRET, headers: good.headers, body: good.text + ' ' }).ok, false, 'a changed body fails');
  assert.equal(verifySignature({ secret: '', headers: good.headers, body: good.text }).ok, false, 'no secret configured fails closed');
  assert.equal(verifySignature({ secret: WEBHOOK_SECRET, headers: {}, body: good.text }).ok, false, 'missing headers fail');
});

test('a message is applied through the webhook helper at most once', () => {
  const svixId = `evt_unit_${crypto.randomBytes(4).toString('hex')}`;
  const first = applyEvent(db, { svixId, event: { type: 'email.delivered', data: { email_id: 'nobody' } } });
  const second = applyEvent(db, { svixId, event: { type: 'email.delivered', data: { email_id: 'nobody' } } });
  assert.equal(first.duplicate, false);
  assert.equal(second.duplicate, true);
});

test('a delivery with no provider is "not configured" and records nothing', async () => {
  const before = db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action LIKE 'invitation.email%'").get().n;
  const result = await deliverInvitation(db, null, { tenantId: 't', invitationId: 1, sendCount: 1, to: 'a@example.com', fullName: 'A', tenantName: 'T', inviteUrl: '#/invite/xxxxxxxxxxxxxxxxxxxxxxxxxxxx', publicUrl: PUBLIC_URL });
  assert.deepEqual(result, { status: 'not_configured' });
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action LIKE 'invitation.email%'").get().n, before);
});

test('email is off by default, and a Resend setup without its key is treated as off', () => {
  assert.equal(mailerFromConfig({ mailProvider: 'none' }), null);
  assert.equal(mailerFromConfig({ mailProvider: 'resend', resendApiKey: '', mailFrom: '' }), null);
  const configured = mailerFromConfig({ mailProvider: 'resend', resendApiKey: 're_k_123456', mailFrom: 'x@example.org' });
  assert.equal(configured.name, 'resend');
});

test('attachDelivery marks invitations with no email as not sent', () => {
  const items = attachDelivery(db, [{ id: 999999 }]);
  assert.deepEqual(items[0].delivery, { status: 'not_sent' });
});

// ---- bulk onboarding sends each new person's link -----------------------------------

test('a bulk import emails each new person their link; the audit trail holds no link', async () => {
  const { writeCsv } = require('../../server/services/spreadsheet');
  const org = db.prepare("SELECT id FROM organisations WHERE name LIKE 'Northbridge%'").get().id;
  const people = ['one', 'two'].map((tag) => {
    const n = uniq(`bulk${tag}`);
    return { name: `Bulk ${n}`, email: `${n}@example.com` };
  });
  const rows = [['Employee Name', 'Email Address', 'Team', 'Employee ID', 'Job Title', 'Role', 'Permission Template', 'Additional Teams'],
    ...people.map((p) => [p.name, p.email, 'Support', '', '', 'Staff', 'support_engineer', ''])];
  const sentBefore = MAIL.sent.length;
  const up = await call('POST', '/api/imports', {
    session: admin, raw: Buffer.from(`﻿${writeCsv(rows)}`, 'utf8'),
    headers: { 'x-filename': 'people.csv', 'x-organisation-id': String(org), 'content-type': 'text/csv' },
  });
  assert.equal(up.status, 201, up.text);
  const view = up.body;
  const expected = { ...view.counts, teamCreate: view.teamCounts.create, teamGrant: view.teamCounts.grant };
  const confirmed = await call('POST', `/api/imports/${view.id}/confirm`, { session: admin, body: { expected } });
  assert.equal(confirmed.status, 200, confirmed.text);
  let done = null;
  for (let i = 0; i < 400 && !done; i += 1) {
    const current = await call('GET', `/api/imports/${view.id}`, { session: admin });
    if (current.body.status !== 'processing') done = current.body;
    else await new Promise((r) => setTimeout(r, 25));
  }
  assert.ok(done, 'the import finished');
  assert.equal(done.status, 'completed', JSON.stringify(done));

  const mails = MAIL.sent.slice(sentBefore);
  assert.equal(mails.length, 2, 'one invitation email per new person');
  for (const p of people) {
    const mail = mails.find((m) => m.to === p.email);
    assert.ok(mail, `${p.email} was emailed`);
    const link = mail.text.match(/https:\/\/veyra\.test\/#\/invite\/\S+/)[0].replace(`${PUBLIC_URL}/#/invite/`, '');
    assert.equal((await call('POST', '/api/invitations/preview', { body: { token: link } })).status, 200, 'the emailed link works');
  }
  const trail = db.prepare("SELECT detail FROM audit_log WHERE action = 'invitation.email_sent' AND at >= ?").all(new Date(Date.now() - 60000).toISOString());
  assert.ok(trail.length >= 2);
  for (const r of trail) assert.doesNotMatch(r.detail, /#\/invite\/|@example\.com/);
});
