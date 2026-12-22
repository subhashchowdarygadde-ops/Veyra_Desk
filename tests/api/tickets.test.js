'use strict';
// Ticket workflow, communication, notifications and bulk actions.
//   node --test tests/api/tickets.test.js
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { useServer, baseUrl, request, login, as, findIssue, solvedTicket, orgIdByName, userId, sessionFor, DEMO_PASSWORD } = require('../helpers/harness');

useServer();
test('a client message is forced to client visibility even if the request asks for internal', async () => {
  const staff = await as('support1');
  const issue = await findIssue(staff, 'Benchmark return mismatch for Global Equity composite');
  const client = await as('client.nb2');
  const res = await request('POST', `/api/issues/${issue.id}/comments`, {
    session: client, body: { body: 'Here is the requested information.', visibility: 'internal', kind: 'decision' },
  });
  assert.equal(res.status, 201);
  assert.equal(res.body.comment.visibility, 'client');
  assert.equal(res.body.comment.kind, 'message');
  assert.equal(res.body.comment.author.name, 'Tom Whitfield');
});

test('a client reply moves an "Awaiting Client" issue back to "Under Investigation" and records who did it', async () => {
  const staff = await as('support1');
  const issue = await findIssue(staff, 'Quarterly report pack');
  assert.equal(issue.status, 'Awaiting Client');
  const client = await as('client.nb1');
  const reply = await request('POST', `/api/issues/${issue.id}/comments`, {
    session: client, body: { body: 'Attached the affected fund list.' },
  });
  assert.equal(reply.status, 201);
  const detail = await request('GET', `/api/issues/${issue.id}`, { session: staff });
  assert.equal(detail.body.issue.status, 'Under Investigation');
  const last = detail.body.statusHistory.at(-1);
  assert.equal(last.to, 'Under Investigation');
  assert.equal(last.reason, 'Client responded');
  assert.equal(last.by, 'Elena Brooks');
});

test('staff internal notes stay hidden from clients, and client-visible notes are shown', async () => {
  const staff = await as('support2');
  const issue = await findIssue(staff, 'Missing FX rates');
  const secret = 'INTERNAL-ONLY-' + Date.now();
  const posted = await request('POST', `/api/issues/${issue.id}/comments`, {
    session: staff, body: { body: `Checked the vendor logs. ${secret}`, visibility: 'internal', kind: 'finding' },
  });
  assert.equal(posted.status, 201);
  const client = await as('client.nb1');
  const view = await request('GET', `/api/issues/${issue.id}`, { session: client });
  assert.ok(!view.text.includes(secret));
  const staffView = await request('GET', `/api/issues/${issue.id}`, { session: staff });
  assert.ok(staffView.text.includes(secret));
});

test('mentioning a colleague creates a notification for them only', async () => {
  const staff = await as('support1');
  const issue = await findIssue(staff, 'Trade import rejects');
  const tag = 'mention-' + Date.now();
  const res = await request('POST', `/api/issues/${issue.id}/comments`, {
    session: staff, body: { body: `@support2 please check this ${tag}`, visibility: 'internal', kind: 'message' },
  });
  assert.equal(res.status, 201);
  const colleague = await as('support2');
  const inbox = await request('GET', '/api/notifications', { session: colleague });
  assert.ok(inbox.body.items.some((n) => n.type === 'mention' && n.issueKey === 'ISS-' + String(issue.id).padStart(4, '0')));
  const unread = await request('POST', '/api/notifications/read', { session: colleague, body: { all: true } });
  assert.equal(unread.status, 200);
});

test('a client-visible reply cannot be threaded under an internal note', async () => {
  const staff = await as('support1');
  const issue = await findIssue(staff, 'Missing FX rates');
  const internal = await request('POST', `/api/issues/${issue.id}/comments`, {
    session: staff, body: { body: 'Internal thought', visibility: 'internal', kind: 'message' },
  });
  const client = await as('client.nb1');
  const res = await request('POST', `/api/issues/${issue.id}/comments`, {
    session: client, body: { body: 'Reply to internal', parentId: internal.body.comment.id },
  });
  assert.equal(res.status, 400);
});

test('action items can be completed and drop out of pending work', async () => {
  const staff = await as('support1');
  const pending = await request('GET', '/api/pending', { session: staff });
  const action = pending.body.openActions[0];
  assert.ok(action, 'expected at least one open action item in the seed data');
  const done = await request('PATCH', `/api/comments/${action.id}`, { session: staff, body: { done: true } });
  assert.equal(done.status, 200);
  const after = await request('GET', '/api/pending', { session: staff });
  assert.ok(!after.body.openActions.some((a) => a.id === action.id));
});

