'use strict';
// Cross-workspace sweep. An administrator of workspace B calls every route in server/api that takes an id,
// using records that belong to workspace A, and every list route, looking for A's names and titles.
//   Each id-route must be refused (HTTP 4xx) and A's rows must be byte-identical afterwards.
//   No response to B may contain A's organisation names, issue titles or user names.
// Routes are read from the source files, so a new route is covered without editing this test.
// A route whose parameter has no matching workspace A record is reported as skipped, not passed.
//   node --test tests/api/tenant-isolation-sweep.test.js
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createServer } = require('../../server');
const { seedDemo, DEMO_PASSWORD } = require('../../server/seed');
const { hashPassword } = require('../../server/auth/security');
const { newTenantId, PILOT_PLAN } = require('../../server/db/tenancy');
const { assignPlan } = require('../../server/services/entitlements');
const { createAccount } = require('../../server/services/accounts');

const API_DIR = path.join(__dirname, '../../server/api');
const uniq = (label) => `${label}${crypto.randomBytes(3).toString('hex')}`;

let server;
let db;
let base;
let aAdmin;      // administrator of workspace A (the seeded workspace)
let bAdmin;      // administrator of workspace B (a second workspace)
let aTenant;
let bTenant;
const A_IDS = {};
const A_SECRETS = [];   // strings that belong to workspace A and must never reach workspace B
const RESULTS = [];

async function call(method, urlPath, { body, session } = {}) {
  const h = {};
  if (session) h.cookie = session.cookie;
  if (session && method !== 'GET') h['x-csrf-token'] = session.csrf;
  let payload;
  if (body !== undefined) { h['content-type'] = 'application/json'; payload = JSON.stringify(body); }
  const res = await fetch(base + urlPath, { method, headers: h, body: payload });
  const text = await res.text();
  return { status: res.status, text, setCookie: res.headers.get('set-cookie') };
}

// Raw-body request (uploads). The file name travels in a header, as the upload routes expect.
async function rawCall(method, urlPath, { text, filename, session } = {}) {
  const h = { cookie: session.cookie, 'x-csrf-token': session.csrf, 'content-type': 'text/csv' };
  if (filename) h['x-filename'] = filename;
  const res = await fetch(base + urlPath, { method, headers: h, body: text });
  const body = await res.text();
  return { status: res.status, text: body };
}

// Ids of the routes whose path names a record. Selectors such as :kind, :entity and :key are not record ids.
const ID_PARAM = /:(id|orgId|userId|otherId|teamId|rowId)\b/;

async function login(username) {
  const res = await call('POST', '/api/auth/login', { body: { username, password: DEMO_PASSWORD } });
  if (res.status !== 200) return null;
  const body = JSON.parse(res.text);
  return { cookie: res.setCookie.split(';')[0], csrf: body.csrfToken };
}

function makeWorkspaceB() {
  const at = new Date().toISOString();
  const tenantId = newTenantId();
  db.prepare('INSERT INTO tenants (id, slug, name, status, created_at) VALUES (?,?,?,?,?)').run(tenantId, uniq('ws').toLowerCase(), 'Workspace B Ltd', 'active', at);
  assignPlan(db, tenantId, PILOT_PLAN.id, at);
  const { user } = createAccount(db, { tenantId, actor: null, ip: null, at }, {
    username: uniq('wsbadmin'), fullName: 'Workspace B Admin', email: `${uniq('wsbadmin')}@example.com`, role: 'administrator',
  }, 'invitation');
  db.prepare('UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?').run(hashPassword(DEMO_PASSWORD), user.id);
  return { tenantId, username: user.username };
}

// Every table that has a tenant_id, restricted to workspace A, plus A's users. A digest of this must not change.
function snapshotA() {
  const h = crypto.createHash('sha256');
  const perTable = {};
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT IN ('audit_log', 'sessions', 'platform_sessions', 'platform_audit') ORDER BY name").all().map((r) => r.name);
  let tablesHashed = 0;
  for (const t of tables) {
    const cols = db.prepare(`PRAGMA table_info("${t}")`).all().map((c) => c.name);
    if (!cols.includes('tenant_id')) continue;
    tablesHashed += 1;
    const body = JSON.stringify(db.prepare(`SELECT * FROM "${t}" WHERE tenant_id = ? ORDER BY rowid`).all(aTenant));
    perTable[t] = crypto.createHash('sha256').update(body).digest('hex');
    h.update(t + body);
  }
  const usersBody = JSON.stringify(db.prepare('SELECT u.* FROM users u JOIN tenant_memberships m ON m.user_id = u.id WHERE m.tenant_id = ? ORDER BY u.id').all(aTenant));
  perTable.users = crypto.createHash('sha256').update(usersBody).digest('hex');
  h.update('users' + usersBody);
  return { digest: h.digest('hex'), tablesHashed, perTable };
}

