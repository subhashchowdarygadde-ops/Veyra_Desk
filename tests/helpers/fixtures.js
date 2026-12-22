'use strict';
// Synthetic configuration for tests. Names are generic and deliberately unlike any real company's structure
// ("Team Red", "Product Alpha", "Category One"). Records are created through the same service the tenant
// administrator uses, so tests exercise the real validation rules rather than hand-written SQL.
const CA = require('../../server/services/catalogue-admin');

// Writes a configuration spec into one tenant and returns the ids by name.
//   spec = { teams: [...], products: [...], categories: [...],
//            subcategories: { 'Category One': ['Sub A'] },
//            links: { 'Product Alpha': ['Category One'] },
//            rules: [{ product: 'Product Alpha', category: null, team: 'Team Red' }] }
function configure(db, tenantId, spec = {}) {
  const ctx = { tenantId, actor: null, ip: null, at: new Date().toISOString() };
  const ids = { teams: {}, products: {}, categories: {}, subcategories: {} };
  for (const name of spec.teams || []) ids.teams[name] = CA.createTeam(db, ctx, { name }).id;
  for (const name of spec.products || []) ids.products[name] = CA.createProduct(db, ctx, { name }).id;
  for (const name of spec.categories || []) ids.categories[name] = CA.createCategory(db, ctx, { name }).id;
  for (const [category, subs] of Object.entries(spec.subcategories || {})) {
    for (const name of subs) ids.subcategories[name] = CA.createSubcategory(db, ctx, { categoryId: ids.categories[category], name }).id;
  }
  for (const [product, categories] of Object.entries(spec.links || {})) {
    for (const category of categories) CA.linkProductCategory(db, ctx, { productId: ids.products[product], categoryId: ids.categories[category] });
  }
  for (const rule of spec.rules || []) {
    CA.createAssignmentRule(db, ctx, {
      productId: rule.product ? ids.products[rule.product] : null,
      categoryId: rule.category ? ids.categories[rule.category] : null,
      teamId: ids.teams[rule.team],
    });
  }
  return ids;
}

// The standard synthetic configuration used by tests that need a working tenant.
const SYNTHETIC_SPEC = {
  teams: ['Team Red', 'Team Blue'],
  products: ['Product Alpha', 'Product Beta'],
  categories: ['Category One', 'Category Two'],
  subcategories: { 'Category One': ['Sub A'] },
  links: { 'Product Alpha': ['Category One', 'Category Two'], 'Product Beta': ['Category Two'] },
  rules: [{ product: 'Product Alpha', category: 'Category One', team: 'Team Red' }],
};

module.exports = { configure, SYNTHETIC_SPEC };
