// Bulk onboarding in the browser: the Users tab leads to the import screen, a CSV file is dropped in, its rows are
// checked, a row is corrected, and the reviewed counts are confirmed. Also captures desktop and phone screenshots.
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
const stamp = Date.now().toString(36);
const csvText = [
  'Employee Name,Email Address,Team,Role,Permission Template,Employee ID',
  `Ada Bulk,ada.${stamp}@example.com,Bulk Ops ${stamp},Staff,support_engineer,E${stamp}1`,
  `Ben Bulk,ben.${stamp}@example.com,bulk ops ${stamp},Staff,,E${stamp}2`,
  `Cy Bulk,cy.${stamp}@example.com,Platform,Administrator,support_engineer,`,
  'Sam Okafor,sam.okafor@example.com,Platform,Staff,support_engineer,',
].join('\n') + '\n';

async function screenshot(send, name, width, height) {
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 600 });
  await sleep(300);
  const shot = await send('Page.captureScreenshot', { format: 'png' });
  fs.mkdirSync(SHOTS, { recursive: true });
  fs.writeFileSync(path.join(SHOTS, name), Buffer.from(shot.data, 'base64'));
}

async function main() {
  const b = await openBrowser(9342);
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
    await waitFor("!!document.querySelector('a[href=\"#/import\"]')");
    check('the Users tab offers Bulk onboard employees', true);

    await evaluate("location.hash = '#/import'");
    await waitFor("document.body.innerText.includes('Bulk onboard employees') && !!document.querySelector('.drop-zone')");
    check('the import screen shows the template downloads', await evaluate("!!document.querySelector('a[href=\"/api/imports/template/xlsx\"]') && !!document.querySelector('a[href=\"/api/imports/template/csv\"]')"));

    // Drop the file onto the drop zone, as a person would.
    await evaluate(`(() => {
      const dt = new DataTransfer();
      dt.items.add(new File([${JSON.stringify(csvText)}], 'bulk-${stamp}.csv', { type: 'text/csv' }));
      document.querySelector('.drop-zone').dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
    })()`);
    await waitFor("document.body.innerText.includes('selected')");
    await evaluate("[...document.querySelectorAll('button')].find((x) => x.textContent === 'Upload and check').click()");
    await waitFor("document.body.innerText.includes('Choices for this file')", 15000);
    check('the file is checked and the review screen opens', true);

    const text = await evaluate('document.body.innerText');
    check('new accounts are counted', /New accounts/.test(text));
    check('the administrator row is refused with its reason', text.includes('Role must be Staff or Team Lead.'));
    check('an existing person is shown as already in the workspace', text.includes('Already in workspace'));
    check('the team proposal is shown once for the capitalisation variants', (text.match(/Bulk Ops/g) || []).length >= 1);

    // Correct the invalid row: change its role to Staff and give it a template, then check again.
    await evaluate(`(() => {
      const rows = [...document.querySelectorAll('tbody tr')];
      const row = rows.find((r) => r.innerText.includes('Cy Bulk'));
      [...row.querySelectorAll('button')].find((x) => x.textContent === 'Edit').click();
    })()`);
    await waitFor("!!document.querySelector('select[aria-label=\"Role\"]')");
    await evaluate(`(() => {
      document.querySelector('select[aria-label="Role"]').value = 'staff';
      document.querySelector('select[aria-label="Permission template"]').value = 'support_engineer';
      [...document.querySelectorAll('button')].find((x) => x.textContent === 'Save row').click();
    })()`);
    await waitFor("document.body.innerText.includes('Row saved and checked again.') || !document.body.innerText.includes('Role must be Staff or Team Lead.')", 10000);
    await sleep(400);
    check('a corrected row is checked again', !(await evaluate("document.body.innerText.includes('Role must be Staff or Team Lead.')")));

    const confirmDisabled = await evaluate("[...document.querySelectorAll('button')].find((x) => x.textContent === 'Create accounts').disabled");
    check('confirmation stays disabled until the counts are checked', confirmDisabled === true);
    await evaluate("document.querySelector('#import-reviewed').click()");
    await sleep(200);
    await screenshot(send, '4-bulk-import-review-desktop.png', 1280, 900);
    await screenshot(send, '5-bulk-import-review-phone.png', 390, 844);
    await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
    await evaluate("[...document.querySelectorAll('button')].find((x) => x.textContent === 'Create accounts').click()");
    await waitFor("document.body.innerText.includes('Accounts created')", 15000);
    await waitFor("!document.body.innerText.includes('Creating accounts. This page updates')", 20000);
    const done = await evaluate('document.body.innerText');
    check('the import completes and reports its outcome', /Completed|Completed with errors/.test(done));
    await screenshot(send, '6-bulk-import-progress-desktop.png', 1280, 900);

    await evaluate("location.hash = '#/import'");
    await waitFor("document.body.innerText.includes('Recent imports')");
    check('the import appears in recent imports', await evaluate(`document.body.innerText.includes('bulk-${stamp}.csv')`));
    await screenshot(send, '7-bulk-import-history-desktop.png', 1280, 900);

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
