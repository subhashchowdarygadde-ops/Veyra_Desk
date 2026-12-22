// Routes: client home. Registered in server/api.js.
const D = require('../lib/domain');
const S = require('../services/actions');
const { HttpError } = require('../lib/http');

const { ISSUE_SELECT } = require('../services/issue-queries');

module.exports = function register(router, { db, config, limiter, ipLimiter }) {
  const audit = (ctx, action, entity, entityId, issueId, detail) =>
    S.audit(db, { actor: ctx.user, action, entity, entityId, issueId, detail, ip: ctx.ip });

  // ---- client home ----------------------------------------------------------------
  router.get('/api/client/home', (ctx) => {
    const u = ctx.user;
    if (u.role !== 'client') throw new HttpError(403, 'This area is for client users.');
    const org = db.prepare('SELECT name FROM organisations WHERE id = ?').get(u.org_id);
    const count = (sql) => db.prepare(`SELECT COUNT(*) AS n FROM issues i WHERE i.org_id = ? ${sql}`).get(u.org_id).n;
    const counts = {
      total: count(''),
      open: count("AND i.status NOT IN ('Resolved','Closed')"),
      awaitingYou: count("AND i.status = 'Awaiting Client'"),
      investigating: count("AND i.status IN ('Acknowledged','Under Investigation')"),
      resolved: count("AND i.status IN ('Resolved','Closed')"),
    };
    const recent = db.prepare(
      `${ISSUE_SELECT}
        WHERE i.org_id = ? ORDER BY i.updated_at DESC LIMIT 6`
    ).all(u.org_id).map((r) => D.issueView(r, u));
    // Support contacts: people currently assigned to this client's tickets. Name and role only.
    const supportTeam = db.prepare(
      `SELECT a.full_name AS name, a.role, COUNT(*) AS tickets FROM issues i JOIN users a ON a.id = i.assignee_id
        WHERE i.org_id = ? AND a.active = 1 AND a.role <> 'client' GROUP BY a.id ORDER BY tickets DESC, a.full_name LIMIT 8`
    ).all(u.org_id).map((r) => ({ name: r.name, roleLabel: D.ROLE_LABELS[r.role] || '', tickets: r.tickets }));
    // Client-visible appreciations for this organisation (withdrawn ones are excluded).
    const appreciations = db.prepare(
      `SELECT a.id, a.category_name, a.points, a.message, a.created_at, u2.full_name AS employee_name, i.id AS issue_id, i.title AS issue_title
         FROM appreciations a JOIN users u2 ON u2.id = a.employee_id JOIN issues i ON i.id = a.issue_id
        WHERE a.org_id = ? AND NOT EXISTS (SELECT 1 FROM point_ledger l WHERE l.appreciation_id = a.id AND l.entry_type = 'reversal')
        ORDER BY a.id DESC LIMIT 5`
    ).all(u.org_id).map((a) => ({
      id: a.id, categoryName: a.category_name, points: a.points, message: a.message, createdAt: a.created_at,
      employeeName: a.employee_name, issue: { id: a.issue_id, key: D.issueKey(a.issue_id), title: a.issue_title },
    }));
    return { body: { organisation: org ? org.name : '', user: { firstName: String(u.full_name).split(/\s+/)[0] }, counts, recent, supportTeam, appreciations } };
  }, { access: 'client' });

};
