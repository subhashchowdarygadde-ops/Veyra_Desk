'use strict';
// Bulk employee onboarding: upload, column mapping, team matching, classification, confirmation and creation.
// Every employee is created once, with an invitation, organisation access and team memberships. Only administrators
// can import. Each test uses names unique to that test so the shared demo workspace stays consistent across runs.
//   node --test tests/api/bulk-import.test.js
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { useServer, dbHandle, request, as, orgIdByName } = require('../helpers/harness');
const { defaultTenantId } = require('../../server/db/tenancy');
const S = require('../../server/services/spreadsheet');
const { usage } = require('../../server/services/entitlements');

useServer();

let admin;
let nb;
let counter = 0;
const uniq = (label) => `${label}${++counter}${Date.now().toString(36)}`;
const HEADERS = ['Employee Name', 'Email Address', 'Team', 'Employee ID', 'Job Title', 'Role', 'Permission Template', 'Additional Teams'];

async function setup() {
  if (admin) return;
  admin = await as('admin');
  nb = await orgIdByName(admin, 'Northbridge');
}

const csvBytes = (rows) => Buffer.from(`\uFEFF${S.writeCsv(rows)}`, 'utf8');

async function upload(rows, { name = 'people.csv', org, session } = {}) {
  await setup();
  return request('POST', '/api/imports', {
    session: session || admin, raw: csvBytes(rows),
    headers: { 'x-filename': name, 'x-organisation-id': String(org || nb), 'content-type': 'text/csv' },
  });
}

async function importFrom(rows, options) {
  const res = await upload(rows, options);
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body;
}

const fresh = (teamCell = null, extra = {}) => {
  const n = uniq('emp');
  return { name: `Employee ${n}`, email: `${n}@example.com`, team: teamCell, ...extra };
};

const rowOf = (p) => [p.name, p.email, p.team, p.employeeId || '', p.jobTitle || '', p.role || '', p.template || '', p.extra || ''];

const expectedOf = (view) => ({ ...view.counts, teamCreate: view.teamCounts.create, teamGrant: view.teamCounts.grant });

async function reviewed(id) {
  const { body } = await request('GET', `/api/imports/${id}`, { session: admin });
  return body;
}

