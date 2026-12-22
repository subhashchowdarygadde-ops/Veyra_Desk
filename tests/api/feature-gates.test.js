'use strict';
// Plan features are enforced on the server (decision D3): a tenant whose subscription does not include a
// feature gets 403 on its routes, whatever the interface shows.
//   node --test tests/api/feature-gates.test.js
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { useServer, dbHandle, request, as } = require('../helpers/harness');
const { defaultTenantId } = require('../../server/db/tenancy');

useServer();

// Turns a feature off for the default tenant with an override, runs the check, then removes the override.
async function withFeatureOff(key, check) {
  const db = dbHandle();
  const tenantId = defaultTenantId(db);
  db.prepare("INSERT INTO tenant_entitlement_overrides (tenant_id, key, value) VALUES (?,?,'false')").run(tenantId, key);
  try {
    await check();
  } finally {
    db.prepare('DELETE FROM tenant_entitlement_overrides WHERE tenant_id = ? AND key = ?').run(tenantId, key);
  }
}

test('the pilot plan includes milestones, recognition and export', async () => {
  const staff = await as('support1');
  const lead = await as('lead');
  assert.equal((await request('GET', '/api/milestones', { session: staff })).status, 200);
  assert.equal((await request('GET', '/api/recognition/me', { session: staff })).status, 200);
  assert.equal((await request('GET', '/api/reports/export?type=issues', { session: lead })).status, 200);
});

test('with milestones switched off by the plan, milestone routes are refused with 403', async () => {
  const staff = await as('support1');
  await withFeatureOff('feature.milestones', async () => {
    const res = await request('GET', '/api/milestones', { session: staff });
    assert.equal(res.status, 403);
    assert.match(res.body.error || '', /subscription/i);
    assert.equal((await request('GET', '/api/milestones/report.pdf', { session: staff })).status, 403);
  });
  assert.equal((await request('GET', '/api/milestones', { session: staff })).status, 200, 'restored when the feature is back on');
});

test('with recognition switched off, recognition routes are refused and the ticket work still works', async () => {
  const staff = await as('support1');
  const lead = await as('lead');
  await withFeatureOff('feature.recognition', async () => {
    assert.equal((await request('GET', '/api/recognition/dashboard', { session: lead })).status, 403);
    assert.equal((await request('GET', '/api/recognition/me', { session: staff })).status, 403);
    assert.equal((await request('GET', '/api/issues?pageSize=5', { session: staff })).status, 200, 'core tickets are not gated');
  });
});

test('with reporting export switched off, the CSV export is refused but the summary still loads', async () => {
  const lead = await as('lead');
  await withFeatureOff('feature.reporting_export', async () => {
    assert.equal((await request('GET', '/api/reports/export?type=issues', { session: lead })).status, 403);
    assert.equal((await request('GET', '/api/reports/summary', { session: lead })).status, 200);
  });
});
