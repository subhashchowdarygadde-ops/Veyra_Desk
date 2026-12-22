'use strict';
// Platform-level permissions. These govern Veyra's own administration (accounts, tenant overview, platform
// audit). They are a closed list, separate from the tenant permission catalogue in permissions.js.
//
// Rule: no platform permission grants access to customer content. The catalogue must never contain a
// ticket, comment, attachment or internal-note key. tests/api/platform-accounts.test.js enforces this.

const PLATFORM_PERMISSIONS = Object.freeze([
  'platform.accounts.manage', // create platform accounts and change their roles
  'platform.tenants.view',    // list tenants with status and counts only, never their content
  'platform.audit.view',      // read the platform audit history
  'platform.tenants.provision', // create a tenant with its first administrator (owners only)
]);

const PLATFORM_ROLES = Object.freeze({
  owner: PLATFORM_PERMISSIONS,
  operator: ['platform.tenants.view', 'platform.audit.view'],
});

function platformPermissionsFor(platformRole) {
  return new Set(PLATFORM_ROLES[platformRole] || []);
}

function platformCan(account, permission) {
  if (!account) return false;
  if (!PLATFORM_PERMISSIONS.includes(permission)) throw new Error(`Unknown platform permission: ${permission}`);
  return platformPermissionsFor(account.platform_role).has(permission);
}

module.exports = { PLATFORM_PERMISSIONS, PLATFORM_ROLES, platformPermissionsFor, platformCan };
