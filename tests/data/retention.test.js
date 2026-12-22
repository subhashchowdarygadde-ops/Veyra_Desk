'use strict';
// Automatic retention: import row data goes after 30 days; invitation links stop working when accepted, revoked or
// expired. Accounts, memberships and tickets are never removed. Runs on a temporary database.
//   node --test tests/data/retention.test.js
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDatabase } = require('../../server/db/database');
const { defaultTenantId } = require('../../server/db/tenancy');
const { seedDemo } = require('../../server/seed');
const { createInvitation, acceptInvitation } = require('../../server/services/invitations');
const { runRetention, REMOVED_FILENAME } = require('../../server/services/retention');
const { HttpError } = require('../../server/lib/http');
const { sha256 } = require('../../server/auth/security');

const DAY = 24 * 60 * 60 * 1000;
const daysAgo = (n) => new Date(Date.now() - n * DAY).toISOString();

function freshDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'veyra-retention-'));
  const db = openDatabase(path.join(dir, 'tracker.db'));
  seedDemo(db);
  return db;
}

function importJob(db, { tenantId, createdAt, status = 'completed', filename = 'staff-list-jane-doe.csv' }) {
  const org = db.prepare('SELECT id FROM organisations WHERE tenant_id = ? LIMIT 1').get(tenantId);
  const r = db.prepare(`INSERT INTO import_jobs (tenant_id, organisation_id, filename, kind, status, created_by_name, created_at, updated_at)
                        VALUES (?, ?, ?, 'csv', ?, 'Administrator', ?, ?)`).run(tenantId, org.id, filename, status, createdAt, createdAt);
  return Number(r.lastInsertRowid);
}

function importRow(db, jobId, rowNo, { username = 'jane.doe', userId = null, classification = 'new', result = 'created' } = {}) {
  db.prepare(`INSERT INTO import_rows (job_id, row_no, raw, data, username, classification, messages, result, user_id, error)
              VALUES (?, ?, 'Jane Doe,jane@example.com', '{"fullName":"Jane Doe"}', ?, ?, '["Jane Doe is new"]', ?, ?, 'Jane Doe failed')`)
    .run(jobId, rowNo, username, classification, result, userId);
}

function counts(db) {
  const n = (sql) => db.prepare(sql).get().n;
  return {
    users: n('SELECT COUNT(*) AS n FROM users'),
    memberships: n('SELECT COUNT(*) AS n FROM tenant_memberships'),
    issues: n('SELECT COUNT(*) AS n FROM issues'),
    comments: n('SELECT COUNT(*) AS n FROM comments'),
    teams: n('SELECT COUNT(*) AS n FROM teams'),
    audit: n('SELECT COUNT(*) AS n FROM audit_log'),
  };
}

test('import rows older than 30 days lose their personal data; the history and the linked account remain', () => {
  const db = freshDb();
  const tenantId = defaultTenantId(db);
  const user = db.prepare('SELECT id FROM users LIMIT 1').get();
  const old = importJob(db, { tenantId, createdAt: daysAgo(40) });
  importRow(db, old, 1, { userId: user.id });
  importRow(db, old, 2, { classification: 'invalid', result: 'skipped' });
  const before = counts(db);

  runRetention(db);

  const job = db.prepare('SELECT filename, status, total_rows FROM import_jobs WHERE id = ?').get(old);
  assert.equal(job.filename, REMOVED_FILENAME, 'the file name can contain personal details, so it is removed too');
  const rows = db.prepare('SELECT * FROM import_rows WHERE job_id = ? ORDER BY row_no').all(old);
  assert.equal(rows.length, 2, 'row numbers and outcomes stay');
  for (const r of rows) {
    assert.equal(r.raw, '{}');
    assert.equal(r.data, '{}');
    assert.equal(r.username, null);
    assert.equal(r.messages, '[]');
    assert.equal(r.error, null);
  }
  assert.equal(rows[0].user_id, user.id, 'the link to the account is kept; the account itself is governed by account retention');
  assert.equal(rows[0].result, 'created');
  assert.equal(rows[1].classification, 'invalid');
  const after = counts(db);
  assert.equal(after.users, before.users, 'no user is deleted');
  assert.equal(after.memberships, before.memberships, 'no membership is deleted');
  assert.equal(after.issues, before.issues, 'no ticket is deleted');
  assert.equal(after.teams, before.teams, 'no team is deleted');
});

test('recent imports are not touched, and a job still processing is left alone', () => {
  const db = freshDb();
  const tenantId = defaultTenantId(db);
  const recent = importJob(db, { tenantId, createdAt: daysAgo(2), filename: 'recent.csv' });
  importRow(db, recent, 1);
  const busy = importJob(db, { tenantId, createdAt: daysAgo(40), status: 'processing', filename: 'busy.csv' });
  importRow(db, busy, 1);
  runRetention(db);
  assert.equal(db.prepare('SELECT filename FROM import_jobs WHERE id = ?').get(recent).filename, 'recent.csv');
  assert.equal(db.prepare('SELECT username FROM import_rows WHERE job_id = ?').get(recent).username, 'jane.doe');
  assert.equal(db.prepare('SELECT filename FROM import_jobs WHERE id = ?').get(busy).filename, 'busy.csv');
  assert.equal(db.prepare('SELECT username FROM import_rows WHERE job_id = ?').get(busy).username, 'jane.doe');
});

