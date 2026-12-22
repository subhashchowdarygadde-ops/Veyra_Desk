// Routes: issue actions. Registered in server/api.js.
const D = require('../lib/domain');
const { canSeeOrg } = require('../auth/access');
const { workflowFor } = require('../services/tenant-config');
const { checkTicketChoice, canReassignTeams } = require('../services/configuration');
const { validateChange, validateOwner } = require('../services/assignment');
const { tenantOf } = require('../auth/tenant');
const S = require('../services/actions');
const { buildIssuePdf } = require('../lib/pdf');
const { HttpError } = require('../lib/http');
const { transaction } = require('../db/database');
const { bad, str, oneOf, toInt } = require('../lib/input');
const { validateIssueFields } = require('../services/issue-validation');
const { requireStaffUser, loadIssue, requireVisibleIssue, issueDetail } = require('../services/issue-queries');

module.exports = function register(router, { db, config, limiter, ipLimiter }) {
  const audit = (ctx, action, entity, entityId, issueId, detail) =>
    S.audit(db, { actor: ctx.user, action, entity, entityId, issueId, detail, ip: ctx.ip });

  // Same visibility as the issue page: clients get only client-visible content.
  router.get('/api/issues/:id/pdf', (ctx) => {
    const row = requireVisibleIssue(db, ctx.user, toInt(ctx.params.id));
    const detail = issueDetail(db, row, ctx.user);
    audit(ctx, 'issue.export_pdf', 'issue', row.id, row.id, { key: detail.issue.key });
    return { file: { pdf: buildIssuePdf(detail, { staff: D.isStaff(ctx.user) }), name: `${detail.issue.key}.pdf` } };
  });

  router.patch('/api/issues/:id', (ctx) => {
    const row = requireVisibleIssue(db, ctx.user, toInt(ctx.params.id));
    let f = validateIssueFields(ctx.body, { create: false, workflow: workflowFor(db, tenantOf(db, ctx.user)) });
    const has = (k) => Object.prototype.hasOwnProperty.call(ctx.body, k);
    if (['product', 'category', 'subcategory', 'responsibleTeam'].some(has)) {
      // A category change without a subcategory clears the subcategory, which belonged to the old category.
      const input = { ...ctx.body };
      if (has('category') && !has('subcategory')) input.subcategory = null;
      const choice = checkTicketChoice(db, {
        tenantId: tenantOf(db, ctx.user), orgId: row.org_id, input, current: row, creating: false,
        canReassign: canReassignTeams(db, ctx.user),
      });
      f = { ...f, product: choice.product, category: choice.category, subcategory: choice.subcategory,
        responsibleTeam: choice.responsibleTeam, productId: choice.productId, categoryId: choice.categoryId,
        subcategoryId: choice.subcategoryId, teamId: choice.teamId };
    }
    // Team change with an ineligible assignee is rejected, never silently cleared (P2).
    validateChange(db, row, { teamId: f.teamId, assigneeId: f.assigneeId });
    if (f.assigneeId) requireStaffUser(db, f.assigneeId);
    transaction(db, () => S.updateIssueFields(db, row, f, ctx.user, ctx.ip));
    return { body: { issue: D.issueView(loadIssue(db, row.id), ctx.user) } };
  }, { access: 'staff' });

  router.post('/api/issues/:id/status', (ctx) => {
    const row = requireVisibleIssue(db, ctx.user, toInt(ctx.params.id));
    const to = str(ctx.body.status, 'Status', 1, 60);
    const reason = str(ctx.body.reason, 'Reason', 0, 2000);
    const resolutionSummary = ctx.body.resolutionSummary === undefined ? undefined : str(ctx.body.resolutionSummary, 'Resolution summary', 0, 5000);
    transaction(db, () => S.transitionStatus(db, row, to, ctx.user, { reason, resolutionSummary, ip: ctx.ip }));
    return { body: { issue: D.issueView(loadIssue(db, row.id), ctx.user) } };
  }, { access: 'staff' });

  router.post('/api/issues/:id/reopen', (ctx) => {
    const row = requireVisibleIssue(db, ctx.user, toInt(ctx.params.id));
    if (!workflowFor(db, tenantOf(db, ctx.user)).clientReopenable.includes(row.status)) throw bad('Only solved, monitored, resolved or closed issues can be reopened.');
    const reason = str(ctx.body.reason, 'Reason', 0, 2000) || (D.isStaff(ctx.user) ? 'Reopened' : 'Reopened by client');
    transaction(db, () => {
      S.transitionStatus(db, row, 'Under Investigation', ctx.user, { reason, ip: ctx.ip });
      db.prepare('UPDATE issues SET reopen_count = reopen_count + 1 WHERE id = ?').run(row.id);
      if (!D.isStaff(ctx.user) && row.assignee_id) {
        S.notify(db, row.assignee_id, { issueId: row.id, type: 'client_reply', message: `${ctx.user.full_name} reopened ${D.issueKey(row.id)}` });
      }
    });
    return { body: { issue: D.issueView(loadIssue(db, row.id), ctx.user) } };
  });

  router.post('/api/issues/:id/links', (ctx) => {
    const row = requireVisibleIssue(db, ctx.user, toInt(ctx.params.id));
    const other = D.parseIssueRef(ctx.body.target);
    const type = oneOf(ctx.body.type || 'related', ['related', 'duplicate'], 'Link type');
    const target = other && db.prepare('SELECT id, org_id FROM issues WHERE id = ?').get(other);
    if (!target) throw bad('Linked issue not found.');
    if (target.id === row.id) throw bad('An issue cannot be linked to itself.');
    if (target.org_id !== row.org_id) throw bad('Issues can only be linked within the same client organisation.');
    try {
      db.prepare('INSERT INTO issue_links (issue_id, linked_issue_id, link_type, created_by, created_at) VALUES (?,?,?,?,?)')
        .run(row.id, target.id, type, ctx.user.id, D.nowIso());
    } catch (err) {
      if (/UNIQUE|PRIMARY/.test(err.message)) throw new HttpError(409, 'These issues are already linked.');
      throw err;
    }
    audit(ctx, 'issue.link', 'issue', row.id, row.id, { linked: D.issueKey(target.id), type });
    return { status: 201, body: { ok: true } };
  }, { access: 'staff' });

  router.delete('/api/issues/:id/links/:otherId', (ctx) => {
    const id = toInt(ctx.params.id);
    const otherId = toInt(ctx.params.otherId);
    requireVisibleIssue(db, ctx.user, id);
    const info = db.prepare('DELETE FROM issue_links WHERE (issue_id = ? AND linked_issue_id = ?) OR (issue_id = ? AND linked_issue_id = ?)')
      .run(id, otherId, otherId, id);
    if (!info.changes) throw new HttpError(404, 'Link not found.');
    audit(ctx, 'issue.unlink', 'issue', id, id, { other: D.issueKey(otherId) });
    return { body: { ok: true } };
  }, { access: 'staff' });

  router.post('/api/issues/bulk', (ctx) => {
    const ids = Array.isArray(ctx.body.ids) ? [...new Set(ctx.body.ids.map(toInt).filter(Boolean))] : [];
    if (!ids.length || ids.length > 200) throw bad('Select between 1 and 200 issues.');
    const action = ctx.body.action;
    let apply;
    if (action === 'assign') {
      const assignee = ctx.body.value ? requireStaffUser(db, toInt(ctx.body.value)) : null;
      apply = (row) => {
        validateOwner(db, { teamId: row.responsible_team_id, assigneeId: assignee ? assignee.id : null });
        S.updateIssueFields(db, row, { assigneeId: assignee ? assignee.id : null }, ctx.user, ctx.ip);
      };
    } else if (action === 'priority') {
      const priority = oneOf(ctx.body.value, workflowFor(db, tenantOf(db, ctx.user)).priorities, 'Priority');
      apply = (row) => S.updateIssueFields(db, row, { priority }, ctx.user, ctx.ip);
    } else if (action === 'status') {
      const status = oneOf(ctx.body.value, workflowFor(db, tenantOf(db, ctx.user)).statuses, 'Status');
      apply = (row) => S.transitionStatus(db, row, status, ctx.user, { reason: 'Bulk update', ip: ctx.ip });
    } else {
      throw bad('Unknown bulk action.');
    }
    const updated = [];
    const skipped = [];
    transaction(db, () => {
      for (const id of ids) {
        const row = loadIssue(db, id);
        // Same visibility rule as every single-ticket route: an issue outside the user's organisations is "Not found".
        if (!row || !canSeeOrg(db, ctx.user, row.org_id)) { skipped.push({ id: D.issueKey(id), reason: 'Not found' }); continue; }
        try {
          apply(row);
          updated.push(D.issueKey(id));
        } catch (err) {
          if (err instanceof HttpError) skipped.push({ id: D.issueKey(id), reason: err.message });
          else throw err;
        }
      }
    });
    audit(ctx, 'issue.bulk', 'issue', null, null, { action, value: ctx.body.value ?? null, updated: updated.length, skipped: skipped.length });
    return { body: { updated: updated.length, skipped } };
  }, { access: 'staff' });

};
