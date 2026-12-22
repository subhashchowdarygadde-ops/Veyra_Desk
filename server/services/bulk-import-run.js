'use strict';
// Bulk onboarding, part 2: creating the accounts a confirmed import plans. Each employee is created in its own
// transaction together with the row's result, so an interrupted import resumes without creating anyone twice.
// Processing runs in the background in small batches, so the server keeps answering other requests.
const { transaction } = require('../db/database');
const { HttpError } = require('../lib/http');
const { createAccount, assertEmailAvailable } = require('./accounts');
const { createTeam } = require('./catalogue-admin');
const { issueInvitation } = require('./invitations');
const { deliverInvitation } = require('./mail');
const { addMember } = require('./memberships');
const { grantOrgAccess } = require('../auth/access');
const { audit } = require('./actions');
const B = require('./bulk-import');

const BATCH = 25;
const running = new Set();
const now = () => new Date().toISOString();

// Checks the counts the administrator reviewed against the stored plan, then queues the job. The check stops a
// plan that changed under the administrator from being applied without review.
function confirm(db, ctx, jobId, expected) {
  const job = B.readJob(db, ctx.tenantId, jobId);
  if (job.status === 'mapping') throw new HttpError(400, 'Map the columns before confirming.');
  if (job.status !== 'ready') throw new HttpError(409, 'This import has already been confirmed.');
  const summary = B.summaryFor(db, jobId);
  const actual = { ...summary.counts, teamCreate: summary.teamCounts.create, teamGrant: summary.teamCounts.grant };
  const keys = Object.keys(actual);
  const matches = expected && keys.every((k) => Number(expected[k]) === actual[k]);
  if (!matches) throw new HttpError(409, 'The plan changed since you reviewed it. Review the counts again before confirming.');
  if (actual.new + actual.add_org === 0) throw new HttpError(400, 'Nothing to import: no employee would be created or added.');
  const capacity = B.capacityFor(db, ctx.tenantId);
  if (capacity.remaining !== null && actual.new > capacity.remaining) {
    throw new HttpError(403, `This import would create ${actual.new} accounts, but your plan has room for ${capacity.remaining} more active users. Remove some rows, or ask your administrator to change the subscription.`);
  }
  transaction(db, () => {
    const started = db.prepare("UPDATE import_jobs SET status = 'processing', updated_at = ? WHERE id = ? AND status = 'ready'").run(now(), jobId);
    if (started.changes !== 1) throw new HttpError(409, 'This import has already been confirmed.');
    db.prepare("UPDATE import_rows SET result = CASE WHEN classification IN ('new','add_org') THEN 'pending' ELSE 'skipped' END WHERE job_id = ?").run(jobId);
    db.prepare("UPDATE import_teams SET result = 'done' WHERE job_id = ? AND action = 'use'").run(jobId);
    audit(db, { actor: ctx.actor, action: 'import.confirm', entity: 'import', entityId: jobId, ip: ctx.ip, tenantId: ctx.tenantId, detail: actual });
  });
  start(db, ctx, jobId);
  return jobId;
}

// Resumes an import that stopped (server restart or failure). Rows that failed are tried again; nothing that was
// created is created twice, because each created account already has its row marked.
function resume(db, ctx, jobId) {
  const job = B.readJob(db, ctx.tenantId, jobId);
  if (running.has(jobId)) return jobId;
  if (!['processing', 'completed_with_errors', 'failed'].includes(job.status)) throw new HttpError(409, 'This import cannot be resumed.');
  transaction(db, () => {
    db.prepare("UPDATE import_jobs SET status = 'processing', error = NULL, finished_at = NULL, updated_at = ? WHERE id = ?").run(now(), jobId);
    db.prepare("UPDATE import_rows SET result = 'pending', error = NULL WHERE job_id = ? AND result = 'failed'").run(jobId);
    db.prepare("UPDATE import_teams SET result = 'pending' WHERE job_id = ? AND result = 'failed'").run(jobId);
  });
  start(db, ctx, jobId);
  return jobId;
}

