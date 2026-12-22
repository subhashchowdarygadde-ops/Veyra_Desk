'use strict';
// Tenant configuration written by the tenant administrator: teams, products, categories, subcategories,
// product-to-category links and assignment rules. This module is the single authority for these rules.
// Every write is scoped to one tenant, validated here, and recorded in configuration_audit.
// Records are created as tenant defaults (organisation_id NULL). Organisation-specific overrides are separate.
const { keyFromName } = require('../db/catalogue');
const { str, toInt, bad } = require('../lib/input');
const { HttpError } = require('../lib/http');
const { workflowFor } = require('./tenant-config');

const NAME_MAX = 80;

// Reads a record that must belong to the tenant and be a tenant default (not an organisation override).
function tenantDefault(db, table, id, tenantId, label) {
  const row = db.prepare(`SELECT id, name, record_key, active FROM ${table} WHERE id = ? AND tenant_id = ? AND organisation_id IS NULL`).get(id, tenantId);
  if (!row) throw bad(`Choose a valid ${label}.`);
  return row;
}

function audit(db, { tenantId, actor, ip, entity, entityKey, action, field = null, oldValue = null, newValue = null, at }) {
  db.prepare(`INSERT INTO configuration_audit (tenant_id, organisation_id, entity, entity_key, action, field, old_value, new_value, actor_id, actor_name, ip, at)
              VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(tenantId, entity, entityKey, action, field, oldValue, newValue, actor ? actor.id : null, actor ? actor.full_name : 'Anonymous', ip || null, at);
}

// Runs an insert and turns a uniqueness violation into a 409 with a readable message.
function insertUnique(label, name, run) {
  try {
    return Number(run().lastInsertRowid);
  } catch (err) {
    if (/UNIQUE constraint failed/.test(err.message)) throw new HttpError(409, `${label} "${name}" already exists.`);
    throw err;
  }
}

function createTeam(db, { tenantId, actor, ip, at }, body) {
  const name = str(body.name, 'Team name', 1, NAME_MAX);
  const id = insertUnique('A team', name, () => db.prepare(
    'INSERT INTO teams (tenant_id, key, name, active, created_at) VALUES (?, ?, ?, 1, ?)'
  ).run(tenantId, keyFromName(name), name, at));
  audit(db, { tenantId, actor, ip, at, entity: 'team', entityKey: String(id), action: 'create', newValue: name });
  return { id };
}

function createProduct(db, { tenantId, actor, ip, at }, body) {
  const name = str(body.name, 'Product name', 1, NAME_MAX);
  const id = insertUnique('A product', name, () => db.prepare(
    `INSERT INTO tenant_products (tenant_id, organisation_id, record_key, name, active, sort_order, created_at, updated_at)
     VALUES (?, NULL, ?, ?, 1, (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM tenant_products WHERE tenant_id = ?), ?, ?)`
  ).run(tenantId, keyFromName(name), name, tenantId, at, at));
  audit(db, { tenantId, actor, ip, at, entity: 'product', entityKey: keyFromName(name), action: 'create', newValue: name });
  return { id };
}

function createCategory(db, { tenantId, actor, ip, at }, body) {
  const name = str(body.name, 'Category name', 1, NAME_MAX);
  const id = insertUnique('A category', name, () => db.prepare(
    `INSERT INTO tenant_categories (tenant_id, organisation_id, record_key, name, active, sort_order, created_at, updated_at)
     VALUES (?, NULL, ?, ?, 1, (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM tenant_categories WHERE tenant_id = ?), ?, ?)`
  ).run(tenantId, keyFromName(name), name, tenantId, at, at));
  audit(db, { tenantId, actor, ip, at, entity: 'category', entityKey: keyFromName(name), action: 'create', newValue: name });
  return { id };
}

function createSubcategory(db, { tenantId, actor, ip, at }, body) {
  const categoryId = toInt(body.categoryId);
  if (!categoryId) throw bad('Choose a category for the subcategory.');
  const category = tenantDefault(db, 'tenant_categories', categoryId, tenantId, 'category');
  const name = str(body.name, 'Subcategory name', 1, NAME_MAX);
  const id = insertUnique('A subcategory', name, () => db.prepare(
    `INSERT INTO tenant_subcategories (tenant_id, organisation_id, category_id, record_key, name, active, sort_order, created_at, updated_at)
     VALUES (?, NULL, ?, ?, ?, 1, (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM tenant_subcategories WHERE tenant_id = ? AND category_id = ?), ?, ?)`
  ).run(tenantId, category.id, keyFromName(name), name, tenantId, category.id, at, at));
  audit(db, { tenantId, actor, ip, at, entity: 'subcategory', entityKey: `${category.record_key}/${keyFromName(name)}`, action: 'create', newValue: name });
  return { id };
}

// Makes a product offer a category. A product can only be linked to categories of its own tenant.
function linkProductCategory(db, { tenantId, actor, ip, at }, body) {
  const productId = toInt(body.productId);
  const categoryId = toInt(body.categoryId);
  if (!productId) throw bad('Choose a product.');
  if (!categoryId) throw bad('Choose a category.');
  const product = tenantDefault(db, 'tenant_products', productId, tenantId, 'product');
  const category = tenantDefault(db, 'tenant_categories', categoryId, tenantId, 'category');
  if (db.prepare('SELECT 1 FROM product_categories WHERE tenant_id = ? AND organisation_id IS NULL AND product_id = ? AND category_id = ?')
    .get(tenantId, product.id, category.id)) {
    throw new HttpError(409, `${product.name} already offers ${category.name}.`);
  }
  db.prepare(`INSERT INTO product_categories (tenant_id, organisation_id, product_id, category_id, active, created_at) VALUES (?, NULL, ?, ?, 1, ?)`)
    .run(tenantId, product.id, category.id, at);
  audit(db, { tenantId, actor, ip, at, entity: 'product_category', entityKey: `${product.record_key}/${category.record_key}`, action: 'create', newValue: `${product.name} / ${category.name}` });
  return { ok: true };
}

// Suggests a team for tickets with a given product, category or both. A rule needs at least one condition,
// so that no rule silently catches every ticket.
function createAssignmentRule(db, { tenantId, actor, ip, at }, body) {
  const productId = body.productId == null ? null : toInt(body.productId);
  const categoryId = body.categoryId == null ? null : toInt(body.categoryId);
  if (productId === null && categoryId === null) throw bad('Choose a product, a category or both for the rule.');
  const teamId = toInt(body.teamId);
  if (!teamId) throw bad('Choose a team for the rule.');
  const team = db.prepare('SELECT id, name FROM teams WHERE id = ? AND tenant_id = ? AND active = 1').get(teamId, tenantId);
  if (!team) throw bad('Choose an active team for the rule.');
  const product = productId === null ? null : tenantDefault(db, 'tenant_products', productId, tenantId, 'product');
  const category = categoryId === null ? null : tenantDefault(db, 'tenant_categories', categoryId, tenantId, 'category');
  const productKey = product ? product.record_key : null;
  const categoryKey = category ? category.record_key : null;
  const duplicate = db.prepare(
    `SELECT 1 FROM assignment_rules WHERE tenant_id = ? AND organisation_id IS NULL AND active = 1
       AND IFNULL(product_key, '') = IFNULL(?, '') AND IFNULL(category_key, '') = IFNULL(?, '')`
  ).get(tenantId, productKey, categoryKey);
  if (duplicate) throw new HttpError(409, 'A rule for this product and category already exists.');
  const id = Number(db.prepare(
    `INSERT INTO assignment_rules (tenant_id, organisation_id, product_key, category_key, team_id, active, created_at, updated_at)
     VALUES (?, NULL, ?, ?, ?, 1, ?, ?)`
  ).run(tenantId, productKey, categoryKey, team.id, at, at).lastInsertRowid);
  const label = `${product ? product.name : 'any product'} / ${category ? category.name : 'any category'} → ${team.name}`;
  audit(db, { tenantId, actor, ip, at, entity: 'assignment_rule', entityKey: String(id), action: 'create', newValue: label });
  return { id };
}

// Records the administrator can rename and deactivate. Teams are tenant-wide; the others have tenant defaults only.
const RECORD_KINDS = {
  team: { table: 'teams', label: 'Team', scoped: false },
  product: { table: 'tenant_products', label: 'Product', scoped: true },
  category: { table: 'tenant_categories', label: 'Category', scoped: true },
  subcategory: { table: 'tenant_subcategories', label: 'Subcategory', scoped: true },
};

// Reads a tenant default record of the given kind. Another tenant's record, or an organisation override, is not found.
function managedRecord(db, kind, id, tenantId) {
  const spec = RECORD_KINDS[kind];
  if (!spec) throw new HttpError(404, 'Unknown configuration type.');
  const row = db.prepare(`SELECT id, name, active FROM ${spec.table} WHERE id = ? AND tenant_id = ?${spec.scoped ? ' AND organisation_id IS NULL' : ''}`).get(id, tenantId);
  if (!row) throw new HttpError(404, `That ${spec.label.toLowerCase()} was not found.`);
  return { ...row, spec };
}

// Renames a record. Its key stays, so rules and links keep working. Ticket name snapshots are not changed.
function renameRecord(db, { tenantId, actor, ip, at }, kind, id, body) {
  const row = managedRecord(db, kind, id, tenantId);
  const name = str(body.name, `${row.spec.label} name`, 1, NAME_MAX);
  if (name === row.name) return { id, name };
  try {
    db.prepare(`UPDATE ${row.spec.table} SET name = ?${row.spec.scoped ? ', updated_at = ?' : ''} WHERE id = ? AND tenant_id = ?`)
      .run(...(row.spec.scoped ? [name, at, id, tenantId] : [name, id, tenantId]));
  } catch (err) {
    if (/UNIQUE constraint failed/.test(err.message)) throw new HttpError(409, `${row.spec.label} "${name}" already exists.`);
    throw err;
  }
  audit(db, { tenantId, actor, ip, at, entity: kind, entityKey: String(id), action: 'rename', field: 'name', oldValue: row.name, newValue: name });
  return { id, name };
}

// Deactivates or reactivates a record. A deactivated record is hidden from new tickets; existing tickets keep it.
// A team that still owns open tickets cannot be deactivated, so no ticket is left with an unusable team.
function setRecordActive(db, { tenantId, actor, ip, at }, kind, id, active) {
  const row = managedRecord(db, kind, id, tenantId);
  const next = active ? 1 : 0;
  if (row.active === next) return { id, active: !!next };
  if (kind === 'team' && !next) {
    const closed = workflowFor(db, tenantId).closedStatuses;
    const open = db.prepare(`SELECT COUNT(*) AS n FROM issues WHERE tenant_id = ? AND responsible_team_id = ? AND status NOT IN (${closed.map(() => '?').join(',')})`)
      .get(tenantId, id, ...closed).n;
    if (open) throw new HttpError(409, `${open} open ticket(s) are assigned to this team. Reassign them before deactivating it.`);
  }
  db.prepare(`UPDATE ${row.spec.table} SET active = ?${row.spec.scoped ? ', updated_at = ?' : ''} WHERE id = ? AND tenant_id = ?`)
    .run(...(row.spec.scoped ? [next, at, id, tenantId] : [next, id, tenantId]));
  audit(db, { tenantId, actor, ip, at, entity: kind, entityKey: String(id), action: next ? 'reactivate' : 'deactivate', field: 'active', oldValue: String(row.active), newValue: String(next) });
  return { id, active: !!next };
}

// Sets whether a product offers a category, creating the link on first use and switching it on or off after that.
function setProductCategory(db, { tenantId, actor, ip, at }, body) {
  const productId = toInt(body.productId);
  const categoryId = toInt(body.categoryId);
  if (!productId) throw bad('Choose a product.');
  if (!categoryId) throw bad('Choose a category.');
  const offered = body.offered === true;
  const product = tenantDefault(db, 'tenant_products', productId, tenantId, 'product');
  const category = tenantDefault(db, 'tenant_categories', categoryId, tenantId, 'category');
  const link = db.prepare('SELECT id, active FROM product_categories WHERE tenant_id = ? AND organisation_id IS NULL AND product_id = ? AND category_id = ?')
    .get(tenantId, product.id, category.id);
  if (link && link.active === (offered ? 1 : 0)) return { ok: true, offered };
  if (link) db.prepare('UPDATE product_categories SET active = ? WHERE id = ?').run(offered ? 1 : 0, link.id);
  else if (offered) db.prepare('INSERT INTO product_categories (tenant_id, organisation_id, product_id, category_id, active, created_at) VALUES (?, NULL, ?, ?, 1, ?)').run(tenantId, product.id, category.id, at);
  audit(db, { tenantId, actor, ip, at, entity: 'product_category', entityKey: `${product.record_key}/${category.record_key}`, action: offered ? 'offer' : 'withdraw', newValue: `${product.name} / ${category.name}` });
  return { ok: true, offered };
}

// Everything the tenant has configured at tenant level, for the administrator's configuration screen.
function listCatalogue(db, tenantId) {
  return {
    teams: db.prepare('SELECT id, name, active FROM teams WHERE tenant_id = ? ORDER BY name').all(tenantId),
    products: db.prepare('SELECT id, name, active FROM tenant_products WHERE tenant_id = ? AND organisation_id IS NULL ORDER BY sort_order, name').all(tenantId),
    categories: db.prepare('SELECT id, name, active FROM tenant_categories WHERE tenant_id = ? AND organisation_id IS NULL ORDER BY sort_order, name').all(tenantId),
    subcategories: db.prepare(`SELECT s.id, s.name, s.category_id AS categoryId, s.active FROM tenant_subcategories s
                                WHERE s.tenant_id = ? AND s.organisation_id IS NULL ORDER BY s.name`).all(tenantId),
    productCategories: db.prepare(`SELECT pc.product_id AS productId, pc.category_id AS categoryId FROM product_categories pc
                                    WHERE pc.tenant_id = ? AND pc.organisation_id IS NULL AND pc.active = 1`).all(tenantId),
    assignmentRules: db.prepare(`SELECT r.id, r.product_key AS productKey, r.category_key AS categoryKey, t.name AS team
                                   FROM assignment_rules r JOIN teams t ON t.id = r.team_id
                                  WHERE r.tenant_id = ? AND r.organisation_id IS NULL AND r.active = 1 ORDER BY r.id`).all(tenantId),
  };
}

module.exports = {
  createTeam, createProduct, createCategory, createSubcategory, linkProductCategory, createAssignmentRule, listCatalogue,
  renameRecord, setRecordActive, setProductCategory,
};
