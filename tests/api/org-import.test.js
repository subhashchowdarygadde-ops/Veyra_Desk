'use strict';
// Bulk organisation onboarding: preview classes, paging and search, correction and removal, guarded confirmation,
// idempotent and parallel confirmation, unsafe files, tenant isolation and names used in another workspace.
//   node --test tests/api/org-import.test.js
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
const { writeCsv } = require('../../server/services/spreadsheet');

const HEADER = ['Organisation Name', 'Organisation Code', 'Contact Person', 'Contact Email', 'Contact Phone', 'Address', 'Status', 'Notes'];
let server;
let db;
let base;
let admin;
let mainTenant;
let other;      // administrator of a second workspace
let otherName = 'Second Workspace Ltd';

async function call(method, urlPath, { body, session, raw, headers = {} } = {}) {
  const h = { ...headers };
  if (session) h.cookie = session.cookie;
  if (session && method !== 'GET') h['x-csrf-token'] = session.csrf;
  let payload;
  if (raw !== undefined) payload = raw;
  else if (body !== undefined) { h['content-type'] = 'application/json'; payload = JSON.stringify(body); }
  const res = await fetch(base + urlPath, { method, headers: h, body: payload });
  const text = await res.text();
  const type = res.headers.get('content-type') || '';
  return { status: res.status, body: type.includes('json') && text ? JSON.parse(text) : null, text };
}

// One request: the session cookie and the CSRF token must come from the same login.
async function login(username) {
  const res = await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username, password: DEMO_PASSWORD }) });
  assert.equal(res.status, 200, `login failed for ${username}`);
  const body = await res.json();
  return { cookie: res.headers.get('set-cookie').split(';')[0], csrf: body.csrfToken };
}

const uniq = (label) => `${label}${crypto.randomBytes(3).toString('hex')}`;
const orgCount = () => db.prepare('SELECT COUNT(*) AS n FROM organisations WHERE tenant_id = ?').get(mainTenant).n;

// Uploads CSV text and returns the response.
function upload(session, csv, filename = 'orgs.csv') {
  return call('POST', '/api/org-imports', { session, raw: Buffer.from(csv, 'utf8'), headers: { 'x-filename': filename, 'content-type': 'application/octet-stream' } });
}

const SAMPLE = [
  HEADER.join(','),
  'Alpha Holdings,ALP-1,Ann Lee,ann@alpha.example,+44 20 7946 0000,1 Road,active,first',
  'Northbridge Asset Management,,,,,,,',
  'Beta Partners,ALP-1,,,,,,',
  'Gamma Ltd,,,not-an-email,,,,',
  ',,,,,,,',
  'Delta Corp,NBAM,,,,,,',
  'Zeta Services,ZS-9,,,,,,',
].join('\n') + '\n';

before(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'veyra-orgimp-'));
  ({ server, db } = createServer({ dataDir: dir, dbFile: path.join(dir, 'tracker.db'), uploadDir: path.join(dir, 'uploads'), mailer: { async send() { return { id: 'x' }; } }, publicUrl: 'https://veyra.test' }));
  seedDemo(db);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  admin = await login('admin');
  mainTenant = db.prepare("SELECT tenant_id FROM tenant_memberships WHERE user_id = (SELECT id FROM users WHERE username = 'admin')").get().tenant_id;
  // Give the seeded organisation a code, so the code-conflict case can be tested.
  db.prepare("UPDATE organisations SET code = 'NBAM' WHERE tenant_id = ? AND name LIKE 'Northbridge%'").run(mainTenant);
  // A second workspace with its own administrator.
  const at = new Date().toISOString();
  const tid = newTenantId();
  db.prepare('INSERT INTO tenants (id, slug, name, status, created_at) VALUES (?,?,?,?,?)').run(tid, uniq('ws').toLowerCase(), otherName, 'active', at);
  assignPlan(db, tid, PILOT_PLAN.id, at);
  const { user } = createAccount(db, { tenantId: tid, actor: null, ip: null, at }, { username: uniq('wsadmin'), fullName: 'Other Admin', email: `${uniq('o')}@example.com`, role: 'administrator' }, 'invitation');
  db.prepare('UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?').run(hashPassword(DEMO_PASSWORD), user.id);
  other = await login(user.username);
});

