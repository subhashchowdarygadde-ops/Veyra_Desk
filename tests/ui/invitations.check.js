// Invitation links in the browser: an administrator invites a person from the Users tab, the link is shown once,
// it appears on the Invitations tab, the person opens it and sets a password, and an invitation can be revoked.
// Run after starting the server (see tests/ui/README.md).
const { openBrowser, sleep } = require('./lib/browser');

const BASE = process.env.BASE_URL || 'http://127.0.0.1:3111';
const PASSWORD = process.env.VEYRA_TEST_PASSWORD || '';
if (!PASSWORD) { console.error('Set VEYRA_TEST_PASSWORD to the demo password used when seeding. See tests/ui/README.md.'); process.exit(2); }
const NEW_PASSWORD = 'Browser-Chosen-2026';
const results = [];
const check = (name, ok, detail = '') => results.push({ name, ok: !!ok, detail });
const stamp = Date.now().toString(36);
const person = `invite${stamp}`;
const revokee = `revoke${stamp}`;

async function main() {
  const b = await openBrowser(9341);
  const { evaluate, waitFor, send } = b;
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

    // Add a person by invitation (the default choice).
    await evaluate("location.hash = '#/admin/users'");
    await waitFor("!!document.querySelector('select[aria-label=\"How they sign in\"]')");
    const defaultChoice = await evaluate("document.querySelector('select[aria-label=\"How they sign in\"]').value");
    check('the add-user form defaults to an invitation link', defaultChoice === 'invitation', defaultChoice);
    const tempHidden = await evaluate("document.querySelector('input[aria-label=\"Temporary password (optional)\"]').closest('.field').hidden");
    check('the temporary password field is hidden for invitations', tempHidden === true);
    await evaluate(`(() => {
      const set = (label, value) => { const el = document.querySelector('input[aria-label="' + label + '"]'); el.value = value; };
      set('Username', ${JSON.stringify(person)});
      set('Full name', 'Invited Person');
      set('Email', ${JSON.stringify(person + '@example.com')});
    })()`);
    await evaluate(`[...document.querySelectorAll('button')].find((x) => x.textContent === 'Create user').click()`);
    await waitFor("!!document.querySelector('.creds') && document.querySelector('.creds').textContent.includes('#/invite/')");
    const link = await evaluate("document.querySelector('.creds').textContent");
    check('the link is shown once, as a full address with the invitation fragment', /^https?:\/\/.+#\/invite\/[A-Za-z0-9_-]{20,}$/.test(link), link.slice(0, 60));

    // The Invitations tab lists it as pending.
    await evaluate("location.hash = '#/admin/invitations'");
    await waitFor(`document.body.innerText.includes(${JSON.stringify(person)})`);
    const pendingRow = await evaluate(`document.body.innerText.includes('Pending')`);
    check('the invitation appears on the Invitations tab as pending', pendingRow === true);

    // The person opens the link (signed out is the real case; the accept page does not need a session).
    const path = link.slice(link.indexOf('#'));
    // The invitee arrives with no session: sign the administrator out first, through the app's own control.
    await evaluate("document.querySelector('#logout').click()");
    await waitFor("!!document.querySelector('#username')");
    await send('Page.navigate', { url: BASE + '/?opened=1' + path });
    await sleep(800);
    await waitFor("document.body.innerText.includes('Welcome to')");
    check('the accept page greets the person by tenant and name', await evaluate("document.body.innerText.includes('Invited Person')"));
    await evaluate(`(() => {
      const [a, c] = [...document.querySelectorAll('input[type="password"]')];
      a.value = 'Mismatch-Password-1'; c.value = 'Different-Password-1';
      a.form.requestSubmit();
    })()`);
    await waitFor("document.body.innerText.includes('do not match')");
    check('mismatched passwords are refused on screen', true);
    await evaluate(`(() => {
      const [a, c] = [...document.querySelectorAll('input[type="password"]')];
      a.value = ${JSON.stringify(NEW_PASSWORD)}; c.value = ${JSON.stringify(NEW_PASSWORD)};
      a.form.requestSubmit();
    })()`);
    await waitFor("document.body.innerText.includes('Your password is set')");
    check('setting the password completes the invitation', true);

    // The link no longer opens for anyone.
    await send('Page.navigate', { url: BASE + '/?opened=2' + path });
    await sleep(800);
    await waitFor("document.body.innerText.includes('no longer valid')");
    check('the used link is refused', true);

    // Sign in as the new person.
    await send('Page.navigate', { url: BASE + '/' });
    await sleep(800);
    await waitFor("!!document.querySelector('#username')");
    await evaluate(`(() => {
      document.querySelector('#username').value = ${JSON.stringify(person)};
      document.querySelector('#password').value = ${JSON.stringify(NEW_PASSWORD)};
      document.querySelector('#username').form.requestSubmit();
    })()`);
    await waitFor("!!document.querySelector('.sidebar') || document.body.innerText.includes('Choose a new password')");
    check('the person can sign in with the password they chose', await evaluate("!!document.querySelector('.sidebar')"));

    // Back as the administrator: revoke a second invitation.
    await evaluate("document.querySelector('#logout').click()");
    await waitFor("!!document.querySelector('#username')");
    await evaluate(`(() => {
      document.querySelector('#username').value = 'admin';
      document.querySelector('#password').value = ${JSON.stringify(PASSWORD)};
      document.querySelector('#username').form.requestSubmit();
    })()`);
    await waitFor("!!document.querySelector('.sidebar')");
    await evaluate("location.hash = '#/admin/users'");
    await waitFor("!!document.querySelector('select[aria-label=\"How they sign in\"]')");
    await evaluate(`(() => {
      const set = (label, value) => { document.querySelector('input[aria-label="' + label + '"]').value = value; };
      set('Username', ${JSON.stringify(revokee)});
      set('Full name', 'Revoked Person');
      set('Email', ${JSON.stringify(revokee + '@example.com')});
    })()`);
    await evaluate(`[...document.querySelectorAll('button')].find((x) => x.textContent === 'Create user').click()`);
    await waitFor("!!document.querySelector('.creds')");
    await evaluate("location.hash = '#/admin/invitations'");
    await waitFor(`document.body.innerText.includes(${JSON.stringify(revokee)})`);
    await evaluate("window.confirm = () => true");
    await evaluate(`(() => { const row = [...document.querySelectorAll('tbody tr')].find((r) => r.innerText.includes(${JSON.stringify(revokee)})); [...row.querySelectorAll('button')].find((x) => x.textContent === 'Revoke').click(); })()`);
    await waitFor(`document.body.innerText.includes('Invitation revoked.')`);
    await sleep(400);
    check('a pending invitation can be revoked', await evaluate(`(() => { const row = [...document.querySelectorAll('tbody tr')].find((r) => r.innerText.includes(${JSON.stringify(revokee)})); return row.innerText.includes('Revoked'); })()`));

    check('no console or page errors', b.errors.length === 0, b.errors.join(' | '));
  } finally {
    b.close();
  }
  const failed = results.filter((r) => !r.ok);
  console.log(JSON.stringify({ checks: results, failed: failed.length }, null, 2));
  process.exit(failed.length ? 1 : 0);
}

main().catch((err) => { console.error(err); process.exit(1); });
