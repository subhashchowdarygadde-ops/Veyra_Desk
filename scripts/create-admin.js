'use strict';
// Creates the first administrator in a real (non-demo) deployment.
//   npm run create-admin -- <username> "<Full name>" <email>
// A random temporary password is printed once; the administrator must change it at first sign-in.
// Nothing secret is passed on the command line, so it does not end up in shell history.
const config = require('../server/config/settings');
const { openDatabase, transaction } = require('../server/db/database');
const { defaultTenantId } = require('../server/db/tenancy');
const { syncUserRbac } = require('../server/db/rbac');
const { hashPassword, randomPassword, passwordPolicyError } = require('../server/auth/security');
const S = require('../server/services/actions');
const D = require('../server/lib/domain');

const [username, fullName, email] = process.argv.slice(2);
if (!username || !fullName || !email) {
  console.error('Usage: npm run create-admin -- <username> "<Full name>" <email>');
  process.exit(1);
}
if (!/^[a-zA-Z0-9._-]{3,40}$/.test(username)) {
  console.error('Username may contain only letters, numbers, dots, dashes and underscores (3-40 characters).');
  process.exit(1);
}

const db = openDatabase(config.dbFile);
if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) {
  console.error(`The username "${username}" already exists.`);
  process.exit(1);
}
const temp = randomPassword();
if (passwordPolicyError(temp, username)) throw new Error('Generated password failed policy; retry.');
const now = D.nowIso();
transaction(db, () => {
  const info = db.prepare(
    `INSERT INTO users (username, full_name, email, org_id, role, password_hash, must_change_password, active, created_at, updated_at)
     VALUES (?,?,?,NULL,'administrator',?,1,1,?,?)`
  ).run(username, fullName, email, hashPassword(temp), now, now);
  db.prepare(`INSERT INTO tenant_memberships (user_id, tenant_id, status, created_at) VALUES (?,?,'active',?)`).run(Number(info.lastInsertRowid), defaultTenantId(db), now);
  syncUserRbac(db, Number(info.lastInsertRowid), now);
  S.audit(db, { actor: null, action: 'user.create', entity: 'user', entityId: info.lastInsertRowid, detail: { username, role: 'administrator', via: 'create-admin' } });
});
console.log(`Administrator "${username}" created.`);
console.log(`Temporary password (shown once): ${temp}`);
console.log('The administrator must change this password at first sign-in.');
db.close();
