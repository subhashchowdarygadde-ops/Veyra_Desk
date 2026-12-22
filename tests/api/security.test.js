'use strict';
// Request limits and static file security headers.
//   node --test tests/api/security.test.js
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { useServer, baseUrl, request, login, as, findIssue, solvedTicket, orgIdByName, userId, sessionFor, DEMO_PASSWORD } = require('../helpers/harness');

useServer();
test('requests with an oversized JSON body are refused', async () => {
  const s = await as('support1');
  const big = { title: 'x'.repeat(2 * 1024 * 1024), description: 'y', product: 'Reporting' };
  const res = await request('POST', '/api/issues', { session: s, body: big });
  assert.equal(res.status, 413);
});

test('static pages are served with a strict content security policy and no path traversal', async () => {
  const page = await request('GET', '/');
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-security-policy'), /script-src 'self'/);
  assert.equal(page.headers.get('x-frame-options'), 'DENY');
  const traversal = await request('GET', '/..%2F..%2Fpackage.json');
  assert.ok(traversal.status === 404 || !traversal.text.includes('client-issue-tracker'));
});
