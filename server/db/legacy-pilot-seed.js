'use strict';
// Legacy pilot seeding: the ONE code path that can write the pilot's starter configuration (teams, products,
// categories and their links). It is never run by server start-up, never run for a new tenant, and never run by the
// demo seeder. It runs only when an operator invokes scripts/seed-legacy-pilot.js with explicit authorisation.
// See docs/DEPLOYMENT.md.
//
// Safeguards:
// - Authorisation: the caller must pass the authorisation phrase, an approval reference and an operator name.
// - Target: the tenant is named by its identifier, and that identifier must be confirmed by the operator.
// - Plan first: planLegacyPilotSeed() reads only. The script shows the plan and writes nothing unless asked to apply.
// - Additive only: a record is created only when no record with its key exists. Existing records are never updated,
//   renamed, reactivated or deleted. A name that clashes with a record under a different key stops the run.
// - Run once: legacy_seed_runs holds one row per tenant and seed. A second apply is refused whatever the data is.
//   An empty table is never treated as permission to seed.
// - Backup first: apply writes a consistent copy of the database (VACUUM INTO) and records its path.
// - Every created record is written to configuration_audit with the operator's name.
const fs = require('node:fs');
const { transaction } = require('./database');
const { keyFromName } = require('./catalogue');
const { PILOT_CATALOGUE } = require('./legacy/pilot');

const SEED_ID = 'legacy-pilot-catalogue-v1';
const AUTHORISATION = 'yes-i-approve-legacy-pilot-seed';

class LegacySeedError extends Error {}

const isText = (v) => typeof v === 'string' && v.trim().length > 0 && v.length <= 200;

function tenantBySlug(db, slug) {
  if (!isText(slug)) throw new LegacySeedError('Name the tenant to seed by its identifier (--tenant-slug).');
  const tenant = db.prepare('SELECT id, slug, name FROM tenants WHERE slug = ?').get(slug.trim());
  if (!tenant) throw new LegacySeedError(`No tenant has the identifier "${slug}". Nothing was changed.`);
  return tenant;
}

// Reads what a seed would do. Reads only: safe on any handle, including a read-only connection.
function planLegacyPilotSeed(db, { tenantSlug }) {
  const tenant = tenantBySlug(db, tenantSlug);
  const run = db.prepare('SELECT run_at, operator, approval_ref FROM legacy_seed_runs WHERE tenant_id = ? AND seed_id = ?')
    .get(tenant.id, SEED_ID) || null;
  const conflicts = [];
  const classify = (label, rows, keyOf, names) => names.map((name) => {
    const key = keyFromName(name);
    if (rows.some((r) => keyOf(r) === key)) return { name, key, action: 'exists' };
    const clash = rows.find((r) => r.name.toLowerCase() === name.toLowerCase());
    if (clash) conflicts.push(`The ${label} "${name}" clashes with the existing ${label} "${clash.name}", which has a different key.`);
    return { name, key, action: 'create' };
  });
  const teams = classify('team', db.prepare('SELECT key, name FROM teams WHERE tenant_id = ?').all(tenant.id), (r) => r.key, PILOT_CATALOGUE.teams);
  const products = classify('product', db.prepare('SELECT record_key, name FROM tenant_products WHERE tenant_id = ? AND organisation_id IS NULL').all(tenant.id),
    (r) => r.record_key, PILOT_CATALOGUE.products);
  const categories = classify('category', db.prepare('SELECT record_key, name FROM tenant_categories WHERE tenant_id = ? AND organisation_id IS NULL').all(tenant.id),
    (r) => r.record_key, PILOT_CATALOGUE.categories);
  const linked = new Set(db.prepare(`SELECT p.record_key AS p, c.record_key AS c FROM product_categories pc
      JOIN tenant_products p ON p.id = pc.product_id JOIN tenant_categories c ON c.id = pc.category_id
     WHERE pc.tenant_id = ? AND pc.organisation_id IS NULL`).all(tenant.id).map((r) => `${r.p}\0${r.c}`));
  let linksCreate = 0;
  let linksExist = 0;
  for (const p of PILOT_CATALOGUE.products) {
    for (const c of PILOT_CATALOGUE.categories) {
      if (linked.has(`${keyFromName(p)}\0${keyFromName(c)}`)) linksExist += 1;
      else linksCreate += 1;
    }
  }
  const names = (list, action) => list.filter((x) => x.action === action).map((x) => x.name);
  return {
    seedId: SEED_ID,
    tenant: { id: tenant.id, slug: tenant.slug, name: tenant.name },
    alreadyRun: run,
    conflicts,
    willCreate: { teams: names(teams, 'create'), products: names(products, 'create'), categories: names(categories, 'create'), links: linksCreate },
    willKeep: { teams: names(teams, 'exists'), products: names(products, 'exists'), categories: names(categories, 'exists'), links: linksExist },
  };
}

