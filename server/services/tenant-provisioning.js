'use strict';
// Creates a new tenant. It starts EMPTY: no organisations, products, categories, subcategories, teams,
// assignment rules or workflow overrides. Its administrator creates those through services/catalogue-admin.js.
const crypto = require('node:crypto');
const { PILOT_PLAN } = require('../db/tenancy');
const { transaction } = require('../db/database');
const { syncUserRbac } = require('../db/rbac');
const SEC = require('../auth/security');
const { str, bad } = require('../lib/input');
const { HttpError } = require('../lib/http');

const SLUG = /^[a-z0-9][a-z0-9-]{1,39}$/;
const USERNAME = /^[a-zA-Z0-9._-]{3,40}$/;

function provisionTenant(db, { name, slug }) {
  const tenantName = str(name, 'Tenant name', 2, 150);
  const tenantSlug = typeof slug === 'string' ? slug.trim().toLowerCase() : '';
  if (!SLUG.test(tenantSlug)) throw bad('The tenant identifier may use lower-case letters, digits and hyphens (2 to 40 characters).');
  if (db.prepare('SELECT 1 FROM tenants WHERE slug = ?').get(tenantSlug)) throw new HttpError(409, `The tenant identifier "${tenantSlug}" is already in use.`);
  const at = new Date().toISOString();
  const id = 't_' + crypto.randomBytes(6).toString('hex');
  db.prepare('INSERT INTO tenants (id, slug, name, status, created_at) VALUES (?, ?, ?, ?, ?)').run(id, tenantSlug, tenantName, 'active', at);
  db.prepare("INSERT INTO tenant_subscriptions (tenant_id, plan_id, status, started_at, updated_at) VALUES (?, ?, 'active', ?, ?)")
    .run(id, PILOT_PLAN.id, at, at);
  db.prepare("INSERT INTO tenant_settings (tenant_id, key, value) VALUES (?, 'terminology.product', '\"Product\"')").run(id);
  return { id, slug: tenantSlug, name: tenantName };
}

// Creates a tenant and its first administrator in one transaction. The administrator must change the
// temporary password at first sign-in. The password is returned once, to the platform owner who asked, and is
// never stored in plain text or written to the audit trail.
function provisionTenantWithAdmin(db, { name, slug, admin }, at = new Date().toISOString()) {
  const a = admin && typeof admin === 'object' ? admin : {};
  const username = typeof a.username === 'string' ? a.username.trim() : '';
  if (!USERNAME.test(username)) throw bad('The administrator username may contain only letters, numbers, dots, dashes and underscores (3-40 characters).');
  const fullName = str(a.fullName, 'Administrator name', 2, 120);
  const email = str(a.email, 'Administrator email', 5, 200);
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw bad('Enter a valid administrator email address.');
  if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(username) || db.prepare('SELECT 1 FROM platform_accounts WHERE username = ?').get(username)) {
    throw new HttpError(409, 'That username is already in use.');
  }
  const password = typeof a.password === 'string' && a.password ? a.password : SEC.randomPassword();
  const problem = SEC.passwordPolicyError(password, username);
  if (problem) throw bad(problem);
  return transaction(db, () => {
    const tenant = provisionTenant(db, { name, slug });
    const userId = Number(db.prepare(
      `INSERT INTO users (username, full_name, email, org_id, role, password_hash, must_change_password, active, created_at, updated_at)
       VALUES (?,?,?,NULL,'administrator',?,1,1,?,?)`
    ).run(username, fullName, email, SEC.hashPassword(password), at, at).lastInsertRowid);
    db.prepare("INSERT INTO tenant_memberships (user_id, tenant_id, status, created_at) VALUES (?,?,'active',?)").run(userId, tenant.id, at);
    syncUserRbac(db, userId, at);
    return {
      tenant,
      administrator: { id: userId, username, fullName },
      temporaryPassword: typeof a.password === 'string' && a.password ? undefined : password,
    };
  });
}

module.exports = { provisionTenant, provisionTenantWithAdmin };
