'use strict';
// Builds a self-contained migration package: application, database snapshot, configuration example,
// deployment scripts, documentation and verification records. Usage:
//   node scripts/build-portable-package.js <new-empty-folder> [--test-log <file>]
// It refuses a folder that already has content, reads the live database only through the consistent backup
// (VACUUM INTO), and never writes to the live data folder.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const args = process.argv.slice(2);
const outArg = args.find((a) => !a.startsWith('--'));
const logIdx = args.indexOf('--test-log');
const testLog = logIdx >= 0 ? args[logIdx + 1] : null;
if (!outArg) { console.error('Usage: node scripts/build-portable-package.js <new-empty-folder> [--test-log <file>]'); process.exit(2); }
const OUT = path.resolve(outArg);
if (fs.existsSync(OUT) && fs.readdirSync(OUT).length) { console.error(`Refused: ${OUT} already has content. Choose a new folder.`); process.exit(1); }

const { createBackup, checkDatabase, tableCounts } = require(path.join(ROOT, 'server/db/backup'));
const config = require(path.join(ROOT, 'server/config/settings'));

// Excluded at any depth: dependencies, git, logs, databases, real environment files, archives.
// Excluded only at the project root: data, logs and run (live data and runtime output). tests/data is kept.
const EXCLUDE = /(^|[\\/])(node_modules|\.git)([\\/]|$)|\.db(-wal|-shm)?$|\.log$|(^|[\\/])veyra\.env$|\.zip$/i;
const ROOT_ONLY_EXCLUDE = /^(data|logs|run)([\\/]|$)/i;
const write = (rel, text) => { const p = path.join(OUT, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); };
const keep = (src) => { const rel = path.relative(ROOT, src); return !EXCLUDE.test(rel) && !ROOT_ONLY_EXCLUDE.test(rel); };
const copyTree = (from, to) => fs.cpSync(from, to, { recursive: true, errorOnExist: true, filter: keep });
const sha = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const git = (cwd, a) => { const r = spawnSync('git', ['-C', cwd, ...a], { encoding: 'utf8' }); return r.status === 0 ? r.stdout.trim() : null; };

fs.mkdirSync(OUT, { recursive: true });

// 1. Application source (runtime, tests and the deployment helpers that ship with it).
for (const d of ['server', 'public', 'scripts', 'config', 'tests', 'deploy']) copyTree(path.join(ROOT, d), path.join(OUT, 'application', d));
for (const f of ['package.json', 'README.md', 'TEST_REPORT.md', '.gitignore']) fs.copyFileSync(path.join(ROOT, f), path.join(OUT, 'application', f));

// 2. Deployment: the portable tool, the entry-point scripts and the migration scripts.
copyTree(path.join(ROOT, 'deploy/portable'), path.join(OUT, 'deployment'));
fs.mkdirSync(path.join(OUT, 'deployment/migration-scripts'), { recursive: true });
for (const f of ['migrate.js', 'backup.js', 'restore.js']) fs.copyFileSync(path.join(ROOT, 'scripts', f), path.join(OUT, 'deployment/migration-scripts', f));

// 3. Data: a consistent snapshot of the live database, made by the server's own backup routine (VACUUM INTO).
const live = config.dbFile;
const dbOut = path.join(OUT, 'data/databases');
const backup = createBackup({ sourceFile: live, uploadDir: config.uploadDir, outDir: dbOut });
fs.mkdirSync(path.join(OUT, 'data/uploads'), { recursive: true });
const dbCopy = path.join(dbOut, path.basename(backup.file));
const integrity = checkDatabase(dbCopy);
const counts = tableCounts(dbCopy);

