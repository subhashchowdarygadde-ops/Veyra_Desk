// Opens every staff and administrator screen and reports page or console errors.
// Run after starting the server (see tests/ui/README.md).
const path = require('node:path');
const { spawn } = require('node:child_process');

const BASE = process.env.BASE_URL || 'http://127.0.0.1:3111';
const EDGE = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const PORT = 9337;
const PASSWORD = process.env.VEYRA_TEST_PASSWORD || '';
if (!PASSWORD) { console.error('Set VEYRA_TEST_PASSWORD to the demo password used when seeding. See tests/ui/README.md.'); process.exit(2); }
const SCREENS = ['#/dashboard', '#/issues', '#/my', '#/conversations', '#/new', '#/pending', '#/reports', '#/orgs',
  '#/recognition', '#/milestones', '#/settings', '#/admin/users', '#/admin/orgs', '#/admin/templates', '#/admin/audit', '#/admin/recognition'];

const report = { errors: [], screens: [] };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const profile = path.join(process.env.TEMP || require('node:os').tmpdir(), 'edge-screens-' + Date.now());
  spawn(EDGE, ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`,
    '--disable-gpu', '--no-first-run', '--window-size=1280,900', 'about:blank'], { stdio: 'ignore' });
  let targets;
  for (let i = 0; i < 60; i++) {
    try { targets = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json(); if (targets.some((t) => t.type === 'page')) break; } catch { /* starting */ }
    await sleep(500);
  }
  const page = targets.find((t) => t.type === 'page');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let seq = 0;
  const pending = new Map();
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id); pending.delete(msg.id);
      msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
    } else if (msg.method === 'Runtime.exceptionThrown') {
      report.errors.push('exception: ' + (msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text).split('\n')[0]);
    } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
      report.errors.push('console: ' + msg.params.args.map((a) => a.value || a.description).join(' ').slice(0, 200));
    }
  };
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++seq; pending.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params }));
  });
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  const evaluate = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || 'evaluate failed');
    return r.result.value;
  };
  const waitFor = async (expression, timeout = 15000) => {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      try { if (await evaluate(expression)) return true; } catch { /* keep polling */ }
      await sleep(250);
    }
    throw new Error('timeout waiting for: ' + expression);
  };

  await send('Page.navigate', { url: BASE + '/' });
  await sleep(800);
  await waitFor("!!document.querySelector('#username')");
  await evaluate(`(() => {
    document.querySelector('#username').value = 'admin';
    document.querySelector('#password').value = ${JSON.stringify(PASSWORD)};
    document.querySelector('#username').form.requestSubmit();
  })()`);
  await waitFor("!!document.querySelector('.sidebar')");
  await sleep(600);

  for (const hash of SCREENS) {
    const before = report.errors.length;
    await evaluate(`location.hash = ${JSON.stringify(hash)}`);
    await sleep(900);
    const state = await evaluate(`(() => {
      const main = document.querySelector('#main');
      const error = main && main.querySelector('.error, .errorbox, [role=alert]');
      return { children: main ? main.children.length : 0, error: error ? error.textContent.slice(0, 120) : '', text: main ? main.innerText.length : 0 };
    })()`);
    report.screens.push({ hash, ok: state.children > 0 && !state.error && report.errors.length === before, ...state });
  }
  console.log(JSON.stringify(report, null, 2));
  process.exit(report.screens.every((s) => s.ok) && report.errors.length === 0 ? 0 : 1);
}

main().catch((err) => { console.error('SCREEN CHECK FAILED:', err.message); console.log(JSON.stringify(report, null, 2)); process.exit(1); });
