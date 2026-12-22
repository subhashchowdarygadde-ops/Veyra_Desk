'use strict';
// The single authority for what an organisation sees. Tenant defaults are the source of truth. An organisation
// stores only what it has changed:
//   - configuration_overrides: the name and/or active state of one tenant product, category or subcategory;
//   - product_categories rows with an organisation_id: one product-to-category pair, on or off for that organisation;
//   - organisation_team_access with organisation_settings.restrict_teams: which teams the organisation may use.
// Anything without such a row inherits the tenant default. Organisation-only records (organisation_id set on the
// record itself) belong to one organisation and have no tenant equivalent.
//
// Precedence, applied here and nowhere else: organisation override, then tenant default. Callers never repeat it.
// Reads are scoped to one tenant and one organisation; a record of another tenant is never returned.
const TABLES = { product: 'tenant_products', category: 'tenant_categories', subcategory: 'tenant_subcategories' };
const ENTITIES = Object.freeze(Object.keys(TABLES));

function inheritsDefaults(db, orgId) {
  const row = orgId == null ? null : db.prepare('SELECT inherit_defaults FROM organisation_settings WHERE organisation_id = ?').get(orgId);
  return row ? !!row.inherit_defaults : true;
}

// The organisation's override rows for one entity, keyed by the tenant record id they change.
function overridesFor(db, tenantId, orgId, entity) {
  if (orgId == null) return new Map();
  return new Map(db.prepare('SELECT * FROM configuration_overrides WHERE tenant_id = ? AND organisation_id = ? AND entity = ?')
    .all(tenantId, orgId, entity).map((r) => [r.target_id, r]));
}

// A subcategory's key includes its category, because the same record key can be used under two categories.
function keyOf(entity, row) {
  return entity === 'subcategory' ? `${row.category_key}/${row.record_key}` : row.record_key;
}

// One effective record. `overridden` says which fields the organisation has changed; `tenant` shows the default.
function effective(entity, row, override) {
  const nameOverridden = !!override && override.name !== null;
  const activeOverridden = !!override && override.active !== null;
  const isOwn = row.organisation_id != null;
  return {
    id: row.id,
    entity,
    recordKey: row.record_key,
    key: keyOf(entity, row),
    name: nameOverridden ? override.name : row.name,
    active: activeOverridden ? !!override.active : !!row.active,
    sortOrder: row.sort_order,
    categoryId: entity === 'subcategory' ? row.category_id : null,
    categoryKey: entity === 'subcategory' ? row.category_key : null,
    orgOnly: isOwn,
    source: isOwn || override ? 'organisation' : 'tenant',
    overridden: { name: nameOverridden, active: activeOverridden },
    tenant: isOwn ? null : { name: row.name, active: !!row.active },
  };
}

// Every record of one entity an organisation sees, including inactive ones so that a screen can show them.
function resolveRecords(db, tenantId, orgId, entity) {
  const select = entity === 'subcategory'
    ? `SELECT r.*, c.record_key AS category_key FROM tenant_subcategories r JOIN tenant_categories c ON c.id = r.category_id AND c.tenant_id = r.tenant_id`
    : `SELECT r.* FROM ${TABLES[entity]} r`;
  const overrides = overridesFor(db, tenantId, orgId, entity);
  const byKey = new Map();
  if (inheritsDefaults(db, orgId)) {
    for (const row of db.prepare(`${select} WHERE r.tenant_id = ? AND r.organisation_id IS NULL`).all(tenantId)) {
      byKey.set(keyOf(entity, row), effective(entity, row, overrides.get(row.id)));
    }
  }
  if (orgId != null) {
    // An organisation-only record with the same key as a tenant default takes its place for that organisation.
    for (const row of db.prepare(`${select} WHERE r.tenant_id = ? AND r.organisation_id = ?`).all(tenantId, orgId)) {
      byKey.set(keyOf(entity, row), effective(entity, row, null));
    }
  }
  return [...byKey.values()].sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
}

// Product-to-category pairs. A pair the organisation has set uses its own value; any other pair inherits.
function resolvePairs(db, tenantId, orgId) {
  const pairs = new Map();
  const add = (row, source) => pairs.set(`${row.product_id}:${row.category_id}`, {
    productId: row.product_id, categoryId: row.category_id, offered: !!row.active, source,
  });
  if (inheritsDefaults(db, orgId)) {
    for (const row of db.prepare('SELECT product_id, category_id, active FROM product_categories WHERE tenant_id = ? AND organisation_id IS NULL').all(tenantId)) add(row, 'tenant');
  }
  if (orgId != null) {
    for (const row of db.prepare('SELECT product_id, category_id, active FROM product_categories WHERE tenant_id = ? AND organisation_id = ?').all(tenantId, orgId)) add(row, 'organisation');
  }
  return [...pairs.values()];
}

// Teams the organisation may use. Unrestricted organisations inherit every active tenant team.
function teamAvailability(db, tenantId, orgId) {
  const setting = orgId == null ? null : db.prepare('SELECT restrict_teams FROM organisation_settings WHERE organisation_id = ?').get(orgId);
  const restricted = !!(setting && setting.restrict_teams);
  const granted = new Set(restricted
    ? db.prepare('SELECT team_id FROM organisation_team_access WHERE organisation_id = ?').all(orgId).map((r) => r.team_id)
    : []);
  const teams = db.prepare('SELECT id, name, key, active FROM teams WHERE tenant_id = ? ORDER BY name COLLATE NOCASE').all(tenantId);
  return {
    restricted,
    teams: teams.map((t) => ({
      id: t.id, name: t.name, key: t.key, active: !!t.active,
      available: !!t.active && (!restricted || granted.has(t.id)),
      source: restricted ? 'organisation' : 'tenant',
    })),
  };
}

// The full effective catalogue for an organisation, inactive records included.
function resolveCatalogue(db, tenantId, orgId = null) {
  return {
    products: resolveRecords(db, tenantId, orgId, 'product'),
    categories: resolveRecords(db, tenantId, orgId, 'category'),
    subcategories: resolveRecords(db, tenantId, orgId, 'subcategory'),
    pairs: resolvePairs(db, tenantId, orgId),
    teams: teamAvailability(db, tenantId, orgId),
  };
}

// What a configuration screen shows for one organisation: each record with its tenant default and whether it is
// overridden, the product-category pairs with names, and team availability. Null when the organisation is not in the tenant.
function organisationView(db, tenantId, orgId) {
  const org = db.prepare('SELECT id, name FROM organisations WHERE id = ? AND tenant_id = ?').get(orgId, tenantId);
  if (!org) return null;
  const cat = resolveCatalogue(db, tenantId, orgId);
  const names = new Map([...cat.products.map((p) => [`product:${p.id}`, p.name]), ...cat.categories.map((c) => [`category:${c.id}`, c.name])]);
  return {
    organisation: { id: org.id, name: org.name, inheritsDefaults: inheritsDefaults(db, orgId) },
    products: cat.products,
    categories: cat.categories,
    subcategories: cat.subcategories,
    pairs: cat.pairs.map((p) => ({
      ...p, productName: names.get(`product:${p.productId}`) ?? null, categoryName: names.get(`category:${p.categoryId}`) ?? null,
    })),
    teams: cat.teams,
  };
}

module.exports = { ENTITIES, TABLES, inheritsDefaults, overridesFor, resolveRecords, resolvePairs, teamAvailability, resolveCatalogue, organisationView };
