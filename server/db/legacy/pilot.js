'use strict';
// Legacy pilot data. This file exists only so that the original pilot tenant, which already holds
// production tickets, keeps the configuration those tickets point at. It is applied once, to an existing
// tenant that has organisations but no catalogue marker (see catalogue.ensureCatalogue).
//
// It is NEVER a template or seed source for a new tenant. New tenants start with no configuration at all.
// Do not import it anywhere else.

const PILOT_TENANT = { slug: 'b-one', name: 'B-One' };

const PILOT_CATALOGUE = {
  teams: ['Support', 'Product', 'Advisory', 'Implementation', 'Technical'],
  products: ['B-One Core', 'Reporting', 'Benchmarks', 'Transactions', 'Valuations', 'Integrations', 'Data Import', 'Risk Analytics'],
  categories: ['Calculation query', 'Data issue', 'Configuration', 'Performance', 'Report query', 'Access / login', 'Feature request', 'Other'],
};

module.exports = { PILOT_TENANT, PILOT_CATALOGUE };
