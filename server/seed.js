'use strict';
// Demo data for a financial-software support team. All people, organisations and
// issues are fictional. Run with:  npm run seed   (add -- --force to wipe existing data)
// Only a disposable database is accepted; see server/db/destructive-guard.js.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const config = require('./config/settings');
const { openDatabase, transaction, resetDatabase } = require('./db/database');
const { assertDisposableSeedTarget, GuardError } = require('./db/destructive-guard');
const { defaultTenantId } = require('./db/tenancy');
const { seedRecords } = require('./db/catalogue');
const { addMember } = require('./services/memberships');
const { syncUserRbac, assignStaffTemplate } = require('./db/rbac');
const { grantOrgAccess } = require('./auth/access');
const { hashPassword } = require('./auth/security');
const S = require('./services/actions');

// Never written in the source. Set VEYRA_TEST_PASSWORD to choose it (the browser checks need the same value);
// otherwise each run makes a random one, and "npm run seed" prints it.
const DEMO_PASSWORD = process.env.VEYRA_TEST_PASSWORD || `Demo-${crypto.randomBytes(9).toString('hex')}-1`;
const DAY = 86400000;

// The demo workspace's own starter catalogue. Production tenants never receive these: they start empty.
const DEMO_CATALOGUE = {
  teams: ['Support', 'Product', 'Advisory', 'Implementation'],
  products: ['Core Platform', 'Reporting', 'Benchmarks', 'Transactions', 'Valuations', 'Integrations', 'Data Import', 'Risk Analytics'],
  categories: ['Calculation query', 'Data issue', 'Configuration', 'Performance', 'Report query', 'Access / login', 'Feature request', 'Other'],
};
const DEMO_RECOGNITION_CATEGORIES = [
  ['Excellent technical support', 'Deep technical help that solved a hard problem.', 10],
  ['Quick resolution', 'Fast turnaround on an urgent problem.', 10],
  ['Proactive investigation', 'Spotted and explained a problem before we raised it.', 10],
  ['Clear communication', 'Updates that were easy to follow and kept us informed.', 5],
  ['Outstanding ownership', 'Took full responsibility and followed the issue through.', 15],
  ['Going the extra mile', 'Went beyond the request to help us.', 15],
  ['Excellent teamwork', 'Worked well with our team and other colleagues.', 5],
  ['Customer satisfaction', 'Overall a very good support experience.', 5],
];
const HOUR = 3600000;

const ORGS = ['Northbridge Asset Management', 'Meridian Pension Trust', 'Halden Wealth Partners'];

// Staff carry an explicit permission template (template); their team membership is set separately below.
const USERS = [
  { username: 'admin', fullName: 'Avery Morgan', email: 'avery.morgan@example.com', role: 'administrator' },
  { username: 'lead', fullName: 'Jordan Lee', email: 'jordan.lee@example.com', role: 'team_lead' },
  { username: 'support1', fullName: 'Sam Okafor', email: 'sam.okafor@example.com', role: 'staff', template: 'support_engineer' },
  { username: 'support2', fullName: 'Mei Tanaka', email: 'mei.tanaka@example.com', role: 'staff', template: 'support_engineer' },
  { username: 'product1', fullName: 'Lucas Berg', email: 'lucas.berg@example.com', role: 'staff', template: 'support_engineer' },
  { username: 'advisory1', fullName: 'Hannah Cole', email: 'hannah.cole@example.com', role: 'staff', template: 'support_engineer' },
  { username: 'impl1', fullName: 'Ravi Iyer', email: 'ravi.iyer@example.com', role: 'staff', template: 'support_engineer' },
  { username: 'client.nb1', fullName: 'Elena Brooks', email: 'elena.brooks@example.com', role: 'client', org: 0 },
  { username: 'client.nb2', fullName: 'Tom Whitfield', email: 'tom.whitfield@example.com', role: 'client', org: 0 },
  { username: 'client.mp1', fullName: 'Grace Okonkwo', email: 'grace.okonkwo@example.com', role: 'client', org: 1 },
  { username: 'client.hw1', fullName: 'Marcus Lindqvist', email: 'marcus.lindqvist@example.com', role: 'client', org: 2 },
];

