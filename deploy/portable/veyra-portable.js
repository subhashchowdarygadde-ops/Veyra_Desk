#!/usr/bin/env node
'use strict';
// Portable Veyra: installs, restores, starts, stops and verifies the application from a migration package.
// It runs from the package's deployment folder. Commands:
//   check                      validate the package against its file manifest
//   install [--home DIR] [--port N]   copy the application, restore the database if none exists, migrate, start, verify
//   restore [--home DIR]       restore the database only, and only when the data folder has none
//   start | stop | status      run the installed server in the background, or stop it
//   verify [--home DIR] [--port N]    check the running server and the database
// Safety rules: never overwrites an installed application or an existing database; never writes to a live
// database except through the server's own approved migrations; stops a process only after confirming it is Veyra.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const crypto = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');

const PKG = path.resolve(__dirname, '..');
const SRC_APP = path.join(PKG, 'application');
const BACKUP_DIR = path.join(PKG, 'data', 'databases');
const MANIFEST = path.join(PKG, 'verification', 'backup-manifest', 'files.json');
const NEEDS = [22, 13, 0];

const args = parseArgs(process.argv.slice(2));

function parseArgs(list) {
  const out = { _: [] };
  for (let i = 0; i < list.length; i += 1) {
    const a = list[i];
    if (a.startsWith('--')) { out[a.slice(2)] = list[i + 1] && !list[i + 1].startsWith('--') ? list[++i] : true; } else out._.push(a);
  }
  return out;
}

function say(msg) { console.log(msg); }
function fail(msg) { const e = new Error(msg); e.stopped = true; throw e; }

function home() { return path.resolve(args.home || process.env.VEYRA_HOME || path.join(process.env.LOCALAPPDATA || os.homedir(), 'Veyra')); }
function layout() {
  const h = home();
  return { home: h, app: path.join(h, 'app'), data: path.join(h, 'data'), logs: path.join(h, 'logs'), run: path.join(h, 'run'), env: path.join(h, 'config', 'veyra.env') };
}
function port(L) {
  if (args.port) return Number(args.port);
  const env = readEnv(L.env);
  return Number(env.PORT) || 3000;
}

function sha256(file) { return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'); }

function nodeOk() {
  const [maj, min] = process.versions.node.split('.').map(Number);
  return maj > NEEDS[0] || (maj === NEEDS[0] && min >= NEEDS[1]);
}

function readEnv(file) {
  const values = {};
  if (!fs.existsSync(file)) return values;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const i = t.indexOf('=');
    if (i > 0) values[t.slice(0, i).trim()] = t.slice(i + 1).trim();
  }
  return values;
}

// Every file listed in the manifest must exist and match its checksum.
function checkPackage() {
  if (!fs.existsSync(MANIFEST)) return ['The package manifest is missing: verification/backup-manifest/files.json'];
  const problems = [];
  const files = JSON.parse(fs.readFileSync(MANIFEST, 'utf8')).files;
  for (const f of files) {
    const abs = path.join(PKG, f.path);
    if (!fs.existsSync(abs)) { problems.push(`missing: ${f.path}`); continue; }
    if (sha256(abs) !== f.sha256) problems.push(`changed since packaging: ${f.path}`);
  }
  return problems;
}

function httpGet(p, pathname, headers = {}) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port: p, path: pathname, headers, timeout: 4000 }, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('timeout', () => { req.destroy(); resolve({ status: 0, body: '' }); });
    req.on('error', () => resolve({ status: 0, body: '' }));
  });
}

async function waitHealthy(p, ms = 30000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    const r = await httpGet(p, '/api/health');
    if (r.status === 200 && r.body.includes('"ok":true')) return true;
    await new Promise((res) => setTimeout(res, 500));
  }
  return false;
}

function commandLineOf(pid) {
  if (process.platform !== 'win32') return '';
  const r = spawnSync('powershell', ['-NoProfile', '-Command', `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`], { encoding: 'utf8' });
  return (r.stdout || '').trim();
}

function isVeyraServer(pid) {
  const cmd = commandLineOf(pid);
  return /server[\\/]index\.js/.test(cmd);
}

function envFor(L, p) {
  return { ...process.env, ...readEnv(L.env), DATA_DIR: L.data, PORT: String(p), HOST: '127.0.0.1' };
}

function writeEnvIfMissing(L, p) {
  if (fs.existsSync(L.env)) return false;
  fs.mkdirSync(path.dirname(L.env), { recursive: true });
  const lines = [
    '# Veyra local configuration. Created by the portable installer. Add secrets here only; never commit this file.',
    `DATA_DIR=${L.data}`,
    `PORT=${p}`,
    'HOST=127.0.0.1',
    `PUBLIC_URL=http://localhost:${p}`,
    'MAIL_PROVIDER=none',
    '# RESEND_API_KEY=',
    '# RESEND_WEBHOOK_SECRET=',
    '',
  ];
  fs.writeFileSync(L.env, lines.join('\n'));
  return true;
}