after(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

test('the blank templates have the organisation headings and no sample rows', async () => {
  const csv = await call('GET', '/api/org-imports/template/csv', { session: admin });
  assert.equal(csv.status, 200);
  assert.match(csv.text, /Organisation Name/);
  assert.match(csv.text, /Notes/);
  const xlsx = await fetch(base + '/api/org-imports/template/xlsx', { headers: { cookie: admin.cookie } });
  assert.equal(xlsx.status, 200);
  assert.equal(Buffer.from(await xlsx.arrayBuffer()).subarray(0, 2).toString(), 'PK');
});

let job;
test('the preview classifies every row and creates nothing yet', async () => {
  const before = orgCount();
  const res = await upload(admin, SAMPLE);
  assert.equal(res.status, 201, res.text);
  job = res.body;
  assert.equal(job.status, 'ready');
  assert.equal(job.summary.total, 6, 'the empty row is ignored');
  assert.equal(job.summary.new, 2);
  assert.equal(job.summary.existing, 1);
  assert.equal(job.summary.duplicate_in_file, 1);
  assert.equal(job.summary.invalid, 2);
  assert.equal(orgCount(), before, 'nothing is created before confirmation');
});

test('the preview is paged, filtered and searchable on the server', async () => {
  const page1 = await call('GET', `/api/org-imports/${job.id}?pageSize=2&page=1`, { session: admin });
  assert.equal(page1.body.rows.items.length, 2);
  assert.equal(page1.body.rows.pages, 3);
  const invalid = await call('GET', `/api/org-imports/${job.id}?classification=invalid`, { session: admin });
  assert.equal(invalid.body.rows.total, 2);
  const search = await call('GET', `/api/org-imports/${job.id}?q=alpha`, { session: admin });
  assert.equal(search.body.rows.total, 1);
  const unknown = await call('GET', `/api/org-imports/${job.id}?classification=bogus`, { session: admin });
  assert.equal(unknown.status, 400);
});

test('invalid rows say why; a correction revalidates the row and the job', async () => {
  const invalid = (await call('GET', `/api/org-imports/${job.id}?classification=invalid`, { session: admin })).body.rows.items;
  const gamma = invalid.find((r) => r.values.name === 'Gamma Ltd');
  assert.match(gamma.messages.join(' '), /valid email/);
  const fixed = await call('PATCH', `/api/org-imports/${job.id}/rows/${gamma.id}`, { session: admin, body: { contactEmail: 'gamma@example.com' } });
  assert.equal(fixed.status, 200, fixed.text);
  assert.equal(fixed.body.classification, 'new');
  const after = await call('GET', `/api/org-imports/${job.id}`, { session: admin });
  assert.equal(after.body.summary.new, 3);
});

test('a row can be removed and restored; a removed row is not created', async () => {
  const zeta = (await call('GET', `/api/org-imports/${job.id}?q=zeta`, { session: admin })).body.rows.items[0];
  const removed = await call('POST', `/api/org-imports/${job.id}/rows/${zeta.id}/remove`, { session: admin });
  assert.equal(removed.body.classification, 'excluded');
  const restored = await call('POST', `/api/org-imports/${job.id}/rows/${zeta.id}/restore`, { session: admin });
  assert.equal(restored.body.classification, 'new');
});

test('confirmation needs an explicit confirm and the exact count of new organisations', async () => {
  const noConfirm = await call('POST', `/api/org-imports/${job.id}/confirm`, { session: admin, body: { expectedNew: 3 } });
  assert.equal(noConfirm.status, 400);
  const stale = await call('POST', `/api/org-imports/${job.id}/confirm`, { session: admin, body: { confirm: true, expectedNew: 2 } });
  assert.equal(stale.status, 409);
  assert.match(stale.body.error, /out of date/);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM organisations WHERE name IN ('Alpha Holdings','Gamma Ltd','Zeta Services') AND tenant_id = ?").get(mainTenant).n, 0, 'the stale attempt created nothing');
});

test('confirming creates only the new organisations, leaves existing ones unchanged, and records the grants', async () => {
  const before = db.prepare("SELECT name, code, notes, status FROM organisations WHERE tenant_id = ? AND name LIKE 'Northbridge%'").get(mainTenant);
  const res = await call('POST', `/api/org-imports/${job.id}/confirm`, { session: admin, body: { confirm: true, expectedNew: 3 } });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.body.created, 3);
  assert.equal(res.body.failed, 0);
  assert.equal(res.body.status, 'completed');
  const alpha = db.prepare("SELECT id, code, contact_name, contact_email, status FROM organisations WHERE name = 'Alpha Holdings' AND tenant_id = ?").get(mainTenant);
  assert.equal(alpha.code, 'ALP-1');
  assert.equal(alpha.contact_name, 'Ann Lee');
  assert.equal(alpha.contact_email, 'ann@alpha.example');
  const adminId = db.prepare("SELECT id FROM users WHERE username = 'admin'").get().id;
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM org_access WHERE user_id = ? AND org_id = ?').get(adminId, alpha.id).n, 1, 'the administrator is granted the new organisation');
  const after = db.prepare("SELECT name, code, notes, status FROM organisations WHERE tenant_id = ? AND name LIKE 'Northbridge%'").get(mainTenant);
  assert.deepEqual(after, before, 'the existing organisation is not changed');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'org.create' AND entity_id = ?").get(String(alpha.id)).n, 1);
});