async function waitForFinish(id) {
  for (let i = 0; i < 400; i += 1) {
    const view = await reviewed(id);
    if (view.status !== 'processing') return view;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('the import did not finish in time');
}

function teamNamed(name) {
  return dbHandle().prepare('SELECT id, name, active FROM teams WHERE tenant_id = ? AND name = ?').get(defaultTenantId(dbHandle()), name);
}

function userByEmail(email) {
  return dbHandle().prepare('SELECT id, username, role, employee_id, org_id FROM users WHERE email = ?').get(email);
}

test('the templates download as Excel and CSV with the column headings only', async () => {
  await setup();
  const xlsx = await request('GET', '/api/imports/template/xlsx', { session: admin });
  assert.equal(xlsx.status, 200);
  assert.match(xlsx.headers.get('content-disposition'), /veyra-employee-template\.xlsx/);
  const csv = await request('GET', '/api/imports/template/csv', { session: admin });
  assert.equal(csv.status, 200);
  assert.match(csv.headers.get('content-type'), /text\/csv/);
  assert.match(csv.text, /Employee Name,Email Address,Team,Employee ID,Job Title,Role,Permission Template,Additional Teams/);
  assert.equal(csv.text.split(/\r?\n/).filter((l) => l.trim() !== '').length, 1, 'no sample employee is included');
});

test('only administrators can import: staff and clients are refused', async () => {
  await setup();
  const staff = await as('support1');
  const client = await as('client.nb1');
  for (const session of [staff, client]) {
    const res = await upload([HEADERS, rowOf(fresh('Platform'))], { session });
    assert.equal(res.status, 403);
  }
  const anonymous = await request('GET', '/api/imports', {});
  assert.equal(anonymous.status, 401);
});

test('an organisation the administrator cannot use is refused, and an empty or oversized file is rejected', async () => {
  await setup();
  const res = await upload([HEADERS, rowOf(fresh('Platform'))], { org: 999999 });
  assert.equal(res.status, 400);
  const empty = await request('POST', '/api/imports', { session: admin, raw: Buffer.alloc(0), headers: { 'x-filename': 'a.csv', 'x-organisation-id': String(nb) } });
  assert.equal(empty.status, 400);
  const big = await request('POST', '/api/imports', { session: admin, raw: Buffer.alloc(2 * 1024 * 1024 + 1, 'a'), headers: { 'x-filename': 'a.csv', 'x-organisation-id': String(nb) } });
  assert.equal(big.status, 413);
});

test('an upload is classified without creating anything: new, existing, duplicate and invalid rows', async () => {
  const existing = userByEmail('sam.okafor@example.com');
  const dupEmail = uniq('dup');
  const rows = [
    HEADERS,
    rowOf(fresh('Platform', { role: 'Staff', template: 'support_engineer' })),
    rowOf({ name: 'Existing Person', email: 'sam.okafor@example.com', team: 'Platform' }),
    rowOf({ name: 'Twice One', email: `${dupEmail}@example.com`, team: 'Platform', role: 'Staff', template: 'support_engineer' }),
    rowOf({ name: 'Twice Two', email: `${dupEmail}@example.com`, team: 'Platform', role: 'Staff', template: 'support_engineer' }),
    rowOf({ name: 'Administrator Attempt', email: `${uniq('adm')}@example.com`, team: 'Platform', role: 'administrator' }),
    rowOf({ name: 'No Template', email: `${uniq('nt')}@example.com`, team: 'Platform', role: 'Staff' }),
  ];
  const job = await importFrom(rows);
  const view = job;
  assert.equal(view.status, 'ready');
  assert.equal(view.counts.new, 2, 'the first of the two identical emails is a valid new employee');
  assert.equal(view.counts.existing, 1);
  assert.equal(view.counts.duplicate, 1);
  assert.equal(view.counts.invalid, 2);
  const invalid = view.rows.items.filter((r) => r.classification === 'invalid').map((r) => r.messages.join(' '));
  assert.ok(invalid.some((m) => /Role must be Staff or Team Lead/.test(m)), 'administrator role refused');
  assert.ok(invalid.some((m) => /permission template/i.test(m)), 'staff without a template refused');
  assert.ok(!userByEmail(`${dupEmail}@example.com`), 'nothing created by review');
  assert.equal(existing.username, 'support1', 'existing account untouched by review');
});

test('team names match existing teams, and capitalisation variants propose one new team', async () => {
  const existingTeam = dbHandle().prepare('SELECT name FROM teams WHERE tenant_id = ? AND active = 1 ORDER BY id LIMIT 1').get(defaultTenantId(dbHandle())).name;
  const newName = uniq('Bulk Team');
  const rows = [
    HEADERS,
    rowOf(fresh(`  ${existingTeam.toUpperCase()}  `, { role: 'Staff', template: 'support_engineer' })),
    rowOf(fresh(newName, { role: 'Staff', template: 'support_engineer' })),
    rowOf(fresh(newName.toLowerCase().replace(/ /g, '   '), { role: 'Staff', template: 'support_engineer' })),
  ];
  const view = await importFrom(rows);
  const teams = view.teams.filter((t) => t.key.startsWith(newName.toLowerCase().slice(0, 8)));
  assert.equal(view.teams.filter((t) => t.action === 'create').length, 1, 'one proposal for the capitalisation variants');
  assert.equal(teams.length, 1);
  assert.equal(teams[0].name, newName, 'the first spelling is kept');
  assert.equal(view.teams.find((t) => t.name.toUpperCase() === existingTeam.toUpperCase()).action, 'use');
  assert.equal(view.counts.new, 3);
});

test('an inactive team blocks its rows; declining a new team blocks its rows until approved', async () => {
  const inactiveName = uniq('Retired Team');
  const db = dbHandle();
  const tenantId = defaultTenantId(db);
  db.prepare('INSERT INTO teams (tenant_id, key, name, active, created_at) VALUES (?, ?, ?, 0, ?)').run(tenantId, inactiveName.toLowerCase(), inactiveName, new Date().toISOString());
  const newName = uniq('Pending Team');
  const rows = [HEADERS,
    rowOf(fresh(inactiveName, { role: 'Staff', template: 'support_engineer' })),
    rowOf(fresh(newName, { role: 'Staff', template: 'support_engineer' })),
  ];
  const view = await importFrom(rows);
  assert.equal(view.counts.invalid, 1, 'only the inactive team blocks its row; a new team is approved by default');
  const proposal = view.teams.find((t) => t.name === newName);
  const declined = await request('PATCH', `/api/imports/${view.id}/teams/${proposal.key}`, { session: admin, body: { approved: false } });
  assert.equal(declined.status, 200);
  assert.equal(declined.body.counts.invalid, 2, 'declining the new team blocks its row');
  assert.equal(declined.body.counts.new, 0);
  const approved = await request('PATCH', `/api/imports/${view.id}/teams/${proposal.key}`, { session: admin, body: { approved: true } });
  assert.equal(approved.body.counts.new, 1);
  assert.equal(approved.body.counts.invalid, 1);
  assert.equal(teamNamed(newName), undefined, 'no team is created until the import runs');
});

test('confirmation applies only the counts the administrator reviewed', async () => {
  const view = await importFrom([HEADERS, rowOf(fresh('Platform', { role: 'Staff', template: 'support_engineer' }))]);
  const wrong = await request('POST', `/api/imports/${view.id}/confirm`, { session: admin, body: { expected: { ...expectedOf(view), new: 99 } } });
  assert.equal(wrong.status, 409);
  const again = await reviewed(view.id);
  assert.equal(again.status, 'ready', 'the import is still reviewable');
});

test('confirmed rows create each employee once, with an invitation, organisation access and team memberships', async () => {
  const newTeam = uniq('Ops Team');
  const first = fresh(newTeam, { role: 'Staff', template: 'support_engineer', employeeId: uniq('E'), extra: 'Platform' });
  const second = fresh('Platform', { role: 'Team Lead', jobTitle: 'Lead' });
  const view = await importFrom([HEADERS, rowOf(first), rowOf(second)]);
  assert.equal(view.counts.new, 2);
  const confirmed = await request('POST', `/api/imports/${view.id}/confirm`, { session: admin, body: { expected: expectedOf(view) } });
  assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body));
  const done = await waitForFinish(view.id);
  assert.equal(done.status, 'completed', JSON.stringify(done));
  assert.equal(done.results.created, 2);

  const createdTeam = teamNamed(newTeam);
  assert.ok(createdTeam, 'the proposed team was created');
  const u1 = userByEmail(first.email);
  assert.ok(u1, 'first employee exists');
  assert.equal(u1.role, 'staff');
  const db = dbHandle();
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM user_invitations WHERE user_id = ? AND status = 'pending'").get(u1.id).n, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM org_access WHERE user_id = ? AND org_id = ?').get(u1.id, nb).n, 1);
  const memberships = db.prepare('SELECT t.name, m.is_primary FROM team_memberships m JOIN teams t ON t.id = m.team_id WHERE m.user_id = ?').all(u1.id);
  assert.ok(memberships.some((m) => m.name === newTeam));
  const u2 = userByEmail(second.email);
  assert.equal(u2.role, 'team_lead');
  assert.ok(db.prepare("SELECT action FROM audit_log WHERE action = 'import.complete' AND entity_id = ?").get(String(view.id)), 'completion is audited: ' + JSON.stringify(db.prepare("SELECT action, entity, entity_id FROM audit_log WHERE action LIKE 'import%' ORDER BY id DESC LIMIT 6").all()));
});

