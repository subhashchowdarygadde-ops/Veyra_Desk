'use strict';
// Changes the definition of a table that other tables refer to. SQLite cannot alter most constraints in place,
// so the table is copied into a replacement and swapped in (the 12-step procedure from the SQLite documentation):
//   - foreign keys are switched off for the swap (this must happen outside a transaction);
//   - every trigger and view is saved, dropped and recreated, so none refers to a missing table;
//   - the row count is checked before the change is committed.
// Callers pass the new CREATE statement (for the replacement name), expressions that replace a copied column
// (select), and expressions for columns that exist only in the new table (add).

function rebuildTable(db, table, { create, select = {}, add = {} }) {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  const target = [...columns, ...Object.keys(add)];
  const copy = [...columns.map((c) => select[c] ?? c), ...Object.values(add)].join(', ');
  const before = db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
  const objects = db.prepare("SELECT type, name, sql FROM sqlite_master WHERE type IN ('trigger', 'view') AND sql IS NOT NULL").all();
  db.exec('PRAGMA foreign_keys = OFF;');
  try {
    db.exec('BEGIN IMMEDIATE;');
    for (const o of objects) db.exec(`DROP ${o.type.toUpperCase()} IF EXISTS ${o.name};`);
    db.exec(create(`${table}_new`));
    db.exec(`INSERT INTO ${table}_new (${target.join(', ')}) SELECT ${copy} FROM ${table};`);
    db.exec(`DROP TABLE ${table};`);
    db.exec(`ALTER TABLE ${table}_new RENAME TO ${table};`);
    for (const o of objects) db.exec(`${o.sql};`);
    const after = db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
    if (after !== before) throw new Error(`Rebuilding ${table} changed its row count (${before} -> ${after}).`);
    db.exec('COMMIT;');
  } catch (err) {
    if (db.isTransaction) db.exec('ROLLBACK;');
    throw err;
  } finally {
    db.exec('PRAGMA foreign_keys = ON;');
  }
}

// The stored CREATE statement of a table, with its name replaced. Used to rebuild a table from its own
// definition, changing only the constraint being migrated.
function storedDdl(db, table, { replace }) {
  const row = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);
  if (!row) throw new Error(`No table ${table}.`);
  let sql = row.sql;
  for (const [oldText, newText] of replace) {
    if (sql.split(oldText).length !== 2) throw new Error(`${table}: expected the stored definition to contain one copy of: ${oldText}`);
    sql = sql.split(oldText).join(newText);
  }
  return (name) => sql.replace(/^CREATE TABLE\s+\S+/, `CREATE TABLE ${name}`);
}

module.exports = { rebuildTable, storedDdl };
