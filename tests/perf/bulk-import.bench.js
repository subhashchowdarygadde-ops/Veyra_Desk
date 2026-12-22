'use strict';
// Timing of bulk onboarding on a synthetic workspace. Not part of `npm test` (it is slow). Run:
//   node tests/perf/bulk-import.bench.js 10 100 5000
//   BULK_BENCH_CREATE_LIMIT=5000 node tests/perf/bulk-import.bench.js 5000   (also creates the 5,000 accounts; several minutes)
// Reading, checking and re-checking a file is timed for each size. Creating accounts is timed only for sizes up to
// 200 rows by default, because each account hashes its invitation secret (about 65 ms here), so a 5,000-row import spends about
// five minutes in the background. The per-employee cost from the largest creation run is printed for estimates.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDatabase, transaction } = require('../../server/db/database');
const { defaultTenantId } = require('../../server/db/tenancy');
const { hashPassword } = require('../../server/auth/security');
const S = require('../../server/services/spreadsheet');
const B = require('../../server/services/bulk-import');
const RUN = require('../../server/services/bulk-import-run');

const EXISTING_TEAMS = ['Platform', 'Finance', 'Operations'];
const CREATE_LIMIT = Number(process.env.BULK_BENCH_CREATE_LIMIT || 200);

function workspace() {
  const dir = path.join(os.tmpdir(), `veyra-bulk-bench-${Date.now()}`);
  fs.mkdirSync(dir, { recursive: true });
  const db = openDatabase(path.join(dir, 'bench.db'));
  const tenantId = defaultTenantId(db);
  const at = new Date().toISOString();
  transaction(db, () => {
    for (const name of EXISTING_TEAMS) db.prepare('INSERT INTO teams (tenant_id, key, name, active, created_at) VALUES (?,?,?,1,?)').run(tenantId, name.toLowerCase(), name, at);
    db.prepare("INSERT INTO organisations (tenant_id, name, created_at) VALUES (?,?,?)").run(tenantId, 'Bench Organisation', at);
    // The plan's user limit is lifted for the benchmark so that every row can be created.
    db.prepare("INSERT INTO tenant_entitlement_overrides (tenant_id, key, value) VALUES (?, 'users.max', '1000000')").run(tenantId);
    const admin = Number(db.prepare(`INSERT INTO users (username, full_name, email, role, password_hash, must_change_password, active, created_at, updated_at)
                                     VALUES ('bench.admin','Bench Admin','bench.admin@example.org','administrator',?,0,1,?,?)`).run(hashPassword(require('node:crypto').randomBytes(16).toString('hex')), at, at).lastInsertRowid);
    db.prepare("INSERT INTO tenant_memberships (user_id, tenant_id, status, created_at) VALUES (?,?,'active',?)").run(admin, tenantId, at);
    // Administrators have no implicit organisation access (decision C1); the grant is explicit, as in the seed.
    db.prepare('INSERT INTO org_access (user_id, org_id) SELECT ?, id FROM organisations WHERE tenant_id = ?').run(admin, tenantId);
  });
  const org = db.prepare('SELECT id FROM organisations WHERE tenant_id = ? LIMIT 1').get(tenantId).id;
  const actor = db.prepare("SELECT id, full_name, role FROM users WHERE username = 'bench.admin'").get();
  return { db, dir, tenantId, org, actor, at };
}

function csvFor(n, tag) {
  const rows = [['Employee Name', 'Email Address', 'Team', 'Role', 'Permission Template']];
  const teams = ['Platform', 'platform', 'Finance', 'Operations', `Bench Team ${tag}`, `bench team ${tag}`];
  for (let i = 0; i < n; i += 1) {
    rows.push([`Employee ${i}`, `${tag}.${i}@bench.example.org`, teams[i % teams.length], 'Staff', 'support_engineer']);
  }
  return Buffer.from(`\uFEFF${S.writeCsv(rows)}`, 'utf8');
}

const ms = (t) => Number((performance.now() - t).toFixed(1));

async function waitForRun(db, id) {
  for (;;) {
    const job = db.prepare('SELECT status FROM import_jobs WHERE id = ?').get(id);
    if (job.status !== 'processing') return job.status;
    await new Promise((r) => setTimeout(r, 50));
  }
}

async function run(n) {
  const w = workspace();
  const ctx = { tenantId: w.tenantId, actor: w.actor, ip: '127.0.0.1' };
  const tag = `n${n}`;
  const t0 = performance.now();
  const id = B.createImport(w.db, { ...ctx, at: w.at }, { orgId: w.org, filename: `${tag}.csv`, buffer: csvFor(n, tag) });
  const readMs = ms(t0);
  const t1 = performance.now();
  B.setOptions(w.db, { ...ctx, at: new Date().toISOString() }, id, { defaultRole: 'staff' });
  const recheckMs = ms(t1);
  const summary = B.summaryFor(w.db, id);
  const expected = { ...summary.counts, teamCreate: summary.teamCounts.create, teamGrant: summary.teamCounts.grant };
  const line = { rows: n, readAndCheckMs: readMs, recheckMs, newAccounts: summary.counts.new, teamsToCreate: summary.teamCounts.create };
  if (n <= CREATE_LIMIT) {
    const t2 = performance.now();
    RUN.confirm(w.db, { ...ctx, ip: '127.0.0.1' }, id, expected);
    const status = await waitForRun(w.db, id);
    line.createMs = ms(t2);
    line.perEmployeeMs = Number(((performance.now() - t2) / Math.max(1, summary.counts.new)).toFixed(1));
    line.status = status;
  }
  w.db.close();
  fs.rmSync(w.dir, { recursive: true, force: true });
  return line;
}

(async () => {
  const sizes = process.argv.slice(2).map(Number).filter((n) => n > 0);
  const list = sizes.length ? sizes : [10, 100, 5000];
  for (const n of list) {
    const line = await run(n);
    console.log(JSON.stringify(line));
  }
})();
