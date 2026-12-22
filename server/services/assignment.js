'use strict';
// Assignment ownership rules. The single place that decides whether an individual may be assigned to an issue
// for a given responsible team. Every route that sets an assignee or a responsible team calls validateOwner.
//
// Rule (decision P2): an individual assignee must be an active member of the responsible team. A team change that
// would leave an ineligible assignee in place is rejected, never silently cleared. Historical assignments are not
// re-checked unless the team or the assignee is being changed.
const { HttpError } = require('../lib/http');

// True when the person holds a current (not removed) membership of the team and is an active staff account.
function isEligibleAssignee(db, userId, teamId) {
  return !!db.prepare(
    `SELECT 1 FROM team_memberships tm
       JOIN users u ON u.id = tm.user_id
      WHERE tm.user_id = ? AND tm.team_id = ? AND tm.removed_at IS NULL
        AND u.active = 1 AND u.role <> 'client'`
  ).get(userId, teamId);
}

// Throws HttpError(400) with a message the person can act on. Passing no assignee is always valid.
function validateOwner(db, { teamId = null, assigneeId = null }) {
  if (!assigneeId) return;
  const person = db.prepare('SELECT full_name FROM users WHERE id = ?').get(assigneeId);
  if (!teamId) {
    throw new HttpError(400, `Choose a responsible team before assigning ${person ? person.full_name : 'this person'}.`);
  }
  if (isEligibleAssignee(db, assigneeId, teamId)) return;
  const team = db.prepare('SELECT name FROM teams WHERE id = ?').get(teamId);
  throw new HttpError(400,
    `${person ? person.full_name : 'The selected person'} is not a member of ${team ? team.name : 'the responsible team'}. ` +
    'Choose a member of that team, or clear the assignee before changing the team.');
}

// The team and assignee an update would leave in place, checked when either of them changes.
// `current` is the stored row; `next` holds the values the request sets (undefined = not sent).
function validateChange(db, current, next) {
  const teamChanged = next.teamId !== undefined && next.teamId !== (current.responsible_team_id ?? null);
  const assigneeSent = next.assigneeId !== undefined;
  if (!teamChanged && !assigneeSent) return;
  const teamId = next.teamId !== undefined ? next.teamId : (current.responsible_team_id ?? null);
  const assigneeId = assigneeSent ? next.assigneeId : (current.assignee_id ?? null);
  validateOwner(db, { teamId, assigneeId });
}

module.exports = { isEligibleAssignee, validateOwner, validateChange };