// Cancels an import before it starts. Nothing has been created yet, so nothing needs undoing.
function cancel(db, ctx, jobId) {
  const job = B.readJob(db, ctx.tenantId, jobId);
  if (!['mapping', 'ready'].includes(job.status)) throw new HttpError(409, 'Only an import that has not started can be cancelled.');
  db.prepare("UPDATE import_jobs SET status = 'cancelled', updated_at = ? WHERE id = ?").run(now(), jobId);
  return jobId;
}

function start(db, ctx, jobId) {
  if (running.has(jobId)) return;
  running.add(jobId);
  const actor = { id: ctx.actor.id, full_name: ctx.actor.full_name };
  setImmediate(() => step(db, { tenantId: ctx.tenantId, actor, ip: ctx.ip, mailer: ctx.mailer || null, publicUrl: ctx.publicUrl }, jobId));
}

// One batch per turn, so other requests are answered between batches.
async function step(db, ctx, jobId) {
  try {
    const job = B.readJob(db, ctx.tenantId, jobId);
    processTeams(db, ctx, job);
    const { more, links } = processBatch(db, ctx, job);
    // The links go out once the batch has committed, so no network call happens inside a transaction.
    await sendLinks(db, ctx, links);
    if (more) {
      setImmediate(() => step(db, ctx, jobId));
      return;
    }
    finish(db, ctx, jobId);
  } catch (err) {
    db.prepare("UPDATE import_jobs SET status = 'failed', error = ?, finished_at = ?, updated_at = ? WHERE id = ?")
      .run('The import stopped unexpectedly. Resume it, or check the server log.', now(), now(), jobId);
  }
  if (db.prepare('SELECT status FROM import_jobs WHERE id = ?').get(jobId).status !== 'processing') running.delete(jobId);
}

// Creates approved teams that do not exist yet, and grants existing teams to the organisation where needed.
function processTeams(db, ctx, job) {
  const teams = db.prepare("SELECT * FROM import_teams WHERE job_id = ? AND approved = 1 AND result = 'pending' AND action IN ('create','grant')").all(job.id);
  for (const t of teams) {
    try {
      transaction(db, () => {
        const teamId = t.action === 'create'
          ? createTeam(db, { tenantId: ctx.tenantId, actor: ctx.actor, ip: ctx.ip, at: now() }, { name: t.display_name }).id
          : t.team_id;
        if (t.action === 'grant') {
          db.prepare('INSERT OR IGNORE INTO organisation_team_access (tenant_id, organisation_id, team_id, granted_at) VALUES (?, ?, ?, ?)')
            .run(ctx.tenantId, job.organisation_id, teamId, now());
        }
        db.prepare("UPDATE import_teams SET team_id = ?, result = 'done' WHERE id = ?").run(teamId, t.id);
      });
    } catch (err) {
      db.prepare("UPDATE import_teams SET result = 'failed' WHERE id = ?").run(t.id);
    }
  }
}

// Processes up to BATCH pending rows. Returns whether more remain, and the invitation links created in this batch.
function processBatch(db, ctx, job) {
  const rows = db.prepare(`SELECT * FROM import_rows WHERE job_id = ? AND result = 'pending' AND classification IN ('new','add_org')
                           ORDER BY row_no LIMIT ?`).all(job.id, BATCH);
  const links = [];
  for (const row of rows) {
    const link = processRow(db, ctx, job, row);
    if (link) links.push(link);
  }
  const more = db.prepare(`SELECT 1 FROM import_rows WHERE job_id = ? AND result = 'pending' AND classification IN ('new','add_org') LIMIT 1`).get(job.id) !== undefined;
  return { more, links };
}

// Emails the invitation links created in a batch. Each attempt is recorded in the audit trail without the link. A
// failed send leaves the invitation pending; an administrator can resend it from the Invitations screen. The link is
// held only in memory until it is sent, and is never stored.
async function sendLinks(db, ctx, links) {
  if (!links.length) return;
  const tenantName = db.prepare('SELECT name FROM tenants WHERE id = ?').get(ctx.tenantId).name;
  for (const link of links) {
    await deliverInvitation(db, ctx.mailer, {
      tenantId: ctx.tenantId,
      invitationId: link.invitationId,
      sendCount: 1,
      to: link.to,
      fullName: link.fullName,
      tenantName,
      inviteUrl: link.inviteUrl,
      expiresAt: link.expiresAt,
      publicUrl: ctx.publicUrl,
      actor: ctx.actor,
      ip: ctx.ip,
    });
  }
}

