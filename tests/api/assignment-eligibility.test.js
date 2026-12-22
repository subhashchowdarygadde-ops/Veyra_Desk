'use strict';
// Assignee eligibility (P2): an individual assignee must be an active member of the responsible team. Drives the
// real HTTP server and checks the database directly. Historical assignments are never silently changed.
//   node --test tests/api/assignment-eligibility.test.js
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { useServer, dbHandle, request, as, orgIdByName } = require('../helpers/harness');
const { validateOwner } = require('../../server/services/assignment');
const { defaultTenantId, newTenantId } = require('../../server/db/tenancy');

useServer();

let admin;
let nb;
const now = () => new Date().toISOString();
const teamId = (name) => dbHandle().prepare('SELECT id FROM teams WHERE tenant_id = ? AND name = ?').get(defaultTenantId(dbHandle()), name).id;
const userId = (username) => dbHandle().prepare('SELECT id FROM users WHERE username = ?').get(username).id;
const issueRow = (title) => dbHandle().prepare('SELECT * FROM issues WHERE title = ?').get(title);
const addMembership = (user, team, primary = 0) => dbHandle().prepare(
  'INSERT INTO team_memberships (user_id, team_id, is_primary, added_at) VALUES (?,?,?,?)'
).run(user, team, primary, now());

