// Guided "Add a user" wizard, end to end in a real browser: four steps, server review, creation of an
// invitation, a second attempt with the same username is refused at review, and no page errors.
// Run against a throwaway database after starting the server (see tests/ui/README.md).
const { openBrowser, sleep } = require('./lib/browser');

const BASE = process.env.BASE_URL || 'http://127.0.0.1:3111';
const PASSWORD = process.env.VEYRA_TEST_PASSWORD || '';
if (!PASSWORD) { console.error('Set VEYRA_TEST_PASSWORD to the demo password used when seeding. See tests/ui/README.md.'); process.exit(2); }
const results = [];
const check = (name, ok, detail = '') => results.push({ name, ok: !!ok, detail });
const stamp = Date.now().toString(36);
const USER = `guided${stamp}`;

async function main() {
  const b = await openBrowser(9341);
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

    // The entry point is on the administration screen.
    await evaluate("location.hash = '#/admin'");
    await waitFor("[...document.querySelectorAll('button, a')].some((x) => x.textContent.trim() === 'Guided setup')", 15000);
    check('the administration screen links to Guided setup', true);

    await evaluate("location.hash = '#/admin/add-user'");
    await waitFor("[...document.querySelectorAll('h2')].some((x) => x.textContent === 'Employee details')", 15000);
    const steps = await evaluate("[...document.querySelectorAll('.wizard-steps li')].map((li) => li.textContent.trim())");
    check('the wizard shows four steps in order', JSON.stringify(steps) === JSON.stringify(['1. Details', '2. Role and permissions', '3. Access and teams', '4. Review and send']), steps.join(' | '));

    // Step 1: details. The username is suggested from the email when it is empty.
    const setField = (label, value) => evaluate(`(() => {
      const f = [...document.querySelectorAll('.field')].find((x) => x.querySelector('label') && x.querySelector('label').textContent === ${JSON.stringify(label)});
      const i = f.querySelector('input'); i.value = ${JSON.stringify(value)}; i.dispatchEvent(new Event('blur'));
    })()`);
    await setField('Full name', 'Guided Probe Person');
    await setField('Email', `${USER}@example.com`);
    const suggested = await evaluate("[...document.querySelectorAll('.field')].find((x) => x.querySelector('label') && x.querySelector('label').textContent === 'Username').querySelector('input').value");
    check('the username is suggested from the email', suggested === USER, suggested);
    await setField('Username', USER);
    await evaluate("[...document.querySelectorAll('button')].find((x) => x.textContent === 'Next').click()");
    await waitFor("[...document.querySelectorAll('h2')].some((x) => x.textContent === 'Role and permissions')");
    check('step 1 moves to role and permissions', true);

    // Step 2: staff is the default and shows the permission template picker; a client shows the organisation picker.
    const staffTemplate = await evaluate("!!document.querySelector('select[aria-label=\"Permission template\"]') && !document.querySelector('select[aria-label=\"Permission template\"]').closest('.field').hidden");
    check('staff shows the permission template picker by default', staffTemplate);
    await evaluate("[...document.querySelectorAll('button')].find((x) => x.textContent === 'Back').click()");
    await waitFor("[...document.querySelectorAll('h2')].some((x) => x.textContent === 'Employee details')");
    check('Back returns to details with the typed values kept', (await evaluate(`[...document.querySelectorAll('.field')].find((x) => x.querySelector('label') && x.querySelector('label').textContent === 'Username').querySelector('input').value`)) === USER);
    await evaluate("[...document.querySelectorAll('button')].find((x) => x.textContent === 'Next').click()");
    await waitFor("[...document.querySelectorAll('h2')].some((x) => x.textContent === 'Role and permissions')");

    // Step 2 -> 3 for staff, then review.
    await evaluate("[...document.querySelectorAll('button')].find((x) => x.textContent === 'Next').click()");
    await waitFor("[...document.querySelectorAll('h2')].some((x) => x.textContent === 'Access and teams')");
    check('step 2 moves to access and teams', true);
    await evaluate("[...document.querySelectorAll('button')].find((x) => x.textContent === 'Next').click()");
    await waitFor("[...document.querySelectorAll('h2')].some((x) => x.textContent === 'Review and send')", 15000);
    const summary = await evaluate("[...document.querySelectorAll('dl.summary dd')].map((d) => d.textContent)");
    check('the review shows the username and email entered', summary.includes(USER) && summary.some((s) => s.includes(`${USER}@example.com`)), summary.join(' | '));
    check('the review states the account cannot sign in until the invitation is accepted', await evaluate("document.body.textContent.includes('cannot sign in until the person sets a password')"));

    // Create the invitation. The server creates the account and the invitation; nothing is shown as a password.
    await evaluate("[...document.querySelectorAll('button')].find((x) => x.textContent === 'Create and send invitation').click()");
    await sleep(1500);
    const created = await evaluate(`fetch('/api/admin/users', { credentials: 'same-origin' }).then((r) => r.text()).then((t) => t.includes(${JSON.stringify(USER)}))`);
    check('the account is created by the wizard', created);
    const showsTemporaryPassword = await evaluate("/temporary password/i.test(document.body.textContent)");
    check('no temporary password is shown on screen', showsTemporaryPassword === false);

    // A second attempt with the same username is refused at review, with a readable message, not a crash.
    await evaluate("location.hash = '#/admin/add-user'");
    await waitFor("[...document.querySelectorAll('h2')].some((x) => x.textContent === 'Employee details')", 15000);
    await setField('Full name', 'Guided Probe Again');
    await setField('Email', `${USER}.again@example.com`);
    await setField('Username', USER);
    await evaluate("[...document.querySelectorAll('button')].find((x) => x.textContent === 'Next').click()");
    await waitFor("[...document.querySelectorAll('h2')].some((x) => x.textContent === 'Role and permissions')");
    await evaluate("[...document.querySelectorAll('button')].find((x) => x.textContent === 'Next').click()");
    await waitFor("[...document.querySelectorAll('h2')].some((x) => x.textContent === 'Access and teams')");
    await evaluate("[...document.querySelectorAll('button')].find((x) => x.textContent === 'Next').click()");
    await waitFor("[...document.querySelectorAll('h2')].some((x) => x.textContent === 'Review and send')", 15000);
    await sleep(800);
    const refused = await evaluate("document.body.textContent.includes('This username is unavailable.') || document.body.textContent.toLowerCase().includes('already has an account')");
    check('a username already in use is refused at review with a readable message', refused);
    check('the refusal offers a way back to fix it', await evaluate("[...document.querySelectorAll('button')].some((x) => x.textContent === 'Back to fix this')"));

    check('no console or page errors', b.errors.length === 0, b.errors.join(' | '));
  } finally {
    b.close();
  }
  const failed = results.filter((r) => !r.ok);
  console.log(JSON.stringify({ checks: results, failed: failed.length }, null, 2));
  process.exit(failed.length ? 1 : 0);
}

main().catch((err) => { console.error(err); process.exit(1); });