// One employee. The account, its organisation access, invitation and team memberships, and the row result commit
// together; on failure the whole employee rolls back and the row is marked failed with a readable reason.
function processRow(db, ctx, job, row) {
  const d = JSON.parse(row.data);
  const plan = B.resolveRow(d, job.options);
  const rc = { tenantId: ctx.tenantId, actor: ctx.actor, ip: ctx.ip, at: now() };
  let issued = null;
  try {
    transaction(db, () => {
      if (row.classification === 'add_org') {
        const person = db.prepare(`SELECT u.id FROM users u JOIN tenant_memberships tm ON tm.user_id = u.id
                                   WHERE u.email = ? AND tm.tenant_id = ?`).get(d.email, ctx.tenantId);
        if (!person) throw new HttpError(409, 'The existing account is no longer in this workspace.');
        grantOrgAccess(db, person.id, [job.organisation_id]);
        audit(db, { actor: ctx.actor, action: 'import.add_org', entity: 'user', entityId: person.id, ip: ctx.ip, tenantId: ctx.tenantId, detail: { importId: job.id, organisationId: job.organisation_id } });
        db.prepare("UPDATE import_rows SET result = 'joined', user_id = ?, error = NULL WHERE id = ?").run(person.id, row.id);
        return;
      }
      // Re-checked at creation, within this workspace only: the email may have been taken since the review.
      // Another workspace's use of the address is neither checked nor reported.
      assertEmailAvailable(db, ctx.tenantId, d.email);
      const teamIds = plan.teams.map((name) => {
        const t = db.prepare('SELECT team_id, result FROM import_teams WHERE job_id = ? AND team_key = ?').get(job.id, B.teamKeyOf(name));
        if (!t || t.result !== 'done' || !t.team_id) throw new HttpError(409, `The team ${name} could not be created or granted.`);
        return t.team_id;
      });
      const { user } = createAccount(db, rc, {
        username: row.username, fullName: d.fullName, email: d.email, role: plan.role, permissionTemplate: plan.template,
        orgId: null, employeeId: plan.employeeId, jobTitle: d.jobTitle || null,
      }, 'invitation');
      grantOrgAccess(db, user.id, [job.organisation_id]);
      issued = issueInvitation(db, rc, user.id);
      teamIds.forEach((teamId, i) => addMember(db, rc, teamId, user.id, { primary: i === 0, reason: `Bulk onboarding import ${job.id}` }));
      db.prepare("UPDATE import_rows SET result = 'created', user_id = ?, error = NULL WHERE id = ?").run(user.id, row.id);
    });
    // Only a committed account yields a link to send.
    return issued
      ? { invitationId: issued.invitation.id, to: issued.invitation.email, fullName: issued.invitation.fullName, inviteUrl: issued.inviteUrl, expiresAt: issued.invitation.expiresAt }
      : null;
  } catch (err) {
    // The message is the server's own readable reason; nothing from the spreadsheet beyond the row is repeated.
    const message = err instanceof HttpError ? err.message : 'The account could not be created.';
    db.prepare("UPDATE import_rows SET result = 'failed', error = ? WHERE id = ?").run(message, row.id);
    return null;
  }
}

function finish(db, ctx, jobId) {
  const failed = db.prepare("SELECT COUNT(*) AS n FROM import_rows WHERE job_id = ? AND result = 'failed'").get(jobId).n;
  const status = failed ? 'completed_with_errors' : 'completed';
  const counts = Object.fromEntries(db.prepare('SELECT result, COUNT(*) AS n FROM import_rows WHERE job_id = ? GROUP BY result').all(jobId).map((r) => [r.result, r.n]));
  transaction(db, () => {
    db.prepare('UPDATE import_jobs SET status = ?, finished_at = ?, updated_at = ? WHERE id = ?').run(status, now(), now(), jobId);
    audit(db, { actor: ctx.actor, action: 'import.complete', entity: 'import', entityId: jobId, ip: ctx.ip, tenantId: ctx.tenantId, detail: { status, results: counts } });
  });
  running.delete(jobId);
}

module.exports = { confirm, resume, cancel, BATCH, isRunning: (jobId) => running.has(jobId) };
