// Staff permission templates and team-free account types on the People screen: a staff member shows a template
// picker, an account type does not, a change is saved on the server, and the user form offers the staff templates.
// Run after starting the server (see tests/ui/README.md).
const { openBrowser, sleep } = require('./lib/browser');

const BASE = process.env.BASE_URL || 'http://127.0.0.1:3111';
const PASSWORD = process.env.VEYRA_TEST_PASSWORD || '';
if (!PASSWORD) { console.error('Set VEYRA_TEST_PASSWORD to the demo password used when seeding. See tests/ui/README.md.'); process.exit(2); }
const results = [];
const check = (name, ok, detail = '') => results.push({ name, ok: !!ok, detail });

async function main() {
  const b = await openBrowser(9339);
  const { evaluate, waitFor } = b;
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
    await evaluate("location.hash = '#/admin/users'");
    await waitFor("!!document.querySelector('#people')", 15000);
    // The permission template lives in the profile drawer (users directory), not in the list.
    // The list is paged (10 a page, sorted by name), so each person is found with the server-side search first.
    const openProfile = async (name) => {
      await evaluate(`(() => { const i = document.querySelector('#people input[type="search"]'); i.value = '${name}'; [...document.querySelectorAll('#people button')].find((x) => x.textContent === 'Search').click(); })()`);
      await waitFor(`!!document.querySelector('[aria-label="Open profile of ${name}"]')`, 10000);
      await evaluate(`document.querySelector('[aria-label="Open profile of ${name}"]').click()`);
      await waitFor("!!document.querySelector('[aria-label^=\"Profile of \"]')");
    };
    const staffSel = "document.querySelector('.drawer [aria-label=\"Permission template\"]')";

    await openProfile('Sam Okafor');
    const visible = await evaluate(`!!${staffSel} && !${staffSel}.hidden`);
    check('a staff member shows a visible permission template picker', visible);
    check('the picker shows the current template', (await evaluate(`${staffSel}.value`)) === 'support_engineer');
    const choices = await evaluate(`[...${staffSel}.options].map((o) => o.value)`);
    check('the picker offers staff templates only', choices.includes('senior_support_engineer') && !choices.includes('system_administrator') && !choices.some((c) => c.startsWith('client_')), JSON.stringify(choices));

    // Change Sam's template through the drawer picker (the drawer closes after a save), check the server, then put it back.
    await evaluate(`(() => { const s = ${staffSel}; s.value = 'senior_support_engineer'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await waitFor("document.body.innerText.includes('Permission template updated.')");
    const saved = await evaluate(`fetch('/api/users?all=1', { credentials: 'same-origin' }).then((r) => r.json()).then((j) => j.items.find((u) => u.username === 'support1').permissionTemplate)`);
    check('the change is saved on the server', saved === 'senior_support_engineer', saved);
    await sleep(300);
    await openProfile('Sam Okafor');
    await evaluate(`(() => { const s = ${staffSel}; s.value = 'support_engineer'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await waitFor("document.body.innerText.includes('Permission template updated.')");
    await sleep(300);

    // An account type that is not staff (team lead) has no template picker.
    await openProfile('Jordan Lee');
    check('an account type (team lead) has no template picker', (await evaluate(`document.querySelector('.drawer [aria-label="Permission template"]') === null`)) === true);
    await evaluate(`[...document.querySelectorAll('.drawer-head button')].find((b) => b.textContent === 'Close').click()`);
    await sleep(300);

    // The add-user form: role Staff by default, and the template choices are there.
    // Scoped to the Add a user card: the directory filter also has a Role select.
    const formRole = await evaluate("[...document.querySelectorAll('section')].find((x) => x.querySelector('h2') && x.querySelector('h2').textContent === 'Add a user').querySelector('select[aria-label=\"Role\"]').value");
    check('the add-user form defaults to Staff', formRole === 'staff', formRole);
    const formTemplates = await evaluate("[...document.querySelectorAll('select')].find((s) => s.getAttribute('aria-label') === 'Permission template (staff only)').options.length");
    check('the add-user form lists the staff templates', formTemplates >= 2, `options: ${formTemplates}`);

    check('no console or page errors', b.errors.length === 0, b.errors.join(' | '));
  } finally {
    b.close();
  }
  const failed = results.filter((r) => !r.ok);
  console.log(JSON.stringify({ checks: results, failed: failed.length }, null, 2));
  process.exit(failed.length ? 1 : 0);
}

main().catch((err) => { console.error(err); process.exit(1); });