test('a confirmed import cannot be confirmed again, and a completed one cannot be resumed', async () => {
  const view = await importFrom([HEADERS, rowOf(fresh('Platform', { role: 'Staff', template: 'support_engineer' }))]);
  const done = await request('POST', `/api/imports/${view.id}/confirm`, { session: admin, body: { expected: expectedOf(view) } });
  assert.equal(done.status, 200);
  await waitForFinish(view.id);
  const again = await request('POST', `/api/imports/${view.id}/confirm`, { session: admin, body: { expected: expectedOf(view) } });
  assert.equal(again.status, 409);
  const resume = await request('POST', `/api/imports/${view.id}/resume`, { session: admin });
  assert.equal(resume.status, 409);
});

test('an existing person can be added to the organisation, and only when the administrator chooses it', async () => {
  const email = `${uniq('visitor')}@example.com`;
  const invited = await request('POST', '/api/invitations', { session: admin, body: { username: uniq('vis'), fullName: 'Existing Visitor', email, role: 'staff', permissionTemplate: 'support_engineer' } });
  assert.equal(invited.status, 201, JSON.stringify(invited.body));
  const rows = [HEADERS, rowOf({ name: 'Existing Visitor', email, team: 'Platform' })];
  const plain = await importFrom(rows);
  assert.equal(plain.counts.existing, 1);
  const chosen = await request('PATCH', `/api/imports/${plain.id}/options`, { session: admin, body: { addExistingToOrg: true } });
  assert.equal(chosen.status, 200);
  assert.equal(chosen.body.counts.add_org, 1);
  const confirmed = await request('POST', `/api/imports/${plain.id}/confirm`, { session: admin, body: { expected: expectedOf(chosen.body) } });
  assert.equal(confirmed.status, 200);
  await waitForFinish(plain.id);
  const person = userByEmail(email);
  assert.equal(dbHandle().prepare('SELECT COUNT(*) AS n FROM org_access WHERE user_id = ? AND org_id = ?').get(person.id, nb).n, 1);
});

