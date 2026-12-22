// Routes: collaborators. Registered in server/api.js.
const S = require('../services/actions');
const { HttpError } = require('../lib/http');
const { transaction } = require('../db/database');
const { toInt } = require('../lib/input');
const { requireStaffUser, requireVisibleIssue } = require('../services/issue-queries');

module.exports = function register(router, { db, config, limiter, ipLimiter }) {
  const audit = (ctx, action, entity, entityId, issueId, detail) =>
    S.audit(db, { actor: ctx.user, action, entity, entityId, issueId, detail, ip: ctx.ip });

  // ---- collaborators: several people can work on one ticket ----------------------
  router.post('/api/issues/:id/collaborators', (ctx) => {
    const row = requireVisibleIssue(db, ctx.user, toInt(ctx.params.id));
    const user = requireStaffUser(db, toInt(ctx.body.userId));
    if (user.id === row.assignee_id) throw new HttpError(409, 'That person is already the primary assignee.');
    if (db.prepare('SELECT 1 FROM issue_collaborators WHERE issue_id = ? AND user_id = ?').get(row.id, user.id)) {
      throw new HttpError(409, 'That person is already a collaborator on this issue.');
    }
    transaction(db, () => S.addCollaborator(db, ctx.user, row, user, ctx.ip));
    return { status: 201, body: { collaborators: S.listCollaborators(db, row.id) } };
  }, { access: 'staff' });

  router.delete('/api/issues/:id/collaborators/:userId', (ctx) => {
    const row = requireVisibleIssue(db, ctx.user, toInt(ctx.params.id));
    const userId = toInt(ctx.params.userId);
    if (!db.prepare('SELECT 1 FROM issue_collaborators WHERE issue_id = ? AND user_id = ?').get(row.id, userId)) {
      throw new HttpError(404, 'Collaborator not found on this issue.');
    }
    transaction(db, () => S.removeCollaborator(db, ctx.user, row, userId, ctx.ip));
    return { body: { collaborators: S.listCollaborators(db, row.id) } };
  }, { access: 'staff' });

};
