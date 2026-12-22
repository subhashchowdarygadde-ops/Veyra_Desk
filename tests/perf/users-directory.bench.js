'use strict';
// Timing of the user directory queries on a synthetic tenant. Not part of `npm test` (it is slow). Run:
//   node tests/perf/users-directory.bench.js 5000 50000
// Each size gets its own throwaway database under the OS temp directory. Timings are the median of several runs of
// the service function, so HTTP overhead is not included.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDatabase, transaction } = require('../../server/db/database');
const { defaultTenantId } = require('../../server/db/tenancy');
const { listUsers, userDetail } = require('../../server/services/user-directory');
const { hashPassword } = require('../../server/auth/security');

const FIRST = ['Alice', 'Ben', 'Chloe', 'Dev', 'Elena', 'Farid', 'Grace', 'Hiro', 'Ines', 'Jamal', 'Keiko', 'Liam', 'Mina', 'Noah', 'Olu', 'Priya'];
const LAST = ['Smith', 'Okafor', 'Lee', 'Patel', 'Garcia', 'Novak', 'Kim', 'Haddad', 'Murphy', 'Silva', 'Tanaka', 'Weber'];
const ROLES = ['staff', 'staff', 'staff', 'team_lead', 'administrator', 'client'];
const TEAMS = 40;
const ORGS = 30;

function build(n) {
  const dir = path.join(os.tmpdir(), `veyra-bench-${n}-${Date.now()}`);
  fs.mkdirSync(dir, { recursive: true });
  const db = openDatabase(path.join(dir, 'bench.db'));
  const tenant = defaultTenantId(db);
  const at = new Date().toISOString();
  const t0 = performance.now();
  transaction(db, () => {
    const teamIds = [];
    for (let t = 0; t < TEAMS; t += 1) {
      teamIds.push(Number(db.prepare('INSERT INTO teams (tenant_id, key, name, active, created_at) VALUES (?,?,?,1,?)').run(tenant, `bench-team-${t}`, `Bench Team ${t}`, at).lastInsertRowid));
    }
    const orgIds = [];
    for (let o = 0; o < ORGS; o += 1) {
      orgIds.push(Number(db.prepare('INSERT INTO organisations (tenant_id, name, created_at) VALUES (?,?,?)').run(tenant, `Bench Org ${o}`, at).lastInsertRowid));
    }
    const hash = hashPassword(require('node:crypto').randomBytes(16).toString('hex'));
    const insUser = db.prepare(`INSERT INTO users (username, full_name, email, org_id, role, password_hash, must_change_password, active, created_at, updated_at, last_login_at)
                                VALUES (?,?,?,?,?,?,?,?,?,?,?)`);
    const insMember = db.prepare("INSERT INTO tenant_memberships (user_id, tenant_id, status, created_at) VALUES (?,?,'active',?)");
    const insTeam = db.prepare('INSERT INTO team_memberships (user_id, team_id, is_primary, added_at) VALUES (?,?,?,?)');
    const insAccess = db.prepare('INSERT INTO org_access (user_id, org_id) VALUES (?,?)');
    for (let i = 0; i < n; i += 1) {
      const role = ROLES[i % ROLES.length];
      const full = `${FIRST[i % FIRST.length]} ${LAST[(i * 7) % LAST.length]} ${i}`;
      const orgId = role === 'client' ? orgIds[i % ORGS] : null;
      const id = Number(insUser.run(`bench.user.${i}`, full, `bench.${i}@example.org`, orgId, role, hash, i % 9 === 0 ? 0 : 1,
        i % 11 === 0 ? 0 : 1, at, at, i % 4 === 0 ? null : at).lastInsertRowid);
      insMember.run(id, tenant, at);
      if (i % 3 !== 0) insTeam.run(id, teamIds[i % TEAMS], 1, at);
      if (i % 5 === 0) insTeam.run(id, teamIds[(i + 7) % TEAMS], 0, at);
      if (i % 2 === 0) insAccess.run(id, orgIds[(i * 3) % ORGS]);
    }
  });
  return { db, tenant, teamIds: db.prepare('SELECT id FROM teams WHERE tenant_id = ? ORDER BY id LIMIT 1').get(tenant).id, orgId: db.prepare('SELECT id FROM organisations WHERE tenant_id = ? ORDER BY id LIMIT 1').get(tenant).id, dir, buildMs: performance.now() - t0 };
}

function median(values) {
  const s = [...values].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

function time(label, fn, runs = 7) {
  fn(); // warm the statement cache and the page cache
  const samples = [];
  let result = null;
  for (let r = 0; r < runs; r += 1) {
    const t = performance.now();
    result = fn();
    samples.push(performance.now() - t);
  }
  return { label, ms: Number(median(samples).toFixed(2)), total: result.total, items: result.items.length };
}

function run(n) {
  const { db, tenant, teamIds, orgId, dir, buildMs } = build(n);
  const team = teamIds;
  const cases = [
    time('first page, default sort, 10 per page', () => listUsers(db, tenant, { pageSize: '10' })),
    time('deep page 200, 100 per page', () => listUsers(db, tenant, { pageSize: '100', page: '200' })),
    time('search "smith" (substring, whole tenant)', () => listUsers(db, tenant, { q: 'smith', pageSize: '10' })),
    time('search "Alice Smith" (multi-word)', () => listUsers(db, tenant, { q: 'Alice Smith', pageSize: '10' })),
    time('filter role=staff, status=active', () => listUsers(db, tenant, { role: 'staff', status: 'active', pageSize: '10' })),
    time('filter team (one team), 10 per page', () => listUsers(db, tenant, { team: String(team), pageSize: '10' })),
    time('filter organisation, 10 per page', () => listUsers(db, tenant, { org: String(orgId), pageSize: '10' })),
    time('sort by last login, descending', () => listUsers(db, tenant, { sort: 'lastLogin', dir: 'desc', pageSize: '10' })),
    time('profile detail (one user, on demand)', () => { const d = userDetail(db, tenant, 2); return { total: 1, items: [d] }; }),
  ];
  const plan = db.prepare(`EXPLAIN QUERY PLAN SELECT u.id FROM users u JOIN tenant_memberships tm ON tm.user_id = u.id AND tm.tenant_id = ? WHERE u.role = ? AND u.active = 1 ORDER BY u.full_name COLLATE NOCASE, u.id LIMIT 10 OFFSET 0`)
    .all(tenant, 'staff').map((r) => r.detail);
  console.log(`\n=== ${n.toLocaleString()} users (build ${(buildMs / 1000).toFixed(1)}s, ${dir})`);
  console.table(cases.map((c) => ({ query: c.label, median_ms: c.ms, matching: c.total, rows_returned: c.items })));
  console.log('Query plan for role + status filter sorted by name:');
  for (const line of plan) console.log(`  ${line}`);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

const sizes = process.argv.slice(2).map(Number).filter((n) => Number.isInteger(n) && n > 0);
for (const n of (sizes.length ? sizes : [5000, 50000])) run(n);