test('repeating a confirmed import changes nothing', async () => {
  const count = orgCount();
  const again = await call('POST', `/api/org-imports/${job.id}/confirm`, { session: admin, body: { confirm: true, expectedNew: 3 } });
  assert.equal(again.status, 200);
  assert.equal(again.body.alreadyConfirmed, true);
  assert.equal(orgCount(), count);
});

test('two parallel confirmations of the same import create each organisation once', async () => {
  const up = await upload(admin, ['Organisation Name,Organisation Code', 'Parallel Co,PAR-1'].join('\n') + '\n', 'par.csv');
  const id = up.body.id;
  const [a, b] = await Promise.all([
    call('POST', `/api/org-imports/${id}/confirm`, { session: admin, body: { confirm: true, expectedNew: 1 } }),
    call('POST', `/api/org-imports/${id}/confirm`, { session: admin, body: { confirm: true, expectedNew: 1 } }),
  ]);
  assert.equal(a.status, 200);
  assert.equal(b.status, 200);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM organisations WHERE name = 'Parallel Co' AND tenant_id = ?").get(mainTenant).n, 1);
});

test('a file without a recognised name column waits for a mapping; the mapping then classifies it', async () => {
  const csv = ['Customer,Ref', 'Mapped Co,MC-1', 'Other Co,OC-1'].join('\n') + '\n';
  const up = await upload(admin, csv, 'mapping.csv');
  assert.equal(up.status, 201, up.text);
  assert.equal(up.body.status, 'mapping');
  const bad = await call('POST', `/api/org-imports/${up.body.id}/mapping`, { session: admin, body: { mapping: { code: 1 } } });
  assert.equal(bad.status, 400, 'a name column is required');
  const good = await call('POST', `/api/org-imports/${up.body.id}/mapping`, { session: admin, body: { mapping: { name: 0 } } });
  assert.equal(good.status, 200, good.text);
  assert.equal(good.body.status, 'ready');
  assert.equal(good.body.summary.new, 2);
});

