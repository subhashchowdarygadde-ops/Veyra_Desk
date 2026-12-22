'use strict';
// Identity across workspaces. Emails are unique within one workspace only; usernames are unique system-wide.
// Login is by username and password reset is by user id inside the workspace, so one email address can belong to
// accounts in several workspaces. A duplicate username is refused with a generic message that names no workspace.
// Organisation access is granted only by explicit rows: a staff account created without an organisation sees none.
//   node --test tests/api/identity-workspaces.test.js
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
const { createAccount, assertEmailAvailable, USERNAME_UNAVAILABLE } = require('../../server/services/accounts');

const MAIL = { sent: [], failures: [], async send(m) { MAIL.sent.push(m); return { id: `msg_${MAIL.sent.length}` }; } };
const OTHER_NAME = 'Second Workspace Ltd';
let server;
let db;
let base;
let admin;      // administrator of the seeded workspace
let otherAdmin; // administrator of the second workspace
let otherTenant;
let mainTenant;

async function call(method, urlPath, { body, session } = {}) {
  const h = {};
  if (session) h.cookie = session.cookie;
  if (session && method !== 'GET') h['x-csrf-token'] = session.csrf;
  let payload;
  if (body !== undefined) { h['content-type'] = 'application/json'; payload = JSON.stringify(body); }
  const res = await fetch(base + urlPath, { method, headers: h, body: payload });
  const text = await res.text();
  const type = res.headers.get('content-type') || '';
  return { status: res.status, body: type.includes('json') && text ? JSON.parse(text) : null, text, setCookie: res.headers.get('set-cookie') };
}

// Logs in by username and password. Returns null when the credentials are refused.
async function login(username, password = DEMO_PASSWORD) {
  const res = await call('POST', '/api/auth/login', { body: { username, password } });
  if (res.status !== 200) return null;
  return { cookie: res.setCookie.split(';')[0], csrf: res.body.csrfToken, user: res.body.user };
}

const uniq = (label) => `${label}${crypto.randomBytes(3).toString('hex')}`;

// Creates a second workspace with its own administrator, who can sign in with DEMO_PASSWORD.
function makeWorkspace() {
  const at = new Date().toISOString();
  const tenantId = newTenantId();
  db.prepare('INSERT INTO tenants (id, slug, name, status, created_at) VALUES (?,?,?,?,?)').run(tenantId, uniq('ws').toLowerCase(), OTHER_NAME, 'active', at);
  assignPlan(db, tenantId, PILOT_PLAN.id, at);
  const { user } = createAccount(db, { tenantId, actor: null, ip: null, at }, {
    username: uniq('wsadmin'), fullName: 'Second Admin', email: `${uniq('wsadmin')}@example.com`, role: 'administrator',
  }, 'invitation');
  db.prepare('UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?').run(hashPassword(DEMO_PASSWORD), user.id);
  return { tenantId, username: user.username };
}

before(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'veyra-identity-'));
  ({ server, db } = createServer({
    dataDir: dir, dbFile: path.join(dir, 'tracker.db'), uploadDir: path.join(dir, 'uploads'),
    mailer: MAIL, publicUrl: 'https://veyra.test',
  }));
  seedDemo(db);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  admin = await login('admin');
  mainTenant = db.prepare("SELECT tenant_id FROM tenant_memberships WHERE user_id = (SELECT id FROM users WHERE username = 'admin')").get().tenant_id;
  const ws = makeWorkspace();
  otherTenant = ws.tenantId;
  otherAdmin = await login(ws.username);
  assert.ok(otherAdmin, 'second workspace administrator can sign in');
});

