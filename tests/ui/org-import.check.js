// Bulk organisation import in the browser: Administration > Client organisations leads to the import screen, a CSV
// file is dropped in, a row is corrected, another is left out, and the reviewed count is confirmed. Also checks a file
// whose columns are not recognised. Run after starting the server (see tests/ui/README.md).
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
  'Organisation Name,Organisation Code,Contact Person,Contact Email,Status',
  `Alder ${stamp},AL-${stamp},Ann Lee,ann@example.com,active`,
  `Birch ${stamp},BI-${stamp},Bob Ray,not-an-email,active`,
  `alder ${stamp},,,,`,
  `Cedar ${stamp},,,,inactive`,
  'Northbridge Asset Management,,,,',
].join('\n') + '\n';

async function screenshot(send, name, width, height) {
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: width < 600 });
  await sleep(300);
  const shot = await send('Page.captureScreenshot', { format: 'png' });
  fs.mkdirSync(SHOTS, { recursive: true });
  fs.writeFileSync(path.join(SHOTS, name), Buffer.from(shot.data, 'base64'));
}

async function main() {
  const b = await openBrowser(9347);
  const { evaluate, waitFor, send, errors } = b;
  const click = (label) => evaluate(`[...document.querySelectorAll('button')].find((x) => x.textContent === ${JSON.stringify(label)}).click()`);
  const rowClick = (text, label) => evaluate(`[...[...document.querySelectorAll('tbody tr')].find((r) => r.innerText.includes(${JSON.stringify(text)})).querySelectorAll('button')].find((x) => x.textContent === ${JSON.stringify(label)}).click()`);
  const shows = (text) => waitFor(`document.querySelector('#main').innerText.includes(${JSON.stringify(text)})`);
  const count = (label) => evaluate(`[...document.querySelectorAll('.import-stats .stat')].find((s) => s.querySelector('.label').textContent === ${JSON.stringify(label)}).querySelector('.value').textContent`);
  const drop = async (name, text) => {
    await waitFor("!!document.querySelector('.drop-zone')");
    await evaluate(`(() => {
      const dt = new DataTransfer();
      dt.items.add(new File([${JSON.stringify(text)}], ${JSON.stringify(name)}, { type: 'text/csv' }));
      document.querySelector('.drop-zone').dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
    })()`);
    await click('Upload and check');
  };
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

    await evaluate("location.hash = '#/admin/orgs'");
    await waitFor("!!document.querySelector('a[href=\"#/admin/import-orgs\"]')");
    check('Client organisations offers Import organisations', true);
    await screenshot(send, '20-org-import-entry.png', 1280, 900);
    await evaluate("document.querySelector('a[href=\"#/admin/import-orgs\"]').click()");
    await waitFor("!!document.querySelector('.drop-zone')");
    check('both templates are offered', await evaluate("['xlsx', 'csv'].every((k) => document.querySelector(`a[href=\"/api/org-imports/template/${k}\"]`))"));
    await screenshot(send, '21-org-import-start.png', 1280, 900);

    // A name with spaces and accents must survive the request header.
    await drop(`Liste é ${stamp}.csv`, csvText);
    await shows('Match columns');
    check('new organisations are counted', await count('New organisations') === '2');
    check('the duplicate is counted', await count('Duplicates') === '1');
    check('the existing organisation is counted', await count('Already exist') === '1');
    check('the wrong email is refused with its reason', await evaluate("document.body.innerText.includes('not a valid email address')"));
    await screenshot(send, '22-org-import-review.png', 1280, 1100);
    await screenshot(send, '23-org-import-review-phone.png', 390, 844);
    check('the page does not scroll sideways on a phone', await evaluate('document.documentElement.scrollWidth <= window.innerWidth'));
    await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });

    await rowClick(`Birch ${stamp}`, 'Edit');
    await waitFor("!!document.querySelector('#org-edit-contactEmail')");
    await evaluate("document.querySelector('#org-edit-contactEmail').value = 'bob@example.com'");
    await click('Save row');
    await shows('create 3 new organisations');
    check('a corrected row is checked again', await count('Need fixing') === '0');
    await rowClick(`Cedar ${stamp}`, 'Leave out');
    await shows('create 2 new organisations');
    check('a row can be left out', await count('Left out') === '1');
    await evaluate("(() => { const s = document.querySelector('#org-import-filter'); s.value = 'excluded'; s.dispatchEvent(new Event('change')); })()");
    await shows('Page 1 of 1 · 1 row');
    check('rows can be filtered', await evaluate(`document.querySelector('tbody').innerText.includes('Cedar ${stamp}')`));

    const disabled = () => evaluate("[...document.querySelectorAll('button')].find((x) => x.textContent === 'Create organisations').disabled");
    check('confirmation stays disabled until the number is checked', await disabled() === true);
    await evaluate("document.querySelector('#org-import-reviewed').click()");
    check('checking the number enables it', await disabled() === false);
    await click('Create organisations');
    await shows('2 organisations created');
    check('the outcome is shown', await count('Created') === '2');
    check('a finished import cannot be edited', await evaluate("![...document.querySelectorAll('button')].some((x) => ['Edit', 'Leave out', 'Create organisations'].includes(x.textContent))"));
    await screenshot(send, '24-org-import-done.png', 1280, 900);

    await evaluate("location.hash = '#/admin/orgs'");
    await shows(`Birch ${stamp}`);
    const list = await evaluate("document.querySelector('#main').innerText");
    check('created organisations are listed without a reload', list.includes(`Alder ${stamp}`));
    check('the organisation left out was not created', !list.includes(`Cedar ${stamp}`));

    // Unknown headings: the administrator says which column holds the name.
    await evaluate("location.hash = '#/admin/import-orgs'");
    await drop('custom.csv', `Firm,Ref\nElm ${stamp},EL-${stamp}\n`);
    await waitFor("!!document.querySelector('#org-map-name')");
    await click('Save columns and check the file');
    await waitFor("document.body.innerText.includes('Map a column to Organisation Name.')");
    check('columns cannot be saved without a name', true);
    await evaluate("document.querySelector('#org-map-name').value = '0'; document.querySelector('#org-map-code').value = '1'");
    await screenshot(send, '25-org-import-mapping.png', 1280, 900);
    await click('Save columns and check the file');
    await shows('create 1 new organisation.');
    check('mapped columns are read', await evaluate(`document.querySelector('tbody').innerText.includes('EL-${stamp}')`));

    // Columns of the workspace: add one, rename one, and import with them.
    await evaluate("location.hash = '#/admin/import-orgs/columns'");
    await waitFor("!!document.querySelector('#org-column-0')");
    const label = `Region ${stamp}`;
    await click('Add a column');
    await evaluate(`(() => {
      const inputs = [...document.querySelectorAll('input[id^="org-column-"]')];
      const type = (el, v) => { el.value = v; el.dispatchEvent(new Event('input')); };
      type(inputs[1], 'Ref ${stamp}');
      type(inputs[inputs.length - 1], ${JSON.stringify(label)});
    })()`);
    await evaluate("[...document.querySelectorAll('button[aria-label$=\" up\"]')].at(-1).click()");
    check('a column can be moved', await evaluate(`[...document.querySelectorAll('input[id^="org-column-"]')].at(-2).value === ${JSON.stringify(label)}`));
    check('the name column cannot be turned off', await evaluate("document.querySelector('input[aria-label=\"Use Organisation Name\"]').disabled"));
    await screenshot(send, '26-org-import-columns.png', 1280, 1100);
    await screenshot(send, '27-org-import-columns-phone.png', 390, 844);
    check('the columns page does not scroll sideways on a phone', await evaluate('document.documentElement.scrollWidth <= window.innerWidth'));
    await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
    await click('Save columns');
    await waitFor("location.hash === '#/admin/import-orgs'");
    const template = await evaluate("fetch('/api/org-imports/template/csv').then((r) => r.text())");
    check('the template uses the new and renamed columns', template.includes(label) && template.includes(`Ref ${stamp}`));
    await drop('region.csv', `Organisation Name,Ref ${stamp},${label}\nFir ${stamp},FI-${stamp},North\n`);
    await shows('create 1 new organisation.');
    check('the review shows the added column', await evaluate(`document.querySelector('tbody').innerText.includes('${label}: North')`));
    await screenshot(send, '28-org-import-custom-review.png', 1280, 900);
    await evaluate("document.querySelector('#org-import-reviewed').click()");
    await click('Create organisations');
    await shows('1 organisation created');
    const orgId = await evaluate(`fetch('/api/orgs').then((r) => r.json()).then((d) => d.items.find((o) => o.name === 'Fir ${stamp}').id)`);
    await evaluate(`location.hash = '#/orgs/${orgId}/settings'`);
    await shows(label);
    check('the organisation settings show the imported value', await evaluate("document.querySelector('#main').innerText.includes('North')"));
    await screenshot(send, '29-org-settings.png', 1280, 900);

    await evaluate("location.hash = '#/admin/import-orgs'");
    await shows('Recent imports');
    await waitFor("document.querySelectorAll('tbody tr').length >= 2");
    check('imports appear in the history', true);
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