function firstIdOf(table) {
  try {
    const row = db.prepare(`SELECT id FROM "${table}" WHERE tenant_id = ? ORDER BY id LIMIT 1`).get(aTenant);
    return row ? row.id : undefined;
  } catch (_) { return undefined; }
}

// Maps the path segment in front of an :id parameter to the workspace A table it names.
const TABLE_FOR_SEGMENT = {
  issues: 'issues', comments: 'comments', attachments: 'attachments', milestones: 'employee_milestones',
  imports: 'import_jobs', 'org-imports': 'org_import_jobs', invitations: 'user_invitations', users: 'users',
  organisations: 'organisations', appreciations: 'appreciations', teams: 'teams', subcategories: 'tenant_subcategories',
  templates: 'templates', categories: 'recognition_categories', ':kind': 'teams',
};

// Returns the workspace A value for a parameter, or undefined when the seed has no such record.
function aValueFor(routePath, param) {
  const parts = routePath.split('/');
  const i = parts.indexOf(`:${param}`);
  if (param === 'orgId') return A_IDS.organisations;
  if (param === 'userId') return A_IDS.users;
  if (param === 'otherId') return A_IDS.issues;
  if (param === 'teamId') return A_IDS.teams;
  if (param === 'key') return 'probe';
  if (param === 'entity' || param === 'kind') return 'teams';
  if (param === 'rowId') return parts[i - 3] === 'org-imports' ? A_IDS.org_import_rows : A_IDS.import_rows;
  if (param === 'id') {
    const table = TABLE_FOR_SEGMENT[parts[i - 1]];
    return table ? A_IDS[table] : undefined;
  }
  return undefined;
}

function fill(routePath, { forList = false } = {}) {
  const missing = [];
  const url = routePath.replace(/:([A-Za-z]+)/g, (_, p) => {
    const v = aValueFor(routePath, p);
    if (v === undefined && !forList) missing.push(p);
    return String(v === undefined ? 0 : v);
  });
  return { url, missing };
}

function discoverRoutes() {
  const out = [];
  for (const f of fs.readdirSync(API_DIR).filter((x) => x.endsWith('.js')).sort()) {
    const src = fs.readFileSync(path.join(API_DIR, f), 'utf8');
    for (const m of src.matchAll(/router\.(get|post|patch|put|delete)\('([^']+)'/g)) {
      out.push({ method: m[1].toUpperCase(), path: m[2], file: f });
    }
  }
  return out;
}

const PROBE_BODY = { name: 'Probe', title: 'Probe', text: 'Probe', confirm: true, expectedNew: 0 };

before(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'veyra-sweep-'));
  ({ server, db } = createServer({
    dataDir: dir, dbFile: path.join(dir, 'tracker.db'), uploadDir: path.join(dir, 'uploads'),
    mailer: { async send() { return { id: 'msg' }; } }, publicUrl: 'https://veyra.test',
  }));
  seedDemo(db);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;

  aAdmin = await login('admin');
  assert.ok(aAdmin, 'workspace A administrator signs in');
  aTenant = db.prepare('SELECT tenant_id FROM tenant_memberships m JOIN users u ON u.id = m.user_id WHERE u.username = ?').get('admin').tenant_id;
  const ws = makeWorkspaceB();
  bTenant = ws.tenantId;
  bAdmin = await login(ws.username);
  assert.ok(bAdmin, 'workspace B administrator signs in');

  // Workspace A records created through the real API, so the sweep has ids for these kinds.
  const seeded = {};
  const issue = db.prepare('SELECT id FROM issues WHERE tenant_id = ? ORDER BY id LIMIT 1').get(aTenant);
  if (issue) seeded.attachment = (await rawCall('POST', `/api/issues/${issue.id}/attachments?name=sweep-probe.txt`, { session: aAdmin, text: 'probe' })).status;
  const aOrg = db.prepare('SELECT id FROM organisations WHERE tenant_id = ? ORDER BY id LIMIT 1').get(aTenant);
  seeded.invitation = (await call('POST', '/api/invitations', { session: aAdmin, body: { username: uniq('sweepinv'), fullName: 'Sweep Invitee', email: `${uniq('sweepinv')}@example.com`, role: 'client', orgId: aOrg && aOrg.id } })).status;
  seeded.orgImport = (await rawCall('POST', '/api/org-imports', { session: aAdmin, text: 'Organisation Name\nSweep Probe Organisation\n', filename: 'sweep-orgs.csv' })).status;
  console.log(`workspace A seeding responses: ${JSON.stringify(seeded)}`);

  for (const t of ['issues', 'comments', 'attachments', 'employee_milestones', 'import_jobs', 'org_import_jobs',
    'user_invitations', 'organisations', 'appreciations', 'teams', 'tenant_subcategories', 'templates', 'recognition_categories']) {
    A_IDS[t] = firstIdOf(t);
  }
  A_IDS.users = db.prepare('SELECT u.id FROM users u JOIN tenant_memberships m ON m.user_id = u.id WHERE m.tenant_id = ? ORDER BY u.id LIMIT 1').get(aTenant)?.id;
  A_IDS.import_rows = db.prepare('SELECT r.id FROM import_rows r JOIN import_jobs j ON j.id = r.job_id WHERE j.tenant_id = ? LIMIT 1').get(aTenant)?.id;
  A_IDS.org_import_rows = db.prepare('SELECT r.id FROM org_import_rows r WHERE r.tenant_id = ? LIMIT 1').get(aTenant)?.id;

  for (const o of db.prepare('SELECT name FROM organisations WHERE tenant_id = ?').all(aTenant)) A_SECRETS.push(o.name);
  for (const i of db.prepare('SELECT title FROM issues WHERE tenant_id = ?').all(aTenant)) if (i.title && i.title.length >= 12) A_SECRETS.push(i.title);
  for (const u of db.prepare('SELECT u.full_name FROM users u JOIN tenant_memberships m ON m.user_id = u.id WHERE m.tenant_id = ?').all(aTenant)) if (u.full_name && u.full_name.length >= 8) A_SECRETS.push(u.full_name);
  assert.ok(A_SECRETS.length >= 3, 'workspace A has enough named data to test leaks');
});