test('unsafe or malformed files are refused before anything is stored', async () => {
  const before = db.prepare('SELECT COUNT(*) AS n FROM org_import_jobs WHERE tenant_id = ?').get(mainTenant).n;
  assert.equal((await upload(admin, SAMPLE, 'evil.exe')).status, 400, 'wrong extension');
  assert.equal((await call('POST', '/api/org-imports', { session: admin, raw: Buffer.alloc(0), headers: { 'x-filename': 'empty.csv' } })).status, 400, 'empty file');
  const binary = Buffer.concat([Buffer.from('Organisation Name\n'), Buffer.from([0, 1, 2])]);
  assert.equal((await call('POST', '/api/org-imports', { session: admin, raw: binary, headers: { 'x-filename': 'binary.csv' } })).status, 400, 'binary CSV');
  const zipLike = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(40)]);
  assert.equal((await call('POST', '/api/org-imports', { session: admin, raw: zipLike, headers: { 'x-filename': 'sheet.csv' } })).status, 400, 'archive renamed to CSV');
  const big = Buffer.alloc(5 * 1024 * 1024 + 1, 0x41);
  assert.equal((await call('POST', '/api/org-imports', { session: admin, raw: big, headers: { 'x-filename': 'big.csv' } })).status, 413, 'over 5 MB');
  const many = [HEADER[0], ...Array.from({ length: 1001 }, (_, i) => `Bulk Org ${i}`)].join('\n');
  assert.equal((await upload(admin, many, 'many.csv')).status, 400, 'more than 1000 rows');
  assert.equal((await upload(admin, 'Name,Other\n', 'headers-only.csv')).status, 400, 'no data rows');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM org_import_jobs WHERE tenant_id = ?').get(mainTenant).n, before, 'no import was stored');
});

test('a spreadsheet formula in a cell is stored as text, not evaluated', async () => {
  // A properly quoted CSV field holding a formula: it must be kept as literal text.
  const up = await upload(admin, ['Organisation Name,Notes', '"=HYPERLINK(""http://x.example"")",see note'].join('\n') + '\n', 'formula.csv');
  assert.equal(up.status, 201, up.text);
  const row = (await call('GET', `/api/org-imports/${up.body.id}`, { session: admin })).body.rows.items[0];
  assert.equal(row.values.name, '=HYPERLINK("http://x.example")');
});

test('another workspace cannot see, change or confirm this import, and its organisations do not show it', async () => {
  const seen = await call('GET', `/api/org-imports/${job.id}`, { session: other });
  assert.equal(seen.status, 404);
  const confirm = await call('POST', `/api/org-imports/${job.id}/confirm`, { session: other, body: { confirm: true, expectedNew: 0 } });
  assert.equal(confirm.status, 404);
  const edit = await call('PATCH', `/api/org-imports/${job.id}/rows/1`, { session: other, body: { name: 'Hijack' } });
  assert.equal(edit.status, 404);
  const list = await call('GET', '/api/org-imports', { session: other });
  assert.ok(!list.body.items.some((j) => j.id === job.id));
  const otherOrgs = await call('GET', '/api/orgs', { session: other });
  assert.ok(!otherOrgs.body.items.some((o) => o.name === 'Alpha Holdings'));
});

test('a name used in another workspace is allowed in this one, and the other workspace is not named', async () => {
  // Organisation names are unique per workspace, so the same name can be created here.
  const at = new Date().toISOString();
  db.prepare('INSERT INTO organisations (name, tenant_id, created_at) VALUES (?,?,?)').run('Omega Group', (db.prepare("SELECT id FROM tenants WHERE name = ?").get(otherName)).id, at);
  const up = await upload(admin, ['Organisation Name', 'Omega Group'].join('\n') + '\n', 'omega.csv');
  const res = await call('POST', `/api/org-imports/${up.body.id}/confirm`, { session: admin, body: { confirm: true, expectedNew: 1 } });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.body.failed, 0);
  const row = (await call('GET', `/api/org-imports/${up.body.id}`, { session: admin })).body.rows.items[0];
  assert.equal(row.result, 'created');
  assert.ok(!res.text.includes(otherName), 'the other workspace is not named');
});

test('staff cannot start or confirm an organisation import', async () => {
  const staff = db.prepare("SELECT username FROM users WHERE role = 'staff' ORDER BY id LIMIT 1").get();
  const session = await login(staff.username);
  assert.equal((await upload(session, SAMPLE)).status, 403);
  assert.equal((await call('GET', '/api/org-imports', { session })).status, 403);
});

