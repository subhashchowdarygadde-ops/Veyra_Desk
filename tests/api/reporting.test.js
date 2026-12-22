'use strict';
// Summary metrics, CSV export and search.
//   node --test tests/api/reporting.test.js
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { useServer, baseUrl, request, login, as, findIssue, solvedTicket, orgIdByName, userId, sessionFor, DEMO_PASSWORD } = require('../helpers/harness');

useServer();
test('summary: staff see team and client breakdowns; clients see only their own organisation', async () => {
  const staff = await as('lead');
  const s = await request('GET', '/api/reports/summary', { session: staff });
  assert.ok(s.body.kpi.total >= 17);
  assert.ok(s.body.workload.length > 0);
  assert.ok(s.body.byClient.length >= 3);
  assert.ok(s.body.kpi.overdue > 0);
  assert.equal(s.body.monthly.length, 12);

  const client = await as('client.mp1');
  const c = await request('GET', '/api/reports/summary', { session: client });
  assert.equal(c.body.workload, undefined);
  assert.equal(c.body.kpi.total, 4);
});

test('CSV export is UTF-8 with a BOM, and spreadsheet formulas are neutralised', async () => {
  const staff = await as('support1');
  const created = await request('POST', '/api/issues', {
    session: staff,
    body: { orgId: 3, title: '=HYPERLINK("http://example.com","x")', description: 'Formula injection test for export.', product: 'Reporting', category: 'Other', priority: 'Low' },
  });
  assert.equal(created.status, 201);
  const res = await request('GET', '/api/reports/export?type=issues', { session: staff });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/csv/);
  // fetch() strips a leading BOM when decoding text, so check the raw bytes for it.
  const raw = Buffer.from(await (await fetch(baseUrl() + '/api/reports/export?type=issues', {
    headers: { cookie: staff.cookie },
  })).arrayBuffer());
  assert.deepEqual([...raw.subarray(0, 3)], [0xef, 0xbb, 0xbf], 'UTF-8 BOM so Excel reads accents correctly');
  assert.ok(res.text.startsWith('Issue ID,'));
  assert.ok(res.text.includes("'=HYPERLINK"));
  assert.ok(!/,=HYPERLINK/.test(res.text));
});

test('search handles wildcard and quote characters safely and finds issues by key', async () => {
  const staff = await as('support1');
  const weird = await request('GET', '/api/issues?q=' + encodeURIComponent("%'_\"; DROP TABLE issues;--"), { session: staff });
  assert.equal(weird.status, 200);
  const byKey = await request('GET', '/api/issues?q=ISS-0001', { session: staff });
  assert.ok(byKey.body.items.some((i) => i.key === 'ISS-0001'));
});