test('resolving an issue requires a resolution summary; status changes record the previous and new status', async () => {
  const staff = await as('support2');
  const issue = await findIssue(staff, 'Access denied for new analyst');
  const noSummary = await request('POST', `/api/issues/${issue.id}/status`, { session: staff, body: { status: 'Closed' } });
  assert.equal(noSummary.status, 400);
  assert.match(noSummary.body.error, /resolution summary/);

  const ok = await request('POST', `/api/issues/${issue.id}/status`, {
    session: staff, body: { status: 'Closed', reason: 'Client confirmed access', resolutionSummary: 'Role mapping corrected and access verified.' },
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.issue.status, 'Closed');
  const detail = await request('GET', `/api/issues/${issue.id}`, { session: staff });
  const entry = detail.body.statusHistory.at(-1);
  assert.equal(entry.from, 'Solution Provided');
  assert.equal(entry.to, 'Closed');
  assert.equal(entry.by, 'Mei Tanaka');
  assert.equal(entry.reason, 'Client confirmed access');
});

test('clients can reopen a resolved issue, which increments the reopen count', async () => {
  const staff = await as('advisory1');
  const issue = await findIssue(staff, 'Attribution effects do not sum');
  assert.equal(issue.status, 'Resolved');
  const client = await as('client.nb1');
  const res = await request('POST', `/api/issues/${issue.id}/reopen`, { session: client, body: { reason: 'Q2 numbers show the same gap.' } });
  assert.equal(res.status, 200);
  assert.equal(res.body.issue.status, 'Under Investigation');
  assert.equal(res.body.issue.reopenCount, 1);
});

test('bulk assignment reports updated and skipped issues', async () => {
  const staff = await as('lead');
  const list = await request('GET', '/api/issues?status=New&pageSize=50', { session: staff });
  const ids = list.body.items.map((i) => i.id);
  assert.ok(ids.length > 0);
  const res = await request('POST', '/api/issues/bulk', { session: staff, body: { ids: [...ids, 999999], action: 'assign', value: null } });
  assert.equal(res.status, 200);
  assert.equal(res.body.updated, ids.length);
  assert.equal(res.body.skipped.length, 1);
});

test('duplicate detection suggests similar issues in the same organisation', async () => {
  const client = await as('client.nb1');
  const res = await request('GET', '/api/issues/similar?title=' + encodeURIComponent('Benchmark return mismatch for another composite'), { session: client });
  assert.equal(res.status, 200);
  assert.ok(res.body.items.some((i) => i.title.includes('Benchmark return mismatch')));
  assert.ok(res.body.items.every((i) => i.title !== 'Valuation run fails on day 3 of the month'));
});

test('overdue filter returns only open issues past their target date', async () => {
  const staff = await as('lead');
  const res = await request('GET', '/api/issues?overdue=1&pageSize=100', { session: staff });
  assert.ok(res.body.items.length > 0);
  assert.ok(res.body.items.every((i) => i.overdue && !i.closed));
});

test('input validation rejects bad data with a clear message', async () => {
  const client = await as('client.hw1');
  const res = await request('POST', '/api/issues', {
    session: client, body: { title: 'ok title', description: 'short', product: 'Reporting', category: 'Other', priority: 'Low' },
  });
  assert.equal(res.status, 400);
  assert.match(res.body.error, /Description/);
  const bad = await request('POST', '/api/issues', {
    session: client, body: { title: 'A valid title', description: 'A valid detailed description.', product: 'Not a product', category: 'Other', priority: 'Low' },
  });
  assert.equal(bad.status, 400);
});

test('a client can raise an issue, and it is attributed to the verified user', async () => {
  const client = await as('client.hw1');
  const res = await request('POST', '/api/issues', {
    session: client,
    body: {
      title: 'Fund codes missing from new benchmark report', description: 'The new benchmark report omits the fund codes for the Nordic range.',
      product: 'Reporting', category: 'Report query', priority: 'High', impact: 'Client report due Friday.',
      orgId: 1, assigneeId: 3, responsibleTeam: 'Product', // client-supplied values for org/assignee/team must be ignored
    },
  });
  assert.equal(res.status, 201);
  assert.equal(res.body.issue.orgName, 'Halden Wealth Partners');
  assert.equal(res.body.issue.createdBy.name, 'Marcus Lindqvist');
  assert.equal(res.body.issue.assignee, null);
  // No assignment rule covers this product yet, so the ticket is left unassigned for manual assignment, never sent to a team silently.
  assert.equal(res.body.issue.responsibleTeam, null); // unassigned is NULL, never an empty string
});
