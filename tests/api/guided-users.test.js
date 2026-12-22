'use strict';
// Guided "add a user". Review writes nothing; create is all-or-nothing and reuses the bulk-onboarding services.
// The mail provider is an in-memory double; no test contacts a real mail service.
//   node --test tests/api/guided-users.test.js
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createServer } = require('../../server');
const { seedDemo, DEMO_PASSWORD } = require('../../server/seed');
const { MailError } = require('../../server/services/mail/provider');

const MAIL = { sent: [], failures: [], async send(message) { MAIL.sent.push(message); const f = MAIL.failures.shift(); if (f) throw f; return { id: `msg_${MAIL.sent.length}` }; } };
let server;
let db;
let base;
let admin;

async function call(method, urlPath, { body, session } = {}) {
  const h = {};
  if (session) h.cookie = session.cookie;
  if (session && method !== 'GET') h['x-csrf-token'] = session.csrf;
  let payload;
  if (body !== undefined) { h['content-type'] = 'application/json'; payload = JSON.stringify(body); }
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

const uniq = (label) => `${label}${crypto.randomBytes(3).toString('hex')}`;
const userCount = () => db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
const teamsOf = () => db.prepare('SELECT id, name FROM teams WHERE active = 1 ORDER BY id').all();
const orgOf = () => db.prepare('SELECT id, name FROM organisations ORDER BY id LIMIT 1').get();

function staffBody(extra = {}) {
  const name = uniq('guided');
  const teams = teamsOf();
  const org = orgOf();
  return {
    username: name, fullName: `Guided ${name}`, email: `${name}@example.com`, role: 'staff', permissionTemplate: 'support_engineer',
    orgIds: [org.id], teamIds: teams.slice(0, 2).map((t) => t.id), employeeId: `E-${name}`, jobTitle: 'Analyst',
    ...extra,
  };
}

before(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'veyra-guided-'));
  ({ server, db } = createServer({
    dataDir: dir, dbFile: path.join(dir, 'tracker.db'), uploadDir: path.join(dir, 'uploads'),
    mailer: MAIL, publicUrl: 'https://veyra.test',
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

test('review returns a summary, with the first team as primary, and writes nothing', async () => {
  const before = userCount();
  const body = staffBody();
  const res = await call('POST', '/api/users/guided/review', { session: admin, body });
  assert.equal(res.status, 200, res.text);
  assert.equal(userCount(), before, 'review must not create anyone');
  const s = res.body.summary;
  assert.equal(s.roleLabel, 'Staff');
  assert.equal(s.teams.length, 2);
  assert.equal(s.teams[0].primary, true);
  assert.equal(s.teams[1].primary, false);
  assert.equal(s.organisations.length, 1);
  assert.ok(s.seats.limit >= s.seats.activeUsers);
});

test('review refuses a username or an email that already exists in this workspace', async () => {
  const existing = db.prepare("SELECT username, email FROM users WHERE username = 'admin'").get();
  const byName = await call('POST', '/api/users/guided/review', { session: admin, body: staffBody({ username: existing.username }) });
  assert.equal(byName.status, 409);
  const byEmail = await call('POST', '/api/users/guided/review', { session: admin, body: staffBody({ email: existing.email }) });
  assert.equal(byEmail.status, 409);
  assert.match(byEmail.body.error || byEmail.text, /already has an account/);
});

test('a client user needs exactly one organisation and cannot be given teams', async () => {
  const org = orgOf();
  const name = uniq('client');
  const base = { username: name, fullName: `Client ${name}`, email: `${name}@example.com`, role: 'client', orgId: org.id };
  const ok = await call('POST', '/api/users/guided/review', { session: admin, body: base });
  assert.equal(ok.status, 200, ok.text);
  assert.equal(ok.body.summary.client.id, org.id);
  const withTeam = await call('POST', '/api/users/guided/review', { session: admin, body: { ...base, teamIds: [teamsOf()[0].id] } });
  assert.equal(withTeam.status, 400);
  const noOrg = await call('POST', '/api/users/guided/review', { session: admin, body: { ...base, orgId: undefined } });
  assert.equal(noOrg.status, 400);
});

test('ids that are not positive integers, or repeated, are refused rather than dropped', async () => {
  const team = teamsOf()[0].id;
  const notNumber = await call('POST', '/api/users/guided/review', { session: admin, body: staffBody({ teamIds: ['abc'] }) });
  assert.equal(notNumber.status, 400);
  const repeated = await call('POST', '/api/users/guided/review', { session: admin, body: staffBody({ teamIds: [team, team] }) });
  assert.equal(repeated.status, 400);
  const unknown = await call('POST', '/api/users/guided/review', { session: admin, body: staffBody({ teamIds: [999999] }) });
  assert.equal(unknown.status, 400);
});

test('create makes the account, grants organisation access, adds team memberships, and emails the invitation', async () => {
  const before = MAIL.sent.length;
  const body = staffBody();
  const res = await call('POST', '/api/users/guided', { session: admin, body });
  assert.equal(res.status, 201, res.text);
  assert.equal(res.body.delivery.status, 'sent');
  assert.equal(res.body.inviteUrl, undefined, 'an emailed link is not returned');
  assert.equal(MAIL.sent.length, before + 1);
  assert.equal(MAIL.sent[MAIL.sent.length - 1].to, body.email);

  const user = db.prepare('SELECT id, role, active, password_hash FROM users WHERE username = ?').get(body.username);
  assert.ok(user, 'account created');
  assert.equal(user.role, 'staff');
  assert.equal(user.active, 1);
  const access = db.prepare('SELECT COUNT(*) AS n FROM org_access WHERE user_id = ?').get(user.id);
  assert.equal(access.n, 1, 'organisation access granted');
  const memberships = db.prepare('SELECT team_id, is_primary FROM team_memberships WHERE user_id = ? ORDER BY team_id').all(user.id);
  assert.equal(memberships.length, 2);
  assert.equal(memberships.filter((m) => m.is_primary).length, 1, 'exactly one primary team');
  const pending = db.prepare("SELECT COUNT(*) AS n FROM user_invitations WHERE user_id = ? AND status = 'pending'").get(user.id);
  assert.equal(pending.n, 1);
  // The password hash is a random, unusable value: no plaintext password exists for this account.
  assert.ok(!user.password_hash.includes(body.username));
});

test('the guided creation is recorded in the audit log with counts only, never the address or the link', async () => {
  const body = staffBody();
  const res = await call('POST', '/api/users/guided', { session: admin, body });
  assert.equal(res.status, 201, res.text);
  const userId = db.prepare('SELECT id FROM users WHERE username = ?').get(body.username).id;
  const row = db.prepare("SELECT detail FROM audit_log WHERE action = 'user.guided_onboard' AND entity_id = ? ORDER BY id DESC LIMIT 1")
    .get(String(userId));
  assert.ok(row, 'audit row written');
  assert.deepEqual(JSON.parse(row.detail), { role: 'staff', organisations: 1, teams: 2 });
  assert.ok(!row.detail.includes(body.email));
  assert.ok(!row.detail.includes('#/invite/'));
});

test('an invalid team in the list writes nothing: the account is not created', async () => {
  const before = userCount();
  const body = staffBody({ teamIds: [teamsOf()[0].id, 999999] });
  const res = await call('POST', '/api/users/guided', { session: admin, body });
  assert.equal(res.status, 400);
  assert.equal(userCount(), before);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM users WHERE username = ?').get(body.username).n, 0);
});

test('when the email cannot be sent, the link is returned once and the account still exists', async () => {
  MAIL.failures.push(new MailError('The mail service rejected the request (HTTP 422).', { retryable: false }));
  const body = staffBody();
  const res = await call('POST', '/api/users/guided', { session: admin, body });
  assert.equal(res.status, 201, res.text);
  assert.equal(res.body.delivery.status, 'failed');
  assert.match(res.body.inviteUrl, /^#\/invite\//, 'the link is shown to the administrator instead');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM users WHERE username = ?').get(body.username).n, 1);
});

test('the guided routes are refused to staff users', async () => {
  const staff = db.prepare("SELECT username FROM users WHERE role = 'staff' ORDER BY id LIMIT 1").get();
  const session = await login(staff.username);
  const review = await call('POST', '/api/users/guided/review', { session, body: staffBody() });
  assert.ok(review.status === 403 || review.status === 401, `review status ${review.status}`);
  const create = await call('POST', '/api/users/guided', { session, body: staffBody() });
  assert.ok(create.status === 403 || create.status === 401, `create status ${create.status}`);
});
