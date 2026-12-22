'use strict';
// Plans, entitlements and usage limits (decision D3). No payment code is involved. No HTTP server.
//   node --test tests/data/entitlements.test.js
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'entitlements-'));
process.env.DATA_DIR = tmp;

const { openDatabase } = require('../../server/db/database');
const { seedDemo } = require('../../server/seed');
const { defaultTenantId, newTenantId } = require('../../server/db/tenancy');
const E = require('../../server/services/entitlements');

const db = openDatabase(path.join(tmp, 'tracker.db'));
after(() => {
  db.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});
seedDemo(db);

const t1 = defaultTenantId(db);
const now = new Date().toISOString();

test('the pilot plan gives the default tenant its limits and features', () => {
  const sub = E.subscriptionOf(db, t1);
  assert.equal(sub.plan_id, 'pilot');
  assert.equal(E.limitFor(db, t1, 'users.max'), 500);
  assert.equal(E.limitFor(db, t1, 'organisations.max'), 500);
  assert.equal(E.featureOn(db, t1, 'feature.milestones'), true);
  assert.equal(E.featureOn(db, t1, 'feature.recognition'), true);
});

test('a limit that is not set means no limit', () => {
  assert.equal(E.limitFor(db, t1, 'something.unset'), Infinity);
  assert.equal(E.featureOn(db, t1, 'something.unset'), false);
});

test('a tenant override beats the plan value, and can switch a feature off', () => {
  db.prepare("INSERT INTO tenant_entitlement_overrides (tenant_id, key, value) VALUES (?,?,?)").run(t1, 'feature.recognition', 'false');
  db.prepare("INSERT INTO tenant_entitlement_overrides (tenant_id, key, value) VALUES (?,?,?)").run(t1, 'users.max', '42');
  assert.equal(E.featureOn(db, t1, 'feature.recognition'), false);
  assert.equal(E.limitFor(db, t1, 'users.max'), 42);
  db.prepare('DELETE FROM tenant_entitlement_overrides WHERE tenant_id = ?').run(t1);
  assert.equal(E.featureOn(db, t1, 'feature.recognition'), true);
  assert.equal(E.limitFor(db, t1, 'users.max'), 500);
});

test('usage counts active users, organisations and tickets for the tenant only', () => {
  const u = E.usage(db, t1);
  const activeUsers = db.prepare(`SELECT COUNT(*) AS n FROM tenant_memberships m JOIN users x ON x.id = m.user_id
    WHERE m.tenant_id = ? AND m.status = 'active' AND x.active = 1`).get(t1).n;
  assert.equal(u.users, activeUsers);
  assert.equal(u.organisations, db.prepare('SELECT COUNT(*) AS n FROM organisations WHERE tenant_id = ?').get(t1).n);
  assert.equal(u.issues, db.prepare('SELECT COUNT(*) AS n FROM issues WHERE tenant_id = ?').get(t1).n);
  assert.ok(u.users > 0 && u.organisations > 0 && u.issues > 0);
});

test('going over a user limit is refused with 403 and a clear message', () => {
  const used = E.usage(db, t1).users;
  db.prepare("INSERT INTO tenant_entitlement_overrides (tenant_id, key, value) VALUES (?,?,?)").run(t1, 'users.max', String(used));
  try {
    assert.doesNotThrow(() => E.assertWithinLimit(db, t1, 'users.max', used, 'users'));
    assert.throws(
      () => E.assertWithinLimit(db, t1, 'users.max', used + 1, 'users'),
      (err) => err.status === 403 && /allows up to \d+ users/.test(err.message)
    );
  } finally {
    db.prepare('DELETE FROM tenant_entitlement_overrides WHERE tenant_id = ?').run(t1);
  }
});

test('going over an organisation limit is refused with 403', () => {
  const used = E.usage(db, t1).organisations;
  db.prepare("INSERT INTO tenant_entitlement_overrides (tenant_id, key, value) VALUES (?,?,?)").run(t1, 'organisations.max', String(used));
  try {
    assert.throws(
      () => E.assertWithinLimit(db, t1, 'organisations.max', used + 1, 'organisations'),
      (err) => err.status === 403
    );
  } finally {
    db.prepare('DELETE FROM tenant_entitlement_overrides WHERE tenant_id = ?').run(t1);
  }
});

test('assigning a plan changes the tenant subscription and its entitlements', () => {
  db.prepare("INSERT INTO plans (id, name, description, active) VALUES ('starter','Starter','Test plan',1)").run();
  db.prepare("INSERT INTO plan_entitlements (plan_id, key, value) VALUES ('starter','users.max','5')").run();
  db.prepare("INSERT INTO plan_entitlements (plan_id, key, value) VALUES ('starter','feature.milestones','false')").run();
  const t2 = newTenantId();
  db.prepare("INSERT INTO tenants (id, slug, name, status, created_at) VALUES (?,?,?,?,?)").run(t2, 'plan-test', 'Plan Test', 'active', now);
  E.assignPlan(db, t2, 'pilot', now);
  assert.equal(E.limitFor(db, t2, 'users.max'), 500);
  const sub = E.assignPlan(db, t2, 'starter', now);
  assert.equal(sub.plan_id, 'starter');
  assert.equal(E.limitFor(db, t2, 'users.max'), 5);
  assert.equal(E.featureOn(db, t2, 'feature.milestones'), false);
  // The first tenant is untouched by another tenant's plan change.
  assert.equal(E.limitFor(db, t1, 'users.max'), 500);
});

test('assigning an unknown or inactive plan is refused with 404', () => {
  db.prepare("INSERT INTO plans (id, name, description, active) VALUES ('retired','Retired','Old',0)").run();
  assert.throws(() => E.assignPlan(db, t1, 'no-such-plan', now), (err) => err.status === 404);
  assert.throws(() => E.assignPlan(db, t1, 'retired', now), (err) => err.status === 404);
});
