// Administrator configuration screens: tenant defaults, searchable lists, an organisation scope with its banner,
// an override with restore, and the teams tab. Run after starting the server (see tests/ui/README.md).
const { openBrowser, sleep } = require('./lib/browser');

const BASE = process.env.BASE_URL || 'http://127.0.0.1:3111';
const PASSWORD = process.env.VEYRA_TEST_PASSWORD || '';
if (!PASSWORD) { console.error('Set VEYRA_TEST_PASSWORD to the demo password used when seeding. See tests/ui/README.md.'); process.exit(2); }
const results = [];
const check = (name, ok, detail = '') => results.push({ name, ok: !!ok, detail });
const stamp = Date.now().toString(36);

async function main() {
  const b = await openBrowser(9340);
  const { evaluate, waitFor } = b;
  const clickButton = (text, scopeSel = 'body') => evaluate(`(() => { const root = document.querySelector(${JSON.stringify(scopeSel)}) || document; const btn = [...root.querySelectorAll('button')].find((x) => x.textContent.trim() === ${JSON.stringify(text)}); if (!btn) return false; btn.click(); return true; })()`);
  const clickInRow = (rowLabel, text) => evaluate(`(() => { const row = document.querySelector('[aria-label="Name of ${rowLabel}"]').closest('tr'); const btn = [...row.querySelectorAll('button')].find((x) => x.textContent.trim() === ${JSON.stringify(text)}); if (!btn) return false; btn.click(); return true; })()`);
  try {
    await b.send('Page.navigate', { url: BASE + '/' });
    await sleep(800);
    await waitFor("!!document.querySelector('#username')");
    await evaluate(`(() => {
      document.querySelector('#username').value = 'admin';
      document.querySelector('#password').value = ${JSON.stringify(PASSWORD)};
      document.querySelector('#username').form.requestSubmit();
    })()`);
    await waitFor("!!document.querySelector('.sidebar')");
    await evaluate("location.hash = '#/admin/config'");
    await waitFor("!!document.querySelector('[aria-label=\"New product name\"]')");

    const tabs = await evaluate("[...document.querySelectorAll('[role=\"tab\"]')].map((t) => t.textContent)");
    check('the configuration screen has Products, Categories, Subcategories and Teams tabs',
      ['Products', 'Categories', 'Subcategories', 'Teams'].every((t) => tabs.includes(t)), JSON.stringify(tabs));
    const banner = await evaluate("document.querySelector('.scope-banner')?.textContent || ''");
    check('the scope banner names tenant defaults', banner.includes('Tenant defaults'), banner);

    // Create a product in tenant defaults.
    const productName = `Screen Product ${stamp}`;
    await evaluate(`(() => { document.querySelector('[aria-label="New product name"]').value = ${JSON.stringify(productName)}; })()`);
    await clickButton('Add product');
    await waitFor("document.body.innerText.includes('Product added.')");
    await waitFor(`!!document.querySelector('[aria-label="Name of ${productName}"]')`);
    check('a product added on screen appears in the list', true);

    // Search for it on the server.
    const renamed = `${productName} renamed`;
    await evaluate(`(() => { document.querySelector('[aria-label="Name of ${productName}"]').value = ${JSON.stringify(renamed)}; })()`);
    await clickInRow(productName, 'Save name');
    await waitFor("document.body.innerText.includes('Product renamed.')");
    await sleep(300);
    const serverHit = await evaluate(`fetch('/api/config/lists/products?q=${encodeURIComponent(renamed)}', { credentials: 'same-origin' }).then((r) => r.json()).then((j) => j.items.some((p) => p.name === ${JSON.stringify(renamed)}))`);
    check('the rename is saved and found by the server search', serverHit === true);

    // Organisation scope: open Northbridge, check the banner, override the name, then restore.
    await evaluate(`(() => { const row = [...document.querySelectorAll('.config-orgs tbody tr')].find((r) => r.textContent.includes('Northbridge')); const btn = row && [...row.querySelectorAll('button')].find((x) => x.textContent === 'Configure'); if (btn) btn.click(); })()`);
    await waitFor("document.querySelector('.scope-banner.org')?.textContent.includes('Northbridge')");
    check('choosing an organisation shows an organisation banner that names it', true);

    await evaluate("window.confirm = () => true");
    await waitFor(`!!document.querySelector('[aria-label="Name of ${renamed}"]')`);
    await evaluate(`(() => { const i = document.querySelector('[aria-label="Name of ${renamed}"]'); i.value = ${JSON.stringify(`${renamed} for NB`)}; })()`);
    await clickInRow(renamed, 'Save name');
    await waitFor("document.body.innerText.includes('Product renamed.')");
    await sleep(300);
    const restoreShown = await evaluate(`(() => { const row = document.querySelector('[aria-label="Name of ${renamed} for NB"]')?.closest('tr'); return !!row && [...row.querySelectorAll('button')].some((x) => x.textContent === 'Restore default'); })()`);
    check('an organisation rename shows as Overridden with a Restore default action', restoreShown === true);
    await clickInRow(`${renamed} for NB`, 'Restore default');
    await waitFor("document.body.innerText.includes('Restored to the tenant default.')");
    await sleep(300);
    const restoredRow = await evaluate(`!!document.querySelector('[aria-label="Name of ${renamed}"]')`);
    check('restoring returns the tenant name in the organisation list', restoredRow === true);

    // Teams tab in the organisation scope: availability is a per-organisation switch.
    await evaluate(`[...document.querySelectorAll('[role="tab"]')].find((t) => t.textContent === 'Teams').click()`);
    await waitFor("[...document.querySelectorAll('button[aria-pressed]')].length > 0");
    check('the teams tab shows a per-organisation availability switch', true);

    check('no console or page errors', b.errors.length === 0, b.errors.join(' | '));
  } finally {
    b.close();
  }
  const failed = results.filter((r) => !r.ok);
  console.log(JSON.stringify({ checks: results, failed: failed.length }, null, 2));
  process.exit(failed.length ? 1 : 0);
}

main().catch((err) => { console.error(err); process.exit(1); });
