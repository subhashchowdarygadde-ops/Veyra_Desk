'use strict';
// Tenant context: which company workspace a signed-in person is working in.
// A person may belong to several tenants (tenant_memberships). The session records the active one,
// and only an active membership of an active tenant can be used.

// The tenant a user should work in: the preferred one when they are a member of it, otherwise the
// earliest active membership. Returns null when the user has no usable membership.
function activeMembership(db, userId, preferred = null) {
  const row = db.prepare(
    `SELECT m.tenant_id
       FROM tenant_memberships m JOIN tenants t ON t.id = m.tenant_id
      WHERE m.user_id = ? AND m.status = 'active' AND t.status = 'active'
      ORDER BY (m.tenant_id = ?) DESC, m.created_at, m.tenant_id
      LIMIT 1`
  ).get(userId, preferred || '');
  return row ? row.tenant_id : null;
}

// True when the user holds an active membership of the tenant and the tenant is active.
function isMember(db, userId, tenantId) {
  return !!db.prepare(
    `SELECT 1 FROM tenant_memberships m JOIN tenants t ON t.id = m.tenant_id
      WHERE m.user_id = ? AND m.tenant_id = ? AND m.status = 'active' AND t.status = 'active'`
  ).get(userId, tenantId);
}

// The tenant a request is working in. Requests carry it on the user object (from the session);
// code that only has a database row falls back to the user's active membership.
function tenantOf(db, user) {
  return user.tenantId || activeMembership(db, user.id);
}

module.exports = { activeMembership, isMember, tenantOf };
