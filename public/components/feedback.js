import { $, h } from './dom.js';

// Shows a secret (temporary password or invitation link) once, with a copy button and no way to show it again.
// The box lives outside #main, so a screen re-render (route) cannot remove it before the administrator has copied
// the secret. Only one secret is held at a time; Dismiss removes it.
export function showOnce(title, text, secret) {
  const main = $('#main');
  let host = document.getElementById('once-host');
  if (!host) {
    host = h('div', { id: 'once-host' });
    main.parentNode.insertBefore(host, main);
  }
  const box = h('div', { class: 'notice', role: 'status' }, h('strong', { text: title }), h('p', { class: 'small', text }), h('div', { class: 'creds', text: secret }),
    h('button', { class: 'btn btn-sm', text: 'Copy', onclick: async () => { try { await navigator.clipboard.writeText(secret); toast('Copied.'); } catch { toast('Copy not available; select the text instead.', 'error'); } } }),
    h('button', { class: 'btn btn-ghost btn-sm', text: 'Dismiss', onclick: () => box.remove() }));
  host.replaceChildren(box);
}


export function toast(message, kind = 'info') {
  const el = h('div', { class: `toast ${kind === 'error' ? 'error' : ''}`, text: message });
  $('#toasts').append(el);
  setTimeout(() => el.remove(), kind === 'error' ? 6000 : 3200);
}

export function errorBox(err) {
  return h('div', { class: 'card' }, h('h2', { text: 'Something went wrong' }), h('p', { class: 'muted', text: err.message || String(err) }));
}
