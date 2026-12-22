'use strict';
// Tenant isolation, client visibility and staff organisation access.
//   node --test tests/api/isolation.test.js
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { useServer, baseUrl, request, login, as, findIssue, solvedTicket, orgIdByName, userId, sessionFor, DEMO_PASSWORD } = require('../helpers/harness');

useServer();
test('client users only see issues from their own organisation', async () => {
  const s = await as('client.mp1');
  const res = await request('GET', '/api/issues?pageSize=100', { session: s });
  assert.ok(res.body.total > 0);
  assert.ok(res.body.items.every((i) => i.orgName === 'Meridian Pension Trust'));
});

test('a client cannot open another organisation\'s issue (404, not 403, so existence is not revealed)', async () => {
  const staff = await as('support1');
  const nbIssue = await findIssue(staff, 'Quarterly report pack');
  const other = await as('client.hw1');
  const res = await request('GET', `/api/issues/${nbIssue.id}`, { session: other });
  assert.equal(res.status, 404);
  const patch = await request('PATCH', `/api/issues/${nbIssue.id}`, { session: other, body: { priority: 'Low' } });
  assert.equal(patch.status, 403);
});

test('client detail view never contains internal notes, internal reasons or audit data', async () => {
  const staff = await as('support1');
  const issue = await findIssue(staff, 'Quarterly report pack');
  const client = await as('client.nb1');
  const res = await request('GET', `/api/issues/${issue.id}`, { session: client });
  assert.equal(res.status, 200);
  assert.ok(res.body.timeline.every((t) => t.type !== 'comment' || t.comment.visibility === 'client'));
  assert.equal(res.body.activity, undefined);
  assert.ok(res.body.statusHistory.every((h) => h.reason === null));
  assert.ok(!res.text.includes('"visibility":"internal"'));
  const staffView = await request('GET', `/api/issues/${issue.id}`, { session: staff });
  assert.ok(staffView.body.timeline.some((t) => t.type === 'comment' && t.comment.visibility === 'internal'));
  assert.ok(Array.isArray(staffView.body.activity));
});

test('client users cannot change status, assign work, or use admin functions', async () => {
  const staff = await as('support1');
  const issue = await findIssue(staff, 'Quarterly report pack');
  const client = await as('client.nb1');
  const status = await request('POST', `/api/issues/${issue.id}/status`, { session: client, body: { status: 'Closed', resolutionSummary: 'x' } });
  assert.equal(status.status, 403);
  const users = await request('GET', '/api/users?all=1', { session: client });
  assert.equal(users.status, 403);
  const audit = await request('GET', '/api/audit', { session: client });
  assert.equal(audit.status, 403);
  const reports = await request('GET', '/api/reports/export?type=issues', { session: client });
  assert.equal(reports.status, 403);
});

test('team members cannot use administrator-only functions', async () => {
  const s = await as('support1');
  const res = await request('POST', '/api/users', { session: s, body: { username: 'sneaky', fullName: 'Sneaky Person', email: 'a@example.com', role: 'administrator' } });
  assert.equal(res.status, 403);
  const audit = await request('GET', '/api/audit', { session: s });
  assert.equal(audit.status, 403);
});

test('issue PDF follows the viewer: client copies never contain internal notes, other organisations get 404', async () => {
  const staff = await as('support1');
  const client = await as('client.nb1');
  const marker = 'PDFCHECK-INTERNAL-7731';
  const posted = await request('POST', '/api/issues/2/comments', {
    session: staff, body: { body: `Internal ${marker} note`, visibility: 'internal', kind: 'finding' },
  });
  assert.equal(posted.status, 201);

  const pdfFor = async (session) => {
    const res = await fetch(baseUrl() + '/api/issues/2/pdf', { headers: { cookie: session.cookie } });
    return { res, bytes: Buffer.from(await res.arrayBuffer()) };
  };

  const staffPdf = await pdfFor(staff);
  assert.equal(staffPdf.res.status, 200);
  assert.match(staffPdf.res.headers.get('content-type'), /application\/pdf/);
  assert.match(staffPdf.res.headers.get('content-disposition'), /ISS-0002\.pdf/);
  assert.equal(staffPdf.bytes.subarray(0, 5).toString('latin1'), '%PDF-');
  assert.ok(staffPdf.bytes.toString('latin1').trimEnd().endsWith('%%EOF'));
  assert.ok(staffPdf.bytes.toString('latin1').includes(marker), 'staff copy includes internal notes');

  const clientPdf = await pdfFor(client);
  assert.equal(clientPdf.res.status, 200);
  assert.equal(clientPdf.bytes.subarray(0, 5).toString('latin1'), '%PDF-');
  assert.ok(!clientPdf.bytes.toString('latin1').includes(marker), 'client copy never includes internal notes');
  assert.ok(clientPdf.bytes.toString('latin1').includes('Client copy'));

  const other = await as('client.mp1');
  const denied = await fetch(baseUrl() + '/api/issues/2/pdf', { headers: { cookie: other.cookie } });
  assert.equal(denied.status, 404);
});

