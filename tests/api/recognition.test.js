'use strict';
// Client appreciation, reversals and recognition administration.
//   node --test tests/api/recognition.test.js
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { useServer, baseUrl, request, login, as, findIssue, solvedTicket, orgIdByName, userId, sessionFor, DEMO_PASSWORD } = require('../helpers/harness');

useServer();
let appreciatedIssueId = null;

test('clients can appreciate only eligible employees on a solved ticket, once per policy, and never themselves', async () => {
  const admin = await as('admin');
  const client = await as('client.nb1');
  const nb = await orgIdByName(admin, 'Northbridge');
  const solved = await solvedTicket(admin, nb);
  assert.ok(solved, 'a solved Northbridge ticket exists');

  const options = await request('GET', `/api/issues/${solved.id}/recognition`, { session: client });
  assert.equal(options.status, 200);
  assert.ok(options.body.employees.length > 0, 'eligible employees are listed');
  assert.ok(options.body.categories.every((c) => c.points > 0));
  assert.ok(options.body.employees.every((e) => e.roleLabel && !/client/i.test(e.roleLabel)), 'clients are never listed as employees');
  appreciatedIssueId = solved.id;
  const employee = options.body.employees[0];
  const category = options.body.categories[0];

  const unrelated = await userId(admin, 'advisory1');
  if (!options.body.employees.some((e) => e.id === unrelated)) {
    const refused = await request('POST', `/api/issues/${solved.id}/appreciations`, { session: client, body: { employeeId: unrelated, categoryId: category.id } });
    assert.equal(refused.status, 400, 'unrelated employee is refused');
  }

  const first = await request('POST', `/api/issues/${solved.id}/appreciations`, {
    session: client, body: { employeeId: employee.id, categoryId: category.id, message: 'Thank you for the quick fix.' },
  });
  assert.equal(first.status, 201);
  assert.equal(first.body.appreciation.points, category.points);
  const dup = await request('POST', `/api/issues/${solved.id}/appreciations`, { session: client, body: { employeeId: employee.id, categoryId: category.id } });
  assert.equal(dup.status, 409, 'duplicate for the same ticket is refused');

  const staff = await request('POST', `/api/issues/${solved.id}/appreciations`, { session: admin, body: { employeeId: employee.id, categoryId: category.id } });
  assert.equal(staff.status, 403, 'staff cannot appreciate');

  const employeeSession = await sessionFor(admin, employee.id);
  const notes = await request('GET', '/api/notifications', { session: employeeSession });
  assert.ok(notes.body.items.some((n) => n.type === 'appreciation'), 'the employee is notified');

  const profile = await request('GET', '/api/recognition/me', { session: employeeSession });
  assert.ok(profile.body.totalPoints >= category.points);
  assert.ok(profile.body.history.some((h) => h.message === 'Thank you for the quick fix.'));

  const detail = await request('GET', `/api/issues/${solved.id}`, { session: client });
  assert.ok(detail.body.appreciations.some((a) => a.employeeId === employee.id && a.points === category.points));
});

test('appreciation corrections are reversals: the record stays, totals change, and only admins can reverse', async () => {
  const admin = await as('admin');
  const client = await as('client.nb1');
  const nb = await orgIdByName(admin, 'Northbridge');
  const solved = { id: appreciatedIssueId };
  const before = await request('GET', `/api/issues/${solved.id}`, { session: admin });
  const award = before.body.appreciations.find((a) => !a.withdrawn);
  assert.ok(award, 'an appreciation exists to reverse');

  const lead = await as('lead');
  assert.equal((await request('POST', `/api/appreciations/${award.id}/reverse`, { session: lead, body: { reason: 'Reviewing' } })).status, 403);
  assert.equal((await request('POST', `/api/appreciations/${award.id}/reverse`, { session: admin, body: { reason: 'no' } })).status, 400);
  const reversed = await request('POST', `/api/appreciations/${award.id}/reverse`, { session: admin, body: { reason: 'Recorded against the wrong employee.' } });
  assert.equal(reversed.status, 200);
  assert.equal((await request('POST', `/api/appreciations/${award.id}/reverse`, { session: admin, body: { reason: 'Again please' } })).status, 409);

  const after = await request('GET', `/api/issues/${solved.id}`, { session: admin });
  const still = after.body.appreciations.find((a) => a.id === award.id);
  assert.ok(still && still.withdrawn && still.netPoints === 0, 'record kept, marked withdrawn, net points zero');
  const clientView = await request('GET', `/api/issues/${solved.id}`, { session: client });
  assert.ok(!clientView.body.appreciations.some((a) => a.id === award.id), 'withdrawn appreciations are not shown to clients');
  const audit = await request('GET', '/api/audit?limit=500', { session: admin });
  assert.ok(audit.body.items.some((a) => a.action === 'appreciation.reverse'));
});

test('client confirmation and category administration follow the role rules', async () => {
  const admin = await as('admin');
  const client = await as('client.nb1');
  const lead = await as('lead');
  const nb = await orgIdByName(admin, 'Northbridge');
  const solved = await solvedTicket(admin, nb);
  const confirm = await request('POST', `/api/issues/${solved.id}/confirm`, { session: client });
  assert.equal(confirm.status, 200);
  assert.ok(confirm.body.issue.clientConfirmedAt);
  assert.equal((await request('POST', `/api/issues/${solved.id}/confirm`, { session: client })).status, 400);
  assert.equal((await request('POST', `/api/issues/${solved.id}/confirm`, { session: await as('support1') })).status, 403);

  assert.equal((await request('POST', '/api/recognition/categories', { session: lead, body: { name: 'Lead made', points: 5 } })).status, 403);
  const created = await request('POST', '/api/recognition/categories', { session: admin, body: { name: 'Test category', description: 'x', points: 7 } });
  assert.equal(created.status, 201);
  assert.equal((await request('POST', '/api/recognition/categories', { session: admin, body: { name: 'test CATEGORY', points: 7 } })).status, 400);
  const updated = await request('PATCH', `/api/recognition/categories/${created.body.id}`, { session: admin, body: { points: 12 } });
  assert.equal(updated.status, 200);
  const config = await request('GET', '/api/recognition/config', { session: lead });
  assert.ok(config.body.categories.some((c) => c.name === 'Test category' && c.points === 12));
  assert.equal((await request('PUT', '/api/recognition/policy', { session: admin, body: { duplicatePolicy: 'sometimes' } })).status, 400);
});
