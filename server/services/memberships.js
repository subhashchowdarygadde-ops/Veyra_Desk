'use strict';
// Team membership, managed explicitly. A person joins a team only when an administrator adds them; a role
// never creates or removes membership. This module is the single authority for membership rules:
//   - the team and the person must belong to the same tenant, and the team must be active;
//   - clients cannot be team members;
//   - a person has at most one primary team (the unique index enforces it, this module keeps it simple);
//   - a person cannot leave a team while they are the assignee of an open ticket for that team (the
//     administrator reassigns first, so no ticket is left with an ineligible assignee).
// Every change is written to membership_history.
const { workflowFor } = require('./tenant-config');
const { bad } = require('../lib/input');
const { HttpError } = require('../lib/http');

// Atomic change that can also run inside an outer transaction (the demo seed does). Savepoints nest; BEGIN does not.
function atomic(db, fn) {
  db.exec('SAVEPOINT membership');
  try {
    const result = fn();
    db.exec('RELEASE membership');
    return result;
  } catch (err) {
    db.exec('ROLLBACK TO membership');
    db.exec('RELEASE membership');
    throw err;
  }
}

function memberRecord(db, tenantId, teamId, userId) {
  const team = db.prepare('SELECT id, name, active FROM teams WHERE id = ? AND tenant_id = ?').get(teamId, tenantId);
  if (!team) throw bad('Choose a team of this workspace.');
  const user = db.prepare(
    `SELECT u.id, u.role, u.full_name FROM users u JOIN tenant_memberships m ON m.user_id = u.id
      WHERE u.id = ? AND m.tenant_id = ? AND m.status = 'active' AND u.active = 1`
  ).get(userId, tenantId);
  if (!user) throw bad('Choose a person who is an active member of this workspace.');
  return { team, user };
}

function listMembers(db, tenantId, teamId) {
  const team = db.prepare('SELECT id FROM teams WHERE id = ? AND tenant_id = ?').get(teamId, tenantId);
  if (!team) throw new HttpError(404, 'Team not found.');
  return db.prepare(
    `SELECT tm.user_id AS userId, u.full_name AS name, tm.is_primary AS isPrimary, tm.added_at AS addedAt
       FROM team_memberships tm JOIN users u ON u.id = tm.user_id
      WHERE tm.team_id = ? AND tm.removed_at IS NULL ORDER BY u.full_name`
  ).all(teamId).map((r) => ({ ...r, isPrimary: !!r.isPrimary }));
}

// Adds a person to a team. `primary` makes it their primary team, replacing the previous one.
function addMember(db, { tenantId, actor, at }, teamId, userId, { primary = false, reason = '' } = {}) {
  const { team, user } = memberRecord(db, tenantId, teamId, userId);
  if (user.role === 'client') throw bad('Clients cannot be members of a team.');
  if (!team.active) throw bad('This team is inactive. Reactivate it before adding members.');
  const current = db.prepare('SELECT id, removed_at, is_primary FROM team_memberships WHERE user_id = ? AND team_id = ?').get(user.id, team.id);
  if (current && !current.removed_at && (!primary || current.is_primary)) {
    throw new HttpError(409, `${user.full_name} is already a member of ${team.name}.`);
  }
  atomic(db, () => {
    if (primary) db.prepare('UPDATE team_memberships SET is_primary = 0 WHERE user_id = ? AND is_primary = 1 AND removed_at IS NULL').run(user.id);
    if (current) {
      db.prepare('UPDATE team_memberships SET removed_at = NULL, is_primary = ?, added_by = ?, added_at = ? WHERE id = ?')
        .run(primary ? 1 : 0, actor ? actor.id : null, at, current.id);
    } else {
      db.prepare('INSERT INTO team_memberships (user_id, team_id, is_primary, added_by, added_at) VALUES (?, ?, ?, ?, ?)')
        .run(user.id, team.id, primary ? 1 : 0, actor ? actor.id : null, at);
    }
    const action = !current || current.removed_at ? 'add' : 'set_primary';
    db.prepare('INSERT INTO membership_history (user_id, team_id, action, actor_id, reason, at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(user.id, team.id, action, actor ? actor.id : null, reason, at);
  });
  return { userId: user.id, teamId: team.id, isPrimary: primary };
}

// Removes a person from a team. Refused while they hold an open ticket for that team.
function removeMember(db, { tenantId, actor, at }, teamId, userId, { reason = '' } = {}) {
  const { team, user } = memberRecord(db, tenantId, teamId, userId);
  const current = db.prepare('SELECT id FROM team_memberships WHERE user_id = ? AND team_id = ? AND removed_at IS NULL').get(user.id, team.id);
  if (!current) throw new HttpError(404, `${user.full_name} is not a member of ${team.name}.`);
  const closed = workflowFor(db, tenantId).closedStatuses;
  const open = db.prepare(
    `SELECT COUNT(*) AS n FROM issues WHERE tenant_id = ? AND responsible_team_id = ? AND assignee_id = ?
        AND status NOT IN (${closed.map(() => '?').join(',')})`
  ).get(tenantId, team.id, user.id, ...closed).n;
  if (open) {
    throw new HttpError(409, `${user.full_name} is the assignee of ${open} open ticket(s) for ${team.name}. Reassign them before removing the membership.`);
  }
  atomic(db, () => {
    db.prepare('UPDATE team_memberships SET removed_at = ?, is_primary = 0 WHERE id = ?').run(at, current.id);
    db.prepare('INSERT INTO membership_history (user_id, team_id, action, actor_id, reason, at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(user.id, team.id, 'remove', actor ? actor.id : null, reason, at);
  });
  return { removed: true };
}

module.exports = { listMembers, addMember, removeMember };