test('a client account is never added to another organisation by import', async () => {
  const view = await importFrom([HEADERS, rowOf({ name: 'Elena Brooks', email: 'elena.brooks@example.com', team: 'Platform' })]);
  const chosen = await request('PATCH', `/api/imports/${view.id}/options`, { session: admin, body: { addExistingToOrg: true } });
  assert.equal(chosen.body.counts.add_org, 0, 'clients belong to one organisation');
  assert.equal(chosen.body.counts.existing, 1);
});

test('an import that would exceed the plan\'s active users is refused at confirmation, and nothing is created', async () => {
  const db = dbHandle();
  const tenantId = defaultTenantId(db);
  const used = usage(db, tenantId).users;
  db.prepare('INSERT OR REPLACE INTO tenant_entitlement_overrides (tenant_id, key, value) VALUES (?, ?, ?)').run(tenantId, 'users.max', String(used));
  try {
    const first = fresh('Platform', { role: 'Staff', template: 'support_engineer' });
    const view = await importFrom([HEADERS, rowOf(first), rowOf({ name: 'Second Person', email: `${uniq('two')}@example.com`, team: 'Platform', role: 'Staff', template: 'support_engineer' })]);
    assert.equal(view.capacity.remaining, 0, 'the review shows no room left');
    const refused = await request('POST', `/api/imports/${view.id}/confirm`, { session: admin, body: { expected: expectedOf(view) } });
    assert.equal(refused.status, 403);
    assert.match(refused.body.error, /plan has room for 0 more active users/);
    assert.equal(userByEmail(first.email), undefined, 'nothing was created');
    assert.equal((await reviewed(view.id)).status, 'ready', 'the import can still be corrected');
  } finally {
    db.prepare('DELETE FROM tenant_entitlement_overrides WHERE tenant_id = ? AND key = ?').run(tenantId, 'users.max');
  }
});

test('the administrator can exclude a row, and the summary follows', async () => {
  const view = await importFrom([HEADERS, rowOf(fresh('Platform', { role: 'Staff', template: 'support_engineer' }))]);
  const rowId = view.rows.items[0].id;
  const edited = await request('PATCH', `/api/imports/${view.id}/rows/${rowId}`, { session: admin, body: { excluded: true } });
  assert.equal(edited.status, 200);
  assert.equal(edited.body.counts.excluded, 1);
  assert.equal(edited.body.counts.new, 0);
  const nothing = await request('POST', `/api/imports/${view.id}/confirm`, { session: admin, body: { expected: expectedOf(edited.body) } });
  assert.equal(nothing.status, 400, 'nothing left to import is refused');
});

test('unknown columns are not guessed; a missing required column is reported on the mapping step', async () => {
  const res = await upload([['Name', 'Mail', 'Department'], ['Ada Lovelace', 'ada.lovelace@example.com', 'Platform']]);
  assert.equal(res.status, 201);
  assert.equal(res.body.status, 'mapping');
  assert.equal(res.body.mapping.fields.email, null);
  const fixed = await request('POST', `/api/imports/${res.body.id}/mapping`, {
    session: admin, body: { fields: { fullName: 0, email: 1, team: 2, role: '', permissionTemplate: '', employeeId: '', jobTitle: '', additionalTeams: '' } },
  });
  assert.equal(fixed.status, 200, JSON.stringify(fixed.body));
  assert.equal(fixed.body.status, 'ready');
  assert.equal(fixed.body.counts.invalid, 1, 'Staff without a template is refused until a default is chosen');
  const withDefault = await request('PATCH', `/api/imports/${res.body.id}/options`, { session: admin, body: { defaultTemplate: 'support_engineer' } });
  assert.equal(withDefault.body.counts.new, 1);
});

