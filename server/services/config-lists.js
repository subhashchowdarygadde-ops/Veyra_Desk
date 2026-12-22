'use strict';
// Server-side lists for the configuration screens. Search, status filters and paging run over the complete dataset
// of the tenant (or of one organisation's view), never over the page the browser happens to show. Every list is
// built from config-resolution.js, the same source ticket checks use, so a list and a ticket never disagree.
const R = require('./config-resolution');
const { HttpError } = require('../lib/http');

const PAGE_SIZES = Object.freeze([25, 50, 100]);
const DEFAULT_PAGE_SIZE = 25;
const KIND_ENTITY = Object.freeze({ products: 'product', categories: 'category', subcategories: 'subcategory' });
const KINDS = Object.freeze([...Object.keys(KIND_ENTITY), 'teams']);
const STATUSES = Object.freeze(['all', 'active', 'inactive', 'overridden', 'inherited']);

// Reads a query value whether the caller passes URLSearchParams or a plain object.
const readQuery = (query, key) => {
  if (!query) return undefined;
  const v = typeof query.get === 'function' ? query.get(key) : query[key];
  return v === null ? undefined : v;
};

function paging(query) {
  const size = Number(readQuery(query, 'pageSize'));
  const page = Math.floor(Number(readQuery(query, 'page')));
  const q = String(readQuery(query, 'q') ?? '').trim().slice(0, 100).toLowerCase();
  const status = readQuery(query, 'status');
  return {
    pageSize: PAGE_SIZES.includes(size) ? size : DEFAULT_PAGE_SIZE,
    page: page >= 1 ? page : 1,
    q,
    status: STATUSES.includes(status) ? status : 'all',
  };
}

// Slices one page out of a full, already filtered list, clamping the page number to the last page.
function pageOf(items, p) {
  const total = items.length;
  const pageCount = Math.max(1, Math.ceil(total / p.pageSize));
  const page = Math.min(p.page, pageCount);
  return { items: items.slice((page - 1) * p.pageSize, page * p.pageSize), total, page, pageSize: p.pageSize, pageCount };
}

const matchesText = (p, r) => !p.q || r.name.toLowerCase().includes(p.q) || String(r.key || '').toLowerCase().includes(p.q);

function matchesStatus(p, r, overridden) {
  if (p.status === 'active') return r.active;
  if (p.status === 'inactive') return !r.active;
  if (p.status === 'overridden') return overridden;
  if (p.status === 'inherited') return !overridden;
  return true;
}

// Products, categories or subcategories for one tenant, or for one organisation's view of it.
function listRecords(db, tenantId, kind, { orgId = null, query } = {}) {
  if (!KINDS.includes(kind)) throw new HttpError(404, 'Unknown configuration list.');
  if (kind === 'teams') return listTeams(db, tenantId, orgId, query);
  const p = paging(query);
  const entity = KIND_ENTITY[kind];
  const records = R.resolveRecords(db, tenantId, orgId, entity);
  const pairs = R.resolvePairs(db, tenantId, orgId);
  const categories = kind === 'categories' ? records : R.resolveRecords(db, tenantId, orgId, 'category');
  const products = kind === 'products' ? records : R.resolveRecords(db, tenantId, orgId, 'product');
  const categoryNames = new Map(categories.map((c) => [c.id, c.name]));
  const activeCategory = new Set(categories.filter((c) => c.active).map((c) => c.id));
  const activeProduct = new Set(products.filter((x) => x.active).map((x) => x.id));
  const pairOf = (productId, categoryId) => pairs.find((x) => x.productId === productId && x.categoryId === categoryId);

  const forProduct = toIdOrNull(readQuery(query, 'forProduct'));
  const forCategory = toIdOrNull(readQuery(query, 'forCategory'));
  const parentId = toIdOrNull(readQuery(query, 'parentId'));
  const subCount = new Map();
  if (kind === 'categories') {
    R.resolveRecords(db, tenantId, orgId, 'subcategory').forEach((s) => {
      if (s.active) subCount.set(s.categoryId, (subCount.get(s.categoryId) || 0) + 1);
    });
  }

  const annotated = records.map((r) => {
    const overridden = !!(r.overridden.name || r.overridden.active);
    const base = {
      id: r.id, name: r.name, key: r.recordKey, active: r.active, source: r.source, orgOnly: r.orgOnly,
      overridden: r.overridden, tenant: r.tenant,
    };
    if (kind === 'products') {
      base.categoryCount = pairs.filter((x) => x.productId === r.id && x.offered && activeCategory.has(x.categoryId)).length;
      if (forCategory) annotatePair(base, pairOf(r.id, forCategory));
    }
    if (kind === 'categories') {
      base.productCount = pairs.filter((x) => x.categoryId === r.id && x.offered && activeProduct.has(x.productId)).length;
      base.subcategoryCount = subCount.get(r.id) || 0;
      if (forProduct) annotatePair(base, pairOf(forProduct, r.id));
    }
    if (kind === 'subcategories') {
      base.key = r.key;
      base.categoryId = r.categoryId;
      base.categoryName = categoryNames.get(r.categoryId) ?? null;
    }
    return { base, overridden, r };
  }).filter(({ r }) => kind !== 'subcategories' || parentId === undefined || r.categoryId === parentId)
    .filter(({ r, overridden }) => matchesText(p, r) && matchesStatus(p, r, overridden))
    .map(({ base }) => base);
  return { kind, scope: scopeOf(db, tenantId, orgId), ...pageOf(annotated, p) };
}

