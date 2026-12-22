'use strict';
// Invitation links for new accounts. An administrator creates the account and an invitation; the person opens the
// link and sets their own password. The link is shown to the administrator once: only its SHA-256 hash is stored.
// Rules: a person has at most one pending invitation; links expire after 7 days; accepting or revoking ends the
// link; resending issues a new link and invalidates the old one. The account stays unusable until accepted.
const SEC = require('../auth/security');
const D = require('../lib/domain');
const { bad } = require('../lib/input');
const { HttpError } = require('../lib/http');
const { transaction } = require('../db/database');
const { createAccount } = require('./accounts');
const { assertWithinLimit, usage } = require('./entitlements');
const { audit } = require('./actions');

const TTL_MS = 7 * 24 * 60 * 60 * 1000;
const STATUSES = ['all', 'pending', 'expired', 'accepted', 'revoked'];
const LIST_LIMIT = 200;

const linkFor = (token) => `#/invite/${token}`;
const expiryFrom = (at) => new Date(Date.parse(at) + TTL_MS).toISOString();

// A pending link past its expiry is shown as expired. The stored status stays "pending" until it is revoked.
function statusOf(row, now = D.nowIso()) {
  if (row.status === 'pending' && row.expires_at <= now) return 'expired';
  return row.status;
}

function view(row) {
  return {
    id: row.id,
    userId: row.user_id,
    username: row.username,
    fullName: row.full_name,
    email: row.email,
    role: row.role,
    roleLabel: D.ROLE_LABELS[row.role],
    status: statusOf(row),
    sentAt: row.last_sent_at,
    sentCount: row.sent_count,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
    resolvedAt: row.resolved_at,
  };
}

const SELECT_VIEW = `SELECT i.*, u.username, u.full_name, u.email, u.role
                       FROM user_invitations i JOIN users u ON u.id = i.user_id`;

function newLink(at) {
  const token = SEC.randomToken(32);
  return { token, hash: SEC.sha256(token), expires: expiryFrom(at) };
}

// Issues the invitation for an account that already exists. The caller holds the transaction, so the account and
// its link are committed together (bulk onboarding relies on this).
function issueInvitation(db, { tenantId, actor, ip, at }, userId) {
  const link = newLink(at);
  const r = db.prepare(
    `INSERT INTO user_invitations (tenant_id, user_id, token_hash, status, expires_at, created_by, created_at, last_sent_at, sent_count)
     VALUES (?, ?, ?, 'pending', ?, ?, ?, ?, 1)`
  ).run(tenantId, userId, link.hash, link.expires, actor ? actor.id : null, at, at);
  audit(db, { actor, action: 'invitation.create', entity: 'invitation', entityId: r.lastInsertRowid, detail: { userId }, ip });
  const row = db.prepare(`${SELECT_VIEW} WHERE i.id = ?`).get(r.lastInsertRowid);
  return { invitation: view(row), inviteUrl: linkFor(link.token) };
}

// Creates the account and its invitation in one transaction, so an account never exists without its link.
function createInvitation(db, ctx, body) {
  return transaction(db, () => {
    const created = createAccount(db, ctx, body, 'invitation');
    const issued = issueInvitation(db, ctx, created.user.id);
    return { ...issued, user: created.user };
  });
}

function findForTenant(db, tenantId, id) {
  const row = db.prepare(`${SELECT_VIEW} WHERE i.id = ? AND i.tenant_id = ?`).get(id, tenantId);
  if (!row) throw new HttpError(404, 'That invitation was not found.');
  return row;
}

// Issues a new link. Also used to bring back a revoked invitation, which reactivates the account.
function resendInvitation(db, { tenantId, actor, ip, at }, id) {
  const row = findForTenant(db, tenantId, id);
  if (row.status === 'accepted') throw new HttpError(409, 'This person has already accepted the invitation.');
  return transaction(db, () => {
    const link = newLink(at);
    db.prepare(
      `UPDATE user_invitations SET status = 'pending', token_hash = ?, expires_at = ?, last_sent_at = ?, sent_count = sent_count + 1, resolved_at = NULL WHERE id = ?`
    ).run(link.hash, link.expires, at, row.id);
    if (row.status === 'revoked') db.prepare('UPDATE users SET active = 1, updated_at = ? WHERE id = ?').run(at, row.user_id);
    audit(db, { actor, action: 'invitation.resend', entity: 'invitation', entityId: row.id, detail: { userId: row.user_id }, ip });
    return { invitation: view(db.prepare(`${SELECT_VIEW} WHERE i.id = ?`).get(row.id)), inviteUrl: linkFor(link.token) };
  });
}

