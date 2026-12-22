'use strict';
// Bulk actions on users from the directory: activate, deactivate, add to a team, remove from a team. Each selected
// person gets the same checks as the single-person actions (no self-deactivation, at least one active administrator,
// team rules from the membership service). A person who cannot be changed is reported and skipped; the rest still apply.
const { HttpError } = require('../lib/http');
const { transaction } = require('../db/database');
const { audit } = require('./actions');
const { addMember, removeMember } = require('./memberships');
const { hasFreeSeat } = require('./entitlements');

const ACTIONS = ['activate', 'deactivate', 'team_add', 'team_remove'];
const MAX_SELECTED = 500;

function bulkUsers(db, ctx, body) {
  const action = body.action;
  if (!ACTIONS.includes(action)) throw new HttpError(400, 'Choose an action for the selected people.');
  const ids = Array.isArray(body.userIds) ? [...new Set(body.userIds.map(Number).filter((n) => Number.isInteger(n) && n > 0))] : [];
  if (ids.length === 0) throw new HttpError(400, 'Select at least one person.');
  if (ids.length > MAX_SELECTED) throw new HttpError(400, `Select up to ${MAX_SELECTED} people at a time.`);
  const tenantId = ctx.tenantId;
  const teamId = action.startsWith('team_') ? Number(body.teamId) : null;
  if (action.startsWith('team_')) {
    const team = db.prepare('SELECT id, name, active FROM teams WHERE id = ? AND tenant_id = ?').get(teamId, tenantId);
    if (!team) throw new HttpError(400, 'Choose a team.');
    if (action === 'team_add' && !team.active) throw new HttpError(400, 'This team is inactive. Reactivate it before adding members.');
  }
  const marks = ids.map(() => '?').join(',');
  const found = db.prepare(`SELECT u.id, u.full_name, u.role, u.active FROM users u JOIN tenant_memberships m ON m.user_id = u.id
                             WHERE m.tenant_id = ? AND u.id IN (${marks})`).all(tenantId, ...ids);
  const byId = new Map(found.map((u) => [u.id, u]));
  const skipped = [];
  const done = [];
  const skip = (id, name, reason) => skipped.push({ id, name, reason });
  const at = ctx.at;

  transaction(db, () => {
    let activeAdmins = db.prepare(`SELECT COUNT(*) AS n FROM users u JOIN tenant_memberships m ON m.user_id = u.id
                                    WHERE u.role = 'administrator' AND u.active = 1 AND m.tenant_id = ?`).get(tenantId).n;
    for (const id of ids) {
      const u = byId.get(id);
      if (!u) { skip(id, null, 'Not found in this workspace.'); continue; }
      if (action === 'activate') {
        if (u.active) { skip(id, u.full_name, 'Already active.'); continue; }
        if (!hasFreeSeat(db, tenantId)) { skip(id, u.full_name, 'Your plan has no free seats. Free one or change the subscription first.'); continue; }
        db.prepare('UPDATE users SET active = 1, updated_at = ? WHERE id = ?').run(at, id);
      } else if (action === 'deactivate') {
        if (!u.active) { skip(id, u.full_name, 'Already deactivated.'); continue; }
        if (id === ctx.actor.id) { skip(id, u.full_name, 'You cannot deactivate your own account.'); continue; }
        if (u.role === 'administrator') {
          if (activeAdmins <= 1) { skip(id, u.full_name, 'At least one active administrator must remain.'); continue; }
          activeAdmins -= 1;
        }
        db.prepare('UPDATE users SET active = 0, updated_at = ? WHERE id = ?').run(at, id);
      } else {
        try {
          const member = { tenantId, actor: ctx.actor, at };
          if (action === 'team_add') addMember(db, member, teamId, id, { reason: 'Bulk action' });
          else removeMember(db, member, teamId, id, { reason: 'Bulk action' });
        } catch (err) {
          if (!(err instanceof HttpError)) throw err;
          skip(id, u.full_name, err.message);
          continue;
        }
      }
      done.push(id);
      audit(db, { actor: ctx.actor, action: `user.bulk_${action}`, entity: 'user', entityId: id, ip: ctx.ip, tenantId, detail: teamId ? { teamId } : null });
    }
  });
  return { action, done: done.length, skipped };
}

module.exports = { bulkUsers, ACTIONS, MAX_SELECTED };