let counter = 0;
async function createTicket(team, assigneeId = null) {
  await setup();
  counter += 1;
  const title = `Eligibility check ${counter} for ${team}`;
  const res = await request('POST', '/api/issues', {
    session: admin,
    body: {
      title, description: 'A description long enough to pass validation.', product: 'Reporting', category: 'Data issue',
      priority: 'Low', orgId: nb, responsibleTeam: team, ...(assigneeId ? { assigneeId } : {}),
    },
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return issueRow(title);
}

// Signs in on first use, after the server has started (each test file starts its own server).
async function setup() {
  if (admin) return;
  admin = await as('admin');
  nb = await orgIdByName(admin, 'Northbridge');
}

test('creating a ticket with an assignee who is not in the chosen team is rejected with a clear message', async () => {
  await setup();
  const res = await request('POST', '/api/issues', {
    session: admin,
    body: {
      title: 'Ineligible assignee at creation', description: 'A description long enough to pass validation.', product: 'Reporting',
      category: 'Data issue', priority: 'Low', orgId: nb, responsibleTeam: 'Advisory', assigneeId: userId('support1'),
    },
  });
  assert.equal(res.status, 400);
  assert.match(res.body.error, /Sam Okafor is not a member of Advisory/);
  assert.equal(issueRow('Ineligible assignee at creation'), undefined, 'nothing is saved');
});

test('creating a ticket with an eligible member of the team succeeds', async () => {
  await setup();
  const row = await createTicket('Support', userId('support1'));
  assert.equal(row.responsible_team_id, teamId('Support'));
  assert.equal(row.assignee_id, userId('support1'));
});

test('changing the team is rejected while the current assignee is not in the new team, and nothing changes', async () => {
  await setup();
  const row = await createTicket('Support', userId('support1'));
  const res = await request('PATCH', `/api/issues/${row.id}`, { session: admin, body: { responsibleTeam: 'Advisory' } });
  assert.equal(res.status, 400);
  assert.match(res.body.error, /Sam Okafor is not a member of Advisory/);
  const after = issueRow(row.title);
  assert.equal(after.responsible_team_id, teamId('Support'));
  assert.equal(after.assignee_id, userId('support1'));
});

test('changing the team together with an eligible assignee succeeds, and the change is recorded in history', async () => {
  await setup();
  const row = await createTicket('Support', userId('support1'));
  const res = await request('PATCH', `/api/issues/${row.id}`, {
    session: admin, body: { responsibleTeam: 'Advisory', assigneeId: userId('advisory1') },
  });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const after = issueRow(row.title);
  assert.equal(after.responsible_team_id, teamId('Advisory'));
  assert.equal(after.assignee_id, userId('advisory1'));
  const audit = dbHandle().prepare("SELECT detail FROM audit_log WHERE issue_id = ? AND action = 'issue.update' ORDER BY id DESC LIMIT 1").get(row.id);
  const detail = JSON.parse(audit.detail);
  assert.ok(detail.responsibleTeam && detail.assigneeId, 'the team and assignee changes are both recorded');
});

test('changing the team can clear the assignee explicitly', async () => {
  await setup();
  const row = await createTicket('Support', userId('support1'));
  const res = await request('PATCH', `/api/issues/${row.id}`, { session: admin, body: { responsibleTeam: 'Advisory', assigneeId: null } });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const after = issueRow(row.title);
  assert.equal(after.responsible_team_id, teamId('Advisory'));
  assert.equal(after.assignee_id, null);
});

test('an unrelated edit does not re-check a historical assignment that is no longer eligible', async () => {
  await setup();
  const row = await createTicket('Support', userId('support1'));
  dbHandle().prepare('UPDATE issues SET assignee_id = ? WHERE id = ?').run(userId('product1'), row.id);
  const res = await request('PATCH', `/api/issues/${row.id}`, { session: admin, body: { priority: 'High' } });
  assert.equal(res.status, 200, 'a priority edit is not blocked by an old assignment');
  assert.equal(issueRow(row.title).assignee_id, userId('product1'), 'the historical assignment is preserved');
});

test('a person with two team memberships can be assigned to either team', async () => {
  await setup();
  const product = teamId('Product');
  addMembership(userId('support1'), product);
  try {
    const row = await createTicket('Product', userId('support1'));
    assert.equal(row.assignee_id, userId('support1'));
    assert.equal(row.responsible_team_id, product);
  } finally {
    dbHandle().prepare('UPDATE team_memberships SET removed_at = ? WHERE user_id = ? AND team_id = ?').run(now(), userId('support1'), product);
  }
});

test('an ended membership no longer qualifies, but past assignments remain readable', async () => {
  await setup();
  const row = await createTicket('Support', userId('support1'));
  dbHandle().prepare('UPDATE team_memberships SET removed_at = ? WHERE user_id = ? AND team_id = ?').run(now(), userId('support1'), teamId('Support'));
  try {
    // Changing only the assignee to the same person, now without membership, is rejected.
    const res = await request('PATCH', `/api/issues/${row.id}`, { session: admin, body: { assigneeId: userId('support1') } });
    assert.equal(res.status, 400);
    // The historical assignment is still there, and the detail view still shows it.
    assert.equal(issueRow(row.title).assignee_id, userId('support1'));
    const detail = await request('GET', `/api/issues/${row.id}`, { session: admin });
    assert.equal(detail.status, 200);
  } finally {
    dbHandle().prepare('UPDATE team_memberships SET removed_at = NULL WHERE user_id = ? AND team_id = ?').run(userId('support1'), teamId('Support'));
  }
});

test('bulk assignment skips tickets whose team the person does not belong to, and says why', async () => {
  await setup();
  const row = await createTicket('Advisory');
  const res = await request('POST', '/api/issues/bulk', { session: admin, body: { ids: [row.id], action: 'assign', value: userId('support1') } });
  assert.equal(res.status, 200);
  assert.equal(res.body.updated, 0);
  assert.match(res.body.skipped[0].reason, /not a member of Advisory/);
  assert.equal(issueRow(row.title).assignee_id, null);
});

test('an assignee cannot be set when no responsible team is chosen', () => {
  assert.throws(() => validateOwner(dbHandle(), { teamId: null, assigneeId: userId('support1') }), /Choose a responsible team before assigning/);
  assert.doesNotThrow(() => validateOwner(dbHandle(), { teamId: null, assigneeId: null }));
});

test('a membership cannot link a person to a team of another tenant', () => {
  const db = dbHandle();
  const other = newTenantId();
  const at = now();
  db.prepare("INSERT INTO tenants (id, slug, name, status, created_at) VALUES (?,?,?,'active',?)").run(other, `other-${counter}`, 'Other tenant', at);
  const otherTeam = Number(db.prepare('INSERT INTO teams (tenant_id, key, name, active, created_at) VALUES (?,?,?,1,?)').run(other, 'support', 'Support', at).lastInsertRowid);
  assert.throws(() => addMembership(userId('support1'), otherTeam), /tenant|FOREIGN|constraint|abort/i);
});
