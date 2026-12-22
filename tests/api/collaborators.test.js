'use strict';
// Collaborators on a ticket.
//   node --test tests/api/collaborators.test.js
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { useServer, baseUrl, request, login, as, findIssue, solvedTicket, orgIdByName, userId, sessionFor, DEMO_PASSWORD } = require('../helpers/harness');

useServer();
test('collaborators share work on one ticket without changing the primary assignee', async () => {
  const admin = await as('admin');
  const nb = await orgIdByName(admin, 'Northbridge');
  const primary = await userId(admin, 'support1');
  const helper = await userId(admin, 'support2');
  const created = await request('POST', '/api/issues', {
    session: admin,
    body: { title: 'Collaborator test ticket', description: 'Used to check shared work on one ticket.', product: 'Core Platform',
      category: 'Access / login', priority: 'Medium', orgId: nb, responsibleTeam: 'Support', assigneeId: primary },
  });
  assert.equal(created.status, 201);
  const id = created.body.issue.id;

  const added = await request('POST', `/api/issues/${id}/collaborators`, { session: admin, body: { userId: helper } });
  assert.equal(added.status, 201);
  assert.equal(added.body.collaborators.length, 1);
  assert.equal(added.body.collaborators[0].id, helper);

  const detail = await request('GET', `/api/issues/${id}`, { session: admin });
  assert.equal(detail.body.issue.assignee.id, primary, 'primary assignee is unchanged');
  assert.ok(detail.body.issue.collaborators.some((c) => c.id === helper));

  const mine = await request('GET', '/api/issues?group=mine', { session: await as('support2') });
  assert.ok(mine.body.items.some((i) => i.id === id), 'collaborator sees the ticket under My issues');

  assert.equal((await request('POST', `/api/issues/${id}/collaborators`, { session: admin, body: { userId: helper } })).status, 409);
  assert.equal((await request('POST', `/api/issues/${id}/collaborators`, { session: admin, body: { userId: primary } })).status, 409);
  assert.notEqual((await request('POST', `/api/issues/${id}/collaborators`, { session: admin, body: { userId: await userId(admin, 'client.nb1') } })).status, 201);

  const client = await as('client.nb1');
  assert.equal((await request('POST', `/api/issues/${id}/collaborators`, { session: client, body: { userId: helper } })).status, 403);
  const clientView = await request('GET', `/api/issues/${id}`, { session: client });
  assert.deepEqual(clientView.body.issue.collaborators, [], 'clients never see the collaborator list');

  assert.equal((await request('DELETE', `/api/issues/${id}/collaborators/${helper}`, { session: admin })).status, 200);
  assert.equal((await request('DELETE', `/api/issues/${id}/collaborators/${helper}`, { session: admin })).status, 404);
});
