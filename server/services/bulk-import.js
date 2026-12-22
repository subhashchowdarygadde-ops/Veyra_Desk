'use strict';
// Bulk onboarding, part 1: reading an uploaded employee file into an import job, mapping its columns to Veyra's
// fields, and checking every row against the tenant's rules. Nothing is created here. The administrator reviews the
// plan, and bulk-import-run.js creates accounts only after confirmation.
//
// A row is shown as exactly one of (first match wins):
//   excluded   left out by the administrator
//   invalid    a field, role, template or team is not acceptable (the messages say which)
//   duplicate  same email or employee ID as an earlier valid row in the file
//   existing   the email belongs to an account already in this tenant (added to the organisation only if chosen)
//   new        an account will be created
// Team names match an existing team when equal after trimming and ignoring case. Only new accounts need teams, so only
// their team names are proposed for creation or granting.
const S = require('./spreadsheet');
const { TEMPLATES, STAFF_TEMPLATE_KEYS } = require('../auth/permissions');
const { canSeeOrg } = require('../auth/access');
const { allowedTeams } = require('./configuration');
const { audit } = require('./actions');
const { transaction } = require('../db/database');
const { HttpError } = require('../lib/http');
const { limitFor, usage } = require('./entitlements');

const MAX_BYTES = 2 * 1024 * 1024;
const IMPORTABLE_ROLES = ['staff', 'team_lead'];
const ROLE_WORDS = { staff: 'staff', 'team lead': 'team_lead', team_lead: 'team_lead' };
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const EDITABLE = ['fullName', 'email', 'team', 'employeeId', 'jobTitle', 'role', 'permissionTemplate', 'additionalTeams'];

// Veyra's fields, their template labels, and the header names accepted. Matching is exact after lower-casing and
// collapsing spaces, so an unrelated column is never guessed to be a team or a role.
const FIELDS = {
  fullName: { label: 'Employee Name', required: true, aliases: ['employee name', 'name', 'full name', 'staff name'] },
  email: { label: 'Email Address', required: true, aliases: ['email address', 'email', 'e-mail', 'official email', 'work email'] },
  team: { label: 'Team', required: true, aliases: ['team', 'primary team', 'department', 'group'] },
  employeeId: { label: 'Employee ID', required: false, aliases: ['employee id', 'employee number', 'staff id', 'employee no'] },
  jobTitle: { label: 'Job Title', required: false, aliases: ['job title', 'title', 'position'] },
  role: { label: 'Role', required: false, aliases: ['role', 'access role'] },
  permissionTemplate: { label: 'Permission Template', required: false, aliases: ['permission template', 'permissions template'] },
  additionalTeams: { label: 'Additional Teams', required: false, aliases: ['additional teams', 'additional team memberships', 'other teams'] },
};
const FIELD_KEYS = Object.keys(FIELDS);

const clean = (text) => String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
const normaliseHeader = (text) => clean(String(text || '').replace(/\*/g, '')).toLowerCase();
const teamKeyOf = (name) => clean(name).toLowerCase();

// Columns matched by header name. Each field takes the first header matching one of its aliases or its label.
function suggestMapping(headers) {
  const mapping = {};
  for (const key of FIELD_KEYS) {
    const idx = headers.findIndex((h) => {
      const n = normaliseHeader(h);
      return FIELDS[key].aliases.includes(n) || n === normaliseHeader(FIELDS[key].label);
    });
    mapping[key] = idx >= 0 ? idx : null;
  }
  return mapping;
}

// A mapping is usable when every required field has a column and no column serves two fields.
function checkMapping(mapping, headerCount) {
  const problems = [];
  for (const key of FIELD_KEYS) {
    const idx = mapping[key];
    if (idx == null) {
      if (FIELDS[key].required) problems.push(`Map a column to ${FIELDS[key].label}.`);
    } else if (!Number.isInteger(idx) || idx < 0 || idx >= headerCount) {
      problems.push(`The column for ${FIELDS[key].label} does not exist.`);
    }
  }
  const used = FIELD_KEYS.map((k) => mapping[k]).filter((i) => i != null);
  if (new Set(used).size !== used.length) problems.push('One column cannot be mapped to two fields.');
  return problems;
}

