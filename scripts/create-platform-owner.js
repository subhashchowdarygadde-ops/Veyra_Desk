'use strict';
// Creates the first platform owner account. Platform accounts are separate from tenant users.
//   npm run create-platform-owner -- <username> "<Full name>" <email>
// A random temporary password is printed once; the owner must change it at first sign-in.
const config = require('../server/config/settings');
const { openDatabase } = require('../server/db/database');
const { hashPassword, randomPassword, passwordPolicyError } = require('../server/auth/security');
const { recordPlatformEvent } = require('../server/services/platform-audit');
const D = require('../server/lib/domain');

const [username, fullName, email] = process.argv.slice(2);
if (!username || !fullName || !email) {
  console.error('Usage: npm run create-platform-owner -- <username> "<Full name>" <email>');
  process.exit(1);
}
if (!/^[a-zA-Z0-9._-]{3,40}$/.test(username)) {
  console.error('Username may contain only letters, numbers, dots, dashes and underscores (3-40 characters).');
  process.exit(1);
}

const db = openDatabase(config.dbFile);
if (db.prepare('SELECT 1 FROM platform_accounts WHERE username = ?').get(username) || db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) {
  console.error(`The username "${username}" is already in use.`);
  process.exit(1);
}
const temp = randomPassword();
if (passwordPolicyError(temp, username)) throw new Error('Generated password failed policy; retry.');
const now = D.nowIso();
const id = Number(db.prepare(
  "INSERT INTO platform_accounts (username, full_name, email, platform_role, password_hash, must_change_password, active, created_at, updated_at) VALUES (?,?,?,'owner',?,1,1,?,?)"
).run(username, fullName, email, hashPassword(temp), now, now).lastInsertRowid);
recordPlatformEvent(db, { actorId: null, action: 'platform.account_create', entity: 'platform_account', entityId: id, detail: { username, platformRole: 'owner', via: 'create-platform-owner' } });
console.log(`Created platform owner "${username}". Temporary password (shown once): ${temp}`);