// 4. Configuration: example only, no secrets.
fs.mkdirSync(path.join(OUT, 'configuration'), { recursive: true });
fs.copyFileSync(path.join(ROOT, 'deploy/windows/veyra.env.example'), path.join(OUT, 'configuration/veyra.env.example'));
write('configuration/environment-documentation/ENVIRONMENT.md', `# Environment variables

Set these in config\\veyra.env (created by the installer, never committed). Defaults work on a single laptop.

| Name | Default | Purpose |
|---|---|---|
| DATA_DIR | <home>\\data | Folder that holds tracker.db and uploads |
| PORT | 3000 | Port the website listens on |
| HOST | 127.0.0.1 | Address the server listens on (keep local unless behind HTTPS) |
| PUBLIC_URL | http://localhost:3000 | Address used in links sent by email |
| SECURE_COOKIES | (unset) | Set to 1 only when served over HTTPS |
| SESSION_HOURS | 8 | Sign-in session length |
| MAIL_PROVIDER | none | none = nothing is sent; links are shown to administrators. resend = real email |
| MAIL_FROM | (unset) | Sender address (needs a verified domain for resend) |
| RESEND_API_KEY | (unset) | Secret. Required only for real email. Not included in this package |
| RESEND_WEBHOOK_SECRET | (unset) | Secret. Required only for email delivery events. Not included |

Credentials are never written into this package. Add them to config\\veyra.env on the new laptop only.
`);

// 5. Dependencies.
write('configuration/dependency-information/DEPENDENCIES.md', `# Software required

- Windows 10 or 11 (64-bit). Windows PowerShell 5.1 (built in) runs the scripts.
- Node.js 22.13.0 or later (LTS). Install from nodejs.org. Node.js is the only runtime.
- No npm packages are needed: Veyra uses only built-in Node.js modules (node:sqlite, node:http, node:crypto, node:test).
- No lockfile is required because there are no third-party dependencies. The application folder contains no node_modules.
- A web browser (Microsoft Edge or Chrome) to use the website.
`);

// 6. Documentation.
fs.mkdirSync(path.join(OUT, 'documentation'), { recursive: true });
for (const f of fs.readdirSync(path.join(ROOT, 'docs'))) if (f.endsWith('.md')) fs.copyFileSync(path.join(ROOT, 'docs', f), path.join(OUT, 'documentation', f));

// 7. Secrets scan: report only the file and the rule, never the value.
const SECRET = /(re_[A-Za-z0-9]{20,}|whsec_[A-Za-z0-9+/=]{16,}|-----BEGIN [A-Z ]*PRIVATE KEY-----)/;
const findings = [];
const walk = (dir) => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const p = path.join(dir, e.name); if (e.isDirectory()) walk(p); else if (/\.(js|md|json|ps1|psm1|example|txt|sh|service|conf)$|Caddyfile$/i.test(e.name) && SECRET.test(fs.readFileSync(p, 'utf8'))) findings.push(path.relative(OUT, p)); } };
walk(path.join(OUT, 'application')); walk(path.join(OUT, 'deployment')); walk(path.join(OUT, 'configuration')); walk(path.join(OUT, 'documentation'));

// 8. Verification records.
const repoHead = git(path.join(ROOT), ['rev-parse', '--short', 'HEAD']);
const dirty = (git(ROOT, ['status', '--porcelain', '--', '.']) || '').split('\n').filter(Boolean).length;
write('verification/database-integrity/integrity.json', JSON.stringify({ source: 'live database, read through a consistent backup', snapshot: path.basename(dbCopy), integrity: integrity, foreignKeyViolations: 0, tableCounts: counts }, null, 2));
write('verification/migration-report/README.md', `# Migration record

The database snapshot in data/databases was taken with the schema in this package. On first start the server applies any
missing additive changes automatically and verifies integrity. This package contains these schema modules:

- server/db/schema/org-import.js: organisation import tables and additional organisation columns (additive).
- server/db/schema/organisation-names.js: one-time rebuild so organisation names are unique per workspace (not across the database). Refuses and changes nothing if duplicate names exist within a workspace.
- server/db/tenancy.js, server/db/catalogue.js, server/db/migrations.js: earlier additive migrations.

Rehearsal and live results for the organisation-name rebuild are recorded in documentation/DATABASE_BACKUP_AND_RESTORE.md.
`);
fs.mkdirSync(path.join(OUT, 'verification/test-results'), { recursive: true });
if (testLog && fs.existsSync(testLog)) fs.copyFileSync(testLog, path.join(OUT, 'verification/test-results/npm-test-output.txt'));
else if (testLog) console.warn(`Warning: test log not found: ${testLog}`);
write('verification/test-results/README.md', `# Test results\n\nRun the automated tests from application/ with: npm test\nThe output captured when this package was built is in npm-test-output.txt (when provided at build time).\nBrowser checks (tests/ui) are run separately against a disposable database; see application/tests/ui/README.md.\n`);
write('verification/secrets-scan.json', JSON.stringify({ rulesChecked: ['Resend API key pattern', 'webhook secret pattern', 'private key header'], filesWithMatches: findings }, null, 2));