const TEMPLATES = [
  ['Issue acknowledgement', 'Acknowledgement: {{issue_key}} - {{issue_title}}',
    'Dear {{client_name}},\n\nThank you for raising {{issue_key}} ({{issue_title}}). We have registered the issue and our team is reviewing it. We will confirm the next steps shortly.\n\nKind regards,\n{{sender_name}}'],
  ['Initial investigation update', 'Update on {{issue_key}} - investigation started',
    'Dear {{client_name}},\n\nWe have started investigating {{issue_key}}. At this stage we are reviewing the configuration and the source data. We will share our initial findings as soon as they are available.\n\nKind regards,\n{{sender_name}}'],
  ['Request for additional information', '{{issue_key}}: information needed to progress',
    'Dear {{client_name}},\n\nTo continue the investigation of {{issue_key}}, please provide the following:\n\n1. The affected account or portfolio codes\n2. The reporting date or period concerned\n3. Any screenshots or extracts showing the difference\n\nThank you,\n{{sender_name}}'],
  ['Pending internal investigation', 'Update on {{issue_key}} - further analysis in progress',
    'Dear {{client_name}},\n\nOur technical team is completing the analysis of {{issue_key}}. We expect to provide a further update by {{target_date}}.\n\nKind regards,\n{{sender_name}}'],
  ['Product team escalation', '{{issue_key}}: escalated to the product team',
    'Dear {{client_name}},\n\nWe have escalated {{issue_key}} to our product team because it requires a change to the platform. We will keep you informed of progress and expected timescales.\n\nKind regards,\n{{sender_name}}'],
  ['Root cause explanation', 'Root cause identified for {{issue_key}}',
    'Dear {{client_name}},\n\nWe have identified the root cause of {{issue_key}}:\n\n[Describe the cause in plain terms]\n\nThe impact was [describe impact]. The corrective action is [describe action].\n\nKind regards,\n{{sender_name}}'],
  ['Workaround provided', '{{issue_key}}: workaround available',
    'Dear {{client_name}},\n\nA workaround is available for {{issue_key}} while the permanent fix is being prepared:\n\n[Describe the workaround steps]\n\nPlease let us know whether this meets your needs.\n\nKind regards,\n{{sender_name}}'],
  ['Resolution confirmation', '{{issue_key}} resolved - please confirm',
    'Dear {{client_name}},\n\nWe believe {{issue_key}} has been resolved. Please confirm the results look correct on your side. If we do not hear from you within five business days we will mark the issue as resolved.\n\nKind regards,\n{{sender_name}}'],
  ['Follow-up reminder', 'Reminder: {{issue_key}} is awaiting your response',
    'Dear {{client_name}},\n\nThis is a friendly reminder that we are waiting for your response on {{issue_key}}. Progress is on hold until we receive the information requested.\n\nKind regards,\n{{sender_name}}'],
  ['Issue closure', '{{issue_key}} closed',
    'Dear {{client_name}},\n\nWe are closing {{issue_key}} ({{issue_title}}) as it has been resolved and no further action is required. If the issue recurs, please reply to this message or raise a new issue quoting {{issue_key}}.\n\nThank you for your support,\n{{sender_name}}'],
];

