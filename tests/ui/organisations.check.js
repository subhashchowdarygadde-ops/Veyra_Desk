// Organisation switcher: one sidebar entry, searchable selector, keyboard selection, the current
// section kept when switching organisation, and the workspace tabs. Reports page and console errors.
// Run after starting the server (see tests/ui/README.md).
const path = require('node:path');
const { spawn } = require('node:child_process');

const BASE = process.env.BASE_URL || 'http://127.0.0.1:3111';
const EDGE = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const PORT = 9338;
const PASSWORD = process.env.VEYRA_TEST_PASSWORD || '';
if (!PASSWORD) { console.error('Set VEYRA_TEST_PASSWORD to the demo password used when seeding. See tests/ui/README.md.'); process.exit(2); }

const report = { errors: [], checks: [] };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const check = (name, ok, detail = '') => report.checks.push({ name, ok: !!ok, detail });

async function main() {
  const profile = path.join(process.env.TEMP || require('node:os').tmpdir(), 'edge-orgs-' + Date.now());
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
  await evaluate("location.hash = '#/orgs'");
  await waitFor("!!document.querySelector('#org-picker-btn')");

  // 1. One Organisations entry in the sidebar, however many organisations exist.
  const sidebar = await evaluate(`[...document.querySelectorAll('.sidebar a[data-nav]')].map((a) => a.getAttribute('data-nav') + '|' + a.textContent.trim())`);
  const orgEntries = sidebar.filter((s) => s.startsWith('#/orgs'));
  check('sidebar has exactly one Organisations entry', orgEntries.length === 1 && orgEntries[0].endsWith('Organisations'), JSON.stringify(orgEntries));

  // 2. Landing page: the selector sits at the top, closed, with a placeholder name.
  const landingBtn = await evaluate(`document.querySelector('#org-picker-btn').textContent.trim()`);
  check('landing shows the selector with a placeholder', landingBtn.includes('Select an organisation'), landingBtn);

  // 3. Opening the selector shows a search field and organisations.
  await evaluate("document.querySelector('#org-picker-btn').click()");
  await waitFor("document.querySelectorAll('#org-picker-list [role=option]').length > 0");
  const optionCount = await evaluate("document.querySelectorAll('#org-picker-list [role=option]').length");
  check('selector opens with organisations listed', optionCount >= 1, `options: ${optionCount}`);
  check('selector has a search field', await evaluate("!!document.querySelector('.org-picker-search')"));

  // 4. Searching narrows the list (case-insensitive, server-side).
  await evaluate(`(() => { const i = document.querySelector('.org-picker-search'); i.value = 'MERIDIAN'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await waitFor("document.querySelectorAll('#org-picker-list [role=option]').length === 1 && document.querySelector('#org-picker-list [role=option]').textContent.includes('Meridian')");
  const matches = await evaluate("[...document.querySelectorAll('#org-picker-list [role=option]')].map((o) => o.textContent.trim())");
  check('search finds the organisation regardless of case', matches.length === 1 && matches[0].includes('Meridian'), JSON.stringify(matches));

  // 5. Keyboard: arrow down then Enter opens the organisation.
  await evaluate(`document.querySelector('.org-picker-search').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))`);
  await evaluate(`document.querySelector('.org-picker-search').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`);
  await waitFor("location.hash.startsWith('#/orgs/')");
  await waitFor("!!document.querySelector('.org-tabs') && document.querySelector('h1') && document.querySelector('h1').textContent.includes('Meridian')");
  const hash1 = await evaluate('location.hash');
  check('Enter opens the chosen organisation', /^#\/orgs\/\d+$/.test(hash1), hash1);

  // 6. Workspace: selector at the top, tabs for each section.
  const tabs = await evaluate("[...document.querySelectorAll('.org-tabs [role=tab]')].map((t) => t.textContent.trim())");
  check('workspace has the expected tabs (administrator also sees Settings)', ['Overview', 'Tickets', 'Contacts', 'Communication', 'Settings'].every((t) => tabs.includes(t)), JSON.stringify(tabs));
  const selectorName = await evaluate("document.querySelector('#org-picker-btn').textContent");
  check('selector shows the open organisation', selectorName.includes('Meridian'), selectorName.trim());

  // 7. Tickets tab shows this organisation's tickets only.
  await evaluate("[...document.querySelectorAll('.org-tabs [role=tab]')].find((t) => t.textContent.trim() === 'Tickets').click()");
  await waitFor("location.hash.endsWith('/tickets') && (!!document.querySelector('.table-wrap') || !!document.querySelector('.empty'))");
  const ticketRows = await evaluate("[...document.querySelectorAll('.table-wrap tbody tr')].map((r) => r.textContent)");
  check('tickets tab lists tickets of this organisation', ticketRows.length > 0, `rows: ${ticketRows.length}`);

  // 8. Switching organisation keeps the current section.
  await evaluate("document.querySelector('#org-picker-btn').click()");
  await waitFor("!!document.querySelector('.org-picker-search')");
  await evaluate(`(() => { const i = document.querySelector('.org-picker-search'); i.value = 'North'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await waitFor("document.querySelectorAll('#org-picker-list [role=option]').length === 1 && document.querySelector('#org-picker-list [role=option]').textContent.includes('North')");
  await evaluate(`document.querySelector('.org-picker-search').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`);
  await waitFor("location.hash.endsWith('/tickets') && location.hash !== " + JSON.stringify(hash1 + '/tickets'));
  const hash2 = await evaluate('location.hash');
  check('switching organisation keeps the Tickets section', /^#\/orgs\/\d+\/tickets$/.test(hash2) && hash2 !== hash1 + '/tickets', hash2);
  await waitFor("document.querySelector('h1') && document.querySelector('h1').textContent.includes('North')");

  // 9. Escape closes the selector and returns focus to its button.
  await evaluate("document.querySelector('#org-picker-btn').click()");
  await waitFor("!!document.querySelector('.org-picker-search')");
  await evaluate(`document.querySelector('.org-picker-search').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
  await sleep(200);
  const closed = await evaluate("document.querySelector('.org-picker-panel').hidden && document.activeElement && document.activeElement.id === 'org-picker-btn'");
  check('Escape closes the selector and returns focus', closed);

  // 10. Contacts and communication tabs render.
  await evaluate("[...document.querySelectorAll('.org-tabs [role=tab]')].find((t) => t.textContent.trim() === 'Contacts').click()");
  await waitFor("location.hash.endsWith('/contacts') && !!document.querySelector('#main section')");
  const contactsText = await evaluate("document.querySelector('#main').innerText");
  check('contacts tab shows client contacts', contactsText.includes('Client contacts'));
  await evaluate("[...document.querySelectorAll('.org-tabs [role=tab]')].find((t) => t.textContent.trim() === 'Communication').click()");
  await waitFor("location.hash.endsWith('/communication') && document.querySelector('#main') && !document.querySelector('#main .loading')");
  check('communication tab renders', await evaluate("location.hash.endsWith('/communication')"));

  // 11. Sidebar: the Organisations entry is still active on the workspace.
  check('Organisations stays the active sidebar item', await evaluate("document.querySelector('.sidebar a[data-nav=\"#/orgs\"]').getAttribute('aria-current') === 'page'"));

  report.checks.push({ name: 'no console or page errors', ok: report.errors.length === 0, detail: report.errors.join(' | ') });
  console.log(JSON.stringify(report, null, 2));
  process.exit(report.checks.every((c) => c.ok) ? 0 : 1);
}

main().catch((err) => { console.error('ORGANISATION CHECK FAILED:', err.message); console.log(JSON.stringify(report, null, 2)); process.exit(1); });