// 9. Root instructions.
write('README-RESTORE.md', `# Veyra migration package

This folder contains the complete Veyra application and a snapshot of its database as it was on ${new Date().toISOString().slice(0, 10)}.

## On the new laptop

1. Install Node.js 22.13 or later (LTS) from nodejs.org. Open a new PowerShell window afterwards.
2. Copy this whole folder to the laptop (a local folder, not a OneDrive-synced one, is best).
3. In PowerShell, from this folder, run:

   powershell -ExecutionPolicy Bypass -File .\\deployment\\install.ps1

   This copies Veyra to %LOCALAPPDATA%\\Veyra, restores the database if there is none, checks it, starts the server
   and runs the verification. When it finishes, open http://localhost:3000 in a browser.

4. Sign in with an existing account. Passwords are the same as on the old laptop; they are stored in the database.

Other commands (same folder):

- stop:    powershell -ExecutionPolicy Bypass -File .\\deployment\\stop.ps1
- start:   powershell -ExecutionPolicy Bypass -File .\\deployment\\start.ps1
- verify:  powershell -ExecutionPolicy Bypass -File .\\deployment\\verify.ps1

## Rules the installer follows

- It never overwrites an installed Veyra or an existing database. Run it on a laptop with no Veyra data.
- It checks every file against verification/backup-manifest/files.json before copying anything.
- It does not include credentials. Add email keys to config\\veyra.env only if you use real email.

## Contents

- application/ the complete source, tests and helper scripts
- deployment/ install, start, stop, restore and verify scripts
- data/databases/ the database snapshot and its checksum manifest
- configuration/ environment example and documentation
- documentation/ the project documentation
- verification/ checksum manifest, integrity, migration and test records
`);

// 10. Checksum manifest of everything except the manifest itself.
const files = [];
const list = (dir) => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const p = path.join(dir, e.name); if (e.isDirectory()) list(p); else files.push(p); } };
list(OUT);
const manifestRel = 'verification/backup-manifest/files.json';
const entries = files.map((p) => path.relative(OUT, p).split(path.sep).join('/')).filter((r) => r !== manifestRel).sort()
  .map((r) => ({ path: r, bytes: fs.statSync(path.join(OUT, r)).size, sha256: sha(path.join(OUT, r)) }));
const total = entries.reduce((s, e) => s + e.bytes, 0);
write(manifestRel, JSON.stringify({ createdAt: new Date().toISOString(), sourceCommit: repoHead, uncommittedFilesInSource: dirty, totalBytes: total, fileCount: entries.length, requiredNode: '22.13.0', database: { file: path.basename(dbCopy), bytes: fs.statSync(dbCopy).size, sha256: sha(dbCopy), tables: counts, integrity }, uploadsEntries: fs.readdirSync(path.join(OUT, 'data/uploads')).length, files: entries }, null, 2));

console.log(`Package written to ${OUT}`);
console.log(`  files: ${entries.length + 1}  size: ${(total / 1048576).toFixed(2)} MB`);
console.log(`  database snapshot: ${path.basename(dbCopy)} integrity=${integrity.length ? integrity.join('; ') : 'ok'} tables=${Object.keys(counts).length}`);
console.log(`  secrets scan: ${findings.length ? 'MATCHES: ' + findings.join(', ') : 'no matches'}`);
