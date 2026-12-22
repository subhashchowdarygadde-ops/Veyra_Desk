'use strict';
// Shadow comparison for RBAC step 3 (docs/RBAC_DESIGN.md §6-§8). No HTTP server.
//   node --test tests/data/permissions-shadow.test.js
// The database-backed rules are not enforced yet. These tests check that they agree with the legacy rules
// where they should, and that they never show a ticket the legacy rules hide.
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rbac-shadow-'));
process.env.DATA_DIR = tmp;

const { openDatabase } = require('../../server/db/database');
const { seedDemo } = require('../../server/seed');
const P = require('../../server/auth/permissions');
const { staffTemplateOf } = require('../../server/db/rbac');

const db = openDatabase(path.join(tmp, 'tracker.db'));
after(() => {
  db.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});
seedDemo(db);

const users = db.prepare('SELECT id, username, role, org_id FROM users ORDER BY id').all()
  .map((u) => ({ ...u, templateKey: staffTemplateOf(db, u.id) })); // staff carry their explicit template
const issues = db.prepare('SELECT id, org_id, assignee_id, responsible_team_id FROM issues ORDER BY id').all();
const teamId = (key) => db.prepare('SELECT id FROM teams WHERE key = ?').get(key).id;

test('the permissions in the database equal the legacy role template for every user', () => {
  for (const user of users) {
    const fromDb = [...P.permissionsFromDb(db, user)].sort();
    const legacy = [...P.permissionsFor(user)].sort();
    assert.deepEqual(fromDb, legacy, `${user.username} (${user.role})`);
  }
});

test('clients see exactly the same tickets under both rules', () => {
  for (const user of users.filter((u) => u.role === 'client')) {
    for (const issue of issues) {
      assert.equal(
        P.canViewIssueByRules(db, user, issue),
        P.canViewIssue(db, user, issue),
        `${user.username} and issue ${issue.id}`
      );
    }
  }
});

test('the database-backed rules never show a ticket that the legacy rules hide', () => {
  for (const user of users) {
    for (const issue of issues) {
      if (P.canViewIssueByRules(db, user, issue)) {
        assert.ok(P.canViewIssue(db, user, issue), `${user.username} would gain issue ${issue.id}`);
      }
    }
  }
});

test('the differences are the expected ones: staff see only their own work unless they hold a team permission; administrators see every ticket', () => {
  const summary = [];
  for (const user of users.filter((u) => u.role !== 'client')) {
    const legacy = issues.filter((i) => P.canViewIssue(db, user, i)).length;
    const rules = issues.filter((i) => P.canViewIssueByRules(db, user, i)).length;
    summary.push(`${user.username.padEnd(12)} ${user.role.padEnd(15)} legacy ${String(legacy).padStart(2)}  rules ${String(rules).padStart(2)}`);
    if (user.role === 'administrator') assert.equal(rules, legacy, 'administrators see every organisation\'s tickets');
    if (user.role === 'staff' && user.username.startsWith('support')) {
      const own = issues.filter((i) => i.assignee_id === user.id || db.prepare('SELECT 1 FROM issue_collaborators WHERE issue_id = ? AND user_id = ?').get(i.id, user.id)).length;
      assert.equal(rules, own, `${user.username} sees only their own work`);
    }
  }
  console.log('Visibility under the legacy rules and the database rules (staff and administrators):\n  ' + summary.join('\n  '));
});