// The editable, normalised fields of one row, read through the mapping.
function dataFrom(raw, mapping) {
  const cell = (key) => (mapping[key] == null ? '' : clean(raw[mapping[key]]));
  return {
    fullName: cell('fullName'), email: cell('email').toLowerCase(), team: cell('team'), employeeId: cell('employeeId'),
    jobTitle: cell('jobTitle'), role: cell('role'), permissionTemplate: cell('permissionTemplate'), additionalTeams: cell('additionalTeams'),
    excluded: false,
  };
}

// Blank uses the import's default. Returns the role, or undefined when the value is not an importable role.
function resolveRole(value, fallback) {
  const v = clean(value).toLowerCase();
  if (!v) return fallback;
  return ROLE_WORDS[v] && IMPORTABLE_ROLES.includes(ROLE_WORDS[v]) ? ROLE_WORDS[v] : undefined;
}

// Returns the template key, null when blank, or undefined when the value is not a staff template.
function resolveTemplate(value) {
  const v = clean(value).toLowerCase();
  if (!v) return null;
  for (const key of STAFF_TEMPLATE_KEYS) {
    const template = TEMPLATES.get(key);
    const name = template && template.name ? String(template.name).toLowerCase() : key;
    if (v === key || v === name) return key;
  }
  return undefined;
}

// The team names in the extra column: separated by semicolons, blanks and repeats ignored.
function splitTeams(text) {
  const seen = new Set();
  const out = [];
  for (const part of String(text || '').split(';')) {
    const name = clean(part);
    const key = teamKeyOf(name);
    if (name && !seen.has(key)) { seen.add(key); out.push(name); }
  }
  return out;
}

// What one row would create, and the problems that stop it. Used by validation and, unchanged, by the run.
function resolveRow(d, defaults) {
  const problems = [];
  const name = clean(d.fullName);
  if (name.length < 2) problems.push('Employee name is required (at least 2 characters).');
  else if (name.length > 120) problems.push('Employee name is too long (120 characters at most).');
  if (!EMAIL.test(d.email) || d.email.length > 200) problems.push('Enter a valid email address.');
  if (d.employeeId && d.employeeId.length > 40) problems.push('Employee ID is too long (40 characters at most).');
  if (d.jobTitle && d.jobTitle.length > 120) problems.push('Job title is too long (120 characters at most).');
  const primary = clean(d.team);
  if (!primary) problems.push('Team is required.');

  const role = resolveRole(d.role, defaults.defaultRole);
  let template = null;
  if (role === undefined) {
    problems.push('Role must be Staff or Team Lead.');
  } else if (role === 'staff') {
    const given = resolveTemplate(d.permissionTemplate);
    if (given === undefined) {
      problems.push('Permission template is not one of the staff templates.');
    } else {
      template = given || defaults.defaultTemplate;
      if (!template) problems.push('Choose a permission template for staff, in the column or as the default.');
    }
  } else if (clean(d.permissionTemplate)) {
    problems.push('Permission templates apply to staff only.');
  }

  const extras = splitTeams(d.additionalTeams).filter((t) => teamKeyOf(t) !== teamKeyOf(primary));
  return { problems, role: role || null, template, primary, teams: primary ? [primary, ...extras] : extras, employeeId: d.employeeId || null };
}

// Works out what happens to each team name the new employees need: use an existing team, grant an existing team to
// the organisation, create it, or block it (inactive).
function teamProposals(db, tenantId, orgId, names) {
  const existing = new Map(db.prepare('SELECT id, name, active FROM teams WHERE tenant_id = ?').all(tenantId)
    .map((t) => [teamKeyOf(t.name), t]));
  const available = new Set(allowedTeams(db, tenantId, orgId).map((t) => t.id));
  const proposals = new Map();
  for (const [key, display] of names) {
    const team = existing.get(key);
    if (team && !team.active) proposals.set(key, { display: team.name, action: 'blocked', teamId: team.id });
    else if (team && available.has(team.id)) proposals.set(key, { display: team.name, action: 'use', teamId: team.id });
    else if (team) proposals.set(key, { display: team.name, action: 'grant', teamId: team.id });
    else proposals.set(key, { display, action: 'create', teamId: null });
  }
  return proposals;
}