// Ends a pending invitation. The account is deactivated so it cannot be used even if the link leaks.
function revokeInvitation(db, { tenantId, actor, ip, at }, id) {
  const row = findForTenant(db, tenantId, id);
  if (row.status !== 'pending') throw new HttpError(409, 'Only a pending invitation can be revoked.');
  transaction(db, () => {
    db.prepare("UPDATE user_invitations SET status = 'revoked', resolved_at = ?, token_hash = 'used-' || id WHERE id = ?").run(at, row.id);
    db.prepare('UPDATE users SET active = 0, updated_at = ? WHERE id = ?').run(at, row.user_id);
    audit(db, { actor, action: 'invitation.revoke', entity: 'invitation', entityId: row.id, detail: { userId: row.user_id }, ip });
  });
  return { invitation: view(db.prepare(`${SELECT_VIEW} WHERE i.id = ?`).get(row.id)) };
}

function listInvitations(db, tenantId, status = 'all') {
  if (!STATUSES.includes(status)) throw bad('Choose a valid status.');
  const now = D.nowIso();
  const where = {
    all: '',
    pending: "AND i.status = 'pending' AND i.expires_at > ?",
    expired: "AND i.status = 'pending' AND i.expires_at <= ?",
    accepted: "AND i.status = 'accepted'",
    revoked: "AND i.status = 'revoked'",
  }[status];
  const args = where.includes('?') ? [tenantId, now] : [tenantId];
  const rows = db.prepare(`${SELECT_VIEW} WHERE i.tenant_id = ? ${where} ORDER BY i.id DESC LIMIT ?`).all(...args, LIST_LIMIT);
  const counts = db.prepare(
    `SELECT SUM(CASE WHEN status = 'pending' AND expires_at > ? THEN 1 ELSE 0 END) AS pending,
            SUM(CASE WHEN status = 'pending' AND expires_at <= ? THEN 1 ELSE 0 END) AS expired,
            SUM(CASE WHEN status = 'accepted' THEN 1 ELSE 0 END) AS accepted,
            SUM(CASE WHEN status = 'revoked' THEN 1 ELSE 0 END) AS revoked
       FROM user_invitations WHERE tenant_id = ?`
  ).get(now, now, tenantId);
  return { items: rows.map(view), counts: { pending: counts.pending || 0, expired: counts.expired || 0, accepted: counts.accepted || 0, revoked: counts.revoked || 0 } };
}

// A valid link: pending, not expired, and the account is still active. Anything else is "no longer valid",
// with no detail, so a link cannot be used to probe which accounts exist.
const INVALID = 'This invitation link is no longer valid. Ask your administrator for a new one.';
function liveInvitationByToken(db, token) {
  if (typeof token !== 'string' || token.length < 20 || token.length > 200) throw new HttpError(404, INVALID);
  const row = db.prepare(
    `SELECT i.*, u.username, u.full_name, u.email, u.role, u.active, t.name AS tenant_name
       FROM user_invitations i JOIN users u ON u.id = i.user_id JOIN tenants t ON t.id = i.tenant_id
      WHERE i.token_hash = ?`
  ).get(SEC.sha256(token));
  if (!row || row.status !== 'pending' || row.expires_at <= D.nowIso() || !row.active) throw new HttpError(404, INVALID);
  return row;
}

// What the accept page shows before the person sets a password.
function previewInvitation(db, token) {
  const row = liveInvitationByToken(db, token);
  return { tenantName: row.tenant_name, fullName: row.full_name, username: row.username, email: row.email, expiresAt: row.expires_at };
}

// Sets the person's own password and ends the invitation. The check and the write share one transaction, so two
// submissions of the same link cannot both succeed.
function acceptInvitation(db, token, password) {
  return transaction(db, () => {
    const row = liveInvitationByToken(db, token);
    const problem = SEC.passwordPolicyError(password, row.username);
    if (problem) throw bad(problem);
    const at = D.nowIso();
    db.prepare('UPDATE users SET password_hash = ?, must_change_password = 0, updated_at = ? WHERE id = ?').run(SEC.hashPassword(password), at, row.user_id);
    // The link is spent: its stored hash is replaced, so the same link can never be used again.
    db.prepare("UPDATE user_invitations SET status = 'accepted', resolved_at = ?, token_hash = 'used-' || id WHERE id = ?").run(at, row.id);
    // The account takes its seat now. Checked after the status change, inside this transaction, so two
    // acceptances racing for the last seat cannot both succeed: the second sees the first and is refused.
    assertWithinLimit(db, row.tenant_id, 'users.max', usage(db, row.tenant_id).users, 'active users');
    audit(db, { actor: null, action: 'invitation.accept', entity: 'invitation', entityId: row.id, detail: { userId: row.user_id, username: row.username } });
    return { username: row.username };
  });
}

module.exports = { createInvitation, issueInvitation, resendInvitation, revokeInvitation, listInvitations, previewInvitation, acceptInvitation, statusOf, TTL_MS };
