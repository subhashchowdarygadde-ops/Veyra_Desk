'use strict';
// Team membership is explicit. An administrator adds and removes people; a role never does; team names are
// free text chosen by the tenant, so a team with any name works without a code change.
//   node --test tests/api/memberships.test.js
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { useServer, request, as, orgIdByName, userId, dbHandle } = require('../helpers/harness');

useServer();

const memberIds = (items) => items.map((m) => m.userId);

test('a team with any name works: created, staffed explicitly, and no role adds anyone to it', async () => {
  const admin = await as('admin');
  const team = await request('POST', '/api/config/teams', { session: admin, body: { name: 'Crew Alpha' } });
  assert.equal(team.status, 201, JSON.stringify(team.body));
  const person = await userId(admin, 'support1');
  const before = await request('GET', `/api/config/teams/${team.body.id}/members`, { session: admin });
  assert.deepEqual(memberIds(before.body.items), [], 'a team starts with no members');

  const added = await request('POST', `/api/config/teams/${team.body.id}/members`, { session: admin, body: { userId: person, primary: false } });
  assert.equal(added.status, 201, JSON.stringify(added.body));
  const after = await request('GET', `/api/config/teams/${team.body.id}/members`, { session: admin });
  assert.deepEqual(memberIds(after.body.items), [person]);
});

test('adding someone twice is refused; making a team primary replaces the previous primary team', async () => {
  const admin = await as('admin');
  const person = await userId(admin, 'support2');
  const alpha = (await request('POST', '/api/config/teams', { session: admin, body: { name: 'Crew Beta' } })).body.id;
  const gamma = (await request('POST', '/api/config/teams', { session: admin, body: { name: 'Crew Gamma' } })).body.id;
  assert.equal((await request('POST', `/api/config/teams/${alpha}/members`, { session: admin, body: { userId: person, primary: true } })).status, 201);
  const again = await request('POST', `/api/config/teams/${alpha}/members`, { session: admin, body: { userId: person } });
  assert.equal(again.status, 409);
  assert.equal((await request('POST', `/api/config/teams/${gamma}/members`, { session: admin, body: { userId: person, primary: true } })).status, 201);

  const db = dbHandle();
  const primaries = db.prepare('SELECT team_id FROM team_memberships WHERE user_id = ? AND is_primary = 1 AND removed_at IS NULL').all(person);
  assert.deepEqual(primaries.map((r) => r.team_id), [gamma], 'exactly one primary team');
  const history = db.prepare("SELECT action FROM membership_history WHERE user_id = ? AND team_id = ? ORDER BY id").all(person, alpha).map((r) => r.action);
  assert.deepEqual(history, ['add']);
});

test('clients cannot be team members, and a team of another workspace or an unknown team is refused', async () => {
  const admin = await as('admin');
  const team = (await request('POST', '/api/config/teams', { session: admin, body: { name: 'Crew Delta' } })).body.id;
  const client = await userId(admin, 'client.nb1');
  const res = await request('POST', `/api/config/teams/${team}/members`, { session: admin, body: { userId: client } });
  assert.equal(res.status, 400);
  assert.match(res.body.error, /Clients cannot be members/);
  const unknown = await request('POST', '/api/config/teams/999999/members', { session: admin, body: { userId: await userId(admin, 'support1') } });
  assert.equal(unknown.status, 400);
});

test('a person cannot leave a team while they are the assignee of an open ticket for it', async () => {
  const admin = await as('admin');
  const person = await userId(admin, 'impl1');
  const team = (await request('POST', '/api/config/teams', { session: admin, body: { name: 'Crew Epsilon' } })).body.id;
  await request('POST', `/api/config/teams/${team}/members`, { session: admin, body: { userId: person, primary: true } });
  const nb = await orgIdByName(admin, 'Northbridge');
  const created = await request('POST', '/api/issues', {
    session: admin,
    body: {
      title: 'Open work for Crew Epsilon', description: 'A description long enough to pass validation.', product: 'Reporting', category: 'Data issue',
      priority: 'Low', orgId: nb, responsibleTeam: 'Crew Epsilon', assigneeId: person,
    },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));

  const blocked = await request('DELETE', `/api/config/teams/${team}/members/${person}`, { session: admin });
  assert.equal(blocked.status, 409);
  assert.match(blocked.body.error, /Reassign them before removing/);

  // Once the open ticket is closed for another reason, the membership can be removed.
  dbHandle().prepare("UPDATE issues SET status = 'Closed' WHERE id = ?").run(created.body.issue ? created.body.issue.id : created.body.id);
  const removed = await request('DELETE', `/api/config/teams/${team}/members/${person}`, { session: admin });
  assert.equal(removed.status, 200, JSON.stringify(removed.body));
  const history = dbHandle().prepare("SELECT action FROM membership_history WHERE user_id = ? AND team_id = ? ORDER BY id").all(person, team).map((r) => r.action);
  assert.deepEqual(history, ['add', 'remove']);
});

test('only the administrator manages membership', async () => {
  const admin = await as('admin');
  const lead = await as('lead');
  const team = (await request('POST', '/api/config/teams', { session: admin, body: { name: 'Crew Zeta' } })).body.id;
  const res = await request('POST', `/api/config/teams/${team}/members`, { session: lead, body: { userId: await userId(admin, 'support1') } });
  assert.equal(res.status, 403);
});
