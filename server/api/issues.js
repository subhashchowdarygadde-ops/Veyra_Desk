// Routes: issues. Registered in server/api.js.
const D = require('../lib/domain');
const { orgScope, canSeeOrg } = require('../auth/access');
const { workflowFor } = require('../services/tenant-config');
const { checkTicketChoice, canReassignTeams } = require('../services/configuration');
const { validateOwner } = require('../services/assignment');
const { tenantOf } = require('../auth/tenant');
const S = require('../services/actions');
const { HttpError } = require('../lib/http');
const { transaction } = require('../db/database');
const { bad, str, toInt } = require('../lib/input');
const { NARRATIVE_KEYS, STAFF_ONLY_KEYS, validateIssueFields } = require('../services/issue-validation');
const { ISSUE_SELECT, SORTS, STOP_WORDS, NARRATIVE_COLUMNS, requireStaffUser, loadIssue, requireVisibleIssue, issueDetail, conversationsQuery, issueFilters } = require('../services/issue-queries');

module.exports = function register(router, { db, config, limiter, ipLimiter }) {
  const audit = (ctx, action, entity, entityId, issueId, detail) =>
    S.audit(db, { actor: ctx.user, action, entity, entityId, issueId, detail, ip: ctx.ip });

  // -- issues --
  router.get('/api/issues', (ctx) => {
    const q = ctx.query;
    const page = Math.max(1, toInt(q.get('page')) || 1);
    const pageSize = Math.min(100, Math.max(1, toInt(q.get('pageSize')) || 25));
    const { where, params } = issueFilters(db, ctx.user, q);
    const order = SORTS[q.get('sort')] || SORTS.updated;
    const total = db.prepare(`SELECT COUNT(*) AS n FROM issues i ${where}`).get(...params).n;
    const rows = db.prepare(`${ISSUE_SELECT} ${where} ORDER BY ${order} LIMIT ? OFFSET ?`)
      .all(...params, pageSize, (page - 1) * pageSize);
    return { body: { items: rows.map((r) => D.issueView(r, ctx.user)), total, page, pageSize } };
  });

  router.get('/api/conversations', (ctx) => ({ body: { items: conversationsQuery(db, ctx.user, ctx.query) } }));

  router.get('/api/issues/similar', (ctx) => {
    const words = [...new Set(String(ctx.query.get('title') || '').toLowerCase().match(/[a-z0-9]{4,}/g) || [])]
      .filter((w) => !STOP_WORDS.has(w));
    if (!words.length) return { body: { items: [] } };
    const orgId = D.isStaff(ctx.user) ? toInt(ctx.query.get('orgId')) : ctx.user.org_id;
    if (orgId && !canSeeOrg(db, ctx.user, orgId)) throw new HttpError(404, 'Organisation not found.');
    const scope = orgScope(db, ctx.user, 'org_id');
    const rows = db.prepare(
      `SELECT id, title, status FROM issues WHERE (? IS NULL OR org_id = ?)${scope.sql} ORDER BY id DESC LIMIT 500`
    ).all(orgId, orgId, ...scope.params);
    const items = rows
      .map((r) => {
        const text = r.title.toLowerCase();
        const score = words.filter((w) => text.includes(w)).length;
        return { id: r.id, key: D.issueKey(r.id), title: r.title, status: r.status, score };
      })
      .filter((r) => r.score >= Math.min(2, words.length))
      .sort((a, b) => b.score - a.score)
      .slice(0, 5);
    return { body: { items } };
  });

  router.post('/api/issues', (ctx) => {
    const u = ctx.user;
    const b = { ...ctx.body };
    b.priority = b.priority || 'Medium';
    const f0 = validateIssueFields(b, { create: true, workflow: workflowFor(db, tenantOf(db, u)) });
    let orgId = u.org_id;
    if (D.isStaff(u)) {
      orgId = toInt(b.orgId);
      if (!orgId || !canSeeOrg(db, u, orgId)) throw bad('Choose the client organisation.');
    }
    // Product, category, subcategory and team are checked against this organisation's configuration.
    // Clients cannot choose a team: they always get the suggestion.
    const choice = checkTicketChoice(db, {
      tenantId: tenantOf(db, u), orgId, input: D.isStaff(u) ? b : { ...b, responsibleTeam: undefined },
      creating: true, canReassign: canReassignTeams(db, u),
    });
    const f = { ...f0, product: choice.product, category: choice.category, responsibleTeam: choice.responsibleTeam };
    const assigneeId = D.isStaff(u) && b.assigneeId ? requireStaffUser(db, toInt(b.assigneeId)).id : null;
    validateOwner(db, { teamId: choice.teamId, assigneeId });
    const now = D.nowIso();
    const reportedAt = f.reportedAt ? `${f.reportedAt}T${now.slice(11)}` : now;
    const targetDate = f.targetDate || D.addHours(reportedAt, D.SLA_HOURS[f.priority].resolve).slice(0, 10);
    const clientRef = str(b.clientRef, 'Client reference', 0, 100);
    const id = transaction(db, () => {
      const info = db.prepare(
        `INSERT INTO issues (org_id, client_ref, title, description, product, category, subcategory, priority, impact, status,
           assignee_id, responsible_team, responsible_team_id, reported_at, target_date, created_by, created_at, updated_at, status_changed_at, tenant_id,
           product_id, category_id, subcategory_id)
         VALUES (?,?,?,?,?,?,?,?,?, 'New', ?,?,?,?,?,?,?,?,?,(SELECT tenant_id FROM organisations WHERE id = ?), ?,?,?)`
      ).run(orgId, clientRef || null, f.title, f.description, f.product, f.category, choice.subcategory, f.priority,
        str(b.impact, 'Impact', 0, 2000) || null, assigneeId, f.responsibleTeam || null, choice.teamId, reportedAt, targetDate,
        u.id, now, now, now, orgId, choice.productId, choice.categoryId, choice.subcategoryId);
      const newId = Number(info.lastInsertRowid);
      const narrative = NARRATIVE_KEYS.filter((k) => f[k] !== undefined && (D.isStaff(u) || !STAFF_ONLY_KEYS.has(k)));
      if (narrative.length) {
        db.prepare(`UPDATE issues SET ${narrative.map((k) => NARRATIVE_COLUMNS[k] + ' = ?').join(', ')} WHERE id = ?`)
          .run(...narrative.map((k) => f[k] || null), newId);
      }
      db.prepare('INSERT INTO status_history (issue_id, from_status, to_status, changed_by, changed_by_name, reason, changed_at) VALUES (?,?,?,?,?,?,?)')
        .run(newId, null, 'New', u.id, u.full_name, 'Issue registered', now);
      S.audit(db, { actor: u, action: 'issue.create', entity: 'issue', entityId: newId, issueId: newId, ip: ctx.ip,
        detail: { title: f.title, priority: f.priority, orgId } });
      if (assigneeId && assigneeId !== u.id) {
        S.notify(db, assigneeId, { issueId: newId, type: 'assignment', message: `${u.full_name} assigned ${D.issueKey(newId)} to you: ${f.title}` });
      }
      return newId;
    });
    return { status: 201, body: { issue: D.issueView(loadIssue(db, id), u) } };
  });

  router.get('/api/issues/:id', (ctx) => {
    const row = requireVisibleIssue(db, ctx.user, toInt(ctx.params.id));
    return { body: issueDetail(db, row, ctx.user) };
  });

};
