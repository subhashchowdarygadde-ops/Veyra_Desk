'use strict';
// Subscription plans and entitlements (decision D3). Limits and feature switches are read from one
// place: the tenant's override if it has one, otherwise its plan. No payment code lives here.
const { HttpError } = require('../lib/http');

// The subscription row and plan for a tenant, or null when the tenant has none.
function subscriptionOf(db, tenantId) {
  return db.prepare(
    `SELECT s.tenant_id, s.plan_id, s.status, s.started_at, s.ends_at, p.name AS plan_name
       FROM tenant_subscriptions s JOIN plans p ON p.id = s.plan_id
      WHERE s.tenant_id = ?`
  ).get(tenantId) || null;
}

// The raw value of an entitlement for a tenant (override first, then plan), or null if not set.
function entitlement(db, tenantId, key) {
  const override = db.prepare('SELECT value FROM tenant_entitlement_overrides WHERE tenant_id = ? AND key = ?').get(tenantId, key);
  if (override) return override.value;
  const plan = db.prepare(
    `SELECT e.value FROM plan_entitlements e JOIN tenant_subscriptions s ON s.plan_id = e.plan_id
      WHERE s.tenant_id = ? AND e.key = ?`
  ).get(tenantId, key);
  return plan ? plan.value : null;
}

// A numeric limit. Not set means no limit.
function limitFor(db, tenantId, key) {
  const value = entitlement(db, tenantId, key);
  if (value === null) return Infinity;
  const n = Number(value);
  return Number.isFinite(n) ? n : Infinity;
}

function featureOn(db, tenantId, key) {
  return entitlement(db, tenantId, key) === 'true';
}

// Seat rules (approved): a seat is one active tenant user account, counted once however many organisations or
// teams it belongs to. Deactivated accounts do not count. Pending invitations do not count: the account takes a
// seat when the person accepts (see acceptInvitation). Platform accounts live in another table and never count.
const ACTIVE_USERS_SQL = `SELECT COUNT(DISTINCT u.id) AS n FROM tenant_memberships m JOIN users u ON u.id = m.user_id
                           WHERE m.tenant_id = ? AND m.status = 'active' AND u.active = 1
                             AND NOT EXISTS (SELECT 1 FROM user_invitations i WHERE i.user_id = u.id AND i.status = 'pending')`;
const PENDING_INVITES_SQL = `SELECT COUNT(DISTINCT i.user_id) AS n FROM user_invitations i JOIN users u ON u.id = i.user_id
                              WHERE i.tenant_id = ? AND i.status = 'pending' AND u.active = 1`;

// Current usage counts for a tenant. Teams, products and categories are shared until they become
// tenant-owned (later phase), so they are not counted here yet.
function usage(db, tenantId) {
  const count = (sql) => db.prepare(sql).get(tenantId).n;
  return {
    users: count(ACTIVE_USERS_SQL),
    organisations: count('SELECT COUNT(*) AS n FROM organisations WHERE tenant_id = ?'),
    issues: count('SELECT COUNT(*) AS n FROM issues WHERE tenant_id = ?'),
  };
}

// True when one more active user would still be within the plan. Used before any action that activates an account.
function hasFreeSeat(db, tenantId) {
  const limit = limitFor(db, tenantId, 'users.max');
  return !Number.isFinite(limit) || usage(db, tenantId).users + 1 <= limit;
}

// The seat position shown to administrators: limit, active users, pending invitations (not counted) and what remains.
// A null limit or remaining means the plan sets no limit.
function seatsFor(db, tenantId) {
  const limit = limitFor(db, tenantId, 'users.max');
  const bounded = Number.isFinite(limit);
  const activeUsers = usage(db, tenantId).users;
  const pendingInvitations = db.prepare(PENDING_INVITES_SQL).get(tenantId).n;
  return {
    limit: bounded ? limit : null,
    activeUsers,
    pendingInvitations,
    remaining: bounded ? Math.max(0, limit - activeUsers) : null,
  };
}

// Refuses an action that would take the tenant over a limit. `current` is the count after the action.
function assertWithinLimit(db, tenantId, key, current, label) {
  const limit = limitFor(db, tenantId, key);
  if (current > limit) {
    throw new HttpError(403, `Your plan allows up to ${limit} ${label}. Ask your administrator to change the subscription.`);
  }
}

// Assigns a plan to a tenant (platform administration). Records the change time.
function assignPlan(db, tenantId, planId, now = new Date().toISOString()) {
  const plan = db.prepare('SELECT id FROM plans WHERE id = ? AND active = 1').get(planId);
  if (!plan) throw new HttpError(404, 'Plan not found.');
  db.prepare(
    `INSERT INTO tenant_subscriptions (tenant_id, plan_id, status, started_at, updated_at) VALUES (?,?,'active',?,?)
     ON CONFLICT(tenant_id) DO UPDATE SET plan_id = excluded.plan_id, updated_at = excluded.updated_at`
  ).run(tenantId, planId, now, now);
  return subscriptionOf(db, tenantId);
}

module.exports = { subscriptionOf, entitlement, limitFor, featureOn, usage, seatsFor, hasFreeSeat, assertWithinLimit, assignPlan };