// Adds whether a product-category pair is offered, and whether this organisation has its own setting for it.
function annotatePair(base, pair) {
  base.offered = !!(pair && pair.offered);
  base.pairOverridden = !!(pair && pair.source === 'organisation');
}

function listTeams(db, tenantId, orgId, query) {
  const p = paging(query);
  const avail = R.teamAvailability(db, tenantId, orgId);
  const counts = new Map(db.prepare(`SELECT team_id AS id, COUNT(*) AS n FROM team_memberships WHERE removed_at IS NULL
                                       AND team_id IN (SELECT id FROM teams WHERE tenant_id = ?) GROUP BY team_id`).all(tenantId).map((r) => [r.id, r.n]));
  const items = avail.teams.map((t) => ({
    id: t.id, name: t.name, key: t.key, active: t.active, available: t.available, source: t.source,
    overridden: { available: avail.restricted, active: false }, members: counts.get(t.id) || 0,
  })).filter((t) => matchesText(p, t) && matchesStatus(p, t, t.overridden.available));
  return { kind: 'teams', scope: scopeOf(db, tenantId, orgId), restricted: avail.restricted, ...pageOf(items, p) };
}

// Members of one team, searchable by name and paged.
function teamMembers(db, tenantId, teamId, query) {
  const team = db.prepare('SELECT id, name FROM teams WHERE id = ? AND tenant_id = ?').get(teamId, tenantId);
  if (!team) throw new HttpError(404, 'Team not found.');
  const p = paging(query);
  const members = db.prepare(`SELECT tm.user_id AS userId, u.full_name AS name, u.username, tm.is_primary AS isPrimary, tm.added_at AS addedAt
                                FROM team_memberships tm JOIN users u ON u.id = tm.user_id
                               WHERE tm.team_id = ? AND tm.removed_at IS NULL ORDER BY u.full_name`).all(teamId)
    .map((m) => ({ ...m, isPrimary: !!m.isPrimary }))
    .filter((m) => !p.q || m.name.toLowerCase().includes(p.q) || m.username.toLowerCase().includes(p.q));
  return { team: { id: team.id, name: team.name }, ...pageOf(members, p) };
}

// Organisations of the tenant, searchable and paged, with how many of their settings differ from the defaults.
function listOrganisations(db, tenantId, query) {
  const p = paging(query);
  const rows = db.prepare('SELECT id, name FROM organisations WHERE tenant_id = ? ORDER BY name COLLATE NOCASE').all(tenantId)
    .filter((o) => !p.q || o.name.toLowerCase().includes(p.q));
  const overrideCount = (id) => db.prepare(`SELECT
      (SELECT COUNT(*) FROM configuration_overrides WHERE organisation_id = ?) +
      (SELECT COUNT(*) FROM product_categories WHERE organisation_id = ?) +
      (SELECT COUNT(*) FROM organisation_settings WHERE organisation_id = ? AND restrict_teams = 1) AS n`).get(id, id, id).n;
  const items = rows.map((o) => ({ id: o.id, name: o.name, overrideCount: overrideCount(o.id) }));
  return pageOf(items, p);
}

function scopeOf(db, tenantId, orgId) {
  if (orgId == null) return { orgId: null, name: null };
  const org = db.prepare('SELECT name FROM organisations WHERE id = ? AND tenant_id = ?').get(orgId, tenantId);
  return { orgId, name: org ? org.name : null };
}

function toIdOrNull(value) {
  if (value === undefined || value === null || value === '') return undefined;
  const n = Math.floor(Number(value));
  return Number.isInteger(n) && n > 0 ? n : undefined;
}

module.exports = { KINDS, PAGE_SIZES, STATUSES, paging, listRecords, teamMembers, listOrganisations, readQuery };