function latestBackupDb() {
  const f = fs.readdirSync(BACKUP_DIR).filter((x) => /^tracker-.*\.db$/.test(x)).sort().pop();
  if (!f) fail('No database backup was found in data/databases.');
  return path.join(BACKUP_DIR, f);
}

// Restores the packaged database into the data folder, only when that folder has no database yet.
function restoreDatabase(L, appDir) {
  const target = path.join(L.data, 'tracker.db');
  if (fs.existsSync(target)) return { restored: false, reason: 'A database already exists in the data folder. It was not replaced.' };
  const { restoreBackup } = require(path.join(appDir, 'server/db/backup'));
  fs.mkdirSync(L.data, { recursive: true });
  const r = restoreBackup({ backupFile: latestBackupDb(), targetFile: target, livePath: undefined });
  const uploads = path.join(BACKUP_DIR, 'uploads');
  fs.mkdirSync(path.join(L.data, 'uploads'), { recursive: true });
  if (fs.existsSync(uploads)) fs.cpSync(uploads, path.join(L.data, 'uploads'), { recursive: true, force: false, errorOnExist: true });
  return { restored: true, tables: r.tables };
}

function migrate(L, appDir, p) {
  const r = spawnSync(process.execPath, [path.join(appDir, 'scripts/migrate.js')], { cwd: appDir, env: envFor(L, p), encoding: 'utf8' });
  if (r.status !== 0) fail(`Migration check failed: ${(r.stderr || r.stdout).trim()}`);
  const integrity = /integrity_check: (\S+)/.exec(r.stdout);
  if (!integrity || integrity[1] !== 'ok') fail('Database integrity check did not return ok after migration.');
  return r.stdout;
}

async function install() {
  const problems = checkPackage();
  if (problems.length) fail(`The package failed its checks: ${problems.slice(0, 5).join('; ')}`);
  const L = layout();
  const p = port(L);
  if (fs.existsSync(path.join(L.app, 'server', 'index.js'))) {
    fail(`Veyra is already installed at ${L.app}. Nothing was changed. Run "start" to run it, or choose an empty folder with --home.`);
  }
  say(`Installing Veyra to ${L.home}`);
  fs.mkdirSync(L.home, { recursive: true });
  fs.cpSync(SRC_APP, L.app, { recursive: true, errorOnExist: true, force: false });
  say('  application copied');
  const db = restoreDatabase(L, L.app);
  say(db.restored ? `  database restored (${Object.keys(db.tables).length} tables)` : `  database: ${db.reason}`);
  say(writeEnvIfMissing(L, p) ? '  configuration file created (no secrets)' : '  configuration file kept as it was');
  const mig = migrate(L, L.app, p);
  say('  migration check: schema current, integrity ok');
  fs.mkdirSync(L.run, { recursive: true });
  fs.writeFileSync(path.join(L.run, 'install.json'), JSON.stringify({ installedAt: new Date().toISOString(), port: p, node: process.versions.node, source: path.basename(PKG) }, null, 2));
  return { L, p, mig };
}

async function start() {
  const L = layout();
  const p = port(L);
  if (!fs.existsSync(path.join(L.app, 'server', 'index.js'))) fail('Veyra is not installed here. Run install first.');
  const pidFile = path.join(L.run, 'veyra.pid');
  if (fs.existsSync(pidFile)) {
    const pid = Number(fs.readFileSync(pidFile, 'utf8'));
    if (pid && isVeyraServer(pid)) { say(`Veyra is already running (pid ${pid}) at http://localhost:${p}`); return; }
    fs.rmSync(pidFile, { force: true });
  }
  fs.mkdirSync(L.logs, { recursive: true });
  fs.mkdirSync(L.run, { recursive: true });
  const out = fs.openSync(path.join(L.logs, 'server.log'), 'a');
  const err = fs.openSync(path.join(L.logs, 'server.err.log'), 'a');
  const child = spawn(process.execPath, ['server/index.js'], { cwd: L.app, env: envFor(L, p), detached: true, stdio: ['ignore', out, err], windowsHide: true });
  child.unref();
  fs.writeFileSync(pidFile, String(child.pid));
  if (!(await waitHealthy(p))) fail(`The server did not answer on port ${p}. See ${path.join(L.logs, 'server.err.log')}.`);
  say(`Veyra is running at http://localhost:${p}  (pid ${child.pid})`);
}

async function stop() {
  const L = layout();
  const pidFile = path.join(L.run, 'veyra.pid');
  if (!fs.existsSync(pidFile)) { say('Veyra is not running (no pid file).'); return; }
  const pid = Number(fs.readFileSync(pidFile, 'utf8'));
  if (!pid || !isVeyraServer(pid)) { say('The recorded process is not a Veyra server. Nothing was stopped.'); fs.rmSync(pidFile, { force: true }); return; }
  // Graceful first: a non-forced request lets the server close its database.
  spawnSync('taskkill', ['/PID', String(pid)], { encoding: 'utf8' });
  for (let i = 0; i < 20 && isRunning(pid); i += 1) await new Promise((r) => setTimeout(r, 500));
  if (isRunning(pid) && isVeyraServer(pid)) {
    say('The server did not stop gracefully within 10 seconds. Forcing stop of the verified Veyra process.');
    spawnSync('taskkill', ['/PID', String(pid), '/F'], { encoding: 'utf8' });
  }
  fs.rmSync(pidFile, { force: true });
  say('Veyra stopped.');
}