test('an unconfirmed import past the window is cancelled, so nothing can resume from purged data', () => {
  const db = freshDb();
  const tenantId = defaultTenantId(db);
  const stale = importJob(db, { tenantId, createdAt: daysAgo(35), status: 'mapping' });
  importRow(db, stale, 1);
  runRetention(db);
  const job = db.prepare('SELECT status, error FROM import_jobs WHERE id = ?').get(stale);
  assert.equal(job.status, 'cancelled');
  assert.match(job.error, /retention window/);
});

test('invitation links stop working when accepted or revoked, and when they expire; live links are untouched', async () => {
  const db = freshDb();
  const tenantId = defaultTenantId(db);
  const ctx = { tenantId, actor: null, ip: null, at: new Date().toISOString() };
  const accepted = createInvitation(db, ctx, { username: 'ret.accepted', fullName: 'Accepted Person', email: 'a@example.com', role: 'staff', permissionTemplate: 'support_engineer' });
  const revoked = createInvitation(db, ctx, { username: 'ret.revoked', fullName: 'Revoked Person', email: 'r@example.com', role: 'staff', permissionTemplate: 'support_engineer' });
  const expired = createInvitation(db, ctx, { username: 'ret.expired', fullName: 'Expired Person', email: 'e@example.com', role: 'staff', permissionTemplate: 'support_engineer' });
  const live = createInvitation(db, ctx, { username: 'ret.live', fullName: 'Live Person', email: 'l@example.com', role: 'staff', permissionTemplate: 'support_engineer' });
  const tokenOf = (made) => made.inviteUrl.replace('#/invite/', '');
  acceptInvitation(db, tokenOf(accepted), 'Retention-Test-Password-2026');
  db.prepare("UPDATE user_invitations SET status = 'revoked', resolved_at = ? WHERE id = ?").run(ctx.at, revoked.invitation.id);
  db.prepare("UPDATE user_invitations SET expires_at = ? WHERE id = ?").run(daysAgo(1), expired.invitation.id);
  // Links resolved before the immediate purge existed still hold their real hash. The sweep must clear them too.
  db.prepare('UPDATE user_invitations SET token_hash = ? WHERE id = ?').run(sha256(tokenOf(accepted)), accepted.invitation.id);
  db.prepare('UPDATE user_invitations SET token_hash = ? WHERE id = ?').run(sha256(tokenOf(revoked)), revoked.invitation.id);
  const liveHash = db.prepare('SELECT token_hash FROM user_invitations WHERE id = ?').get(live.invitation.id).token_hash;

  const result = runRetention(db);

  assert.equal(result.invitationTokensRemoved, 3, 'the accepted, revoked and expired links are all made unusable');
  assert.match(db.prepare('SELECT token_hash FROM user_invitations WHERE id = ?').get(accepted.invitation.id).token_hash, /^used-/);
  assert.match(db.prepare('SELECT token_hash FROM user_invitations WHERE id = ?').get(revoked.invitation.id).token_hash, /^used-/);
  assert.match(db.prepare('SELECT token_hash FROM user_invitations WHERE id = ?').get(expired.invitation.id).token_hash, /^expired-/);
  assert.equal(db.prepare('SELECT token_hash FROM user_invitations WHERE id = ?').get(live.invitation.id).token_hash, liveHash, 'a live link keeps its hash');
  // The live link still works after the sweep.
  assert.equal(acceptInvitation(db, tokenOf(live), 'Retention-Test-Password-2026').username, 'ret.live');
  // A spent or expired link cannot be used after the sweep either.
  assert.throws(() => acceptInvitation(db, tokenOf(expired), 'Retention-Test-Password-2026'), (err) => err instanceof HttpError && err.status === 404);
});

test('a second sweep changes nothing and writes no audit row; the audit row holds counts only', () => {
  const db = freshDb();
  const tenantId = defaultTenantId(db);
  const old = importJob(db, { tenantId, createdAt: daysAgo(40) });
  importRow(db, old, 1);
  const first = runRetention(db);
  assert.ok(first.importJobsCleared >= 1);
  const auditAfterFirst = db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'retention.run'").get().n;
  assert.ok(auditAfterFirst >= 1, 'the sweep is written to the audit trail');
  const second = runRetention(db);
  assert.deepEqual(second, { importJobsCleared: 0, invitationTokensRemoved: 0, orgImportJobsCleared: 0 });
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'retention.run'").get().n, auditAfterFirst);
  const detail = db.prepare("SELECT detail FROM audit_log WHERE action = 'retention.run' LIMIT 1").get().detail;
  assert.doesNotMatch(detail, /Jane|jane|example\.com/, 'the audit trail never records personal data');
});
