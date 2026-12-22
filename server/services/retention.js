'use strict';
// Automatic retention (approved policy). Runs on a timer and at start-up, inside one transaction per tenant.
//
//   Original employee-import files ....... never stored by this application. Nothing to delete.
//   Row-level personal data in imports ... removed after 30 days. The row keeps its number, outcome and linked
//                                          account, so the import history stays readable.
//   Import file name ..................... removed with the row data (file names can contain personal details).
//   Import summary and audit metadata .... kept (one year, subject to contract and law; not purged here).
//   Invitation links ..................... unusable at once when accepted or revoked, and when expired.
//   Accounts, memberships, tickets ....... never deleted by this job.
//
// Every run is idempotent: data already removed is recognised and skipped, and a run that changes nothing writes
// no audit row. The audit row records counts only, never personal data.
const D = require('../lib/domain');
const { transaction } = require('../db/database');
const { audit } = require('./actions');

const IMPORT_DETAIL_DAYS = 30;
const REMOVED_FILENAME = '[removed by retention policy]';
const DAY_MS = 24 * 60 * 60 * 1000;

// Removes row-level personal data from import jobs older than the window. Returns the count per tenant.
function purgeImportDetail(db, now) {
  const cutoff = new Date(Date.parse(now) - IMPORT_DETAIL_DAYS * DAY_MS).toISOString();
  const jobs = db.prepare(
    `SELECT id, tenant_id, status FROM import_jobs WHERE created_at < ? AND filename <> ?`
  ).all(cutoff, REMOVED_FILENAME);
  const perTenant = new Map();
  for (const job of jobs) {
    // A job still processing is left alone; the run that finishes it will clear it on a later sweep.
    if (job.status === 'processing') continue;
    if (job.status === 'mapping' || job.status === 'ready') {
      db.prepare("UPDATE import_jobs SET status = 'cancelled', error = ?, updated_at = ? WHERE id = ?")
        .run('Cancelled: the import passed the 30-day retention window before it was confirmed.', now, job.id);
    }
    db.prepare(`UPDATE import_rows SET raw = '{}', data = '{}', username = NULL, messages = '[]', error = NULL WHERE job_id = ?`).run(job.id);
    db.prepare('UPDATE import_jobs SET filename = ?, updated_at = ? WHERE id = ?').run(REMOVED_FILENAME, now, job.id);
    perTenant.set(job.tenant_id, (perTenant.get(job.tenant_id) || 0) + 1);
  }
  return perTenant;
}

// Organisation imports: after the retention window, contact details and the cells of each row are cleared. The
// classification and the organisations that were created are kept as history. An import never confirmed is cancelled.
function purgeOrgImportDetail(db, now) {
  const cutoff = new Date(Date.parse(now) - IMPORT_DETAIL_DAYS * DAY_MS).toISOString();
  const jobs = db.prepare('SELECT id, tenant_id, status FROM org_import_jobs WHERE created_at < ?').all(cutoff);
  const perTenant = new Map();
  for (const job of jobs) {
    if (job.status === 'mapping' || job.status === 'ready') {
      db.prepare("UPDATE org_import_jobs SET status = 'cancelled', confirmed_at = NULL WHERE id = ?").run(job.id);
    }
    const cleared = db.prepare("UPDATE org_import_rows SET cells = '[]', overrides = '{}', data = '{}', messages = '[]' WHERE job_id = ? AND cells <> '[]'").run(job.id).changes;
    if (cleared) perTenant.set(job.tenant_id, (perTenant.get(job.tenant_id) || 0) + 1);
  }
  return perTenant;
}

// Makes invitation links unusable: accepted and revoked links at once, expired links once they have expired.
// The stored hash is replaced by a marker that no real token can match. The invitation record itself stays.
function purgeInvitationTokens(db, now) {
  const rows = db.prepare(
    `SELECT id, tenant_id, status, token_hash, expires_at FROM user_invitations
      WHERE (status IN ('accepted','revoked') OR (status = 'pending' AND expires_at <= ?))
        AND token_hash NOT LIKE 'used-%' AND token_hash NOT LIKE 'expired-%'`
  ).all(now);
  const perTenant = new Map();
  for (const row of rows) {
    const marker = row.status === 'pending' ? `expired-${row.id}` : `used-${row.id}`;
    db.prepare('UPDATE user_invitations SET token_hash = ? WHERE id = ?').run(marker, row.id);
    perTenant.set(row.tenant_id, (perTenant.get(row.tenant_id) || 0) + 1);
  }
  return perTenant;
}

// One sweep over all tenants. Returns the counts that were changed, for tests and the audit trail.
function runRetention(db, { now = D.nowIso() } = {}) {
  return transaction(db, () => {
    const imports = purgeImportDetail(db, now);
    const invitations = purgeInvitationTokens(db, now);
    const orgImports = purgeOrgImportDetail(db, now);
    const tenants = new Set([...imports.keys(), ...invitations.keys(), ...orgImports.keys()]);
    for (const tenantId of tenants) {
      audit(db, {
        actor: null,
        action: 'retention.run',
        entity: 'system',
        detail: { importJobsCleared: imports.get(tenantId) || 0, invitationTokensRemoved: invitations.get(tenantId) || 0, orgImportJobsCleared: orgImports.get(tenantId) || 0 },
        tenantId,
      });
    }
    return {
      importJobsCleared: [...imports.values()].reduce((a, b) => a + b, 0),
      invitationTokensRemoved: [...invitations.values()].reduce((a, b) => a + b, 0),
      orgImportJobsCleared: [...orgImports.values()].reduce((a, b) => a + b, 0),
    };
  });
}

// Starts the periodic sweep. Returns a stop function. The timer is unref'd so it never keeps the process alive.
function startRetentionSchedule(db, { intervalMs = 60 * 60 * 1000, log = () => {} } = {}) {
  const sweep = () => {
    try {
      const result = runRetention(db);
      if (result.importJobsCleared || result.invitationTokensRemoved) log(`Retention: ${JSON.stringify(result)}`);
    } catch (err) {
      log(`Retention failed: ${err.message}`);
    }
  };
  sweep();
  const timer = setInterval(sweep, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}

module.exports = { runRetention, startRetentionSchedule, IMPORT_DETAIL_DAYS, REMOVED_FILENAME };