// status path excludes the initial "New" state; the last item is the current status.
const ISSUES = [
  { org: 0, title: 'Benchmark return mismatch for Global Equity composite', product: 'Benchmarks', category: 'Calculation query', priority: 'High', team: 'Support', assignee: 'support1', ageDays: 9, targetDays: 5, path: ['Acknowledged', 'Under Investigation'], ref: 'NB-30142',
    desc: 'The March return for the Global Equity composite differs from the index provider file by 0.12%. Attribution totals reconcile, so the difference appears to sit in the benchmark mapping.' },
  { org: 0, title: 'Missing FX rates for JPY valuations from 14 March', product: 'Valuations', category: 'Data issue', priority: 'Critical', team: 'Support', assignee: 'support2', ageDays: 2, targetDays: 1, path: ['Acknowledged', 'Under Investigation'], ref: 'NB-30188',
    desc: 'The daily FX feed has no JPY rates after 14 March, so JPY holdings are valued at the last known rate. Client NAV is affected.' },
  { org: 0, title: 'Quarterly report pack not sent by scheduler', product: 'Reporting', category: 'Report query', priority: 'High', team: 'Support', assignee: 'support1', ageDays: 6, targetDays: 10, path: ['Acknowledged', 'Under Investigation', 'Awaiting Client'], ref: 'NB-30170',
    desc: 'The scheduled quarterly pack did not generate for the Northbridge UK fund range. The schedule shows as active with no error in the log.' },
  { org: 0, title: 'Trade import rejects negative settlement amounts', product: 'Data Import', category: 'Data issue', priority: 'Medium', team: 'Product', assignee: 'support2', ageDays: 12, targetDays: 20, path: ['Acknowledged', 'Under Investigation', 'Awaiting Product Team'], ref: 'NB-30101',
    desc: 'Trades with a negative settlement amount (for example, a cash-in-lieu reversal) are rejected by the import validation rule.' },
  { org: 0, title: 'Risk dashboard times out for portfolios above 800 holdings', product: 'Risk Analytics', category: 'Performance', priority: 'High', team: 'Implementation', assignee: 'impl1', ageDays: 15, targetDays: 10, path: ['Acknowledged', 'Under Investigation', 'Awaiting Internal Team'], ref: 'NB-30066',
    desc: 'The risk dashboard times out for the two largest model portfolios. Smaller portfolios load in under five seconds.' },
  { org: 0, title: 'Access denied for new analyst after role migration', product: 'Core Platform', category: 'Access / login', priority: 'Medium', team: 'Support', assignee: 'support2', ageDays: 20, targetDays: 25, path: ['Acknowledged', 'Under Investigation', 'Solution Provided'], ref: 'NB-29990',
    desc: 'A new analyst cannot open the Benchmarks module after the role migration on 1 March.' },
  { org: 0, title: 'Request: export custom peer groups to Excel', product: 'Reporting', category: 'Feature request', priority: 'Low', team: 'Product', assignee: null, ageDays: 1, targetDays: 60, path: [], ref: '',
    desc: 'Please add an Excel export for custom peer groups. Today we copy the values manually each month.' },
  { org: 0, title: 'Attribution effects do not sum to total active return (Q1)', product: 'Core Platform', category: 'Calculation query', priority: 'Critical', team: 'Advisory', assignee: 'advisory1', ageDays: 30, targetDays: 3, path: ['Acknowledged', 'Under Investigation', 'Resolved'], ref: 'NB-29871',
    desc: 'The Q1 attribution effects for the Balanced mandate do not add up to the total active return.',
    resolution: 'Root cause: a corporate action in the period was booked with a zero price. The price was corrected, attribution was recalculated, and the effects now reconcile to total return within 0.0001%.' },
  { org: 1, title: 'Valuation run fails on day 3 of the month', product: 'Valuations', category: 'Performance', priority: 'High', team: 'Product', assignee: 'product1', ageDays: 4, targetDays: 8, path: ['Acknowledged', 'Under Investigation'], ref: 'MP-7710',
    desc: 'The monthly valuation run for the private credit fund fails on the third business day with a timeout during the accrual step.' },
  { org: 1, title: 'Duplicate positions appear after a spin-off', product: 'Transactions', category: 'Data issue', priority: 'High', team: 'Support', assignee: 'support1', ageDays: 8, targetDays: 9, path: ['Acknowledged', 'Under Investigation', 'Monitoring'], ref: 'MP-7698',
    desc: 'After the spin-off on ACME Holdings, the parent and the new entity both appear as held positions for the same account.' },
  { org: 1, title: 'How is cash flow timing weighted in returns?', product: 'Benchmarks', category: 'Other', priority: 'Low', team: 'Advisory', assignee: 'advisory1', ageDays: 45, targetDays: 50, path: ['Acknowledged', 'Under Investigation', 'Resolved', 'Closed'], ref: '',
    desc: 'We would like to understand how the platform weights cash flows in the money-weighted return calculation.',
    resolution: 'Explained the cash-flow timing hierarchy and shared the relevant section of the reference guide.' },
  { org: 1, title: 'Benchmark data not loaded for new index family', product: 'Benchmarks', category: 'Data issue', priority: 'Medium', team: 'Implementation', assignee: 'impl1', ageDays: 3, targetDays: 14, path: ['Acknowledged'], ref: 'MP-7725',
    desc: 'The new equity index family was approved last week but the benchmark loader has not picked up the series yet.' },
  { org: 2, title: 'Performance report shows zero contribution for cash line', product: 'Reporting', category: 'Report query', priority: 'Medium', team: 'Support', assignee: 'support2', ageDays: 5, targetDays: 12, path: ['Acknowledged', 'Under Investigation'], ref: 'HW-4402',
    desc: 'The cash line in the performance contribution report shows zero, although cash is 3.4% of the portfolio.' },
  { org: 2, title: 'Unable to sign in after password reset', product: 'Core Platform', category: 'Access / login', priority: 'Critical', team: 'Support', assignee: 'support1', ageDays: 1, targetDays: 1, path: ['Acknowledged', 'Under Investigation', 'Solution Provided'], ref: 'HW-4419',
    desc: 'Two users cannot sign in after their passwords were reset. The reset emails arrive and the links work.' },
  { org: 2, title: 'Custodian feed delayed by one business day', product: 'Integrations', category: 'Data issue', priority: 'High', team: 'Support', assignee: 'support2', ageDays: 7, targetDays: 9, path: ['Acknowledged', 'Under Investigation', 'Awaiting Client'], ref: 'HW-4380',
    desc: 'The custodian position file has arrived one business day late for the last three runs.' },
  { org: 2, title: 'Dividend withholding tax rates for Nordic accounts', product: 'Transactions', category: 'Configuration', priority: 'Low', team: 'Implementation', assignee: 'impl1', ageDays: 18, targetDays: 30, path: ['Acknowledged', 'Under Investigation', 'Monitoring'], ref: 'HW-4301',
    desc: 'Please confirm the withholding tax rates configured for Nordic dividend income against the treaty table.' },
  { org: 2, title: 'Holdings export missing ISIN column', product: 'Reporting', category: 'Report query', priority: 'Medium', team: 'Support', assignee: 'support1', ageDays: 25, targetDays: 27, path: ['Acknowledged', 'Under Investigation', 'Resolved'], ref: 'HW-4270',
    desc: 'The quarterly holdings export no longer includes the ISIN column.',
    resolution: 'The export template was missing the ISIN field after an upgrade. The template was restored and a regression check was added to the release checklist.' },
  { org: 0, title: 'Benchmark return mismatch for Global Equity II composite', product: 'Benchmarks', category: 'Calculation query', priority: 'Medium', team: 'Support', assignee: null, ageDays: 2, targetDays: 10, path: [], ref: 'NB-30150',
    desc: 'The same benchmark mapping issue appears to affect the second Global Equity composite. Please check whether this is the same root cause.', duplicateOf: 0 },
];