test('restricted staff only see and open the organisations they are assigned to', async () => {
  const admin = await as('admin');
  const nb = await orgIdByName(admin, 'Northbridge');
  const hw = await orgIdByName(admin, 'Halden');
  const hwIssue = (await request('GET', '/api/issues?client=' + hw, { session: admin })).body.items[0];
  assert.ok(hwIssue, 'a Halden issue exists');
  const supportId = await userId(admin, 'support2');

  const patched = await request('PATCH', '/api/users/' + supportId, { session: admin, body: { allOrgs: false, orgIds: [nb] } });
  assert.equal(patched.status, 200);
  try {
    const s = await as('support2');
    const list = await request('GET', '/api/issues?pageSize=100', { session: s });
    assert.ok(list.body.items.length > 0);
    assert.ok(list.body.items.every((i) => i.orgName.startsWith('Northbridge')), 'list limited to Northbridge');
    assert.equal((await request('GET', `/api/issues/${hwIssue.id}`, { session: s })).status, 404);
    assert.equal((await request('GET', `/api/issues/${hwIssue.id}/pdf`, { session: s })).status, 404);
    assert.equal((await request('GET', `/api/organisations/${hw}/summary`, { session: s })).status, 404);
    const orgs = await request('GET', '/api/orgs', { session: s });
    assert.deepEqual(orgs.body.items.map((o) => o.id), [nb]);
    const scoped = await request('GET', '/api/reports/summary', { session: s });
    const all = await request('GET', '/api/reports/summary', { session: admin });
    assert.ok(scoped.body.kpi.total > 0 && scoped.body.kpi.total < all.body.kpi.total, 'reports respect the restriction');
  } finally {
    await request('PATCH', '/api/users/' + supportId, { session: admin, body: { allOrgs: true, orgIds: [] } });
  }
});

test('organisation workspace summary and quick filters are computed on the server', async () => {
  const admin = await as('admin');
  const nb = await orgIdByName(admin, 'Northbridge');
  const summary = await request('GET', `/api/organisations/${nb}/summary`, { session: admin });
  assert.equal(summary.status, 200);
  const all = await request('GET', `/api/issues?client=${nb}&pageSize=100`, { session: admin });
  assert.equal(summary.body.counts.total, all.body.total);
  assert.equal(summary.body.ageing.length, 4);
  const waiting = await request('GET', `/api/issues?client=${nb}&group=waiting_client`, { session: admin });
  assert.ok(waiting.body.items.every((i) => i.status === 'Awaiting Client'));
  assert.equal(waiting.body.items.length, summary.body.counts.waitingClient);
  const mine = await request('GET', '/api/issues?group=mine', { session: admin });
  assert.ok(mine.body.items.every((i) => i.assignee && i.assignee.id === admin.user.id), '"My tickets" only returns tickets assigned to the viewer');
});

test('the client home shows only the client\'s own organisation and no internal details', async () => {
  const admin = await as('admin');
  const nb = await orgIdByName(admin, 'Northbridge');
  const client = await as('client.nb1');
  const home = await request('GET', '/api/client/home', { session: client });
  assert.equal(home.status, 200);
  assert.equal(home.body.organisation, 'Northbridge Asset Management');
  const total = (await request('GET', `/api/issues?client=${nb}&pageSize=100`, { session: admin })).body.total;
  assert.equal(home.body.counts.total, total);
  // Open and resolved are exact complements, so the client tiles always add up to the total.
  assert.equal(home.body.counts.open + home.body.counts.resolved, home.body.counts.total);
  assert.ok(home.body.recent.every((i) => i.orgName === 'Northbridge Asset Management'));
  assert.ok(home.body.supportTeam.every((p) => p.roleLabel && !/client/i.test(p.roleLabel)));
  const text = JSON.stringify(home.body);
  assert.ok(!text.includes('"visibility":"internal"'));
});