function readJob(db, tenantId, jobId) {
  const job = db.prepare('SELECT * FROM import_jobs WHERE id = ? AND tenant_id = ?').get(jobId, tenantId);
  if (!job) throw new HttpError(404, 'That import was not found.');
  return { ...job, mapping: JSON.parse(job.mapping), options: JSON.parse(job.options) };
}

function assertEditable(job) {
  if (!['mapping', 'ready'].includes(job.status)) throw new HttpError(409, 'This import has already started and can no longer be changed.');
}

// Reads the file, records the job and its raw rows, and suggests the column mapping. Creates no accounts.
function createImport(db, ctx, { orgId, filename, buffer }) {
  const org = orgId ? db.prepare('SELECT id, name FROM organisations WHERE id = ? AND tenant_id = ?').get(orgId, ctx.tenantId) : null;
  if (!org || !canSeeOrg(db, ctx.actor, org.id)) throw new HttpError(400, 'Choose the organisation the employees belong to.');
  if (!buffer || buffer.length === 0) throw new HttpError(400, 'The file is empty.');
  if (buffer.length > MAX_BYTES) throw new HttpError(413, 'The file is larger than 2 MB. Split it into smaller files.');
  const safeName = clean(String(filename || '').replace(/[\u0000-\u001f\u007f]/g, '')).slice(0, 120) || 'upload';
  const parsed = S.parseUpload(safeName, buffer);
  const [headers, ...body] = parsed.rows;
  if (!headers || headers.every((h) => clean(h) === '')) throw new HttpError(400, 'The first row must hold the column names.');
  const dataRows = body.filter((r) => r.some((c) => clean(c) !== ''));
  if (dataRows.length === 0) throw new HttpError(400, 'The file has no employee rows under the column names.');
  const suggested = suggestMapping(headers.map(clean));
  const at = ctx.at;
  return transaction(db, () => {
    const r = db.prepare(`INSERT INTO import_jobs (tenant_id, organisation_id, filename, kind, status, mapping, options, total_rows, created_by, created_by_name, created_at, updated_at)
                          VALUES (?,?,?,?,'mapping',?,?,?,?,?,?,?)`)
      .run(ctx.tenantId, org.id, safeName, parsed.kind, JSON.stringify({ headers: headers.map(clean), fields: suggested }),
        JSON.stringify({ defaultRole: 'staff', defaultTemplate: null, addExistingToOrg: false }), dataRows.length,
        ctx.actor.id, ctx.actor.full_name, at, at);
    const jobId = Number(r.lastInsertRowid);
    const insert = db.prepare('INSERT INTO import_rows (job_id, row_no, raw, data) VALUES (?,?,?,?)');
    body.forEach((row, i) => {
      if (!row.some((c) => clean(c) !== '')) return;
      const raw = row.map((c) => (c == null ? '' : String(c)));
      insert.run(jobId, i + 2, JSON.stringify(raw), JSON.stringify(dataFrom(raw, suggested)));
    });
    if (checkMapping(suggested, headers.length).length === 0) revalidate(db, ctx.tenantId, jobId, at);
    audit(db, { actor: ctx.actor, action: 'import.create', entity: 'import', entityId: jobId, ip: ctx.ip, tenantId: ctx.tenantId,
      detail: { filename: safeName, rows: dataRows.length, organisation: org.name } });
    return jobId;
  });
}

