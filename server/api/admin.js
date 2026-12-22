// Routes: admin. Registered in server/api.js.
const D = require('../lib/domain');
const { accessibleOrgIds, grantOrgAccess, tenantOrgIds, canSeeOrg } = require('../auth/access');
const { tenantOf, isMember } = require('../auth/tenant');
const { workflowFor, terminologyFor } = require('../services/tenant-config');
const { effectiveCatalogue } = require('../services/configuration');
const { assertWithinLimit, usage } = require('../services/entitlements');
const S = require('../services/actions');
const SEC = require('../auth/security');
const { HttpError } = require('../lib/http');
const { createAccount, assertEmailAvailable } = require('../services/accounts');
const { transaction } = require('../db/database');
const { syncUserRbac, assignStaffTemplate, staffTemplateOf } = require('../db/rbac');
const { STAFF_TEMPLATE_KEYS, TEMPLATES } = require('../auth/permissions');
const { USER_COLUMNS } = require('../services/issue-queries');
const { bad, str, oneOf, toInt } = require('../lib/input');

module.exports = function register(router, { db, config, limiter, ipLimiter }) {
  const audit = (ctx, action, entity, entityId, issueId, detail) =>
    S.audit(db, { actor: ctx.user, action, entity, entityId, issueId, detail, ip: ctx.ip });

  // -- organisations & users --
  router.get('/api/orgs', (ctx) => {
    const ids = accessibleOrgIds(db, ctx.user);
    const rows = ids.length
      ? db.prepare(`SELECT id, name FROM organisations WHERE id IN (${ids.map(() => '?').join(',')}) ORDER BY name`).all(...ids)
      : [];
    return { body: { items: rows } };
  });

  router.post('/api/orgs', (ctx) => {
    const name = str(ctx.body.name, 'Organisation name', 2, 150);
    try {
      const tenantId = tenantOf(db, ctx.user);
      assertWithinLimit(db, tenantId, 'organisations.max', usage(db, tenantId).organisations + 1, 'client organisations');
      const info = db.prepare('INSERT INTO organisations (name, tenant_id, created_at) VALUES (?, ?, ?)').run(name, tenantId, D.nowIso());
      const orgId = Number(info.lastInsertRowid);
      // Explicit grant (C1): the tenant's administrators can see a new organisation. Other staff need a grant.
      const admins = db.prepare(`SELECT u.id FROM users u JOIN tenant_memberships m ON m.user_id = u.id
                                  WHERE m.tenant_id = ? AND u.role = 'administrator' AND u.active = 1`).all(tenantId);
      for (const a of admins) grantOrgAccess(db, a.id, [orgId]);
      audit(ctx, 'org.create', 'organisation', orgId, null, { name, administratorsGranted: admins.length });
      return { status: 201, body: { id: Number(info.lastInsertRowid), name } };
    } catch (err) {
      if (/UNIQUE/.test(err.message)) throw new HttpError(409, 'That organisation already exists.');
      throw err;
    }
  }, { access: 'admin' });

  router.get('/api/users', (ctx) => {
    if (ctx.query.get('all') === '1' && D.isAdmin(ctx.user)) {
      const tenantId = tenantOf(db, ctx.user);
      const rows = db.prepare(`SELECT ${USER_COLUMNS} FROM users WHERE id IN (SELECT user_id FROM tenant_memberships WHERE tenant_id = ?) ORDER BY active DESC, full_name`).all(tenantId);
      const orgs = new Map(db.prepare('SELECT id, name FROM organisations WHERE tenant_id = ?').all(tenantId).map((o) => [o.id, o.name]));
      const access = db.prepare('SELECT user_id, org_id FROM org_access WHERE org_id IN (SELECT id FROM organisations WHERE tenant_id = ?)').all(tenantId);
      return { body: { items: rows.map((r) => ({
        ...D.userView(r),
        permissionTemplate: r.role === 'staff' ? staffTemplateOf(db, r.id) : null,
        orgName: orgs.get(r.org_id) || null,
        orgIds: access.filter((a) => a.user_id === r.id).map((a) => a.org_id),
        // "All" is derived from the explicit grants, not stored as a flag.
        allOrgs: orgs.size > 0 && access.filter((a) => a.user_id === r.id).length === orgs.size,
      })) } };
    }
    const rows = db.prepare(`SELECT id, username, full_name, role FROM users WHERE active = 1 AND role <> 'client'
                              AND id IN (SELECT user_id FROM tenant_memberships WHERE tenant_id = ?) ORDER BY full_name`).all(tenantOf(db, ctx.user));
    return { body: { items: rows.map((r) => ({ id: r.id, username: r.username, fullName: r.full_name, role: r.role, roleLabel: D.ROLE_LABELS[r.role] })) } };
  }, { access: 'staff' });

  // Creates one account with a temporary password (the invitation route is in api/invitations.js).
  // The validation and writes live in services/accounts.js, shared with invitations.
  router.post('/api/users', (ctx) => {
    const created = transaction(db, () => createAccount(db, { tenantId: tenantOf(db, ctx.user), actor: ctx.user, ip: ctx.ip, at: D.nowIso() }, ctx.body, 'temporary'));
    return { status: 201, body: { user: created.user, temporaryPassword: created.temporaryPassword } };
  }, { access: 'admin' });

  router.patch('/api/users/:id', (ctx) => {
    const id = toInt(ctx.params.id);
    const current = id && db.prepare(`SELECT ${USER_COLUMNS} FROM users WHERE id = ?`).get(id);
    if (!current || !isMember(db, id, tenantOf(db, ctx.user))) throw new HttpError(404, 'User not found.');
    const b = ctx.body;
    const next = {
      full_name: b.fullName !== undefined ? str(b.fullName, 'Full name', 2, 120) : current.full_name,
      email: b.email !== undefined ? str(b.email, 'Email', 5, 200) : current.email,
      role: b.role !== undefined ? oneOf(b.role, D.ROLES, 'Role') : current.role,
      active: b.active !== undefined ? (b.active ? 1 : 0) : current.active,
      org_id: current.org_id,
    };
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(next.email)) throw bad('Enter a valid email address.');
    if (next.email !== current.email) assertEmailAvailable(db, tenantOf(db, ctx.user), next.email, id);
    if (b.orgId !== undefined) next.org_id = toInt(b.orgId);
    if (next.org_id && !db.prepare('SELECT 1 FROM organisations WHERE id = ? AND tenant_id = ?').get(next.org_id, tenantOf(db, ctx.user))) throw bad('Unknown organisation.');
    next.org_id = next.role === 'client' ? next.org_id : null;
    // Organisation access is always an explicit list of grants (C1). The legacy all_orgs flag is retired:
    // it is no longer read, and "all organisations" is recorded as one explicit grant per organisation.
    next.all_orgs = current.all_orgs;
    let orgIds = null;
    if (next.role !== 'client' && (b.orgIds !== undefined || b.allOrgs === true)) {
      if (b.allOrgs === true) {
        orgIds = tenantOrgIds(db, tenantOf(db, ctx.user));
      } else {
        if (!Array.isArray(b.orgIds)) throw bad('Organisation access must be a list.');
        orgIds = [...new Set(b.orgIds.map(toInt).filter(Boolean))];
        for (const oid of orgIds) {
          if (!db.prepare('SELECT id FROM organisations WHERE id = ? AND tenant_id = ?').get(oid, tenantOf(db, ctx.user))) throw bad('Unknown organisation.');
        }
      }
    }
    if (next.role === 'client' && !next.org_id) throw bad('Client users must belong to an organisation.');
    // A staff member always has a permission template: the one sent, or the one they already hold.
    const templateBefore = staffTemplateOf(db, id);
    const templateChoice = b.permissionTemplate !== undefined ? oneOf(b.permissionTemplate, STAFF_TEMPLATE_KEYS, 'Permission template') : undefined;
    const templateAfter = next.role === 'staff' ? (templateChoice ?? templateBefore) : null;
    if (next.role === 'staff' && !templateAfter) throw bad('Choose a permission template for this staff member.');
    if (id === ctx.user.id && (!next.active || next.role !== 'administrator')) {
      throw bad('You cannot deactivate or demote your own account.');
    }
    if (current.role === 'administrator' && (!next.active || next.role !== 'administrator')) {
      const admins = db.prepare(`SELECT COUNT(*) AS n FROM users u JOIN tenant_memberships m ON m.user_id = u.id
                                  WHERE u.role = 'administrator' AND u.active = 1 AND m.tenant_id = ?`).get(tenantOf(db, ctx.user)).n;
      if (admins <= 1) throw bad('At least one active administrator must remain.');
    }
    const diff = {};
    for (const k of Object.keys(next)) if (next[k] !== current[k]) diff[k] = { from: current[k], to: next[k] };
    if (templateAfter !== templateBefore) diff.permissionTemplate = { from: templateBefore, to: templateAfter };
    const currentOrgIds = db.prepare('SELECT org_id FROM org_access WHERE user_id = ? ORDER BY org_id').all(id).map((r) => r.org_id);
    if (orgIds !== null && JSON.stringify(orgIds.slice().sort((x, y) => x - y)) !== JSON.stringify(currentOrgIds)) {
      diff.orgIds = { from: currentOrgIds, to: orgIds };
    }
    transaction(db, () => {
      db.prepare('UPDATE users SET full_name=?, email=?, role=?, active=?, org_id=?, all_orgs=?, updated_at=? WHERE id=?')
        .run(next.full_name, next.email, next.role, next.active, next.org_id, next.all_orgs, D.nowIso(), id);
      syncUserRbac(db, id, D.nowIso());
      if (templateAfter) assignStaffTemplate(db, id, templateAfter, D.nowIso());
      if (diff.orgIds) {
        db.prepare('DELETE FROM org_access WHERE user_id = ?').run(id);
        grantOrgAccess(db, id, orgIds);
      }
      if (Object.keys(diff).length) {
        if ('active' in diff || 'role' in diff || 'org_id' in diff) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
        audit(ctx, 'user.update', 'user', id, null, diff);
      }
    });
    const fresh = db.prepare(`SELECT ${USER_COLUMNS} FROM users WHERE id = ?`).get(id);
    return { body: { user: D.userView(fresh) } };
  }, { access: 'admin' });

  router.post('/api/users/:id/reset-password', (ctx) => {
    const id = toInt(ctx.params.id);
    const target = id && db.prepare('SELECT id, username FROM users WHERE id = ?').get(id);
    if (!target || !isMember(db, id, tenantOf(db, ctx.user))) throw new HttpError(404, 'User not found.');
    const temp = SEC.randomPassword();
    transaction(db, () => {
      db.prepare('UPDATE users SET password_hash = ?, must_change_password = 1, updated_at = ? WHERE id = ?')
        .run(SEC.hashPassword(temp), D.nowIso(), id);
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
      audit(ctx, 'user.password_reset', 'user', id, null, { username: target.username });
    });
    return { body: { temporaryPassword: temp, note: 'Share this once, securely. The user must change it at next sign-in.' } };
  }, { access: 'admin' });

  // -- templates --
  router.get('/api/templates', (ctx) => ({
    body: { items: db.prepare('SELECT id, name, subject, body, updated_at FROM templates WHERE tenant_id = ? ORDER BY id').all(tenantOf(db, ctx.user)) },
  }), { access: 'staff' });

  router.post('/api/templates', (ctx) => {
    const name = str(ctx.body.name, 'Template name', 3, 100);
    const subject = str(ctx.body.subject, 'Subject', 3, 200);
    const body = str(ctx.body.body, 'Body', 10, 5000);
    try {
      const info = db.prepare('INSERT INTO templates (tenant_id, name, subject, body, updated_at, updated_by) VALUES (?,?,?,?,?,?)')
        .run(tenantOf(db, ctx.user), name, subject, body, D.nowIso(), ctx.user.id);
      audit(ctx, 'template.create', 'template', info.lastInsertRowid, null, { name });
      return { status: 201, body: { id: Number(info.lastInsertRowid) } };
    } catch (err) {
      if (/UNIQUE/.test(err.message)) throw new HttpError(409, 'A template with that name already exists.');
      throw err;
    }
  }, { access: 'lead' });

  router.put('/api/templates/:id', (ctx) => {
    const id = toInt(ctx.params.id);
    const existing = id && db.prepare('SELECT * FROM templates WHERE id = ? AND tenant_id = ?').get(id, tenantOf(db, ctx.user));
    if (!existing) throw new HttpError(404, 'Template not found.');
    const name = str(ctx.body.name, 'Template name', 3, 100);
    const subject = str(ctx.body.subject, 'Subject', 3, 200);
    const body = str(ctx.body.body, 'Body', 10, 5000);
    db.prepare('UPDATE templates SET name=?, subject=?, body=?, updated_at=?, updated_by=? WHERE id=? AND tenant_id = ?')
      .run(name, subject, body, D.nowIso(), ctx.user.id, id, existing.tenant_id);
    audit(ctx, 'template.update', 'template', id, null, { name, changedBody: existing.body !== body });
    return { body: { ok: true } };
  }, { access: 'lead' });

  // -- reference data for the UI --
  // Workflow, terminology and the product, category and team lists come from the signed-in person's tenant.
  router.get('/api/meta', (ctx) => {
    const tenantId = tenantOf(db, ctx.user);
    const wf = workflowFor(db, tenantId);
    // The organisation's effective lists. An organisation the person cannot see is not revealed: they get the
    // tenant defaults. A client always gets their own organisation.
    const requested = Number(ctx.query && ctx.query.orgId) || null;
    const orgId = requested
      ? (canSeeOrg(db, ctx.user, requested) ? requested : null)
      : (D.isStaff(ctx.user) ? null : ctx.user.org_id);
    const cat = effectiveCatalogue(db, tenantId, orgId);
    const productName = new Map(cat.products.map((p) => [p.key, p.name]));
    const categoryName = new Map(cat.categories.map((c) => [c.key, c.name]));
    const productCategories = [...cat.pairs].map((k) => k.split('\u0000'))
      .map(([pk, ck]) => [productName.get(pk), categoryName.get(ck)])
      .filter(([p, c]) => p && c);
    return { body: {
      statuses: wf.statuses, closedStatuses: wf.closedStatuses, reopenable: wf.clientReopenable,
      priorities: wf.priorities, labels: terminologyFor(db, tenantId),
      products: cat.productNames, categories: cat.categoryNames, teams: cat.teams.map((t) => t.name),
      productCategories,
      subcategories: cat.subcategories.map((s) => ({ name: s.name, category: categoryName.get(s.categoryKey) || null })),
      fields: cat.fields,
      commentKinds: D.COMMENT_KINDS, roles: D.ROLE_LABELS, slaHours: D.SLA_HOURS,
      permissionTemplates: STAFF_TEMPLATE_KEYS.map((key) => ({ key, name: TEMPLATES.get(key).name })),
    } };
  });

};
