// Routes: recognition. Registered in server/api.js.
const D = require('../lib/domain');
const S = require('../services/actions');
const RC = require('../services/recognition');
const { HttpError } = require('../lib/http');
const { transaction } = require('../db/database');
const { bad, str, toInt } = require('../lib/input');
const { loadIssue, requireVisibleIssue } = require('../services/issue-queries');
const { tenantOf } = require('../auth/tenant');

module.exports = function register(router, { db, config, limiter, ipLimiter }) {
  const audit = (ctx, action, entity, entityId, issueId, detail) =>
    S.audit(db, { actor: ctx.user, action, entity, entityId, issueId, detail, ip: ctx.ip });

  // ---- client appreciation and recognition -------------------------------------
  router.get('/api/issues/:id/recognition', (ctx) => {
    const row = requireVisibleIssue(db, ctx.user, toInt(ctx.params.id));
    const options = RC.appreciationOptions(db, { ...row, org_name: row.org_name }, ctx.user);
    return { body: options };
  });

  router.post('/api/issues/:id/appreciations', (ctx) => {
    const u = ctx.user;
    if (u.role !== 'client') throw new HttpError(403, 'Only client users can appreciate the support team.');
    const row = requireVisibleIssue(db, u, toInt(ctx.params.id));
    const created = transaction(db, () => {
      const out = RC.submit(db, {
        issue: row, client: u, employeeId: ctx.body.employeeId, categoryId: ctx.body.categoryId,
        message: ctx.body.message, ip: ctx.ip,
      });
      const key = D.issueKey(row.id);
      S.audit(db, { actor: u, action: 'appreciation.create', entity: 'appreciation', entityId: out.id, issueId: row.id, ip: ctx.ip,
        detail: { employeeId: out.employee.id, category: out.category.name, points: out.category.points } });
      S.notify(db, out.employee.id, { issueId: row.id, type: 'appreciation',
        message: `${u.full_name} appreciated your support on ${key}: ${out.category.name} (+${out.category.points} points)` });
      const managers = db.prepare("SELECT id FROM users WHERE active = 1 AND role IN ('administrator','team_lead')").all();
      for (const m of managers) {
        S.notify(db, m.id, { issueId: row.id, type: 'appreciation',
          message: `${u.full_name} (${row.org_name}) appreciated ${out.employee.name} on ${key}: ${out.category.name}` });
      }
      return out;
    });
    return { status: 201, body: { appreciation: RC.forIssue(db, row.id, { staff: false }).find((a) => a.id === created.id) || null } };
  });

  router.post('/api/issues/:id/confirm', (ctx) => {
    const u = ctx.user;
    if (u.role !== 'client') throw new HttpError(403, 'Only client users can confirm a resolution.');
    const row = requireVisibleIssue(db, u, toInt(ctx.params.id));
    if (!RC.APPRECIABLE_STATUSES.includes(row.status)) throw bad('A resolution can be confirmed once the support team has provided one.');
    if (row.client_confirmed_at) throw bad('You have already confirmed this resolution.');
    transaction(db, () => {
      const now = D.nowIso();
      db.prepare('UPDATE issues SET client_confirmed_at = ?, updated_at = ? WHERE id = ?').run(now, now, row.id);
      db.prepare(
        `INSERT INTO comments (issue_id, author_id, author_name, visibility, kind, body, created_at, tenant_id)
         VALUES (?,?,?,?,?,?,?,(SELECT tenant_id FROM issues WHERE id = ?))`
      ).run(row.id, u.id, u.full_name, 'client', 'message', 'The client has confirmed that the resolution works.', now, row.id);
      audit(ctx, 'issue.client_confirmed', 'issue', row.id, row.id, null);
      if (row.assignee_id) S.notify(db, row.assignee_id, { issueId: row.id, type: 'client_reply', message: `${u.full_name} confirmed the resolution of ${D.issueKey(row.id)}` });
    });
    return { body: { issue: D.issueView(loadIssue(db, row.id), u) } };
  });

  router.get('/api/recognition/me', (ctx) => ({ body: RC.profile(db, ctx.user) }), { access: 'staff' });

  router.get('/api/recognition/dashboard', (ctx) => ({ body: RC.dashboard(db, ctx.user, ctx.query) }), { access: 'lead' });

  router.post('/api/appreciations/:id/reverse', (ctx) => {
    const id = toInt(ctx.params.id);
    const out = transaction(db, () => {
      const r = RC.reverse(db, tenantOf(db, ctx.user), ctx.user, id, ctx.body.reason);
      audit(ctx, 'appreciation.reverse', 'appreciation', id, r.issueId, { reason: String(ctx.body.reason || '').slice(0, 300), points: r.points });
      S.notify(db, r.employeeId, { issueId: r.issueId, type: 'appreciation', message: `An appreciation on ${D.issueKey(r.issueId)} was withdrawn after review.` });
      return r;
    });
    return { body: out };
  }, { access: 'admin' });

  router.get('/api/recognition/config', (ctx) => {
    const tenantId = tenantOf(db, ctx.user);
    return { body: { categories: RC.categories(db, tenantId, { activeOnly: false }), policy: RC.getPolicy(db, tenantId) } };
  }, { access: 'lead' });

  router.post('/api/recognition/categories', (ctx) => {
    const name = str(ctx.body.name, 'Category name', 2, 80);
    const description = str(ctx.body.description, 'Description', 0, 300);
    const points = toInt(ctx.body.points);
    if (!points || points < 1 || points > 100) throw bad('Points must be a whole number from 1 to 100.');
    const now = D.nowIso();
    const tenantId = tenantOf(db, ctx.user);
    const id = transaction(db, () => {
      let info;
      try {
        info = db.prepare('INSERT INTO appreciation_categories (tenant_id, name, description, points, sort_order, created_at, updated_at) VALUES (?,?,?,?,(SELECT COALESCE(MAX(sort_order),0)+1 FROM appreciation_categories WHERE tenant_id = ?),?,?)')
          .run(tenantId, name, description, points, tenantId, now, now);
      } catch { throw bad('A category with that name already exists.'); }
      audit(ctx, 'recognition.category_create', 'appreciation_category', info.lastInsertRowid, null, { name, points });
      return Number(info.lastInsertRowid);
    });
    return { status: 201, body: { id } };
  }, { access: 'admin' });

  router.patch('/api/recognition/categories/:id', (ctx) => {
    const id = toInt(ctx.params.id);
    const tenantId = tenantOf(db, ctx.user);
    const cur = db.prepare('SELECT * FROM appreciation_categories WHERE id = ? AND tenant_id = ?').get(id, tenantId);
    if (!cur) throw new HttpError(404, 'Category not found.');
    const next = {
      name: ctx.body.name === undefined ? cur.name : str(ctx.body.name, 'Category name', 2, 80),
      description: ctx.body.description === undefined ? cur.description : str(ctx.body.description, 'Description', 0, 300),
      points: ctx.body.points === undefined ? cur.points : toInt(ctx.body.points),
      active: ctx.body.active === undefined ? cur.active : (ctx.body.active ? 1 : 0),
    };
    if (!next.points || next.points < 1 || next.points > 100) throw bad('Points must be a whole number from 1 to 100.');
    const diff = {};
    for (const k of ['name', 'description', 'points', 'active']) if (next[k] !== cur[k]) diff[k] = { from: cur[k], to: next[k] };
    if (!Object.keys(diff).length) return { body: { ok: true } };
    transaction(db, () => {
      try {
        db.prepare('UPDATE appreciation_categories SET name = ?, description = ?, points = ?, active = ?, updated_at = ? WHERE id = ? AND tenant_id = ?')
          .run(next.name, next.description, next.points, next.active, D.nowIso(), id, tenantId);
      } catch { throw bad('A category with that name already exists.'); }
      audit(ctx, 'recognition.category_update', 'appreciation_category', id, null, diff);
    });
    return { body: { ok: true } };
  }, { access: 'admin' });

  router.put('/api/recognition/policy', (ctx) => {
    const policy = ctx.body.duplicatePolicy;
    if (!['once_per_ticket', 'unlimited'].includes(policy)) throw bad('Choose once_per_ticket or unlimited.');
    const tenantId = tenantOf(db, ctx.user);
    transaction(db, () => {
      db.prepare(
        `INSERT INTO tenant_settings (tenant_id, key, value) VALUES (?, 'recognition.duplicate_policy', ?)
         ON CONFLICT(tenant_id, key) DO UPDATE SET value = excluded.value`
      ).run(tenantId, JSON.stringify(policy));
      audit(ctx, 'recognition.policy_update', 'tenant_setting', 'recognition.duplicate_policy', null, { policy });
    });
    return { body: { policy } };
  }, { access: 'admin' });

};
