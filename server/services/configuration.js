'use strict';
// Effective configuration for one organisation (decision: tenant defaults with organisation overrides).
//
// Precedence, applied everywhere:
//   1. An organisation override (name or active state of one record, one product-category pair, or team
//      availability) replaces the tenant default for that field only. Resolution is in config-resolution.js.
//   2. Everything without an override inherits the tenant default, unless the organisation switched inheritance off.
//   3. Teams: when the organisation restricts teams, only the teams it has been given may handle its tickets.
//   4. Assignment: the organisation's own rules first, then tenant rules; within a level, the most specific rule
//      wins, then the older rule. A rule whose team the organisation may not use is never applied; it is listed
//      as blocked so the reason can be shown. With no usable rule, the ticket stays unassigned.
//   5. Fields: an organisation setting overrides the tenant setting, which overrides the built-in default.
//      Critical fields are always visible and mandatory.
//
// Nothing here trusts the caller about scope: callers pass the organisation they have already checked.
const { HttpError } = require('../lib/http');
const { resolveCatalogue, teamAvailability } = require('./config-resolution');
const { CONFIGURABLE_FIELDS, CRITICAL_FIELDS, VISIBLE_ONLY_FIELDS } = require('../db/catalogue');
const P = require('../auth/permissions');

function settingsFor(db, orgId) {
  const row = orgId == null ? null : db.prepare(
    'SELECT inherit_defaults, restrict_teams FROM organisation_settings WHERE organisation_id = ?'
  ).get(orgId);
  return { inheritDefaults: row ? !!row.inherit_defaults : true, restrictTeams: row ? !!row.restrict_teams : false };
}

// Teams this organisation may use for tickets: active tenant teams, narrowed when the organisation restricts them.
function allowedTeams(db, tenantId, orgId) {
  return teamAvailability(db, tenantId, orgId).teams.filter((t) => t.available).map((t) => ({ id: t.id, name: t.name, key: t.key }));
}

// The products, categories, subcategories, links and teams an organisation may use for new tickets.
// Built from resolveCatalogue, which applies the overrides, so every caller sees the same effective values.
function effectiveCatalogue(db, tenantId, orgId = null) {
  const r = resolveCatalogue(db, tenantId, orgId);
  const products = r.products.filter((p) => p.active);
  const categories = r.categories.filter((c) => c.active);
  const productKey = new Map(products.map((p) => [p.id, p.recordKey]));
  const categoryKey = new Map(categories.map((c) => [c.id, c.recordKey]));
  const subcategories = r.subcategories.filter((s) => s.active && categoryKey.has(s.categoryId));
  const pairs = new Set(r.pairs.filter((p) => p.offered && productKey.has(p.productId) && categoryKey.has(p.categoryId))
    .map((p) => `${productKey.get(p.productId)}\u0000${categoryKey.get(p.categoryId)}`));
  const teams = r.teams.teams.filter((t) => t.available).map((t) => ({ id: t.id, name: t.name }));
  return {
    products: products.map((p) => ({ id: p.id, key: p.recordKey, name: p.name, source: p.source })),
    categories: categories.map((c) => ({ id: c.id, key: c.recordKey, name: c.name, source: c.source })),
    subcategories: subcategories.map((s) => ({ id: s.id, key: s.key, name: s.name, categoryKey: s.categoryKey, source: s.source })),
    pairs,
    teams,
    productNames: products.map((p) => p.name),
    categoryNames: categories.map((c) => c.name),
    fields: fieldPolicy(db, tenantId, orgId),
  };
}

// Field visibility and mandatory state, after applying tenant, then organisation, settings.
function fieldPolicy(db, tenantId, orgId = null) {
  const policy = {};
  for (const f of CRITICAL_FIELDS) policy[f] = { visible: true, mandatory: true, locked: true };
  for (const f of VISIBLE_ONLY_FIELDS) policy[f] = { visible: true, mandatory: false, locked: true };
  for (const f of CONFIGURABLE_FIELDS) policy[f] = { visible: true, mandatory: false, locked: false };
  const rows = db.prepare(
    'SELECT field_key, visible, mandatory, organisation_id FROM field_settings WHERE tenant_id = ? AND (organisation_id IS NULL OR organisation_id = ?) ORDER BY organisation_id IS NULL DESC'
  ).all(tenantId, orgId ?? -1);
  for (const r of rows) {
    if (!policy[r.field_key] || policy[r.field_key].locked) continue;
    policy[r.field_key] = { visible: !!r.visible, mandatory: !!r.mandatory && !!r.visible, locked: false };
  }
  return policy;
}

