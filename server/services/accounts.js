'use strict';
// Account creation: the one authoritative path for creating a tenant user. The administrator's individual form
// and invitations both call it, so validation, tenant limits, RBAC sync and audit are written once.
// The caller opens the transaction (this module does not), so an invitation can be created in the same commit.
const D = require('../lib/domain');
const SEC = require('../auth/security');
const { str, bad, oneOf, toInt } = require('../lib/input');
const { HttpError } = require('../lib/http');
const { syncUserRbac, assignStaffTemplate } = require('../db/rbac');
const { STAFF_TEMPLATE_KEYS } = require('../auth/permissions');
const { assertWithinLimit, usage } = require('./entitlements');
const { audit } = require('./actions');
const { USER_COLUMNS } = require('./issue-queries');

// Usernames are unique across the whole system. The message is generic: it never says which workspace or account holds the name.
const USERNAME_UNAVAILABLE = 'This username is unavailable.';

// Emails are unique within one workspace only. The check is scoped to this workspace's memberships, so another
// workspace's use of the same address is never revealed. Login and password reset do not use email (login is by
// username, reset is by user id inside the workspace), so one address can safely appear in several workspaces.
function assertEmailAvailable(db, tenantId, email, exceptUserId = null) {
  const hit = db.prepare(`SELECT u.id FROM users u JOIN tenant_memberships m ON m.user_id = u.id
                          WHERE m.tenant_id = ? AND lower(u.email) = lower(?) AND u.id IS NOT ? LIMIT 1`).get(tenantId, email, exceptUserId);
  if (hit) throw new HttpError(409, 'A person with this email already has an account in this workspace. Open their record in the user directory instead.');
}

// Checks the profile fields and returns the normalised values. Throws a 400 with a readable message.
function validateAccount(db, tenantId, b) {
  const username = str(b.username, 'Username', 3, 40);
  if (!/^[a-zA-Z0-9._-]{3,40}$/.test(username)) throw bad('Username may contain only letters, numbers, dots, dashes and underscores.');
  const fullName = str(b.fullName, 'Full name', 2, 120);
  const email = str(b.email, 'Email', 5, 200);
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw bad('Enter a valid email address.');
  assertEmailAvailable(db, tenantId, email);
  const role = oneOf(b.role, D.ROLES, 'Role');
  // Staff hold an explicit permission template; it is never inferred from a team or a role name.
  const staffTemplate = role === 'staff' ? oneOf(b.permissionTemplate, STAFF_TEMPLATE_KEYS, 'Permission template') : null;
  let orgId = null;
  if (role === 'client') {
    orgId = toInt(b.orgId);
    if (!orgId || !db.prepare('SELECT id FROM organisations WHERE id = ? AND tenant_id = ?').get(orgId, tenantId)) throw bad('Client users must belong to an organisation.');
  }
  // Optional employee details. An employee ID is unique within the workspace when it is present.
  const employeeId = b.employeeId ? str(b.employeeId, 'Employee ID', 1, 40) : null;
  const jobTitle = b.jobTitle ? str(b.jobTitle, 'Job title', 1, 120) : null;
  if (employeeId && db.prepare(`SELECT 1 FROM users u JOIN tenant_memberships tm ON tm.user_id = u.id
                              WHERE u.employee_id = ? AND tm.tenant_id = ?`).get(employeeId, tenantId)) {
    throw new HttpError(409, `The employee ID ${employeeId} is already used in this workspace.`);
  }
  return { username, fullName, email, role, staffTemplate, orgId, employeeId, jobTitle };
}

// Creates the account inside the caller's transaction. `credential` is 'temporary' (an administrator-set or
// generated password the person must change) or 'invitation' (no usable password yet; the person sets their own
// through the invitation). Returns the new user id, and the temporary password only in 'temporary' mode.
function createAccount(db, { tenantId, actor, ip, at }, body, credential = 'temporary') {
  const v = validateAccount(db, tenantId, body);
  let temporary = null;
  let hash;
  if (credential === 'invitation') {
    hash = SEC.hashPassword(SEC.randomToken(32));
  } else {
    temporary = body.temporaryPassword ? String(body.temporaryPassword) : SEC.randomPassword();
    const problem = SEC.passwordPolicyError(temporary, v.username);
    if (problem) throw bad(problem);
    hash = SEC.hashPassword(temporary);
  }
  assertWithinLimit(db, tenantId, 'users.max', usage(db, tenantId).users + 1, 'active users');
  let userId;
  try {
    const r = db.prepare(
      `INSERT INTO users (username, full_name, email, org_id, role, password_hash, must_change_password, active, created_at, updated_at, employee_id, job_title, all_orgs)
       VALUES (?,?,?,?,?,?,?,1,?,?,?,?,0)`
    ).run(v.username, v.fullName, v.email, v.orgId, v.role, hash, credential === 'invitation' ? 0 : 1, at, at, v.employeeId, v.jobTitle);
    userId = Number(r.lastInsertRowid);
  } catch (err) {
    if (/UNIQUE/.test(err.message)) throw new HttpError(409, USERNAME_UNAVAILABLE);
    throw err;
  }
  db.prepare("INSERT INTO tenant_memberships (user_id, tenant_id, status, created_at) VALUES (?,?,'active',?)").run(userId, tenantId, at);
  syncUserRbac(db, userId, at);
  if (v.staffTemplate) assignStaffTemplate(db, userId, v.staffTemplate, at);
  audit(db, { actor, action: 'user.create', entity: 'user', entityId: userId, detail: { username: v.username, role: v.role, orgId: v.orgId, permissionTemplate: v.staffTemplate, credential }, ip });
  const row = db.prepare(`SELECT ${USER_COLUMNS} FROM users WHERE id = ?`).get(userId);
  return { user: D.userView(row), temporaryPassword: temporary };
}

module.exports = { createAccount, validateAccount, assertEmailAvailable, USERNAME_UNAVAILABLE };