const CLIENT_MESSAGES = [
  'Thank you for picking this up. Let us know if you need the sample file.',
  'This is blocking our month-end sign-off, so any update would help.',
  'Please see the attached extract showing the difference.',
  'Our operations team has asked for an update before tomorrow morning.',
];
const INTERNAL_FINDINGS = [
  'Reproduced in UAT. Checking the mapping table and the last change log.',
  'Compared the source file with the stored data. The difference starts on a single date.',
  'Checked the job logs; no errors were raised, which suggests a silent skip.',
  'Confirmed with the data team that the feed was late on the affected days.',
];
const CLIENT_UPDATES = [
  'We have reproduced the problem and are working on the fix. We will confirm the next step by close of business.',
  'Our analysis points to the source data rather than the calculation. We are checking this with the data provider.',
  'Thank you for the extract. It has helped us narrow the cause, and we will share the root cause shortly.',
];

function seedDemo(db, { now = Date.now() } = {}) {
  const iso = (ms) => new Date(ms).toISOString();
  const createdAt = iso(now);
  const tenantId = defaultTenantId(db); // demo data belongs to the pilot tenant
  return transaction(db, () => {
    const orgIds = ORGS.map((name) =>
      Number(db.prepare('INSERT INTO organisations (name, tenant_id, created_at) VALUES (?, ?, ?)').run(name, tenantId, createdAt).lastInsertRowid));
    seedRecords(db, tenantId, DEMO_CATALOGUE, createdAt);
    DEMO_RECOGNITION_CATEGORIES.forEach(([name, description, points], i) => {
      db.prepare('INSERT OR IGNORE INTO appreciation_categories (tenant_id, name, description, points, sort_order, created_at, updated_at) VALUES (?,?,?,?,?,?,?)')
        .run(tenantId, name, description, points, i + 1, createdAt, createdAt);
    });
    const users = {};
    const hash = hashPassword(DEMO_PASSWORD);
    for (const u of USERS) {
      const id = Number(db.prepare(
        `INSERT INTO users (username, full_name, email, org_id, role, password_hash, must_change_password, active, created_at, updated_at)
         VALUES (?,?,?,?,?,?,0,1,?,?)`
      ).run(u.username, u.fullName, u.email, u.org === undefined ? null : orgIds[u.org], u.role, hash, createdAt, createdAt).lastInsertRowid);
      db.prepare(`INSERT INTO tenant_memberships (user_id, tenant_id, status, created_at) VALUES (?,?,'active',?)`).run(id, tenantId, createdAt);
      syncUserRbac(db, id, createdAt);
      if (u.template) assignStaffTemplate(db, id, u.template, createdAt);
      users[u.username] = { id, full_name: u.fullName, role: u.role, org_id: u.org === undefined ? null : orgIds[u.org] };
    }
    // Demo staff are explicitly granted every demo organisation (decision C1: grants are never implicit).
    for (const u of Object.values(users)) if (u.role !== 'client') grantOrgAccess(db, u.id, orgIds);
    // Demo team membership, set explicitly (a role never creates membership).
    const DEMO_MEMBERSHIPS = { support1: 'Support', support2: 'Support', product1: 'Product', advisory1: 'Advisory', impl1: 'Implementation' };
    for (const [username, team] of Object.entries(DEMO_MEMBERSHIPS)) {
      const teamId = db.prepare('SELECT id FROM teams WHERE tenant_id = ? AND name = ?').get(tenantId, team).id;
      addMember(db, { tenantId, actor: null, at: createdAt }, teamId, users[username].id, { primary: true, reason: 'demo setup' });
    }
    for (const [name, subject, body] of TEMPLATES) {
      db.prepare('INSERT INTO templates (tenant_id, name, subject, body, updated_at, updated_by) VALUES (?,?,?,?,?,?)')
        .run(tenantId, name, subject, body, createdAt, users.lead.id);
    }

    const clientFor = (orgIdx) => USERS.find((u) => u.role === 'client' && u.org === orgIdx);
    const issueIds = [];
    ISSUES.forEach((spec, n) => {
      const reported = now - spec.ageDays * DAY - (n % 5) * HOUR;
      const reportedIso = iso(reported);
      const targetDate = iso(reported + spec.targetDays * DAY).slice(0, 10);
      const creatorUser = users[clientFor(spec.org).username];
      const assignee = spec.assignee ? users[spec.assignee] : null;
      const finalStatus = spec.path.length ? spec.path[spec.path.length - 1] : 'New';
      const closed = finalStatus === 'Resolved' || finalStatus === 'Closed';
      const lastMs = Math.min(now, reported + Math.max(1, spec.path.length) * DAY);
      const resolvedMs = closed ? lastMs : null;
      const firstResponse = assignee ? Math.min(reported + 1.5 * DAY, now - 60000) : null;
      const info = db.prepare(
        `INSERT INTO issues (org_id, client_ref, title, description, product, category, priority, impact, status,
           assignee_id, responsible_team, reported_at, target_date, resolution_summary, created_by, created_at, updated_at,
           status_changed_at, first_response_at, resolved_at, closed_at, reopen_count, tenant_id, product_id, category_id)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,0,?,
           (SELECT id FROM tenant_products WHERE tenant_id = ? AND name = ? COLLATE NOCASE),
           (SELECT id FROM tenant_categories WHERE tenant_id = ? AND name = ? COLLATE NOCASE))`
      ).run(
        orgIds[spec.org], spec.ref || null, spec.title, spec.desc, spec.product, spec.category, spec.priority,
        spec.priority === 'Critical' ? 'Client NAV or reporting is affected today.' : null,
        'New', assignee ? assignee.id : null, spec.team, reportedIso, targetDate, spec.resolution || null,
        creatorUser.id, reportedIso, reportedIso, reportedIso, firstResponse ? iso(firstResponse) : null,
        resolvedMs ? iso(resolvedMs) : null, closed && finalStatus === 'Closed' ? iso(lastMs) : null, tenantId,
        tenantId, spec.product, tenantId, spec.category
      );
      const id = Number(info.lastInsertRowid);
      issueIds.push(id);

      // Status history: New, then each step of the path spread across the issue's age.
      let changed = reported;
      const steps = [{ from: null, to: 'New', at: reported, by: creatorUser, reason: 'Issue registered' }];
      spec.path.forEach((to, i) => {
        const at = reported + ((i + 1) / (spec.path.length + 1)) * (lastMs - reported);
        steps.push({ from: i === 0 ? 'New' : spec.path[i - 1], to, at, by: assignee || users.lead, reason: null });
      });
      for (const s of steps) {
        db.prepare('INSERT INTO status_history (issue_id, from_status, to_status, changed_by, changed_by_name, reason, changed_at) VALUES (?,?,?,?,?,?,?)')
          .run(id, s.from, s.to, s.by.id, s.by.full_name, s.reason, iso(s.at));
        changed = s.at;
      }
      db.prepare('UPDATE issues SET status = ?, status_changed_at = ? WHERE id = ?').run(finalStatus, iso(changed), id);

      // Conversation: client opens, team investigates internally, team updates client.
      // Timestamps are clamped so that nothing is dated in the future.
      const past = (ms) => iso(Math.min(ms, now - 60000));
      const addComment = (author, visibility, kind, body, at, done = null) => db.prepare(
        'INSERT INTO comments (issue_id, author_id, author_name, visibility, kind, body, parent_id, action_done_at, action_done_by, created_at, tenant_id) VALUES (?,?,?,?,?,?,NULL,?,?,?,?)'
      ).run(id, author.id, author.full_name, visibility, kind, body, done ? past(done) : null, done ? users.lead.id : null, past(at), tenantId);
      addComment(creatorUser, 'client', 'message', CLIENT_MESSAGES[n % CLIENT_MESSAGES.length], reported + HOUR);
      let last = reported + HOUR;
      if (assignee && spec.path.length) {
        last = reported + DAY;
        addComment(assignee, 'internal', 'finding', INTERNAL_FINDINGS[n % INTERNAL_FINDINGS.length], last);
        last = reported + 1.5 * DAY;
        addComment(assignee, 'client', 'message', CLIENT_UPDATES[n % CLIENT_UPDATES.length], last);
      }
      if (finalStatus === 'Awaiting Client') {
        addComment(users.lead, 'internal', 'decision', 'Agreed to wait for the client extract before continuing. Follow up if nothing by Friday.', reported + 2 * DAY);
      }
      if (closed) {
        addComment(assignee || users.lead, 'client', 'message',
          'We have completed the fix and the results have been checked. Please see the resolution summary on this issue.', lastMs);
      }
      if (assignee && !closed && spec.priority !== 'Low') {
        addComment(assignee, 'internal', 'action', 'Confirm the fix with the data team and update the client by close of business.',
          last + DAY, spec.ageDays > 10 ? reported + 3 * DAY : null);
      }
      db.prepare('UPDATE issues SET updated_at = ? WHERE id = ?').run(past(Math.max(last, changed)), id);

      S.audit(db, { actor: creatorUser, action: 'issue.create', entity: 'issue', entityId: id, issueId: id, detail: { title: spec.title, priority: spec.priority } });
      if (spec.duplicateOf !== undefined) {
        db.prepare('INSERT INTO issue_links (issue_id, linked_issue_id, link_type, created_by, created_at) VALUES (?,?,?,?,?)')
          .run(id, issueIds[spec.duplicateOf], 'duplicate', users.lead.id, iso(reported));
      }
    });

    // Related-issue link: the quarterly pack depends on the FX rates (same organisation).
    db.prepare('INSERT INTO issue_links (issue_id, linked_issue_id, link_type, created_by, created_at) VALUES (?,?,?,?,?)')
      .run(issueIds[2], issueIds[1], 'related', users.lead.id, createdAt);
    S.audit(db, { actor: users.admin, action: 'seed.demo', entity: 'system', detail: { issues: ISSUES.length, users: USERS.length } });
    return { orgs: orgIds.length, users: USERS.length, issues: issueIds.length };
  });
}

