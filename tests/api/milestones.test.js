'use strict';
// Personal milestones and their privacy.
//   node --test tests/api/milestones.test.js
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { useServer, baseUrl, request, login, as, findIssue, solvedTicket, orgIdByName, userId, sessionFor, DEMO_PASSWORD } = require('../helpers/harness');

useServer();
test('milestones need the employee\'s own contribution, stay private, and never change the ticket', async () => {
  const admin = await as('admin');
  const nb = await orgIdByName(admin, 'Northbridge');
  const created = await request('POST', '/api/issues', {
    session: admin,
    body: { title: 'Milestone test ticket', description: 'Created to check milestone rules end to end.', product: 'Core Platform',
      category: 'Access / login', priority: 'Medium', orgId: nb, responsibleTeam: 'Support', assigneeId: await userId(admin, 'support1') },
  });
  assert.equal(created.status, 201);
  const issueId = created.body.issue.id;
  const before = await request('GET', `/api/issues/${issueId}`, { session: admin });

  const s1 = await as('support1');
  const s2 = await as('support2');
  // Assignment alone is not evidence of contribution.
  const noWork = await request('POST', `/api/issues/${issueId}/milestone`, { session: s1, body: { category: 'client_resolution' } });
  assert.equal(noWork.status, 400);

  await request('POST', `/api/issues/${issueId}/comments`, { session: s1, body: { body: 'Looking into the access rule now.', visibility: 'internal', kind: 'finding' } });
  const added = await request('POST', `/api/issues/${issueId}/milestone`, { session: s1, body: { category: 'complex_investigation', title: 'Access rule investigation' } });
  assert.equal(added.status, 201);
  const mid = added.body.milestone.id;
  assert.equal((await request('POST', `/api/issues/${issueId}/milestone`, { session: s1, body: { category: 'client_resolution' } })).status, 409);

  // Other employees cannot see or change it.
  const others = await request('GET', '/api/milestones', { session: s2 });
  assert.ok(!others.body.items.some((m) => m.id === mid));
  assert.equal((await request('PATCH', `/api/milestones/${mid}`, { session: s2, body: { title: 'Taken over' } })).status, 404);
  assert.equal((await request('DELETE', `/api/milestones/${mid}`, { session: s2 })).status, 404);

  // Submitting needs contribution, actions and impact, and names what is missing.
  const early = await request('POST', `/api/milestones/${mid}/submit`, { session: s1 });
  assert.equal(early.status, 400);
  assert.match(early.body.error, /Description of my contribution/);
  await request('PATCH', `/api/milestones/${mid}`, { session: s1, body: { contribution: 'Traced the rule to the migration script.', actions: 'Patched the mapping and re-ran access checks.', impact: 'Analyst access restored for the month-end run.' } });

  // Not visible to managers until shared.
  const lead = await as('lead');
  assert.ok(!(await request('GET', '/api/milestones/shared', { session: lead })).body.items.some((m) => m.id === mid));
  assert.equal((await request('POST', `/api/milestones/${mid}/submit`, { session: s1 })).status, 200);
  assert.ok((await request('GET', '/api/milestones/shared', { session: lead })).body.items.some((m) => m.id === mid));
  // Managers can view shared milestones only through the shared list; the owner's unshared drafts stay private.
  assert.equal((await request('GET', '/api/milestones/shared', { session: await as('support1') })).status, 403);

  // Editing a shared milestone is blocked until it is returned to draft.
  assert.equal((await request('PATCH', `/api/milestones/${mid}`, { session: s1, body: { title: 'Changed' } })).status, 409);
  assert.equal((await request('POST', `/api/milestones/${mid}/unsubmit`, { session: s1 })).status, 200);

  // Removing a milestone leaves the ticket exactly as it was.
  assert.equal((await request('DELETE', `/api/milestones/${mid}`, { session: s1 })).status, 200);
  const after = await request('GET', `/api/issues/${issueId}`, { session: admin });
  assert.equal(after.body.issue.status, before.body.issue.status);
  assert.equal(after.body.issue.title, before.body.issue.title);
  assert.equal(after.body.timeline.length, before.body.timeline.length + 1, 'only the test comment was added to the ticket');
});

test('the milestone report is a private PDF and client users cannot reach milestones or staff data', async () => {
  const s1 = await as('support1');
  const pdf = await fetch(baseUrl() + '/api/milestones/report.pdf?year=2026', { headers: { cookie: s1.cookie } });
  assert.equal(pdf.status, 200);
  assert.match(pdf.headers.get('content-type'), /application\/pdf/);
  const bytes = Buffer.from(await pdf.arrayBuffer()).toString('latin1');
  assert.equal(bytes.slice(0, 5), '%PDF-');
  assert.ok(bytes.includes('Private employee record'));

  const client = await as('client.nb1');
  assert.equal((await request('GET', '/api/milestones', { session: client })).status, 403);
  assert.equal((await request('GET', '/api/milestones/report.pdf', { session: client })).status, 403);
  assert.equal((await request('GET', '/api/client/home', { session: s1 })).status, 403);
});