after(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

const existingEmail = (username) => db.prepare('SELECT email FROM users WHERE username = ?').get(username).email;

test('the same email can be used in two workspaces: creating it in the second workspace succeeds', async () => {
  const email = existingEmail('admin');
  const name = uniq('shared');
  const res = await call('POST', '/api/invitations', {
    session: otherAdmin,
    body: { username: name, fullName: 'Shared Email', email, role: 'staff', permissionTemplate: 'support_engineer' },
  });
  assert.equal(res.status, 201, res.text);
  const rows = db.prepare('SELECT tenant_id FROM tenant_memberships m JOIN users u ON u.id = m.user_id WHERE lower(u.email) = lower(?) ORDER BY tenant_id').all(email);
  assert.deepEqual(rows.map((r) => r.tenant_id).sort(), [mainTenant, otherTenant].sort(), 'one account per workspace');
});

test('a duplicate email inside the same workspace is refused, and the message names no other workspace', async () => {
  const email = existingEmail('admin');
  const res = await call('POST', '/api/invitations', {
    session: admin,
    body: { username: uniq('dupe'), fullName: 'Dupe Email', email, role: 'staff', permissionTemplate: 'support_engineer' },
  });
  assert.equal(res.status, 409);
  assert.match(res.body.error, /already has an account in this workspace/);
  assert.ok(!res.text.includes(OTHER_NAME), 'the other workspace is not named');
});

test('a duplicate email is refused when an administrator edits a user, but only within the workspace', async () => {
  const target = db.prepare("SELECT id FROM users WHERE username = 'staff' OR role = 'staff' ORDER BY id LIMIT 1").get();
  const other = db.prepare("SELECT email FROM users WHERE username = 'admin'").get();
  const body = { fullName: 'Edited', email: other.email, role: 'staff', active: true };
  const same = await call('PATCH', `/api/users/${target.id}`, { session: admin, body });
  assert.equal(same.status, 409, 'same workspace: refused');
  // The address of the second workspace's administrator can be used here: it is a different workspace.
  const otherEmail = db.prepare('SELECT u.email FROM users u JOIN tenant_memberships m ON m.user_id = u.id WHERE m.tenant_id = ? LIMIT 1').get(otherTenant).email;
  const cross = await call('PATCH', `/api/users/${target.id}`, { session: admin, body: { ...body, email: otherEmail } });
  assert.equal(cross.status, 200, cross.text);
});

test('a person can keep their own email when editing their profile, and a workspace duplicate is refused', async () => {
  const mine = await login('admin');
  const keep = await call('PATCH', '/api/me', { session: mine, body: { email: existingEmail('admin') } });
  assert.equal(keep.status, 200, keep.text);
  const clash = db.prepare("SELECT email FROM users WHERE username = 'admin'").get();
  const other = db.prepare('SELECT u.email FROM users u JOIN tenant_memberships m ON m.user_id = u.id WHERE m.tenant_id = ? AND u.username != ? LIMIT 1').get(mainTenant, 'admin');
  const refused = await call('PATCH', '/api/me', { session: mine, body: { email: other.email } });
  assert.equal(refused.status, 409);
  assert.ok(clash);
});

test('the uniqueness rule is a function of the workspace: a workspace with no such account accepts the email', () => {
  const email = existingEmail('admin');
  const empty = newTenantId();
  db.prepare('INSERT INTO tenants (id, slug, name, status, created_at) VALUES (?,?,?,?,?)').run(empty, uniq('empty').toLowerCase(), 'Empty Workspace', 'active', new Date().toISOString());
  assert.doesNotThrow(() => assertEmailAvailable(db, empty, email));
  assert.throws(() => assertEmailAvailable(db, mainTenant, email), /already has an account in this workspace/);
  // Excluding the account's own id keeps its own email available to it.
  const id = db.prepare("SELECT id FROM users WHERE username = 'admin'").get().id;
  assert.doesNotThrow(() => assertEmailAvailable(db, mainTenant, email, id));
});

test('a username taken anywhere gets the same generic message, with no workspace or account named', async () => {
  const inOther = await call('POST', '/api/invitations', {
    session: admin,
    body: { username: otherAdmin.user.username, fullName: 'Taken Elsewhere', email: `${uniq('t')}@example.com`, role: 'staff', permissionTemplate: 'support_engineer' },
  });
  assert.equal(inOther.status, 409);
  assert.equal(inOther.body.error, USERNAME_UNAVAILABLE);
  assert.ok(!inOther.text.includes(OTHER_NAME));
  assert.ok(!inOther.text.includes(otherAdmin.user.username));

  const inSame = await call('POST', '/api/invitations', {
    session: otherAdmin,
    body: { username: 'admin', fullName: 'Taken Here', email: `${uniq('t')}@example.com`, role: 'staff', permissionTemplate: 'support_engineer' },
  });
  assert.equal(inSame.status, 409);
  assert.equal(inSame.body.error, USERNAME_UNAVAILABLE, 'the same message from the other side');
});

test('usernames are unique regardless of case', async () => {
  const res = await call('POST', '/api/invitations', {
    session: otherAdmin,
    body: { username: 'ADMIN', fullName: 'Case Test', email: `${uniq('c')}@example.com`, role: 'staff', permissionTemplate: 'support_engineer' },
  });
  assert.equal(res.status, 409);
  assert.equal(res.body.error, USERNAME_UNAVAILABLE);
});

test('login is by username: the shared email signs in no one, and each username signs in its own workspace account', async () => {
  const email = existingEmail('admin');
  const byEmail = await login(email);
  assert.equal(byEmail, null, 'an email address is not a sign-in name');
  const mainSession = await login('admin');
  const wsSession = await login(otherAdmin.user.username);
  assert.equal(mainSession.user.username, 'admin');
  assert.equal(wsSession.user.username, otherAdmin.user.username);
  const meMain = await call('GET', '/api/auth/me', { session: mainSession });
  const meOther = await call('GET', '/api/auth/me', { session: wsSession });
  assert.equal(meMain.body.user.username, 'admin');
  assert.equal(meOther.body.user.username, otherAdmin.user.username);
});

test('password reset is confined to the administrator\'s own workspace', async () => {
  const shared = db.prepare("SELECT id, username FROM users WHERE username = 'admin'").get();
  const before = await login('admin');
  assert.ok(before, 'sanity: admin signs in with the demo password');
  // The second workspace's administrator cannot reset the seeded workspace's account, even knowing its id.
  const denied = await call('POST', `/api/users/${shared.id}/reset-password`, { session: otherAdmin });
  assert.equal(denied.status, 404);
  assert.equal(await login('admin') === null, false, 'the account still signs in with its password');
  // Their own workspace's account can be reset.
  const own = db.prepare('SELECT id FROM users WHERE username = ?').get(otherAdmin.user.username);
  const ok = await call('POST', `/api/users/${own.id}/reset-password`, { session: otherAdmin });
  assert.equal(ok.status, 200, ok.text);
  assert.equal(await login(otherAdmin.user.username), null, 'the old password no longer works');
  assert.ok(ok.body.temporaryPassword);
});

test('a staff account created without an organisation sees no organisation and holds no organisation grant', async () => {
  const name = uniq('noorg');
  const res = await call('POST', '/api/users/guided', {
    session: admin,
    body: { username: name, fullName: 'No Org', email: `${name}@example.com`, role: 'staff', permissionTemplate: 'support_engineer' },
  });
  assert.equal(res.status, 201, res.text);
  const userId = db.prepare('SELECT id FROM users WHERE username = ?').get(name).id;
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM org_access WHERE user_id = ?').get(userId).n, 0, 'no organisation was assigned');
  assert.equal(db.prepare('SELECT all_orgs FROM users WHERE id = ?').get(userId).all_orgs, 0);
  const review = await call('POST', '/api/users/guided/review', {
    session: admin,
    body: { username: uniq('warn'), fullName: 'Warn Me', email: `${uniq('w')}@example.com`, role: 'staff', permissionTemplate: 'support_engineer' },
  });
  assert.equal(review.status, 200, review.text);
  assert.ok(review.body.warnings.some((w) => /No organisation is selected/.test(w)), 'the review warns');
});

// Creates an active staff account with a known password (for the access check only).
function staffWithPassword(tenantId, orgIds) {
  const name = uniq('access');
  const { user } = createAccount(db, { tenantId, actor: null, ip: null, at: new Date().toISOString() }, {
    username: name, fullName: 'Access Check', email: `${name}@example.com`, role: 'staff', permissionTemplate: 'support_engineer',
  }, 'invitation');
  db.prepare('UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?').run(hashPassword(DEMO_PASSWORD), user.id);
  for (const orgId of orgIds) db.prepare('INSERT INTO org_access (user_id, org_id) VALUES (?,?)').run(user.id, orgId);
  return name;
}

test('organisation access: a staff account with a granted organisation sees it; one without sees none', async () => {
  const org = db.prepare('SELECT id FROM organisations WHERE tenant_id = ? ORDER BY id LIMIT 1').get(mainTenant);
  const withOrg = await login(staffWithPassword(mainTenant, [org.id]));
  const withoutOrg = await login(staffWithPassword(mainTenant, []));
  assert.ok(withOrg && withoutOrg, 'both can sign in');
  const seen = (await call('GET', '/api/orgs', { session: withOrg })).body.items.map((o) => o.id);
  const none = (await call('GET', '/api/orgs', { session: withoutOrg })).body.items;
  assert.deepEqual(seen, [org.id]);
  assert.deepEqual(none, []);
});

test('an invitation that has not been accepted leaves the account without a usable password', async () => {
  const name = uniq('pending');
  const res = await call('POST', '/api/users/guided', {
    session: admin,
    body: { username: name, fullName: 'Pending Person', email: `${name}@example.com`, role: 'staff', permissionTemplate: 'support_engineer' },
  });
  assert.equal(res.status, 201, res.text);
  assert.equal(await login(name), null, 'no sign-in before the invitation is accepted');
});
