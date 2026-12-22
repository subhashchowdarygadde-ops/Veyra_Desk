'use strict';
// Guard for commands that write demo data into a database or delete all of its data.
//
// A target is accepted only when every check passes, in this order:
//   1. It is not the live database, by resolved path (symlinks and case included).
//   2. It is not inside the live data folder, under any file name.
//   3. The environment carries the explicit confirmation phrase.
//   4. Its folder holds a marker file that says it is disposable.
//   5. If the file already exists, it holds no pilot markers (the B-One tenant or a
//      legacy seed run). The file is opened read-only, and only after checks 1-4.
// The checks run before the database is opened for writing, so a refused command
// leaves the file untouched.
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const CONFIRM_PHRASE = 'yes-destroy-this-disposable-database';
const MARKER_NAME = 'VEYRA_DISPOSABLE_DATABASE';
const MARKER_TEXT = 'disposable-test-database';
const PILOT_TENANT_SLUG = 'b-one';

class GuardError extends Error {
  constructor(message) {
    super(message);
    this.name = 'GuardError';
    this.code = 'DESTRUCTIVE_SEED_REFUSED';
  }
}

function canonical(file) {
  const absolute = path.resolve(file);
  let real = absolute;
  try {
    real = fs.realpathSync.native(absolute);
  } catch {
    // The file does not exist yet; the resolved path is the best available answer.
  }
  return process.platform === 'win32' ? real.toLowerCase() : real;
}

function isInside(child, parent) {
  const rel = path.relative(parent, child);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function hasTable(db, name) {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
}

function assertNoPilotData(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    if (hasTable(db, 'legacy_seed_runs') && db.prepare('SELECT COUNT(*) AS n FROM legacy_seed_runs').get().n > 0) {
      throw new GuardError('Refused: this database records a legacy pilot seed run. It holds pilot data.');
    }
    if (hasTable(db, 'tenants')
      && db.prepare('SELECT COUNT(*) AS n FROM tenants WHERE slug = ?').get(PILOT_TENANT_SLUG).n > 0) {
      throw new GuardError('Refused: this database holds the B-One pilot tenant. It holds pilot data.');
    }
  } finally {
    db.close();
  }
}

// Throws GuardError unless dbFile is an explicit, disposable target.
// liveDbFile is the production database (the default location under the project's data folder).
function assertDisposableSeedTarget({ dbFile, liveDbFile, env = process.env }) {
  const target = canonical(dbFile);
  const live = canonical(liveDbFile);
  if (target === live) {
    throw new GuardError(`Refused: ${dbFile} is the live database. Destructive seeding never runs against it.`);
  }
  if (isInside(target, path.dirname(live))) {
    throw new GuardError('Refused: the target is inside the live data folder. Point DATA_DIR at a separate, disposable folder.');
  }
  if (env.VEYRA_DESTRUCTIVE_SEED !== CONFIRM_PHRASE) {
    throw new GuardError(`Refused: set VEYRA_DESTRUCTIVE_SEED=${CONFIRM_PHRASE} to confirm this target is disposable.`);
  }
  let marker = null;
  try {
    marker = fs.readFileSync(path.join(path.dirname(target), MARKER_NAME), 'utf8').trim();
  } catch {
    // No marker file.
  }
  if (marker !== MARKER_TEXT) {
    throw new GuardError(`Refused: the folder has no ${MARKER_NAME} marker file containing "${MARKER_TEXT}".`);
  }
  if (fs.existsSync(target)) assertNoPilotData(target);
}

module.exports = {
  assertDisposableSeedTarget,
  GuardError,
  CONFIRM_PHRASE,
  MARKER_NAME,
  MARKER_TEXT,
};
