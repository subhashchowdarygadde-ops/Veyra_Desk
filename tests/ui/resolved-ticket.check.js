// Browser check for the green resolved state: a solved ticket shows a green status step and a green Resolution card.
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const BASE = process.env.BASE_URL || 'http://127.0.0.1:3111';
const OUT = path.join(require('node:os').tmpdir(), 'issue-tracker-ui-shots4');
const EDGE = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const PORT = 9336;
const PASSWORD = process.env.VEYRA_TEST_PASSWORD || '';
if (!PASSWORD) { console.error('Set VEYRA_TEST_PASSWORD to the demo password used when seeding. See tests/ui/README.md.'); process.exit(2); }
fs.mkdirSync(OUT, { recursive: true });

const report = { errors: [], checks: [], shots: [] };
const check = (name, ok, extra = '') => report.checks.push({ name, ok: !!ok, extra: String(extra).slice(0, 200) });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const profile = path.join(process.env.TEMP || require('node:os').tmpdir(), 'edge-ui4-' + Date.now());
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
  const setViewport = (width, height = 900) => send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 600 });
  const shot = async (name) => {
    await sleep(400);
    const { data } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
    const file = path.join(OUT, name + '.png');
    fs.writeFileSync(file, Buffer.from(data, 'base64'));
    report.shots.push(file);
  };
  const login = async (username) => {
    await waitFor("!!document.querySelector('#username') || !!document.querySelector('.sidebar')");
    if (await evaluate("!!document.querySelector('.sidebar')")) {
      await evaluate("document.querySelector('#logout').click()");
      await waitFor("!!document.querySelector('#username')");
    }
    await evaluate(`(() => {
      document.querySelector('#username').value = ${JSON.stringify(username)};
      document.querySelector('#password').value = ${JSON.stringify(PASSWORD)};
      document.querySelector('#username').form.requestSubmit();
    })()`);
    await waitFor("!!document.querySelector('.sidebar')");
    await sleep(600);
  };

  await setViewport(1280);
  await send('Page.navigate', { url: BASE + '/' });
  await sleep(800);
  await login('client.nb1');

  // Find a solved ticket for this client.
  const key = await evaluate(`fetch('/api/issues?group=done&pageSize=5', { credentials: 'same-origin' }).then((r) => r.json()).then((d) => (d.items[0] ? d.items[0].key : null))`);
  check('client has a solved ticket to view', !!key, key || 'none');
  if (!key) throw new Error('no solved ticket for the client in the test data');

  await evaluate(`location.hash = '#/issues/${key}'`);
  await waitFor(`!!document.querySelector('#resolution')`);
  await sleep(500);
  const divider = await evaluate("document.querySelectorAll('.status-divider.solved').length");
  check('solved status change is shown in green', divider >= 1, divider);
  const resolvedCard = await evaluate("!!document.querySelector('#resolution.resolved-card')");
  check('resolution card is green once solved', resolvedCard);
  const bubbleHighlight = await evaluate("getComputedStyle(document.querySelector('.from-client .bubble')).boxShadow !== 'none'");
  check('client bubble is highlighted', bubbleHighlight);
  await shot('c-solved-desktop');

  // Staff view of the same ticket.
  await login('support1');
  await evaluate(`location.hash = '#/issues/${key}'`);
  await waitFor(`!!document.querySelector('#resolution')`);
  await sleep(500);
  check('staff also sees the green resolved card', await evaluate("!!document.querySelector('#resolution.resolved-card')"));
  await shot('s-solved-desktop');

  check('no console or page errors', report.errors.length === 0, report.errors.join(' | '));
  report.consoleErrors = report.errors;
  console.log(JSON.stringify(report, null, 2));
  process.exit(0);
}

main().catch((err) => { console.error('UI CHECK FAILED:', err.message); console.log(JSON.stringify(report, null, 2)); process.exit(1); });
