import { api } from '../http/client.js';
import { $, h } from '../components/dom.js';

// The page a person opens from an invitation link. It runs before sign-in: the link itself is the credential.
// The token is read from the URL fragment and sent in a request body, so it stays out of server logs.
export async function showInvitationAccept(token) {
  const app = $('#app');
  app.hidden = false;
  const status = h('p', { class: 'hint', role: 'status', text: 'Checking your invitation…' });
  const card = h('section', { class: 'auth-card' }, h('div', { class: 'brand' }, h('span', { class: 'brand-name', text: 'Veyra' })), status);
  app.replaceChildren(card);

  let info;
  try {
    info = await api('POST', '/api/invitations/preview', { token }, { quiet: true });
  } catch (err) {
    status.replaceWith(h('p', { class: 'error', role: 'alert', text: err.message }), signInLink());
    return;
  }

  const password = h('input', { type: 'password', autocomplete: 'new-password', 'aria-label': 'New password', required: true });
  const confirm = h('input', { type: 'password', autocomplete: 'new-password', 'aria-label': 'Confirm new password', required: true });
  const err = h('div', { role: 'alert' });
  const submit = h('button', { class: 'btn btn-primary', type: 'submit', text: 'Set password and continue' });
  const form = h('form', {
    novalidate: true,
    onsubmit: async (e) => {
      e.preventDefault();
      err.replaceChildren();
      if (password.value !== confirm.value) return err.append(h('p', { class: 'error', text: 'The two passwords do not match.' }));
      submit.disabled = true;
      try {
        await api('POST', '/api/invitations/accept', { token, password: password.value }, { quiet: true });
        card.replaceChildren(h('div', { class: 'brand' }, h('span', { class: 'brand-name', text: 'Veyra' })),
          h('h1', { text: 'Your password is set' }),
          h('p', { text: `Sign in as ${info.username} to start.` }), signInLink());
      } catch (ex) {
        err.append(h('p', { class: 'error', text: ex.message }));
        submit.disabled = false;
      }
    },
  },
  h('div', { class: 'field' }, h('label', { text: 'New password' }), password),
  h('div', { class: 'field' }, h('label', { text: 'Confirm password' }), confirm),
  h('p', { class: 'hint', text: 'At least 12 characters, with a letter and a number.' }),
  err,
  h('div', { class: 'form-actions' }, submit));

  card.replaceChildren(
    h('div', { class: 'brand' }, h('span', { class: 'brand-name', text: 'Veyra' })),
    h('h1', { text: `Welcome to ${info.tenantName}` }),
    h('p', { text: `Hello ${info.fullName}. Choose a password to activate your account (${info.email}).` }),
    form,
  );
}

function signInLink() {
  return h('p', { class: 'small' }, h('a', { href: '#', text: 'Go to sign-in', onclick: (e) => { e.preventDefault(); location.hash = ''; location.reload(); } }));
}
