'use strict';
// Writes for organisation overrides and subcategory moves. Reads and inheritance are in config-resolution.js; this
// module validates each change against the tenant and the organisation, writes only the organisation's own rows,
// and records every change in configuration_audit with its organisation.
//   - Restoring a default deletes only the organisation's override row (or association). It never touches a tenant
//     record, a ticket, a comment, an attachment or a history row.
//   - Moving a subcategory is an in-place update that keeps its id. It is blocked while any organisation overrides
//     that subcategory, and it never rewrites tickets.
const { str, bad } = require('../lib/input');
const { HttpError } = require('../lib/http');
const { transaction } = require('../db/database');
const R = require('./config-resolution');

const LABEL = { product: 'product', category: 'category', subcategory: 'subcategory' };
const FIELD_NAMES = ['name', 'active'];

function orgInTenant(db, tenantId, orgId) {
  const row = db.prepare('SELECT id, name FROM organisations WHERE id = ? AND tenant_id = ?').get(orgId, tenantId);
  if (!row) throw new HttpError(404, 'Organisation not found.');
  return row;
}

// A tenant default of the given kind. Another tenant's record, or an organisation's own record, is not found.
function tenantDefault(db, tenantId, entity, id) {
  const table = R.TABLES[entity];
  const row = db.prepare(`SELECT * FROM ${table} WHERE id = ? AND tenant_id = ? AND organisation_id IS NULL`).get(id, tenantId);
  if (!row) throw new HttpError(404, `That ${LABEL[entity]} was not found.`);
  return row;
}

// Configuration audit with the organisation the change belongs to.
function audit(db, ctx, orgId, { entity, entityKey, action, field = null, oldValue = null, newValue = null }) {
  db.prepare(`INSERT INTO configuration_audit (tenant_id, organisation_id, entity, entity_key, action, field, old_value, new_value, actor_id, actor_name, ip, at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(ctx.tenantId, orgId, entity, entityKey, action, field, oldValue, newValue, ctx.actor ? ctx.actor.id : null,
      ctx.actor ? ctx.actor.full_name : 'Anonymous', ctx.ip || null, ctx.at);
}

function requireConfirm(confirm, message) {
  if (confirm !== true) throw bad(message);
}

function effectiveRecord(db, ctx, orgId, entity, id) {
  return R.resolveRecords(db, ctx.tenantId, orgId, entity).find((r) => r.id === id);
}

// A name must be unique among the names the organisation sees for the same kind. A subcategory's name is unique
// within its category only, because the tenant allows the same subcategory name under different categories.
function assertUniqueName(db, ctx, orgId, entity, target, name) {
  const sameKind = R.resolveRecords(db, ctx.tenantId, orgId, entity)
    .filter((r) => r.id !== target.id && (entity !== 'subcategory' || r.categoryId === target.category_id));
  if (sameKind.some((r) => r.name.toLowerCase() === name.toLowerCase())) {
    throw new HttpError(409, `A ${LABEL[entity]} called "${name}" already exists for this organisation.`);
  }
}

// Sets the name and/or active state of one record for one organisation. Only the fields given are stored.
function setRecordOverride(db, ctx, orgId, entity, targetId, body = {}) {
  const org = orgInTenant(db, ctx.tenantId, orgId);
  if (!R.ENTITIES.includes(entity)) throw bad('Unknown configuration type.');
  const target = tenantDefault(db, ctx.tenantId, entity, targetId);
  const hasName = body.name !== undefined;
  const hasActive = body.active !== undefined;
  if (!hasName && !hasActive) throw bad('Nothing to change.');
  const name = hasName ? str(body.name, 'Name', 1, 80) : undefined;
  if (hasActive && typeof body.active !== 'boolean') throw bad('Active must be true or false.');
  if (name !== undefined) assertUniqueName(db, ctx, orgId, entity, target, name);

  const before = effectiveRecord(db, ctx, orgId, entity, target.id);
  const existing = db.prepare('SELECT * FROM configuration_overrides WHERE tenant_id = ? AND organisation_id = ? AND entity = ? AND target_id = ?')
    .get(ctx.tenantId, orgId, entity, target.id);
  const nextName = name !== undefined ? name : (existing ? existing.name : null);
  const nextActive = hasActive ? (body.active ? 1 : 0) : (existing ? existing.active : null);
  transaction(db, () => {
    if (existing) {
      db.prepare('UPDATE configuration_overrides SET name = ?, active = ?, updated_at = ? WHERE id = ?').run(nextName, nextActive, ctx.at, existing.id);
    } else {
      db.prepare(`INSERT INTO configuration_overrides (tenant_id, organisation_id, entity, target_id, name, active, created_by, created_at, updated_at)
                  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(ctx.tenantId, orgId, entity, target.id, nextName, nextActive, ctx.actor ? ctx.actor.id : null, ctx.at, ctx.at);
    }
    for (const field of FIELD_NAMES) {
      const changed = field === 'name' ? name !== undefined : hasActive;
      if (!changed) continue;
      const newValue = field === 'name' ? nextName : String(nextActive === 1);
      const oldValue = String(before[field]);
      audit(db, ctx, org.id, { entity, entityKey: target.record_key, action: 'override', field, oldValue, newValue });
    }
  });
  return effectiveRecord(db, ctx, orgId, entity, target.id);
}