// The team a ticket should go to, following the precedence above.
function suggestTeam(db, tenantId, orgId, productKey, categoryKey, teams) {
  const usable = new Set(teams.map((t) => t.id));
  const rules = db.prepare(
    `SELECT r.id, r.organisation_id, r.product_key, r.category_key, r.team_id, t.name AS team_name, t.active AS team_active
       FROM assignment_rules r JOIN teams t ON t.id = r.team_id AND t.tenant_id = r.tenant_id
      WHERE r.tenant_id = ? AND r.active = 1 AND (r.organisation_id IS NULL OR r.organisation_id = ?)`
  ).all(tenantId, orgId ?? -1);
  const matches = (r) => (r.product_key === null || r.product_key === productKey) && (r.category_key === null || r.category_key === categoryKey);
  const specificity = (r) => (r.product_key !== null ? 1 : 0) + (r.category_key !== null ? 1 : 0);
  const blocked = [];
  for (const level of ['organisation', 'tenant']) {
    const candidates = rules
      .filter((r) => (level === 'organisation') === (r.organisation_id !== null) && matches(r))
      .sort((a, b) => specificity(b) - specificity(a) || a.id - b.id);
    for (const r of candidates) {
      if (r.team_active && usable.has(r.team_id)) {
        return { teamId: r.team_id, teamName: r.team_name, source: level, ruleId: r.id, blocked, reason: null };
      }
      blocked.push({ ruleId: r.id, teamName: r.team_name, reason: 'this organisation cannot be handled by that team' });
    }
  }
  return {
    teamId: null, teamName: null, source: null, ruleId: null, blocked,
    reason: blocked.length ? 'The matching rule uses a team this organisation cannot use. Assign manually.' : 'No assignment rule matches. Assign manually.',
  };
}

// Checks the product, category, subcategory, team and fields of a ticket for one organisation.
// `input` holds the values the user sent; a missing key keeps the value in `current` (an existing ticket).
// Returns the normalised values to store. Throws HttpError on any rule breach.
function checkTicketChoice(db, { tenantId, orgId, input = {}, current = null, creating = false, canReassign = false }) {
  const cat = effectiveCatalogue(db, tenantId, orgId);
  const pick = (key) => (Object.prototype.hasOwnProperty.call(input, key) && input[key] !== undefined ? input[key] : (current ? current[key] : undefined));
  const fail = (msg) => { throw new HttpError(400, msg); };

  const product = pick('product');
  const category = pick('category');
  const pRow = cat.products.find((p) => p.name === product);
  if (!pRow) fail('Product is not a valid option for this organisation.');
  const cRow = cat.categories.find((c) => c.name === category);
  if (!cRow) fail('Category is not a valid option for this organisation.');
  if (!cat.pairs.has(`${pRow.key}\u0000${cRow.key}`)) fail('That category is not available for the selected product.');

  let subcategory = pick('subcategory') || null;
  let subRow = null;
  if (subcategory) {
    subRow = cat.subcategories.find((s) => s.categoryKey === cRow.key && s.name === subcategory);
    if (!subRow) fail('Subcategory is not a valid option for this category.');
  }

  // Fields. A hidden field may not carry a value; a mandatory one must.
  const fieldValue = (key) => {
    if (key === 'subcategory') return subcategory;
    if (key === 'impact') return pick('impact') || null;
    if (key === 'clientRef') return pick('clientRef') || null;
    if (key === 'targetDate') return pick('targetDate') || null;
    return undefined;
  };
  for (const key of CONFIGURABLE_FIELDS) {
    const rule = cat.fields[key];
    const value = fieldValue(key);
    const sent = Object.prototype.hasOwnProperty.call(input, key);
    if (!rule.visible && value && (creating || sent)) fail('That field is not available for this organisation.');
    if (rule.mandatory && creating && !value) fail('That field is required for this organisation.');
  }

  // Team. A blank choice means "use the suggestion". A different team needs the reassign permission and must be
  // one this organisation can use. An edit that does not mention the team keeps the current team, so a change of
  // product never reassigns a ticket by surprise.
  const suggestion = suggestTeam(db, tenantId, orgId, pRow.key, cRow.key, cat.teams);
  const explicit = input.responsibleTeam ? input.responsibleTeam : undefined;
  let team; let teamSource; let teamIdValue;
  if (!creating && explicit === undefined) {
    team = current ? current.responsible_team : null; teamIdValue = current ? current.responsible_team_id : null; teamSource = null;
  } else if (explicit !== undefined && explicit !== (suggestion.teamName || '')) {
    const t = cat.teams.find((x) => x.name === explicit);
    if (!t) fail("That team cannot handle this organisation's tickets.");
    if (!canReassign) fail('You cannot choose a different responsible team. Use the suggested team.');
    team = t.name; teamIdValue = t.id; teamSource = 'manual';
  } else {
    team = suggestion.teamName || ''; teamIdValue = suggestion.teamId; teamSource = suggestion.teamName ? suggestion.source : 'unassigned';
  }

  return {
    product: pRow.name, productId: pRow.id, productKey: pRow.key,
    category: cRow.name, categoryId: cRow.id, categoryKey: cRow.key,
    subcategory: subRow ? subRow.name : null, subcategoryId: subRow ? subRow.id : null,
    responsibleTeam: team, teamId: teamIdValue ?? null, teamSource, suggestion,
  };
}

// Whether the signed-in user may choose a different responsible team.
function canReassignTeams(db, user) {
  return P.permissionsFromDb(db, user).has('tickets.reassign');
}

module.exports = { settingsFor, effectiveCatalogue, fieldPolicy, suggestTeam, checkTicketChoice, canReassignTeams, allowedTeams };
