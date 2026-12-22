'use strict';
// Sign-in, sessions and CSRF.
//   node --test tests/api/auth.test.js
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { useServer, baseUrl, request, login, as, findIssue, solvedTicket, orgIdByName, userId, sessionFor, DEMO_PASSWORD } = require('../helpers/harness');

useServer();
test('unauthenticated API requests are rejected', async () => {
  const res = await request('GET', '/api/issues');
  assert.equal(res.status, 401);
});

test('wrong password gives the same generic error as an unknown user', async () => {
  const wrong = await request('POST', '/api/auth/login', { body: { username: 'client.nb1', password: 'nope-nope-1' } });
  const unknown = await request('POST', '/api/auth/login', { body: { username: 'nobody-here', password: 'nope-nope-1' } });
  assert.equal(wrong.status, 401);
  assert.equal(unknown.status, 401);
  assert.equal(wrong.body.error, unknown.body.error);
});

test('login sets an HttpOnly, SameSite=Strict session cookie and /me returns the verified identity', async () => {
  const res = await request('POST', '/api/auth/login', { body: { username: 'client.nb1', password: DEMO_PASSWORD } });
  assert.equal(res.status, 200);
  const cookie = res.headers.get('set-cookie');
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Strict/);
  const s = await as('client.nb1');
  const me = await request('GET', '/api/auth/me', { session: s });
  assert.equal(me.body.user.fullName, 'Elena Brooks');
  assert.equal(me.body.user.orgName, 'Northbridge Asset Management');
  assert.equal(me.body.csrfToken, s.csrf);
});

test('state-changing requests without the CSRF token are refused', async () => {
  const s = await as('client.nb1');
  const res = await request('POST', '/api/issues', {
    session: s, csrf: false,
    body: { title: 'CSRF attempt', description: 'Should never be created.', product: 'Reporting', category: 'Other', priority: 'Low' },
  });
  assert.equal(res.status, 403);
});

test('repeated failed sign-ins for one username are throttled', async () => {
  let last;
  for (let i = 0; i < 6; i++) {
    last = await request('POST', '/api/auth/login', { body: { username: 'ratelimit.test', password: 'wrong-password-1' } });
  }
  assert.equal(last.status, 429);
});

test('logout invalidates the session', async () => {
  const s = await as('client.nb2');
  const out = await request('POST', '/api/auth/logout', { session: s });
  assert.equal(out.status, 200);
  const after2 = await request('GET', '/api/auth/me', { session: s });
  assert.equal(after2.status, 401);
});