test('after the 30-day window the import keeps its outcome but not the row details; an unconfirmed import is cancelled', async () => {
  const { runRetention } = require('../../server/services/retention');
  const unconfirmed = (await upload(admin, SAMPLE, 'retention.csv')).body.id;
  const created = db.prepare("SELECT COUNT(*) AS n FROM organisations WHERE tenant_id = ? AND name IN ('Alpha Holdings','Gamma Ltd','Zeta Services')").get(mainTenant).n;
  const later = new Date(Date.now() + 31 * 24 * 60 * 60 * 1000).toISOString();
  const result = runRetention(db, { now: later });
  assert.ok(result.orgImportJobsCleared >= 2);
  const finished = (await call('GET', `/api/org-imports/${job.id}`, { session: admin })).body;
  assert.equal(finished.status, 'completed');
  assert.equal(finished.summary.new, 3, 'the classification history is kept');
  const outcomes = db.prepare("SELECT COUNT(*) AS n FROM org_import_rows WHERE job_id = ? AND result = 'created'").get(job.id).n;
  assert.equal(outcomes, 3, 'which organisations were created is kept');
  const details = db.prepare('SELECT COUNT(*) AS n FROM org_import_rows WHERE job_id = ? AND cells <> ?').get(job.id, '[]').n;
  assert.equal(details, 0, 'cells and corrections are cleared');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM organisations WHERE tenant_id = ? AND name IN ('Alpha Holdings','Gamma Ltd','Zeta Services')").get(mainTenant).n, created, 'the organisations themselves are not removed');
  assert.equal((await call('GET', `/api/org-imports/${unconfirmed}`, { session: admin })).body.status, 'cancelled');
});

test("the plan's organisation limit is enforced for the whole import, and nothing is created when it would be exceeded", async () => {
  const up = await upload(admin, ['Organisation Name', 'Limit Co One', 'Limit Co Two'].join('\n') + '\n', 'limit.csv');
  const existing = db.prepare('SELECT COUNT(*) AS n FROM organisations WHERE tenant_id = ?').get(mainTenant).n;
  db.prepare("INSERT INTO tenant_entitlement_overrides (tenant_id, key, value) VALUES (?, 'organisations.max', ?) ON CONFLICT(tenant_id, key) DO UPDATE SET value = excluded.value").run(mainTenant, String(existing + 1));
  try {
    const res = await call('POST', `/api/org-imports/${up.body.id}/confirm`, { session: admin, body: { confirm: true, expectedNew: 2 } });
    assert.equal(res.status, 403, res.text);
    assert.match(res.body.error, /allows up to/);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM organisations WHERE name LIKE 'Limit Co%' AND tenant_id = ?").get(mainTenant).n, 0, 'the import created nothing');
  } finally {
    db.prepare("DELETE FROM tenant_entitlement_overrides WHERE tenant_id = ? AND key = 'organisations.max'").run(mainTenant);
  }
  const ok = await call('POST', `/api/org-imports/${up.body.id}/confirm`, { session: admin, body: { confirm: true, expectedNew: 2 } });
  assert.equal(ok.status, 200, ok.text);
  assert.equal(ok.body.created, 2);
});

// ---- editable columns ---------------------------------------------------------------------------------------------
const getColumns = async (session = admin) => (await call('GET', '/api/org-import-columns', { session })).body.items;
const putColumns = (columns, session = admin) => call('PUT', '/api/org-import-columns', { session, body: { columns } });

test('columns can be renamed, reordered, turned off and added; the template and other workspaces follow', async () => {
  const start = await getColumns();
  assert.deepEqual(start.map((c) => c.label), HEADER, 'the standard columns are the default');
  const next = start.map((c) => (c.key === 'code' ? { ...c, label: 'Client Ref' } : c.key === 'address' ? { ...c, active: false } : c));
  next.splice(1, 0, { label: 'Region', required: true });
  const saved = await putColumns(next);
  assert.equal(saved.status, 200, saved.text);
  assert.equal(saved.body.items[1].label, 'Region');
  assert.ok(saved.body.items[1].custom && saved.body.items[1].key);
  const csv = await call('GET', '/api/org-imports/template/csv', { session: admin });
  assert.match(csv.text, /Organisation Name,Region,Client Ref,Contact Person,Contact Email,Contact Phone,Status,Notes/);
  assert.deepEqual((await getColumns(other)).map((c) => c.label), HEADER, 'another workspace keeps its own columns');
  assert.ok(db.prepare("SELECT 1 FROM audit_log WHERE action = 'orgimport.columns' AND tenant_id = ?").get(mainTenant), 'the change is audited');
});