// The administrator's column choice. Re-reads every row from its raw cells. Manual corrections are discarded, but
// exclusions are kept.
function setMapping(db, ctx, jobId, fields) {
  const job = readJob(db, ctx.tenantId, jobId);
  assertEditable(job);
  const headers = job.mapping.headers;
  const mapping = {};
  for (const key of FIELD_KEYS) {
    const v = fields ? fields[key] : null;
    mapping[key] = v === '' || v == null ? null : Number(v);
  }
  const problems = checkMapping(mapping, headers.length);
  if (problems.length) throw new HttpError(400, problems.join(' '));
  transaction(db, () => {
    db.prepare('UPDATE import_jobs SET mapping = ?, updated_at = ? WHERE id = ?').run(JSON.stringify({ headers, fields: mapping }), ctx.at, jobId);
    const update = db.prepare('UPDATE import_rows SET data = ? WHERE id = ?');
    for (const row of db.prepare('SELECT id, raw, data FROM import_rows WHERE job_id = ?').all(jobId)) {
      const excluded = row.data ? JSON.parse(row.data).excluded === true : false;
      update.run(JSON.stringify({ ...dataFrom(JSON.parse(row.raw), mapping), excluded }), row.id);
    }
    revalidate(db, ctx.tenantId, jobId, ctx.at);
  });
  return jobId;
}

// The administrator approves or declines creating or granting a team that the new employees need.
function setTeamApproval(db, ctx, jobId, key, approved) {
  const job = readJob(db, ctx.tenantId, jobId);
  assertEditable(job);
  const team = db.prepare('SELECT action FROM import_teams WHERE job_id = ? AND team_key = ?').get(jobId, key);
  if (!team) throw new HttpError(404, 'That team is not part of this import.');
  if (!['create', 'grant'].includes(team.action)) throw new HttpError(400, 'This team does not need approval.');
  transaction(db, () => {
    db.prepare('UPDATE import_teams SET approved = ? WHERE job_id = ? AND team_key = ?').run(approved ? 1 : 0, jobId, key);
    revalidate(db, ctx.tenantId, jobId, ctx.at);
  });
  return jobId;
}

