// Browser check for the client home, client ticket cards, progress tracker and milestones.
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const BASE = process.env.BASE_URL || 'http://127.0.0.1:3111';
const OUT = path.join(require('node:os').tmpdir(), 'issue-tracker-ui-shots3');
const EDGE = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const PORT = 9335;
const PASSWORD = process.env.VEYRA_TEST_PASSWORD || '';
if (!PASSWORD) { console.error('Set VEYRA_TEST_PASSWORD to the demo password used when seeding. See tests/ui/README.md.'); process.exit(2); }
fs.mkdirSync(OUT, { recursive: true });

const report = { errors: [], checks: [], shots: [] };
const check = (name, ok, extra = '') => report.checks.push({ name, ok: !!ok, extra: String(extra).slice(0, 200) });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const profile = path.join(process.env.TEMP || require('node:os').tmpdir(), 'edge-ui3-' + Date.now());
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
  const go = async (hash) => { await evaluate(`location.hash = ${JSON.stringify(hash)}`); await sleep(900); };
  const overflow = () => evaluate('document.documentElement.scrollWidth - window.innerWidth');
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

  await send('Page.enable');
  await setViewport(1280);
  await send('Page.navigate', { url: BASE + '/' });
  await sleep(800);

  // ---- client -------------------------------------------------------------------
  await login('client.nb1');
  await go('#/dashboard');
  await waitFor("document.querySelector('#main') && document.querySelector('#main').innerText.includes('Welcome back')");
  const homeText = await evaluate("document.querySelector('#main').innerText");
  check('client home greets the client and shows the support team', homeText.includes('Welcome back') && homeText.includes('Your support team'));
  check('client home shows the five tiles', (await evaluate("document.querySelectorAll('#main .tiles .tile').length")) === 5);
  check('client home has no internal-only labels', !/Root cause|Internal note|Investigation summary/i.test(homeText), homeText.match(/Root cause|Internal note|Investigation summary/i) || '');
  await shot('c-home-desktop');

  await setViewport(390, 844);
  await go('#/dashboard');
  const homeOverflowM = await overflow();
  check('client home has no horizontal scroll at 390px', homeOverflowM <= 0, homeOverflowM);
  await shot('c-home-mobile');
  await setViewport(1280);

  await go('#/issues');
  await waitFor("!!document.querySelector('#ticket-cards')");
  const cardCount = await evaluate("document.querySelectorAll('#ticket-cards .ticket-card').length");
  check('client ticket list shows cards, not a table', cardCount > 0 && !(await evaluate("!!document.querySelector('#issue-table')")), cardCount);
  const chipLabels = await evaluate("[...document.querySelectorAll('.chips .chip')].map((c) => c.textContent)");
  check('client filter chips use client wording', chipLabels.includes('Waiting for my reply') && !chipLabels.includes('My tickets'), chipLabels.join(' | '));
  await shot('c-issues-desktop');

  await evaluate("document.querySelector('#ticket-cards .ticket-card').click()");
  await waitFor("!!document.querySelector('#progress')");
  const steps = await evaluate("document.querySelectorAll('#progress .pstep').length");
  check('client ticket shows the five-step progress tracker', steps === 5, steps);
  const ticketText = await evaluate("document.querySelector('#main').innerText");
  check('client ticket hides staff-only sections', !ticketText.includes('Root cause') && !(await evaluate("!!document.querySelector('#milestone-add')")), '');
  await shot('c-ticket-desktop');

  // ---- staff --------------------------------------------------------------------
  await login('support1');
  await go('#/issues');
  await waitFor("!!document.querySelector('#issue-table tbody tr')");
  await evaluate("document.querySelector('#issue-table tbody tr').click()");
  await waitFor("!!document.querySelector('#milestone-add')");
  check('staff ticket offers the personal milestone form', true);
  check('staff ticket has no client progress tracker', !(await evaluate("!!document.querySelector('#progress')")));
  await shot('s-ticket-desktop');

  await go('#/milestones');
  await waitFor("document.querySelector('#main') && document.querySelector('#main').innerText.includes('My milestones')");
  const msTiles = await evaluate("document.querySelectorAll('#main .tiles .tile').length");
  check('milestones page shows the four summary tiles', msTiles === 4, msTiles);
  const msText = await evaluate("document.querySelector('#main').innerText");
  check('milestones page explains privacy', msText.includes('Private to you'));
  check('milestones page shows no literal null', !/\bnull\b/.test(msText), msText.match(/\bnull\b/) || '');
  await shot('s-milestones-desktop');

  await setViewport(390, 844);
  await go('#/milestones');
  const msOverflowM = await overflow();
  check('milestones page has no horizontal scroll at 390px', msOverflowM <= 0, msOverflowM);
  await shot('s-milestones-mobile');
  await setViewport(1280);

  const errs = report.errors;
  check('no console or page errors', errs.length === 0, errs.join(' | '));
  report.consoleErrors = errs;
  console.log(JSON.stringify(report, null, 2));
  process.exit(0);
}

main().catch((err) => { console.error('UI CHECK FAILED:', err.message); console.log(JSON.stringify(report, null, 2)); process.exit(1); });