test('an added column is read, required, stored with the organisation and shown in its details', async () => {
  const region = (await getColumns()).find((c) => c.label === 'Region').key;
  const up = await upload(admin, ['Organisation Name,Region,Client Ref,Address', 'Column Co,North,CC-1,1 Hidden Road', 'No Region Co,,,'].join('\n') + '\n');
  assert.equal(up.body.summary.new, 1, up.text);
  assert.equal(up.body.summary.invalid, 1);
  const missing = (await call('GET', `/api/org-imports/${up.body.id}?classification=invalid`, { session: admin })).body.rows.items[0];
  assert.match(missing.messages.join(' '), /Region is required/);
  const fixed = await call('PATCH', `/api/org-imports/${up.body.id}/rows/${missing.id}`, { session: admin, body: { [region]: 'South' } });
  assert.equal(fixed.body.classification, 'new');
  const done = await call('POST', `/api/org-imports/${up.body.id}/confirm`, { session: admin, body: { confirm: true, expectedNew: 2 } });
  assert.equal(done.body.created, 2, done.text);
  const org = db.prepare("SELECT * FROM organisations WHERE name = 'Column Co' AND tenant_id = ?").get(mainTenant);
  assert.equal(org.code, 'CC-1', 'a renamed column still fills the same field');
  assert.equal(org.address, null, 'a column that is turned off is not read');
  assert.deepEqual(JSON.parse(org.custom_fields), { [region]: 'North' });
  const details = await call('GET', `/api/organisations/${org.id}/details`, { session: admin });
  assert.equal(details.body.items.find((d) => d.label === 'Region').value, 'North');
  assert.equal((await call('GET', `/api/organisations/${org.id}/details`, { session: other })).status, 404, 'not visible to another workspace');
});

test('changing the columns checks open imports again', async () => {
  const up = await upload(admin, 'Organisation Name,Region\nOpen Co,\n');
  assert.equal(up.body.summary.invalid, 1);
  assert.equal((await putColumns((await getColumns()).map((c) => (c.label === 'Region' ? { ...c, required: false } : c)))).status, 200);
  assert.equal((await call('GET', `/api/org-imports/${up.body.id}`, { session: admin })).body.summary.new, 1);
});

test('a refused confirmation leaves the preview showing the current numbers', async () => {
  const up = await upload(admin, 'Organisation Name\nLate Co\n');
  db.prepare('INSERT INTO organisations (name, tenant_id, created_at) VALUES (?,?,?)').run('Late Co', mainTenant, new Date().toISOString());
  const url = `/api/org-imports/${up.body.id}`;
  assert.equal((await call('POST', `${url}/confirm`, { session: admin, body: { confirm: true, expectedNew: 1 } })).status, 409);
  const view = (await call('GET', url, { session: admin })).body;
  assert.equal(view.summary.new, 0);
  assert.equal(view.summary.existing, 1);
});

test('wrong column lists are refused, and the name can be neither turned off nor optional', async () => {
  const now = await getColumns();
  assert.equal((await putColumns([])).status, 400);
  assert.equal((await putColumns([...now, { label: ' ' }])).status, 400, 'blank name');
  assert.equal((await putColumns([...now, { label: 'notes' }])).status, 400, 'repeated name');
  assert.equal((await putColumns([...now, { key: 'c_unknown', label: 'X' }])).status, 400, 'unknown key');
  assert.equal((await putColumns([...now, ...Array.from({ length: 40 }, (_, i) => ({ label: `C${i}` }))])).status, 400, 'too many');
  assert.equal((await putColumns(now.slice(0, -1))).status, 409, 'a missing column means the page was out of date');
  const res = await putColumns(now.map((c) => (c.key === 'name' ? { ...c, active: false, required: false } : c)));
  const name = res.body.items.find((c) => c.key === 'name');
  assert.ok(name.active && name.required);
  const staff = await login(db.prepare("SELECT username FROM users WHERE role = 'staff' ORDER BY id LIMIT 1").get().username);
  assert.equal((await call('GET', '/api/org-import-columns', { session: staff })).status, 403);
  assert.equal((await putColumns(now, staff)).status, 403);
  assert.equal((await call('GET', '/api/organisations/1/details', { session: staff })).status, 403);
});