// Import-wide choices: the role and template for rows that do not give one, and whether existing people who are not
// yet in the organisation should be added to it.
function setOptions(db, ctx, jobId, changes) {
  const job = readJob(db, ctx.tenantId, jobId);
  assertEditable(job);
  const options = { ...job.options };
  if (changes.defaultRole !== undefined) {
    if (!IMPORTABLE_ROLES.includes(changes.defaultRole)) throw new HttpError(400, 'The default role must be Staff or Team Lead.');
    options.defaultRole = changes.defaultRole;
  }
  if (changes.defaultTemplate !== undefined) {
    const key = changes.defaultTemplate ? resolveTemplate(changes.defaultTemplate) : null;
    if (key === undefined) throw new HttpError(400, 'Choose a permission template from the list.');
    options.defaultTemplate = key;
  }
  if (changes.addExistingToOrg !== undefined) options.addExistingToOrg = changes.addExistingToOrg === true;
  transaction(db, () => {
    db.prepare('UPDATE import_jobs SET options = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(options), ctx.at, jobId);
    revalidate(db, ctx.tenantId, jobId, ctx.at);
  });
  return jobId;
}

// An administrator's correction to one row, or excluding it. Only the normalised fields change; the raw cells stay.
function editRow(db, ctx, jobId, rowId, changes) {
  const job = readJob(db, ctx.tenantId, jobId);
  assertEditable(job);
  const row = db.prepare('SELECT * FROM import_rows WHERE id = ? AND job_id = ?').get(rowId, jobId);
  if (!row) throw new HttpError(404, 'That row was not found.');
  const data = JSON.parse(row.data);
  for (const key of EDITABLE) {
    if (changes[key] !== undefined) data[key] = key === 'email' ? clean(changes[key]).toLowerCase() : clean(changes[key]);
  }
  if (changes.excluded !== undefined) data.excluded = changes.excluded === true;
  transaction(db, () => {
    db.prepare('UPDATE import_rows SET data = ? WHERE id = ?').run(JSON.stringify(data), rowId);
    revalidate(db, ctx.tenantId, jobId, ctx.at);
  });
  return rowId;
}

// The single validation pass. Rewrites every row's classification and messages, the username plan, and the team
// proposals. Nothing outside the import tables changes.
function revalidate(db, tenantId, jobId, at) {
  const job = readJob(db, tenantId, jobId);
  const rows = db.prepare('SELECT * FROM import_rows WHERE job_id = ? ORDER BY row_no').all(jobId)
    .map((row) => ({ row, d: JSON.parse(row.data), plan: resolveRow(JSON.parse(row.data), job.options) }));

  // Existing people in this tenant, who already belongs to the organisation, and who holds each employee ID.
  const people = new Map(db.prepare(`SELECT u.id, u.email, u.role FROM users u JOIN tenant_memberships tm ON tm.user_id = u.id
                                      WHERE tm.tenant_id = ?`).all(tenantId).map((u) => [u.email.toLowerCase(), { id: u.id, role: u.role }]));
  const orgMembers = new Set(db.prepare('SELECT user_id FROM org_access WHERE org_id = ?').all(job.organisation_id).map((r) => r.user_id));
  for (const u of db.prepare('SELECT id FROM users WHERE org_id = ?').all(job.organisation_id)) orgMembers.add(u.id);
  const idOwners = new Map(db.prepare(`SELECT u.employee_id AS e, u.email AS email FROM users u JOIN tenant_memberships tm ON tm.user_id = u.id
                                        WHERE tm.tenant_id = ? AND u.employee_id IS NOT NULL`).all(tenantId).map((u) => [u.e, u.email.toLowerCase()]));
  const takenUsernames = new Set(db.prepare('SELECT username FROM users').all().map((u) => u.username.toLowerCase()));

  // Team proposals come from the new accounts in the file that pass the basic checks.
  const names = new Map();
  for (const { d, plan } of rows) {
    if (d.excluded || plan.problems.length || people.has(d.email)) continue;
    for (const t of plan.teams) if (!names.has(teamKeyOf(t))) names.set(teamKeyOf(t), t);
  }
  const proposals = teamProposals(db, tenantId, job.organisation_id, names);
  const prior = new Map(db.prepare('SELECT team_key, approved FROM import_teams WHERE job_id = ?').all(jobId).map((t) => [t.team_key, t.approved]));
  db.prepare('DELETE FROM import_teams WHERE job_id = ?').run(jobId);
  const insertTeam = db.prepare('INSERT INTO import_teams (job_id, team_key, display_name, action, team_id, approved) VALUES (?,?,?,?,?,?)');
  for (const [key, p] of proposals) {
    const approved = p.action === 'use' ? 1 : (prior.has(key) ? prior.get(key) : 1);
    insertTeam.run(jobId, key, p.display, p.action, p.teamId, p.action === 'blocked' ? 0 : approved);
  }
  const teamProblem = (name) => {
    const p = proposals.get(teamKeyOf(name));
    if (p && p.action === 'blocked') return `${p.display} is inactive. Reactivate it in Configuration first.`;
    const approved = prior.has(teamKeyOf(name)) ? prior.get(teamKeyOf(name)) : 1;
    if (p && p.action !== 'use' && approved !== 1) return `${p.display} was not approved for this import.`;
    return null;
  };

  const seenEmail = new Map();
  const seenEmployeeId = new Map();
  const update = db.prepare('UPDATE import_rows SET classification = ?, messages = ?, username = ? WHERE id = ?');
  const usernameTaken = new Set(takenUsernames);
  for (const { row, d, plan } of rows) {
    if (d.excluded) {
      update.run('excluded', JSON.stringify(['Left out by the administrator.']), null, row.id);
      continue;
    }
    // An existing person is not created, so role, template and team checks do not apply to them; only the email must be usable.
    const person = people.get(d.email);
    const messages = person ? [] : [...plan.problems];
    const ownerOfId = plan.employeeId ? idOwners.get(plan.employeeId) : undefined;
    if (!person && plan.employeeId && ownerOfId !== undefined && ownerOfId !== d.email) {
      messages.push(`Employee ID ${plan.employeeId} already belongs to someone else in this workspace.`);
    }
    if (messages.length) {
      update.run('invalid', JSON.stringify(messages), null, row.id);
      continue;
    }
    if (seenEmail.has(d.email)) {
      update.run('duplicate', JSON.stringify([`Same email address as row ${seenEmail.get(d.email)}.`]), null, row.id);
      continue;
    }
    if (plan.employeeId && seenEmployeeId.has(plan.employeeId)) {
      update.run('duplicate', JSON.stringify([`Same employee ID as row ${seenEmployeeId.get(plan.employeeId)}.`]), null, row.id);
      continue;
    }
    let classification;
    if (person) {
      if (orgMembers.has(person.id)) {
        classification = 'existing';
        messages.push('Already in this organisation. Not changed.');
      } else if (person.role === 'client') {
        classification = 'existing';
        messages.push('Client accounts belong to one organisation and cannot be added here. Not changed.');
      } else if (job.options.addExistingToOrg) {
        classification = 'add_org';
        messages.push('Existing account. It will be added to this organisation.');
      } else {
        classification = 'existing';
        messages.push('Existing account. Not changed. Choose "add existing people" to add them to this organisation.');
      }
    } else {
      const problems = plan.teams.map(teamProblem).filter(Boolean);
      if (problems.length) {
        update.run('invalid', JSON.stringify(problems), null, row.id);
        continue;
      }
      classification = 'new';
    }
    seenEmail.set(d.email, row.row_no);
    if (plan.employeeId) seenEmployeeId.set(plan.employeeId, row.row_no);
    const username = classification === 'new' ? usernameFor(d.email, usernameTaken) : null;
    update.run(classification, JSON.stringify(messages), username, row.id);
  }
  db.prepare("UPDATE import_jobs SET status = 'ready', updated_at = ? WHERE id = ? AND status IN ('mapping','ready')").run(at, jobId);
}

// A username derived from the email, unique among existing accounts and earlier new ones in this file.
function usernameFor(email, taken) {
  let base = email.split('@')[0].toLowerCase().replace(/[^a-z0-9._-]+/g, '.').replace(/\.{2,}/g, '.').replace(/^[._-]+|[._-]+$/g, '');
  base = base.slice(0, 36);
  if (base.length < 3) base = (base || 'employee').padEnd(3, 'x');
  let candidate = base;
  for (let n = 2; taken.has(candidate); n += 1) candidate = `${base}-${n}`;
  taken.add(candidate);
  return candidate;
}

// How many more active users the workspace's plan allows. Null remaining means no limit.
function capacityFor(db, tenantId) {
  const limit = limitFor(db, tenantId, 'users.max');
  const used = usage(db, tenantId).users;
  const bounded = Number.isFinite(limit);
  return { limit: bounded ? limit : null, used, remaining: bounded ? Math.max(0, limit - used) : null };
}

// Counts and team proposals for the review and confirmation screens.
function summaryFor(db, jobId) {
  const counts = { new: 0, add_org: 0, existing: 0, duplicate: 0, invalid: 0, excluded: 0 };
  for (const r of db.prepare('SELECT classification, COUNT(*) AS n FROM import_rows WHERE job_id = ? GROUP BY classification').all(jobId)) {
    if (r.classification in counts) counts[r.classification] = r.n;
  }
  const teams = db.prepare('SELECT team_key, display_name, action, approved FROM import_teams WHERE job_id = ? ORDER BY display_name').all(jobId);
  return {
    counts,
    teams: teams.map((t) => ({ key: t.team_key, name: t.display_name, action: t.action, approved: !!t.approved })),
    teamCounts: {
      create: teams.filter((t) => t.action === 'create' && t.approved).length,
      grant: teams.filter((t) => t.action === 'grant' && t.approved).length,
      blocked: teams.filter((t) => t.action === 'blocked').length,
    },
  };
}

module.exports = {
  FIELDS, FIELD_KEYS, MAX_BYTES, IMPORTABLE_ROLES, capacityFor, createImport, setMapping, setOptions, setTeamApproval, editRow, revalidate, summaryFor, readJob,
  resolveRow, splitTeams, suggestMapping, checkMapping, teamKeyOf, usernameFor,
};