test('team view needs the permission and a membership; a team manager sees the team without the permission', () => {
  const lead = users.find((u) => u.role === 'team_lead');
  const product1 = users.find((u) => u.username === 'product1');
  const supportTeam = teamId('support');
  const supportTickets = issues.filter((i) => i.responsible_team_id === supportTeam);
  assert.ok(supportTickets.length > 0, 'the demo data has Support tickets');
  const now = new Date().toISOString();
  const seenBy = (user) => issues.filter((i) => P.canViewIssueByRules(db, user, i)).map((i) => i.id);

  // P3: a team leader sees every ticket in the organisations they are granted, with no team membership needed.
  assert.ok(supportTickets.every((t) => seenBy(lead).includes(t.id)), 'organisation-wide visibility');

  // Joining a team does not narrow an organisation-wide view.
  db.prepare('INSERT INTO team_memberships (user_id, team_id, is_primary, added_at) VALUES (?, ?, 0, ?)').run(lead.id, supportTeam, now);
  assert.ok(supportTickets.every((t) => seenBy(lead).includes(t.id)), 'team membership does not reduce organisation-wide visibility');

  // product1 holds no team view permission, so a membership of the Support team alone would not help;
  // as a manager of that team, product1 sees its tickets anyway.
  db.prepare('INSERT INTO team_memberships (user_id, team_id, is_primary, added_at) VALUES (?, ?, 0, ?)').run(product1.id, supportTeam, now);
  const ownIds = issues.filter((i) => i.assignee_id === product1.id).map((i) => i.id);
  assert.deepEqual(seenBy(product1).sort((a, b) => a - b), ownIds.sort((a, b) => a - b), 'membership alone shows only own tickets');
  db.prepare('INSERT INTO team_managers (team_id, user_id, granted_at) VALUES (?, ?, ?)').run(supportTeam, product1.id, now);
  for (const t of supportTickets) assert.ok(seenBy(product1).includes(t.id), `manager sees ticket ${t.id}`);
});

test('non-administrator staff keep every ticket action they hold today (decision A)', () => {
  const actions = ['tickets.edit', 'tickets.assign', 'tickets.reassign', 'tickets.set_priority', 'tickets.set_status',
    'tickets.escalate', 'tickets.close', 'tickets.reopen', 'tickets.review_resolution', 'tickets.note.internal', 'tickets.reply.client'];
  for (const user of users.filter((u) => u.role !== 'client' && u.role !== 'administrator')) {
    const have = P.permissionsFromDb(db, user);
    const missing = actions.filter((a) => !have.has(a));
    assert.deepEqual(missing, [], `${user.username} (${user.role}) lacks ticket actions`);
  }
});

test('administrators keep every ticket action (decision D1 revised)', () => {
  const admin = users.find((u) => u.role === 'administrator');
  const have = P.permissionsFromDb(db, admin);
  for (const a of ['tickets.edit', 'tickets.assign', 'tickets.set_status', 'tickets.close', 'tickets.note.internal', 'tickets.reply.client']) {
    assert.ok(have.has(a), `administrator lacks ${a}`);
  }
});

test('the responsible team id follows the team name, including after an update', () => {
  const issue = db.prepare('SELECT id FROM issues ORDER BY id LIMIT 1').get();
  db.prepare("UPDATE issues SET responsible_team = 'Product' WHERE id = ?").run(issue.id);
  assert.equal(db.prepare('SELECT responsible_team_id AS t FROM issues WHERE id = ?').get(issue.id).t, teamId('product'));
  // Teams are tenant-owned; the demo workspace's Implementation team resolves the same way.
  db.prepare("UPDATE issues SET responsible_team = 'Implementation' WHERE id = ?").run(issue.id);
  assert.equal(db.prepare('SELECT responsible_team_id AS t FROM issues WHERE id = ?').get(issue.id).t, teamId('implementation'));
  // A name that no longer resolves (a renamed team's old text) keeps the existing link; the text is a snapshot.
  db.prepare("UPDATE issues SET responsible_team = 'No Such Team' WHERE id = ?").run(issue.id);
  assert.equal(db.prepare('SELECT responsible_team_id AS t FROM issues WHERE id = ?').get(issue.id).t, teamId('implementation'), 'an unresolved name keeps the link');
  // Unassigned (NULL text) clears the link.
  db.prepare('UPDATE issues SET responsible_team = NULL WHERE id = ?').run(issue.id);
  assert.equal(db.prepare('SELECT responsible_team_id AS t FROM issues WHERE id = ?').get(issue.id).t, null, 'unassigned has no team id');
});
