'use strict';
// One-time role and team migration for databases created before neutral roles.
//   users.role: the team-named values (support, product, advisory, implementation) become 'staff'. Their
//     permission template is not changed: it is already held in user_roles, so what each person may do stays the same.
//   issues.responsible_team: becomes nullable, and the old empty-string "unassigned" value becomes NULL.
// Each table is rebuilt only while its stored definition still has the old constraint, so running this again does nothing.
const { rebuildTable, storedDdl } = require('./rebuild');

const TEAM_NAMED_ROLES = ['support', 'product', 'advisory', 'implementation'];
const OLD_ROLE_CHECK = "CHECK (role IN ('administrator','team_lead','support','product','advisory','implementation','client'))";
const NEW_ROLE_CHECK = "CHECK (role IN ('administrator','team_lead','staff','client'))";
const OLD_TEAM_COLUMN = 'responsible_team    TEXT NOT NULL';
const NEW_TEAM_COLUMN = 'responsible_team    TEXT';

function storedSql(db, table) {
  return db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table).sql;
}

function migrateRoles(db) {
  if (storedSql(db, 'users').includes(OLD_ROLE_CHECK)) {
    const teamNamed = TEAM_NAMED_ROLES.map((r) => `'${r}'`).join(',');
    rebuildTable(db, 'users', {
      create: storedDdl(db, 'users', { replace: [[OLD_ROLE_CHECK, NEW_ROLE_CHECK]] }),
      select: { role: `CASE WHEN role IN (${teamNamed}) THEN 'staff' ELSE role END` },
    });
  }
  if (storedSql(db, 'issues').includes(OLD_TEAM_COLUMN)) {
    rebuildTable(db, 'issues', {
      create: storedDdl(db, 'issues', { replace: [[OLD_TEAM_COLUMN, NEW_TEAM_COLUMN]] }),
      select: { responsible_team: "NULLIF(responsible_team, '')" },
    });
  }
}

module.exports = { migrateRoles, TEAM_NAMED_ROLES };
