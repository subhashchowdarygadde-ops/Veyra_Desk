// Routes: comments. Registered in server/api.js.
const D = require('../lib/domain');
const S = require('../services/actions');
const { HttpError } = require('../lib/http');
const { transaction } = require('../db/database');
const { bad, str, oneOf, toInt } = require('../lib/input');
const { requireVisibleIssue } = require('../services/issue-queries');

module.exports = function register(router, { db, config, limiter, ipLimiter }) {
  const audit = (ctx, action, entity, entityId, issueId, detail) =>
    S.audit(db, { actor: ctx.user, action, entity, entityId, issueId, detail, ip: ctx.ip });

  // -- comments --
  router.post('/api/issues/:id/comments', (ctx) => {
    const u = ctx.user;
    const row = requireVisibleIssue(db, u, toInt(ctx.params.id));
    const staff = D.isStaff(u);
    const body = str(ctx.body.body, 'Message', 1, 10000);
    const kind = staff && ctx.body.kind !== undefined ? oneOf(ctx.body.kind, D.COMMENT_KINDS, 'Entry type') : 'message';
    const visibility = staff ? (ctx.body.visibility === 'client' ? 'client' : 'internal') : 'client';
    let parentId = null;
    if (ctx.body.parentId) {
      const parent = db.prepare('SELECT id, visibility FROM comments WHERE id = ? AND issue_id = ?').get(toInt(ctx.body.parentId), row.id);
      if (!parent) throw bad('The message you are replying to no longer exists.');
      if (visibility === 'client' && parent.visibility === 'internal') throw bad('A client-visible message cannot reply to an internal note.');
      parentId = parent.id;
    }
    const attachmentIds = Array.isArray(ctx.body.attachmentIds) ? ctx.body.attachmentIds.map(toInt).filter(Boolean) : [];
    const now = D.nowIso();
    const commentId = transaction(db, () => {
      const info = db.prepare(
        'INSERT INTO comments (issue_id, author_id, author_name, visibility, kind, body, parent_id, created_at, tenant_id) VALUES (?,?,?,?,?,?,?,?,(SELECT tenant_id FROM issues WHERE id = ?))'
      ).run(row.id, u.id, u.full_name, visibility, kind, body, parentId, now, row.id);
      const cid = Number(info.lastInsertRowid);
      for (const aid of attachmentIds) {
        db.prepare(
          `UPDATE attachments SET comment_id = ?, visibility = ?
            WHERE id = ? AND issue_id = ? AND comment_id IS NULL AND (uploaded_by = ? OR ? = 1)`
        ).run(cid, visibility, aid, row.id, u.id, staff ? 1 : 0);
      }
      db.prepare('UPDATE issues SET updated_at = ? WHERE id = ?').run(now, row.id);
      if (staff && visibility === 'client' && !row.first_response_at) {
        db.prepare('UPDATE issues SET first_response_at = ? WHERE id = ?').run(now, row.id);
      }
      if (!staff) {
        if (row.status === 'Awaiting Client') {
          S.transitionStatus(db, row, 'Under Investigation', u, { reason: 'Client responded', ip: ctx.ip });
        }
        if (row.assignee_id) {
          S.notify(db, row.assignee_id, { issueId: row.id, type: 'client_reply', message: `${u.full_name} replied on ${D.issueKey(row.id)}` });
        } else {
          for (const lead of db.prepare("SELECT id FROM users WHERE active = 1 AND role IN ('administrator','team_lead')").all()) {
            S.notify(db, lead.id, { issueId: row.id, type: 'client_reply', message: `${u.full_name} replied on unassigned ${D.issueKey(row.id)}` });
          }
        }
      }
      const mentioned = new Set();
      for (const m of body.matchAll(/(^|[^\w@])@([a-zA-Z0-9._-]{2,40})/g)) mentioned.add(m[2].toLowerCase());
      for (const name of mentioned) {
        const t = db.prepare("SELECT id, active, role FROM users WHERE username = ? COLLATE NOCASE").get(name);
        if (t && t.active && t.role !== 'client' && t.id !== u.id) {
          S.notify(db, t.id, { issueId: row.id, type: 'mention', message: `${u.full_name} mentioned you on ${D.issueKey(row.id)}` });
        }
      }
      S.audit(db, { actor: u, action: 'comment.create', entity: 'comment', entityId: cid, issueId: row.id, ip: ctx.ip,
        detail: { visibility, kind, attachments: attachmentIds.length } });
      return cid;
    });
    const created = db.prepare(
      `SELECT c.*, u.role AS author_role, NULL AS action_done_by_name FROM comments c JOIN users u ON u.id = c.author_id WHERE c.id = ?`
    ).get(commentId);
    return { status: 201, body: { comment: D.commentView(created) } };
  });

  router.patch('/api/comments/:id', (ctx) => {
    const id = toInt(ctx.params.id);
    const c = id && db.prepare('SELECT * FROM comments WHERE id = ?').get(id);
    if (!c || c.kind !== 'action') throw new HttpError(404, 'Action item not found.');
    const done = !!ctx.body.done;
    const now = D.nowIso();
    db.prepare('UPDATE comments SET action_done_at = ?, action_done_by = ? WHERE id = ?')
      .run(done ? now : null, done ? ctx.user.id : null, id);
    audit(ctx, done ? 'action.complete' : 'action.reopen', 'comment', id, c.issue_id);
    return { body: { ok: true, done } };
  }, { access: 'staff' });

};