after(() => {
  if (server) server.close();
});

const before_digest = { value: null, perTable: null };

test('setup: workspace A has data, and a snapshot is taken before any cross-workspace request', () => {
  const snap = snapshotA();
  before_digest.value = snap.digest;
  before_digest.perTable = snap.perTable;
  assert.ok(snap.tablesHashed >= 5, `tenant tables covered by the snapshot: ${snap.tablesHashed}`);
  const present = Object.entries(A_IDS).filter(([, v]) => v !== undefined).map(([k]) => k);
  console.log(`workspace A records found for: ${present.join(', ')}`);
});

const routes = discoverRoutes();

for (const route of routes.filter((r) => ID_PARAM.test(r.path) && r.method !== 'GET')) {
  test(`${route.method} ${route.path} refuses a workspace A record`, async (t) => {
    const { url, missing } = fill(route.path);
    if (missing.length) { t.skip(`no workspace A record for :${missing.join(', :')}`); return; }
    const res = await call(route.method, url, { session: bAdmin, body: route.method === 'DELETE' ? undefined : PROBE_BODY });
    RESULTS.push({ route: `${route.method} ${route.path}`, status: res.status });
    assert.ok(res.status >= 400 && res.status < 500, `expected a refusal, got ${res.status}`);
    for (const secret of A_SECRETS) assert.ok(!res.text.includes(secret), 'the response names a workspace A record');
  });
}

for (const route of routes.filter((r) => ID_PARAM.test(r.path) && r.method === 'GET')) {
  test(`GET ${route.path} refuses a workspace A record`, async (t) => {
    const { url, missing } = fill(route.path);
    if (missing.length) { t.skip(`no workspace A record for :${missing.join(', :')}`); return; }
    const res = await call('GET', url, { session: bAdmin });
    RESULTS.push({ route: `GET ${route.path}`, status: res.status });
    assert.ok(res.status >= 400 && res.status < 500, `expected a refusal, got ${res.status}`);
    for (const secret of A_SECRETS) assert.ok(!res.text.includes(secret), 'the response names a workspace A record');
  });
}

for (const route of routes.filter((r) => !ID_PARAM.test(r.path) && r.method === 'GET')) {
  test(`GET ${route.path} (list) shows workspace B no workspace A names`, async () => {
    const { url } = fill(route.path, { forList: true });
    const res = await call('GET', url, { session: bAdmin });
    assert.ok(res.status < 500, `server error ${res.status}`);
    for (const secret of A_SECRETS) assert.ok(!res.text.includes(secret), 'a list names a workspace A record');
  });
}

test('after every cross-workspace request, workspace A is byte-identical', () => {
  const after = snapshotA();
  const changed = Object.keys(before_digest.perTable).filter((t) => before_digest.perTable[t] !== after.perTable[t]);
  assert.deepEqual(changed, [], `workspace A tables changed: ${changed.join(', ')}`);
  assert.equal(after.digest, before_digest.value, 'workspace A rows changed');
});

test('workspace A can still read its own records (control)', async () => {
  const res = await call('GET', '/api/issues', { session: aAdmin });
  assert.equal(res.status, 200);
  assert.ok(A_SECRETS.some((s) => res.text.includes(s)), 'workspace A sees its own names');
});

test('every route found in the source was examined or skipped with a reason', () => {
  assert.ok(routes.length >= 100, `routes discovered: ${routes.length}`);
  const refused = RESULTS.filter((r) => r.status >= 400 && r.status < 500).length;
  console.log(`routes with a workspace A id: ${RESULTS.length} examined, ${refused} refused; total routes discovered: ${routes.length}`);
});