module.exports = { seedDemo, DEMO_PASSWORD, USERS, TEMPLATES };

if (require.main === module) {
  const force = process.argv.includes('--force');
  // Checked before the database is opened: a refused run changes nothing, not even the schema.
  try {
    assertDisposableSeedTarget({ dbFile: config.dbFile, liveDbFile: path.join(config.root, 'data', 'tracker.db') });
  } catch (err) {
    if (err instanceof GuardError) {
      console.error(err.message);
      console.error('Demo seeding needs a separate folder: see docs/DEPLOYMENT.md, "Demo seed".');
      process.exit(2);
    }
    throw err;
  }
  const db = openDatabase(config.dbFile);
  const existing = db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
  if (existing && !force) {
    console.log('The database already contains data. Re-run with "npm run seed -- --force" to replace it with demo data.');
    process.exit(1);
  }
  if (force) {
    resetDatabase(db);
    fs.rmSync(config.uploadDir, { recursive: true, force: true });
  }
  const summary = seedDemo(db);
  console.log(`Demo data created: ${summary.orgs} organisations, ${summary.users} users, ${summary.issues} issues.`);
  console.log(`Sign in with any demo username and the password "${DEMO_PASSWORD}":`);
  for (const u of USERS) console.log(`  ${u.username.padEnd(12)} ${u.role}`);
  db.close();
}
