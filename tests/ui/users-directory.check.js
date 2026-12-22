// The Users tab in the browser: metrics, server-side search, selection and the bulk bar, a bulk action that reports
// people it does not change, and the profile drawer. Saves desktop and phone screenshots.
// Run after starting the server (see tests/ui/README.md).
const fs = require('node:fs');
const path = require('node:path');
const { openBrowser, sleep } = require('./lib/browser');

const BASE = process.env.BASE_URL || 'http://127.0.0.1:3111';
const PASSWORD = process.env.VEYRA_TEST_PASSWORD || '';
if (!PASSWORD) { console.error('Set VEYRA_TEST_PASSWORD to the demo password used when seeding. See tests/ui/README.md.'); process.exit(2); }
const SHOTS = process.env.SHOTS_DIR || path.join(process.env.TEMP || '.', 'veyra-screenshots');
const results = [];
const check = (name, ok, detail = '') => results.push({ name, ok: !!ok, detail });

async function screenshot(send, name, width, height) {
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 600 });
  await sleep(300);
  const shot = await send('Page.captureScreenshot', { format: 'png' });
  fs.mkdirSync(SHOTS, { recursive: true });
  fs.writeFileSync(path.join(SHOTS, name), Buffer.from(shot.data, 'base64'));
}

async function main() {
  const b = await openBrowser(9343);
  const { evaluate, waitFor, send, errors } = b;
  try {
    await send('Page.navigate', { url: BASE + '/' });
    await sleep(800);
    await waitFor("!!document.querySelector('#username')");
    await evaluate(`(() => {
      document.querySelector('#username').value = 'admin';
      document.querySelector('#password').value = ${JSON.stringify(PASSWORD)};
      document.querySelector('#username').form.requestSubmit();
    })()`);
    await waitFor("!!document.querySelector('.sidebar')");

    await evaluate("location.hash = '#/admin/users'");
    await waitFor("!!document.querySelector('#people') && document.querySelector('#people').innerText.includes('Without a team')", 15000);
    check('the metrics strip shows the directory counts', await evaluate("['Active', 'Deactivated', 'Pending invitations', 'Without a team'].every((t) => document.querySelector('#people').innerText.includes(t))"));
    check('the list shows one page with a page count', await evaluate("document.querySelector('#people').innerText.includes('Page 1 of')"));
    const rowsOnPage = await evaluate("document.querySelectorAll('#people tbody tr').length");
    check('the first page holds at most ten people', rowsOnPage > 0 && rowsOnPage <= 10, `rows=${rowsOnPage}`);

    // Server-side search: a name typed into the search box narrows the list to matching people.
    await evaluate(`(() => {
      const input = document.querySelector('#people input[type="search"]');
      input.value = 'support1';
      [...document.querySelectorAll('#people button')].find((x) => x.textContent === 'Search').click();
    })()`);
    await waitFor("document.querySelector('#people tbody') && document.querySelector('#people tbody').innerText.includes('support1')", 10000);
    check('search narrows the list on the server', await evaluate("document.querySelectorAll('#people tbody tr').length === 1"));

    // Selection and the bulk bar.
    await evaluate("document.querySelector('input[aria-label=\"Select Sam Okafor\"]').click()");
    await waitFor("document.body.innerText.includes('1 selected')", 5000);
    check('selecting a person shows the bulk action bar', true);

    // A bulk activate on someone already active reports them as not changed; nothing is changed.
    await evaluate("[...document.querySelectorAll('.bulk-bar button')].find((x) => x.textContent === 'Activate').click()");
    await waitFor("document.body.innerText.includes('not changed')", 10000);
    check('a person already active is reported, not changed', await evaluate("document.body.innerText.includes('Already active.')"));
    await screenshot(send, '8-people-directory-desktop.png', 1280, 900);

    // Profile drawer.
    await evaluate("[...document.querySelectorAll('button')].find((x) => x.getAttribute('aria-label') === 'Open profile of Sam Okafor').click()");
    await waitFor("!!document.querySelector('.drawer[role=\"dialog\"]')", 10000);
    const drawerText = await evaluate("document.querySelector('.drawer').innerText");
    check('the profile drawer opens with the person and their teams', drawerText.includes('Sam Okafor') && drawerText.includes('Teams'));
    check('the drawer shows recent activity and permissions', drawerText.includes('Recent activity') && drawerText.includes('Permissions'));
    await screenshot(send, '9-people-profile-drawer-desktop.png', 1280, 900);
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await sleep(300);
    check('Escape closes the drawer', await evaluate("!document.querySelector('.drawer')"));

    await evaluate("location.hash = '#/admin/users'");
    await waitFor("!!document.querySelector('#people')", 10000);
    await screenshot(send, '10-people-directory-phone.png', 390, 844);
    await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });

    check('no uncaught page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
  } catch (err) {
    check('the browser check ran to the end', false, err.message);
  } finally {
    await b.close();
    for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? `  (${r.detail})` : ''}`);
    const failed = results.filter((r) => !r.ok).length;
    console.log(`\n${results.length - failed} passed, ${failed} failed`);
    process.exitCode = failed ? 1 : 0;
  }
}

main();
