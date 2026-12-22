'use strict';
// Who may view and change configuration, and for which organisations. This is the one place that decides it, so
// finer-grained permissions can be added here without changing the routes or the services.
//
// Current rule (approved): a tenant administrator may view and change configuration for any organisation of their
// own tenant. No per-organisation restriction applies to this administrative function. Other roles, including
// organisation users, hold none of it. Another tenant's configuration and organisations are never returned.
const { tenantOf } = require('./tenant');
const { HttpError } = require('../lib/http');

// The caller's tenant, if the caller may manage configuration at all.
function tenantAdminScope(db, user) {
  if (!user || user.role !== 'administrator') throw new HttpError(403, 'Only a tenant administrator can manage configuration.');
  return { tenantId: tenantOf(db, user) };
}

// The same, for one organisation that belongs to the caller's tenant. Unknown or foreign organisations are not found.
function organisationScope(db, user, orgId) {
  const scope = tenantAdminScope(db, user);
  const org = db.prepare('SELECT id, name FROM organisations WHERE id = ? AND tenant_id = ?').get(orgId, scope.tenantId);
  if (!org) throw new HttpError(404, 'Organisation not found.');
  return { tenantId: scope.tenantId, org };
}

module.exports = { tenantAdminScope, organisationScope };
