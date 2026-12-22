'use strict';
// Attachments and file downloads.
//   node --test tests/api/attachments.test.js
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { useServer, baseUrl, request, login, as, findIssue, solvedTicket, orgIdByName, userId, sessionFor, DEMO_PASSWORD } = require('../helpers/harness');

useServer();
test('attachments: allowed types are stored; executable types are refused; cross-client download is blocked', async () => {
  const staff = await as('support1');
  const issue = await findIssue(staff, 'Unable to sign in after password reset');
  const hwClient = await as('client.hw1');

  const up = await request('POST', `/api/issues/${issue.id}/attachments?name=${encodeURIComponent('login-log.txt')}`, {
    session: hwClient, raw: 'user: a.reset\nerror: token expired\n', headers: { 'content-type': 'application/octet-stream' },
  });
  assert.equal(up.status, 201);
  const attId = up.body.attachment.id;

  const exe = await request('POST', `/api/issues/${issue.id}/attachments?name=run.exe`, {
    session: hwClient, raw: 'MZ', headers: { 'content-type': 'application/octet-stream' },
  });
  assert.equal(exe.status, 400);

  const download = await request('GET', `/api/attachments/${attId}`, { session: hwClient });
  assert.equal(download.status, 200);
  assert.equal(download.text, 'user: a.reset\nerror: token expired\n');
  assert.match(download.headers.get('content-disposition'), /^attachment/);

  const nbClient = await as('client.nb1');
  const blocked = await request('GET', `/api/attachments/${attId}`, { session: nbClient });
  assert.equal(blocked.status, 404);

  const internal = await request('POST', `/api/issues/${issue.id}/attachments?name=${encodeURIComponent('internal-trace.txt')}`, {
    session: staff, raw: 'trace', headers: { 'content-type': 'application/octet-stream' },
  });
  assert.equal(internal.body.attachment.visibility, 'internal');
  const hidden = await request('GET', `/api/attachments/${internal.body.attachment.id}`, { session: hwClient });
  assert.equal(hidden.status, 404);
});