// Applies the seed. Refuses unless every safeguard passes; then writes only what the plan lists as new.
function applyLegacyPilotSeed(db, { tenantSlug, operator, approval, authorisation, host = null, backupTo, at = new Date().toISOString() }) {
  if (authorisation !== AUTHORISATION) throw new LegacySeedError('Not authorised. The authorisation phrase is missing or wrong, so nothing was changed.');
  if (!isText(operator)) throw new LegacySeedError('Name the operator who is running the seed (--operator).');
  if (!isText(approval)) throw new LegacySeedError('Give the approval reference for this seed (--approval).');
  if (!isText(backupTo)) throw new LegacySeedError('Choose a new backup file (--backup-to) before applying. Nothing was changed.');
  if (fs.existsSync(backupTo)) throw new LegacySeedError('The backup file already exists. Choose a new file name. Nothing was changed.');
  const before = planLegacyPilotSeed(db, { tenantSlug });
  if (before.alreadyRun) {
    throw new LegacySeedError(`The legacy pilot seed already ran for this tenant on ${before.alreadyRun.run_at} (approval ${before.alreadyRun.approval_ref}). It cannot run twice.`);
  }
  if (before.conflicts.length) throw new LegacySeedError(`Stopped before any change: ${before.conflicts.join(' ')}`);

  db.exec(`VACUUM INTO '${backupTo.replace(/'/g, "''")}'`);

  return transaction(db, () => {
    // Plan again inside the write transaction, so a change made since the first read is still caught.
    const plan = planLegacyPilotSeed(db, { tenantSlug });
    if (plan.alreadyRun) throw new LegacySeedError('The legacy pilot seed already ran for this tenant. Nothing was changed.');
    if (plan.conflicts.length) throw new LegacySeedError(`Stopped before any change: ${plan.conflicts.join(' ')}`);
    const tenantId = plan.tenant.id;
    const audit = (entity, key, value) => db.prepare(`INSERT INTO configuration_audit (tenant_id, organisation_id, entity, entity_key, action, field, old_value, new_value, actor_id, actor_name, ip, at)
      VALUES (?, NULL, ?, ?, 'legacy-seed', NULL, NULL, ?, NULL, ?, NULL, ?)`).run(tenantId, entity, key, value, operator, at);

    for (const t of plan.willCreate.teams.map((name) => ({ name, key: keyFromName(name) }))) {
      db.prepare('INSERT INTO teams (tenant_id, key, name, active, created_at) VALUES (?, ?, ?, 1, ?)').run(tenantId, t.key, t.name, at);
      audit('team', t.key, t.name);
    }
    for (const name of plan.willCreate.products) {
      db.prepare(`INSERT INTO tenant_products (tenant_id, organisation_id, record_key, name, active, sort_order, created_at, updated_at)
        VALUES (?, NULL, ?, ?, 1, (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM tenant_products WHERE tenant_id = ?), ?, ?)`)
        .run(tenantId, keyFromName(name), name, tenantId, at, at);
      audit('product', keyFromName(name), name);
    }
    for (const name of plan.willCreate.categories) {
      db.prepare(`INSERT INTO tenant_categories (tenant_id, organisation_id, record_key, name, active, sort_order, created_at, updated_at)
        VALUES (?, NULL, ?, ?, 1, (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM tenant_categories WHERE tenant_id = ?), ?, ?)`)
        .run(tenantId, keyFromName(name), name, tenantId, at, at);
      audit('category', keyFromName(name), name);
    }
    // Links: every pilot product to every pilot category, but only the pairs that do not exist yet.
    const idOf = (table, key) => db.prepare(`SELECT id FROM ${table} WHERE tenant_id = ? AND organisation_id IS NULL AND record_key = ?`).get(tenantId, key).id;
    const linked = new Set(db.prepare(`SELECT pc.product_id AS p, pc.category_id AS c FROM product_categories pc
       WHERE pc.tenant_id = ? AND pc.organisation_id IS NULL`).all(tenantId).map((r) => `${r.p}:${r.c}`));
    let links = 0;
    for (const p of PILOT_CATALOGUE.products) {
      for (const c of PILOT_CATALOGUE.categories) {
        const pid = idOf('tenant_products', keyFromName(p));
        const cid = idOf('tenant_categories', keyFromName(c));
        if (linked.has(`${pid}:${cid}`)) continue;
        db.prepare(`INSERT INTO product_categories (tenant_id, organisation_id, product_id, category_id, active, created_at)
          VALUES (?, NULL, ?, ?, 1, ?)`).run(tenantId, pid, cid, at);
        links += 1;
      }
    }
    const changes = { created: { teams: plan.willCreate.teams, products: plan.willCreate.products, categories: plan.willCreate.categories, links },
      kept: { teams: plan.willKeep.teams, products: plan.willKeep.products, categories: plan.willKeep.categories } };
    db.prepare(`INSERT INTO legacy_seed_runs (tenant_id, seed_id, operator, approval_ref, host, backup_path, run_at, changes)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(tenantId, SEED_ID, operator.trim(), approval.trim(), host, backupTo, at, JSON.stringify(changes));
    return { seedId: SEED_ID, tenant: plan.tenant, backup: backupTo, changes };
  });
}

module.exports = { SEED_ID, AUTHORISATION, LegacySeedError, planLegacyPilotSeed, applyLegacyPilotSeed };
