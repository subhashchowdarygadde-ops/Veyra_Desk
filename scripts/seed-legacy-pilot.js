#!/usr/bin/env node
'use strict';
// Operator command for the legacy pilot seed. It is NOT run by `npm start`, by the tests, or by the demo seeder.
//
// Dry run (default, writes nothing, opens the file read-only):
//   node scripts/seed-legacy-pilot.js --db <file> --tenant-slug <slug>
//
// Apply (writes; needs every item below):
//   set VEYRA_LEGACY_PILOT_SEED=yes-i-approve-legacy-pilot-seed
//   node scripts/seed-legacy-pilot.js --db <file> --tenant-slug <slug> --apply \
//     --operator <name> --approval <reference> --backup-to <new file> [--live]
//
// --live is required when <file> is the configured live database (config dbFile). Schema migrations run when the
// file is opened for apply; they are a separate approval (docs/DEPLOYMENT.md).
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const { DatabaseSync } = require('node:sqlite');
const config = require('../server/config/settings');
const { openDatabase } = require('../server/db/database');
const L = require('../server/db/legacy-pilot-seed');

function parse(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) throw new Error(`Unexpected argument: ${arg}`);
    const key = arg.slice(2);
    if (['apply', 'live'].includes(key)) out[key] = true;
    else { out[key] = argv[i + 1]; i += 1; }
  }
  return out;
}

function fail(message, code = 2) {
  console.error(message);
  process.exit(code);
}

function show(label, value) {
  console.log(`${label}: ${Array.isArray(value) ? (value.length ? value.join(', ') : 'none') : value}`);
}

function printPlan(plan) {
  console.log(`Tenant: ${plan.tenant.name} (${plan.tenant.slug})`);
  if (plan.alreadyRun) console.log(`Already applied on ${plan.alreadyRun.run_at} (approval ${plan.alreadyRun.approval_ref}). It cannot run again.`);
  show('Would create teams', plan.willCreate.teams);
  show('Would create products', plan.willCreate.products);
  show('Would create categories', plan.willCreate.categories);
  show('Would create product-category links', plan.willCreate.links);
  show('Kept as they are (never overwritten)', [...plan.willKeep.teams, ...plan.willKeep.products, ...plan.willKeep.categories]);
  if (plan.conflicts.length) console.log(`Conflicts (apply would stop): ${plan.conflicts.join(' ')}`);
}

function main() {
  const a = parse(process.argv.slice(2));
  if (!a.db) fail('--db <file> is required. The script never chooses a database for you.');
  if (!a['tenant-slug']) fail('--tenant-slug is required: name the tenant you are confirming.');
  const file = path.resolve(a.db);
  const tenantSlug = a['tenant-slug'];

  if (!a.apply) {
    if (!fs.existsSync(file)) fail(`No database at ${file}. Nothing was changed.`);
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      printPlan(L.planLegacyPilotSeed(db, { tenantSlug }));
      console.log('Dry run only. Nothing was written. Add --apply with the approval items to write.');
    } catch (err) {
      fail(err instanceof L.LegacySeedError ? err.message : `Dry run failed: ${err.message}`);
    } finally {
      db.close();
    }
    return;
  }

  if (path.resolve(config.dbFile) === file && !a.live) {
    fail('This is the configured live database. Add --live to confirm, after the migration has been approved.');
  }
  const db = openDatabase(file);
  try {
    const result = L.applyLegacyPilotSeed(db, {
      tenantSlug, operator: a.operator, approval: a.approval, authorisation: process.env.VEYRA_LEGACY_PILOT_SEED,
      host: os.hostname(), backupTo: a['backup-to'] ? path.resolve(a['backup-to']) : null,
    });
    console.log(`Legacy pilot seed applied to ${result.tenant.name} (${result.tenant.slug}).`);
    console.log(`Backup taken first: ${result.backup}`);
    console.log(`Changes: ${JSON.stringify(result.changes)}`);
  } catch (err) {
    fail(err instanceof L.LegacySeedError ? err.message : `Apply failed: ${err.message}`, err instanceof L.LegacySeedError ? 2 : 1);
  } finally {
    db.close();
  }
}

main();