// Restores the tenant default for one record: deletes this organisation's override row only.
function restoreRecordOverride(db, ctx, orgId, entity, targetId, { confirm } = {}) {
  const org = orgInTenant(db, ctx.tenantId, orgId);
  if (!R.ENTITIES.includes(entity)) throw bad('Unknown configuration type.');
  requireConfirm(confirm, 'Confirm the restore before continuing.');
  const target = tenantDefault(db, ctx.tenantId, entity, targetId);
  const existing = db.prepare('SELECT * FROM configuration_overrides WHERE tenant_id = ? AND organisation_id = ? AND entity = ? AND target_id = ?')
    .get(ctx.tenantId, orgId, entity, target.id);
  if (!existing) throw new HttpError(409, 'This record already inherits the tenant default.');
  transaction(db, () => {
    db.prepare('DELETE FROM configuration_overrides WHERE id = ?').run(existing.id);
    audit(db, ctx, org.id, {
      entity, entityKey: target.record_key, action: 'restore',
      oldValue: JSON.stringify({ name: existing.name, active: existing.active === null ? null : existing.active === 1 }),
      newValue: 'tenant default',
    });
  });
  return effectiveRecord(db, ctx, orgId, entity, target.id);
}

// Switches one product-to-category pair on or off for one organisation. The tenant link is left as it is.
function setPairOverride(db, ctx, orgId, productId, categoryId, offered) {
  const org = orgInTenant(db, ctx.tenantId, orgId);
  if (typeof offered !== 'boolean') throw bad('Offered must be true or false.');
  const product = tenantDefault(db, ctx.tenantId, 'product', productId);
  const category = tenantDefault(db, ctx.tenantId, 'category', categoryId);
  const previous = R.resolvePairs(db, ctx.tenantId, orgId).find((p) => p.productId === product.id && p.categoryId === category.id);
  const existing = db.prepare('SELECT id FROM product_categories WHERE tenant_id = ? AND organisation_id = ? AND product_id = ? AND category_id = ?')
    .get(ctx.tenantId, orgId, product.id, category.id);
  transaction(db, () => {
    if (existing) db.prepare('UPDATE product_categories SET active = ? WHERE id = ?').run(offered ? 1 : 0, existing.id);
    else db.prepare('INSERT INTO product_categories (tenant_id, organisation_id, product_id, category_id, active, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(ctx.tenantId, orgId, product.id, category.id, offered ? 1 : 0, ctx.at);
    audit(db, ctx, org.id, {
      entity: 'product-category', entityKey: `${product.record_key}/${category.record_key}`, action: 'override', field: 'offered',
      oldValue: String(previous ? previous.offered : false), newValue: String(offered),
    });
  });
  return { productId: product.id, categoryId: category.id, offered, source: 'organisation' };
}

// Restores the tenant's link for one pair: deletes this organisation's pair row only.
function restorePairOverride(db, ctx, orgId, productId, categoryId, { confirm } = {}) {
  const org = orgInTenant(db, ctx.tenantId, orgId);
  requireConfirm(confirm, 'Confirm the restore before continuing.');
  const product = tenantDefault(db, ctx.tenantId, 'product', productId);
  const category = tenantDefault(db, ctx.tenantId, 'category', categoryId);
  const existing = db.prepare('SELECT id, active FROM product_categories WHERE tenant_id = ? AND organisation_id = ? AND product_id = ? AND category_id = ?')
    .get(ctx.tenantId, orgId, product.id, category.id);
  if (!existing) throw new HttpError(409, 'This product and category already inherit the tenant setting.');
  transaction(db, () => {
    db.prepare('DELETE FROM product_categories WHERE id = ?').run(existing.id);
    audit(db, ctx, org.id, {
      entity: 'product-category', entityKey: `${product.record_key}/${category.record_key}`, action: 'restore',
      oldValue: JSON.stringify({ offered: existing.active === 1 }), newValue: 'tenant default',
    });
  });
  return { productId: product.id, categoryId: category.id, restored: true };
}

// Limits the teams an organisation may use to the given active tenant teams. `teamIds` null restores the default.
function setTeamAvailability(db, ctx, orgId, teamIds, { confirm } = {}) {
  const org = orgInTenant(db, ctx.tenantId, orgId);
  const before = R.teamAvailability(db, ctx.tenantId, orgId);
  if (teamIds === null) {
    requireConfirm(confirm, 'Confirm the restore before continuing.');
    if (!before.restricted) throw new HttpError(409, 'Team availability already inherits the tenant default.');
    transaction(db, () => {
      db.prepare('UPDATE organisation_settings SET restrict_teams = 0, updated_at = ? WHERE organisation_id = ?').run(ctx.at, orgId);
      db.prepare('DELETE FROM organisation_team_access WHERE organisation_id = ?').run(orgId);
      audit(db, ctx, org.id, { entity: 'team-availability', entityKey: org.name, action: 'restore', field: 'teams',
        oldValue: JSON.stringify(before.teams.filter((t) => t.available).map((t) => t.name)), newValue: 'tenant default' });
    });
    return { restricted: false };
  }
  if (!Array.isArray(teamIds) || teamIds.some((id) => !Number.isInteger(id))) throw bad('Choose the teams this organisation may use.');
  const unique = [...new Set(teamIds)];
  const valid = new Set(db.prepare('SELECT id FROM teams WHERE tenant_id = ? AND active = 1').all(ctx.tenantId).map((r) => r.id));
  if (unique.some((id) => !valid.has(id))) throw bad('Choose only active teams from this workspace.');
  transaction(db, () => {
    db.prepare(`INSERT INTO organisation_settings (organisation_id, tenant_id, inherit_defaults, restrict_teams, updated_at) VALUES (?, ?, 1, 1, ?)
                ON CONFLICT(organisation_id) DO UPDATE SET restrict_teams = 1, updated_at = excluded.updated_at`).run(orgId, ctx.tenantId, ctx.at);
    db.prepare('DELETE FROM organisation_team_access WHERE organisation_id = ?').run(orgId);
    for (const id of unique) {
      db.prepare('INSERT INTO organisation_team_access (tenant_id, organisation_id, team_id, granted_at) VALUES (?, ?, ?, ?)').run(ctx.tenantId, orgId, id, ctx.at);
    }
    audit(db, ctx, org.id, { entity: 'team-availability', entityKey: org.name, action: 'override', field: 'teams',
      oldValue: JSON.stringify(before.teams.filter((t) => t.available).map((t) => t.name)),
      newValue: JSON.stringify(unique.map((id) => db.prepare('SELECT name FROM teams WHERE id = ?').get(id).name)) });
  });
  return { restricted: true, teamIds: unique };
}

// Makes one team available or unavailable for one organisation. The other teams keep their current state.
// Starting from the tenant default, the baseline is every active team.
function setTeamOne(db, ctx, orgId, teamId, available) {
  if (typeof available !== 'boolean') throw bad('Say whether the team is available to this organisation.');
  const before = R.teamAvailability(db, ctx.tenantId, orgId);
  const team = before.teams.find((t) => t.id === teamId);
  if (!team) throw new HttpError(404, 'Team not found.');
  if (available && !team.active) throw bad('An inactive team cannot be made available.');
  if (!before.restricted && available === team.available) return { restricted: false, unchanged: true };
  const current = before.restricted
    ? before.teams.filter((t) => t.available).map((t) => t.id)
    : before.teams.filter((t) => t.active).map((t) => t.id);
  const next = available ? [...new Set([...current, teamId])] : current.filter((id) => id !== teamId);
  return setTeamAvailability(db, ctx, orgId, next);
}

// Organisations that override a subcategory. Each one blocks a move until its override is removed.
function moveBlockers(db, tenantId, subcategoryId) {
  return db.prepare(`SELECT co.organisation_id AS organisationId, o.name AS organisationName, co.name, co.active
                       FROM configuration_overrides co JOIN organisations o ON o.id = co.organisation_id
                      WHERE co.tenant_id = ? AND co.entity = 'subcategory' AND co.target_id = ? ORDER BY o.name`)
    .all(tenantId, subcategoryId).map((r) => ({
      organisationId: r.organisationId,
      organisationName: r.organisationName,
      fields: [r.name !== null ? 'name' : null, r.active !== null ? 'active' : null].filter(Boolean),
    }));
}

const MOVE_NOTE = 'Future classification options use the new category. Existing tickets keep the category and subcategory they were raised with.';

// Moves a tenant subcategory under another tenant category. The id is kept; no ticket is changed.
function moveSubcategory(db, ctx, subcategoryId, categoryId, { confirm } = {}) {
  requireConfirm(confirm, 'Confirm the move before continuing. Existing tickets will not change.');
  return transaction(db, () => {
    const sub = tenantDefault(db, ctx.tenantId, 'subcategory', subcategoryId);
    const dest = tenantDefault(db, ctx.tenantId, 'category', categoryId);
    if (!dest.active) throw bad('Choose an active category.');
    if (dest.id === sub.category_id) throw bad('The subcategory is already in that category.');
    const blockers = moveBlockers(db, ctx.tenantId, sub.id);
    if (blockers.length) {
      const names = blockers.map((b) => b.organisationName).join(', ');
      throw new HttpError(409, `This subcategory is overridden for ${names}. Restore the tenant default for each of them, then move it again. Nothing has been changed.`);
    }
    const clash = db.prepare(`SELECT id FROM tenant_subcategories WHERE tenant_id = ? AND organisation_id IS NULL AND category_id = ?
                               AND (record_key = ? OR name = ? COLLATE NOCASE)`).get(ctx.tenantId, dest.id, sub.record_key, sub.name);
    if (clash) throw new HttpError(409, 'The destination category already has a subcategory with that name or key.');
    const from = db.prepare('SELECT name FROM tenant_categories WHERE id = ?').get(sub.category_id);
    db.prepare('UPDATE tenant_subcategories SET category_id = ?, updated_at = ? WHERE id = ?').run(dest.id, ctx.at, sub.id);
    db.prepare(`INSERT INTO subcategory_moves (tenant_id, subcategory_id, from_category_id, to_category_id, actor_id, actor_name, at)
                VALUES (?, ?, ?, ?, ?, ?, ?)`).run(ctx.tenantId, sub.id, sub.category_id, dest.id, ctx.actor ? ctx.actor.id : null,
      ctx.actor ? ctx.actor.full_name : 'Anonymous', ctx.at);
    audit(db, ctx, null, { entity: 'subcategory', entityKey: sub.record_key, action: 'move', field: 'category',
      oldValue: from.name, newValue: dest.name });
    return { id: sub.id, name: sub.name, fromCategoryId: sub.category_id, toCategoryId: dest.id, note: MOVE_NOTE };
  });
}

module.exports = {
  orgInTenant, setRecordOverride, restoreRecordOverride, setPairOverride, restorePairOverride,
  setTeamAvailability, setTeamOne, moveBlockers, moveSubcategory, MOVE_NOTE,
};
