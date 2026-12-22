'use strict';
// Guided "add a user" for one person: details, role, organisation access, team memberships, review, then creation.
// It reuses the bulk-onboarding services rather than re-implementing them: createAccount (validation, RBAC sync,
// audit), grantOrgAccess (organisation access), addMember (team rules), issueInvitation (single-use link).
// review() never writes. create() performs every write in one transaction; the invitation email is sent by the
// caller after the commit, so a mail failure never undoes the account.
const { createAccount, validateAccount, USERNAME_UNAVAILABLE } = require('./accounts');
const { grantOrgAccess } = require('../auth/access');
const { addMember } = require('./memberships');
const { issueInvitation } = require('./invitations');
const { seatsFor } = require('./entitlements');
const { audit } = require('./actions');
const { transaction } = require('../db/database');
const { bad, toInt } = require('../lib/input');
const { HttpError } = require('../lib/http');

const ROLE_LABELS = { administrator: 'Administrator', team_lead: 'Team Lead', staff: 'Staff', client: 'Client User' };

// Parses a list of ids from the request. Any value that is not a positive integer is refused, not dropped.
function idList(value, label) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw bad(`${label} must be a list.`);
  const ids = value.map((v) => toInt(v));
  if (ids.some((id) => !id)) throw bad(`Choose ${label.toLowerCase()} from the list.`);
  if (new Set(ids).size !== ids.length) throw bad(`Each ${label.toLowerCase().replace(/s$/, '')} can be chosen only once.`);
  return ids;
}

// Checks everything the wizard lets the administrator choose and returns names for the review step.
function checkChoices(db, tenantId, body, role) {
  const orgIds = role === 'staff' ? idList(body.orgIds, 'Organisations') : [];
  const teamIds = role === 'client' ? [] : idList(body.teamIds, 'Teams');
  if (role === 'client' && Array.isArray(body.teamIds) && body.teamIds.length) throw bad('Client users cannot be team members.');

  const orgs = orgIds.map((id) => {
    const org = db.prepare('SELECT id, name FROM organisations WHERE id = ? AND tenant_id = ?').get(id, tenantId);
    if (!org) throw bad('Choose an organisation of this workspace.');
    return { id: org.id, name: org.name };
  });
  const teams = teamIds.map((id, index) => {
    const team = db.prepare('SELECT id, name, active FROM teams WHERE id = ? AND tenant_id = ?').get(id, tenantId);
    if (!team) throw bad('Choose a team of this workspace.');
    if (!team.active) throw bad(`The team ${team.name} is archived and cannot receive members.`);
    return { id: team.id, name: team.name, primary: index === 0 };
  });
  return { orgs, teams };
}

// Usernames are unique system-wide and refused with a generic message. Email uniqueness (this workspace only) is
// enforced by validateAccount, which every account path shares.
function checkDuplicates(db, tenantId, v) {
  if (db.prepare('SELECT 1 FROM users WHERE username = ? COLLATE NOCASE').get(v.username)) {
    throw new HttpError(409, USERNAME_UNAVAILABLE);
  }
}

// Everything the review step shows, computed without writing anything.
function review(db, ctx, body) {
  const b = body || {};
  const tenantId = ctx.tenantId;
  const v = validateAccount(db, tenantId, b);
  checkDuplicates(db, tenantId, v);
  const { orgs, teams } = checkChoices(db, tenantId, b, v.role);
  const seats = seatsFor(db, tenantId);

  const warnings = [];
  if (v.role === 'staff' && orgs.length === 0) warnings.push('No organisation is selected. This person will not see any client organisation until access is granted.');
  if (v.role === 'staff' && teams.length === 0) warnings.push('No team is selected. Team membership is not needed for access, but ticket assignment uses teams.');
  if (seats.remaining <= 0) warnings.push('No seat is free. The invitation can be sent, but it cannot be accepted until a seat is free.');

  const summary = {
    fullName: v.fullName,
    username: v.username,
    email: v.email,
    role: v.role,
    roleLabel: ROLE_LABELS[v.role] || v.role,
    permissionTemplate: v.staffTemplate,
    employeeId: v.employeeId,
    jobTitle: v.jobTitle,
    client: v.role === 'client' ? db.prepare('SELECT id, name FROM organisations WHERE id = ?').get(v.orgId) : null,
    organisations: orgs,
    teams,
    seats,
  };
  return { summary, warnings };
}

// Creates the account, access, memberships and the invitation in one transaction. Returns the result for the
// invitation email; the caller sends it after this returns.
function createGuided(db, ctx, body) {
  const b = body || {};
  return transaction(db, () => {
    const { summary } = review(db, ctx, b);
    const made = createAccount(db, ctx, b, 'invitation');
    const userId = made.user.id;
    if (summary.organisations.length) grantOrgAccess(db, userId, summary.organisations.map((o) => o.id));
    for (const t of summary.teams) addMember(db, ctx, t.id, userId, { primary: t.primary, reason: 'Guided onboarding' });
    const issued = issueInvitation(db, ctx, userId);
    audit(db, {
      actor: ctx.actor,
      action: 'user.guided_onboard',
      entity: 'user',
      entityId: userId,
      detail: { role: summary.role, organisations: summary.organisations.length, teams: summary.teams.length },
      ip: ctx.ip,
      tenantId: ctx.tenantId,
    });
    return { user: made.user, invitation: issued.invitation, inviteUrl: issued.inviteUrl, organisations: summary.organisations.length, teams: summary.teams.length };
  });
}

module.exports = { review, createGuided, ROLE_LABELS };
