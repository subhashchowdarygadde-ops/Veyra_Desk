'use strict';
// Invitation links (U3 prerequisite): an administrator creates an account with an invitation; the person opens the
// link and sets their own password. Only a hash of the link is stored. Expiry, resend, revoke and access rules are
// enforced by the server.
//   node --test tests/api/invitations.test.js
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { useServer, dbHandle, request, as, login, orgIdByName, DEMO_PASSWORD } = require('../helpers/harness');
const { sha256 } = require('../../server/auth/security');
const { defaultTenantId, newTenantId } = require('../../server/db/tenancy');

useServer();

let admin;
let nb;
const now = () => new Date().toISOString();
const pilot = () => defaultTenantId(dbHandle());
const NEW_PASSWORD = 'Brand-New-Password-2026';
let counter = 0;
const uniq = (label) => `${label}${++counter}${Date.now().toString(36)}`;

async function setup() {
  if (admin) return;
  admin = await as('admin');
  nb = await orgIdByName(admin, 'Northbridge');
}

async function invite(overrides = {}) {
  await setup();
  const name = uniq('inv');
  const res = await request('POST', '/api/invitations', {
    session: admin,
    body: { username: name, fullName: `Invited ${name}`, email: `${name}@example.com`, role: 'staff', permissionTemplate: 'support_engineer', ...overrides },
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return { ...res.body, token: res.body.inviteUrl.replace('#/invite/', ''), username: name };
}

const preview = (token) => request('POST', '/api/invitations/preview', { body: { token } });
const accept = (token, password) => request('POST', '/api/invitations/accept', { body: { token, password } });

test('an administrator invites a new person: the account exists but cannot sign in until the link is used', async () => {
  const made = await invite();
  assert.equal(made.invitation.status, 'pending');
  assert.equal(made.user.username, made.username);
  assert.match(made.inviteUrl, /^#\/invite\/[A-Za-z0-9_-]{20,}$/);
  const failed = await request('POST', '/api/auth/login', { body: { username: made.username, password: DEMO_PASSWORD } });
  assert.equal(failed.status, 401, 'no usable password exists yet');
  const other = await request('POST', '/api/auth/login', { body: { username: made.username, password: NEW_PASSWORD } });
  assert.equal(other.status, 401);
});

test('only a hash of the link is stored, never the link itself, and the link is not in the audit trail', async () => {
  const made = await invite();
  const db = dbHandle();
  const row = db.prepare('SELECT token_hash FROM user_invitations WHERE id = ?').get(made.invitation.id);
  assert.equal(row.token_hash, sha256(made.token));
  const everything = JSON.stringify(db.prepare('SELECT * FROM user_invitations').all());
  assert.ok(!everything.includes(made.token), 'the link text is nowhere in the invitation table');
  const audit = JSON.stringify(db.prepare("SELECT detail FROM audit_log WHERE action LIKE 'invitation.%'").all());
  assert.ok(!audit.includes(made.token), 'nor in the audit trail');
});

test('the link shows the person and the workspace before they set a password', async () => {
  const made = await invite();
  const res = await preview(made.token);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.tenantName, dbHandle().prepare('SELECT name FROM tenants WHERE id = ?').get(pilot()).name);
  assert.equal(res.body.username, made.username);
  assert.equal(res.body.fullName, `Invited ${made.username}`);
  const wrong = await preview('not-a-real-token-that-is-long-enough');
  assert.equal(wrong.status, 404);
  assert.match(wrong.body.error, /no longer valid/);
});

test('accepting sets the person\'s own password, ends the link, and signs them in', async () => {
  const made = await invite();
  const weak = await accept(made.token, 'short');
  assert.equal(weak.status, 400);
  assert.equal(dbHandle().prepare('SELECT status FROM user_invitations WHERE id = ?').get(made.invitation.id).status, 'pending', 'a refused attempt keeps the link');
  const done = await accept(made.token, NEW_PASSWORD);
  assert.equal(done.status, 200, JSON.stringify(done.body));
  const session = await login(made.username, NEW_PASSWORD);
  assert.equal(session.status, undefined, JSON.stringify(session));
  assert.equal(session.mustChangePassword, false, 'the person chose this password, so no forced change');
  assert.equal(dbHandle().prepare('SELECT status FROM user_invitations WHERE id = ?').get(made.invitation.id).status, 'accepted');
  const reuse = await accept(made.token, 'Another-Password-2026');
  assert.equal(reuse.status, 404, 'the same link cannot be used twice');
});

test('a link cannot be accepted twice in parallel: the second attempt is refused', async () => {
  const made = await invite();
  const [a, b] = await Promise.all([accept(made.token, NEW_PASSWORD), accept(made.token, 'Parallel-Password-2026')]);
  assert.deepEqual([a.status, b.status].sort(), [200, 404]);
});

test('an expired link is refused, is listed as expired, and a resend brings it back', async () => {
  const made = await invite();
  dbHandle().prepare('UPDATE user_invitations SET expires_at = ? WHERE id = ?').run('2000-01-01T00:00:00.000Z', made.invitation.id);
  assert.equal((await preview(made.token)).status, 404);
  assert.equal((await accept(made.token, NEW_PASSWORD)).status, 404);
  const list = await request('GET', '/api/invitations?status=expired', { session: admin });
  assert.ok(list.body.items.some((i) => i.id === made.invitation.id && i.status === 'expired'));
  const resent = await request('POST', `/api/invitations/${made.invitation.id}/resend`, { session: admin });
  assert.equal(resent.status, 200);
  assert.equal((await preview(resent.body.inviteUrl.replace('#/invite/', ''))).status, 200);
});

test('resending issues a new link, the old link stops working, and the send count goes up', async () => {
  const made = await invite();
  const resent = await request('POST', `/api/invitations/${made.invitation.id}/resend`, { session: admin });
  assert.equal(resent.status, 200);
  assert.equal(resent.body.invitation.sentCount, 2);
  assert.notEqual(resent.body.inviteUrl, made.inviteUrl);
  assert.equal((await preview(made.token)).status, 404, 'the old link is dead');
  assert.equal((await preview(resent.body.inviteUrl.replace('#/invite/', ''))).status, 200, 'the new link works');
});

test('revoking ends the link and deactivates the account; a revoked link can be resent to bring it back', async () => {
  const made = await invite();
  const revoked = await request('POST', `/api/invitations/${made.invitation.id}/revoke`, { session: admin });
  assert.equal(revoked.status, 200);
  assert.equal(revoked.body.invitation.status, 'revoked');
  assert.equal(dbHandle().prepare('SELECT active FROM users WHERE id = ?').get(made.user.id).active, 0);
  assert.equal((await preview(made.token)).status, 404);
  assert.equal((await accept(made.token, NEW_PASSWORD)).status, 404);
  const again = await request('POST', `/api/invitations/${made.invitation.id}/revoke`, { session: admin });
  assert.equal(again.status, 409, 'a revoked invitation cannot be revoked again');
  const back = await request('POST', `/api/invitations/${made.invitation.id}/resend`, { session: admin });
  assert.equal(back.status, 200);
  assert.equal(dbHandle().prepare('SELECT active FROM users WHERE id = ?').get(made.user.id).active, 1);
  assert.equal((await accept(back.body.inviteUrl.replace('#/invite/', ''), NEW_PASSWORD)).status, 200);
});

test('an accepted invitation cannot be resent or revoked, and a deactivated account cannot accept', async () => {
  const made = await invite();
  await accept(made.token, NEW_PASSWORD);
  assert.equal((await request('POST', `/api/invitations/${made.invitation.id}/resend`, { session: admin })).status, 409);
  assert.equal((await request('POST', `/api/invitations/${made.invitation.id}/revoke`, { session: admin })).status, 409);
  const other = await invite();
  dbHandle().prepare('UPDATE users SET active = 0 WHERE id = ?').run(other.user.id);
  assert.equal((await preview(other.token)).status, 404, 'a deactivated account is not invited');
});

test('one pending invitation per person, and a username can only be used once', async () => {
  const made = await invite();
  const dup = await request('POST', '/api/invitations', {
    session: admin, body: { username: made.username, fullName: 'Again', email: 'again@example.com', role: 'staff', permissionTemplate: 'support_engineer' },
  });
  assert.equal(dup.status, 409);
});

test('an invitation for a client needs an organisation of this tenant', async () => {
  await setup();
  const name = uniq('client');
  const none = await request('POST', '/api/invitations', { session: admin, body: { username: name, fullName: 'Client Person', email: `${name}@example.com`, role: 'client' } });
  assert.equal(none.status, 400);
  const ok = await request('POST', '/api/invitations', { session: admin, body: { username: name, fullName: 'Client Person', email: `${name}@example.com`, role: 'client', orgId: nb } });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  assert.equal(dbHandle().prepare('SELECT org_id FROM users WHERE id = ?').get(ok.body.user.id).org_id, nb);
});

test('invitations are tenant-scoped: another tenant\'s invitation cannot be resent, revoked or listed', async () => {
  const db = dbHandle();
  const other = newTenantId();
  const at = now();
  db.prepare("INSERT INTO tenants (id, slug, name, status, created_at) VALUES (?,?,?,'active',?)").run(other, uniq('iso').toLowerCase(), 'Iso Other', at);
  const foreignUser = Number(db.prepare("INSERT INTO users (username, full_name, email, role, password_hash, must_change_password, active, created_at, updated_at) VALUES (?,?,?,'staff','x',0,1,?,?)")
    .run(uniq('foreign'), 'Foreign', 'foreign@example.com', at, at).lastInsertRowid);
  db.prepare('INSERT INTO tenant_memberships (user_id, tenant_id, status, created_at) VALUES (?,?,\'active\',?)').run(foreignUser, other, at);
  const foreignInvite = Number(db.prepare("INSERT INTO user_invitations (tenant_id, user_id, token_hash, status, expires_at, created_at, last_sent_at, sent_count) VALUES (?,?,?,'pending',?,?,?,1)")
    .run(other, foreignUser, sha256('foreign-token-value-0123456789'), '2999-01-01T00:00:00.000Z', at, at).lastInsertRowid);
  await setup();
  assert.equal((await request('POST', `/api/invitations/${foreignInvite}/resend`, { session: admin })).status, 404);
  assert.equal((await request('POST', `/api/invitations/${foreignInvite}/revoke`, { session: admin })).status, 404);
  const list = await request('GET', '/api/invitations?status=all', { session: admin });
  assert.ok(!list.body.items.some((i) => i.id === foreignInvite));
});

test('only the administrator creates, lists, resends or revokes invitations; the link pages are public', async () => {
  await setup();
  const made = await invite();
  for (const user of ['lead', 'support1', 'client.nb1']) {
    const session = await as(user);
    assert.equal((await request('POST', '/api/invitations', { session, body: { username: uniq('x'), fullName: 'X Y', email: 'x@example.com', role: 'staff', permissionTemplate: 'support_engineer' } })).status, 403, `${user} must not invite`);
    assert.equal((await request('GET', '/api/invitations', { session })).status, 403);
    assert.equal((await request('POST', `/api/invitations/${made.invitation.id}/revoke`, { session })).status, 403);
  }
  assert.equal((await request('GET', '/api/invitations')).status, 401);
  // Preview and accept need no session.
  assert.equal((await preview(made.token)).status, 200);
});

test('the invitation steps are written to the audit trail, with the person who acted', async () => {
  const made = await invite();
  await accept(made.token, NEW_PASSWORD);
  const rows = dbHandle().prepare("SELECT action, actor_name FROM audit_log WHERE entity = 'invitation' AND entity_id = ? ORDER BY id").all(String(made.invitation.id));
  assert.deepEqual(rows.map((r) => r.action), ['invitation.create', 'invitation.accept']);
  const adminName = dbHandle().prepare('SELECT full_name FROM users WHERE username = ?').get('admin').full_name;
  assert.equal(rows[0].actor_name, adminName, 'the invitation was created by the administrator');
  assert.equal(rows[1].actor_name, 'Anonymous');
});