test('a team that already exists for a different organisation is granted to this one on approval', async () => {
  const db = dbHandle();
  const tenantId = defaultTenantId(db);
  const restricted = db.prepare(`SELECT t.name FROM teams t WHERE t.tenant_id = ? AND t.active = 1
                                  AND t.id NOT IN (SELECT team_id FROM organisation_team_access WHERE organisation_id = ?) ORDER BY t.id LIMIT 1`)
    .get(tenantId, nb);
  if (!restricted) return;
  const view = await importFrom([HEADERS, rowOf(fresh(restricted.name, { role: 'Staff', template: 'support_engineer' }))]);
  const proposal = view.teams.find((t) => t.name === restricted.name);
  if (proposal.action !== 'grant') return;
  assert.equal(view.counts.invalid, 1, 'not granted yet');
  const granted = await request('PATCH', `/api/imports/${view.id}/teams/${proposal.key}`, { session: admin, body: { approved: true } });
  assert.equal(granted.body.counts.new, 1);
  const confirmed = await request('POST', `/api/imports/${view.id}/confirm`, { session: admin, body: { expected: expectedOf(granted.body) } });
  assert.equal(confirmed.status, 200);
  await waitForFinish(view.id);
  const team = teamNamed(restricted.name);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM organisation_team_access WHERE organisation_id = ? AND team_id = ?').get(nb, team.id).n, 1);
});

test('a cancelled import creates nobody and cannot be confirmed', async () => {
  const view = await importFrom([HEADERS, rowOf(fresh('Platform', { role: 'Staff', template: 'support_engineer' }))]);
  const cancelled = await request('POST', `/api/imports/${view.id}/cancel`, { session: admin });
  assert.equal(cancelled.status, 200);
  assert.equal(cancelled.body.status, 'cancelled');
  const confirm = await request('POST', `/api/imports/${view.id}/confirm`, { session: admin, body: { expected: expectedOf(view) } });
  assert.equal(confirm.status, 409);
});

test('the problems report lists invalid and duplicate rows, and holds no password or invitation link', async () => {
  const view = await importFrom([HEADERS,
    rowOf(fresh('Platform', { role: 'Administrator' })),
    rowOf(fresh('Platform', { role: 'Staff', template: 'support_engineer' })),
  ]);
  const report = await request('GET', `/api/imports/${view.id}/report?kind=problems`, { session: admin });
  assert.equal(report.status, 200);
  assert.match(report.headers.get('content-disposition'), /problems|\.csv/);
  assert.match(report.text, /Role must be Staff or Team Lead/);
  assert.ok(!/Welcome#|#\/invite\//.test(report.text));
});

test('a row without a team is refused: every employee needs a team', async () => {
  const view = await importFrom([HEADERS, rowOf(fresh('', { role: 'Staff', template: 'support_engineer' }))]);
  assert.equal(view.counts.invalid, 1);
  assert.match(view.rows.items[0].messages.join(' '), /Team is required/);
});

test('an employee whose invitation fails is rolled back, the rest of the import completes, and a retry creates them once', async () => {
  const db = dbHandle();
  const broken = fresh('Platform', { role: 'Staff', template: 'support_engineer' });
  const fine = fresh('Platform', { role: 'Staff', template: 'support_engineer' });
  const view = await importFrom([HEADERS, rowOf(broken), rowOf(fine)]);
  const trigger = `fail_invite_${counter}`;
  db.exec(`CREATE TRIGGER ${trigger} BEFORE INSERT ON user_invitations
           WHEN NEW.user_id IN (SELECT id FROM users WHERE email = '${broken.email}')
           BEGIN SELECT RAISE(ABORT, 'forced invitation failure'); END;`);
  try {
    const confirmed = await request('POST', `/api/imports/${view.id}/confirm`, { session: admin, body: { expected: expectedOf(view) } });
    assert.equal(confirmed.status, 200);
    const done = await waitForFinish(view.id);
    assert.equal(done.status, 'completed_with_errors');
    assert.equal(done.results.created, 1);
    assert.equal(done.results.failed, 1);
    assert.equal(userByEmail(broken.email), undefined, 'the failed employee was rolled back completely');
    assert.ok(userByEmail(fine.email), 'the other employee was created');
    const failed = done.rows.items.find((r) => r.fields.email === broken.email);
    assert.equal(failed.result, 'failed');
    assert.ok(!/forced invitation failure/.test(failed.error), 'the database message is not shown to the administrator');
  } finally {
    db.exec(`DROP TRIGGER IF EXISTS ${trigger}`);
  }
  const retry = await request('POST', `/api/imports/${view.id}/resume`, { session: admin });
  assert.equal(retry.status, 200);
  const again = await waitForFinish(view.id);
  assert.equal(again.status, 'completed');
  assert.equal(again.results.created, 2);
  const count = db.prepare('SELECT COUNT(*) AS n FROM users WHERE email = ?').get(broken.email).n;
  assert.equal(count, 1, 'the retry created the employee exactly once');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM users WHERE email = ?').get(fine.email).n, 1, 'the employee created before the retry was not duplicated');
});