function isRunning(pid) {
  if (process.platform === 'win32') return spawnSync('tasklist', ['/FI', `PID eq ${pid}`, '/NH'], { encoding: 'utf8' }).stdout.includes(String(pid));
  try { process.kill(pid, 0); return true; } catch (_) { return false; }
}

async function verify() {
  const L = layout();
  const p = port(L);
  const checks = [];
  const add = (name, ok, detail = '') => checks.push({ name, ok: !!ok, detail });
  const health = await httpGet(p, '/api/health');
  add('server answers health check', health.status === 200 && health.body.includes('"ok":true'), `status ${health.status}`);
  const anon = await httpGet(p, '/api/auth/me');
  add('protected API refuses anonymous requests', anon.status === 401, `status ${anon.status}`);
  const home = await httpGet(p, '/');
  add('login page loads', home.status === 200 && home.body.includes('<title>Veyra</title>'), `status ${home.status}`);
  const dbFile = path.join(L.data, 'tracker.db');
  if (fs.existsSync(dbFile)) {
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(dbFile, { readOnly: true });
    add('database integrity', db.prepare('PRAGMA integrity_check').get().integrity_check === 'ok');
    add('foreign keys', db.prepare('PRAGMA foreign_key_check').all().length === 0);
    const att = db.prepare('SELECT stored_name FROM attachments').all();
    const missing = att.filter((a) => !fs.existsSync(path.join(L.data, 'uploads', path.basename(a.stored_name)))).length;
    add('every attachment record has its file', missing === 0, `${att.length} attachment(s), ${missing} missing`);
    db.close();
  } else {
    add('database present', false, 'no tracker.db in the data folder');
  }
  const u = process.env.VEYRA_VERIFY_USERNAME;
  const pw = process.env.VEYRA_VERIFY_PASSWORD;
  if (u && pw) {
    const body = JSON.stringify({ username: u, password: pw });
    const res = await new Promise((resolve) => {
      const req = http.request({ host: '127.0.0.1', port: p, path: '/api/auth/login', method: 'POST', headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } }, (r) => {
        let b = ''; r.on('data', (c) => { b += c; }); r.on('end', () => resolve({ status: r.statusCode, cookie: (r.headers['set-cookie'] || [''])[0].split(';')[0] }));
      });
      req.on('error', () => resolve({ status: 0 }));
      req.end(body);
    });
    add('sign-in with the supplied account works', res.status === 200, `status ${res.status}`);
  } else {
    add('sign-in check skipped', true, 'set VEYRA_VERIFY_USERNAME and VEYRA_VERIFY_PASSWORD to test a sign-in (not stored)');
  }
  for (const c of checks) say(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.detail ? `  (${c.detail})` : ''}`);
  const failed = checks.filter((c) => !c.ok).length;
  if (failed) process.exitCode = 1;
  return failed;
}

async function main() {
  const cmd = args._[0];
  if (!cmd || !['check', 'install', 'restore', 'start', 'stop', 'status', 'verify'].includes(cmd)) {
    say('Usage: node veyra-portable.js check|install|restore|start|stop|status|verify [--home DIR] [--port N]');
    process.exitCode = 2;
    return;
  }
  if (!nodeOk()) fail(`Node.js ${process.versions.node} is too old. Veyra needs ${NEEDS.join('.').replace(/\.0$/, '')} or later.`);
  if (cmd === 'check') {
    const problems = checkPackage();
    if (problems.length) { problems.forEach((x) => say(`FAIL  ${x}`)); process.exitCode = 1; } else say('Package check passed: every file matches its manifest checksum.');
    return;
  }
  if (cmd === 'install') { const { p } = await install(); await start(); say(`Next: node deployment/veyra-portable.js verify --port ${p}`); return; }
  if (cmd === 'restore') { const L = layout(); const r = restoreDatabase(L, L.app); say(r.restored ? 'Database restored.' : r.reason); return; }
  if (cmd === 'start') return start();
  if (cmd === 'stop') return stop();
  if (cmd === 'status') { const L = layout(); const pidFile = path.join(L.run, 'veyra.pid'); const h = await httpGet(port(L), '/api/health'); say(`health: ${h.status === 200 ? 'ok' : 'not answering'}; pid file: ${fs.existsSync(pidFile) ? 'present' : 'absent'}`); return; }
  if (cmd === 'verify') { const failed = await verify(); if (failed === 0) say('All checks passed.'); return; }
}

main().catch((err) => {
  process.exitCode = 1;
  console.error(err.stopped ? `\nStopped: ${err.message}` : `\nError: ${err.message}`);
});
