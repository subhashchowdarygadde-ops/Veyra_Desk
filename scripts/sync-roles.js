'use strict';
// Applies the role templates in config/roles.js to the template roles in the database.
// Only this command changes existing template roles, so an edited template never changes a role silently.
// Custom roles are never touched. See docs/RBAC_DESIGN.md §5.
//   npm run sync-roles
const config = require('../server/config/settings');
const { openDatabase, transaction } = require('../server/db/database');
const { syncTemplateRoles } = require('../server/db/rbac');

const db = openDatabase(config.dbFile);
const changes = transaction(db, () => syncTemplateRoles(db, new Date().toISOString()));
if (!changes.length) {
  console.log('Template roles already match config/roles.js. Nothing changed.');
} else {
  for (const c of changes) {
    const detail = [...c.added.map((p) => `+${p}`), ...c.removed.map((p) => `-${p}`)].join(', ');
    console.log(`${c.key}: ${detail}`);
  }
  console.log(`Updated ${changes.length} template role(s). Changes are recorded in role_history.`);
}
db.close();
