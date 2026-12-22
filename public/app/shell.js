import { api } from '../http/client.js';
import { route, setHash } from './routing.js';
import { $, h } from '../components/dom.js';
import { toast } from '../components/feedback.js';
import { ago, initials } from '../lib/format.js';
import { isLead, isStaff, state } from '../state/store.js';
import { showInvitationAccept } from '../pages/invitation-accept.js';

// Boot, sign-in, the app shell, notifications and theme.

// ---------- boot, login, shell ----------
export async function boot() {
  // An invitation link opens its own page; the link is the credential, so no session is needed.
  if (location.hash.startsWith('#/invite/')) {
    $('#boot').hidden = true;
    return showInvitationAccept(decodeURIComponent(location.hash.slice('#/invite/'.length)));
  }
  try {
    const me = await api('GET', '/api/auth/me', undefined, { quiet: true });
    state.me = me.user;
    state.csrf = me.csrfToken;
    state.unread = me.unreadCount;
    if (me.mustChangePassword) return showForcedPassword();
    await loadReference();
    mountShell();
    route();
  } catch {
    showLogin();
  } finally {
    $('#boot').hidden = true;
  }
}

export async function loadReference() {
  state.meta = await api('GET', '/api/meta');
  state.orgs = (await api('GET', '/api/orgs')).items;
  state.staff = isStaff() ? (await api('GET', '/api/users')).items : [];
  state.templates = isStaff() ? (await api('GET', '/api/templates')).items : [];
}

export function showLogin(notice) {
  stopTimers();
  $('#app').hidden = false;
  $('#app').replaceChildren();
  const username = h('input', { type: 'text', id: 'username', autocomplete: 'username', required: true, autofocus: true });
  const password = h('input', { type: 'password', id: 'password', autocomplete: 'current-password', required: true });
  const errBox = h('div', { role: 'alert' }, notice ? h('p', { class: 'notice', text: notice }) : null);
  const form = h('form', {
    class: 'auth-card',
    novalidate: true,
    onsubmit: async (e) => {
      e.preventDefault();
      errBox.replaceChildren();
      const btn = form.querySelector('button');
      btn.disabled = true;
      try {
        const res = await api('POST', '/api/auth/login', { username: username.value.trim(), password: password.value }, { quiet: true });
        state.me = res.user;
        state.csrf = res.csrfToken;
        if (res.mustChangePassword) return showForcedPassword();
        await loadReference();
        mountShell();
        route();
      } catch (err) {
        errBox.replaceChildren(h('p', { class: 'error', text: err.message }));
        password.value = '';
        password.focus();
      } finally {
        btn.disabled = false;
      }
    },
  },
  h('div', { class: 'brand' }, h('span', { class: 'brand-name', text: 'Veyra' })),
  h('h1', { text: 'Sign in' }),
  h('p', { class: 'muted', text: 'Use the account your administrator created for you.' }),
  errBox,
  h('div', { class: 'field' }, h('label', { for: 'username', text: 'Username' }), username),
  h('div', { class: 'field' }, h('label', { for: 'password', text: 'Password' }), password),
  h('button', { class: 'btn btn-primary block', type: 'submit', text: 'Sign in' }),
  h('p', { class: 'hint', style: null, text: 'Sessions expire after 8 hours of inactivity. Your identity is taken from your signed-in account, so you never need to type your name.' }));
  $('#app').append(h('div', { class: 'auth' }, form));
}

export function showForcedPassword() {
  $('#app').hidden = false;
  $('#app').replaceChildren();
  const err = h('div', { role: 'alert' });
  const current = h('input', { type: 'password', id: 'cur', autocomplete: 'current-password', required: true });
  const next = h('input', { type: 'password', id: 'new', autocomplete: 'new-password', required: true });
  const confirm = h('input', { type: 'password', id: 'confirm', autocomplete: 'new-password', required: true });
  const form = h('form', {
    class: 'auth-card',
    onsubmit: async (e) => {
      e.preventDefault();
      err.replaceChildren();
      if (next.value !== confirm.value) return err.append(h('p', { class: 'error', text: 'The new passwords do not match.' }));
      try {
        await api('POST', '/api/me/password', { currentPassword: current.value, newPassword: next.value });
        toast('Password updated. Welcome!');
        // The session is kept; reload the reference data and enter the app.
        const me = await api('GET', '/api/auth/me');
        state.me = me.user;
        state.csrf = me.csrfToken;
        await loadReference();
        mountShell();
        route();
      } catch (ex) {
        err.append(h('p', { class: 'error', text: ex.message }));
      }
    },
  },
  h('div', { class: 'brand' }, h('span', { class: 'brand-name', text: 'Veyra' })),
  h('h1', { text: 'Choose a new password' }),
  h('p', { class: 'muted', text: 'Your administrator set a temporary password. Please choose your own before continuing.' }),
  err,
  h('div', { class: 'field' }, h('label', { for: 'cur', text: 'Temporary password' }), current),
  h('div', { class: 'field' }, h('label', { for: 'new', text: 'New password' }), next, h('span', { class: 'hint', text: 'At least 12 characters, with a letter and a number. Do not include your username.' })),
  h('div', { class: 'field' }, h('label', { for: 'confirm', text: 'Confirm new password' }), confirm),
  h('button', { class: 'btn btn-primary block', type: 'submit', text: 'Save password' }));
  $('#app').append(h('div', { class: 'auth' }, form));
}

export const NAV_STAFF = [
  ['Overview', [['#/dashboard', '◧', 'Dashboard'], ['#/orgs', '▦', 'Organisations'], ['#/issues', '≡', 'All issues'], ['#/my', '◉', 'My issues'], ['#/conversations', '✉', 'Client communication'], ['#/pending', '◷', 'Pending actions'], ['#/reports', '▤', 'Reports & analytics']]],
  ['Workspace', [['#/new', '+', 'New issue'], ['#/milestones', '◆', 'My milestones'], ['#/recognition', '★', 'Recognition'], ['#/settings', '⚙', 'Settings']]],
];
export const NAV_CLIENT = [
  ['Overview', [['#/dashboard', '◧', 'Dashboard'], ['#/issues', '≡', 'Our issues'], ['#/conversations', '✉', 'Conversations']]],
  ['Workspace', [['#/new', '+', 'Raise an issue'], ['#/settings', '⚙', 'Settings']]],
];

export function mountShell() {
  stopTimers();
  // One Organisations entry, however many organisations exist. The selector lives on its page.
  const nav = isStaff() ? NAV_STAFF.slice() : NAV_CLIENT.slice();
  if (isLead()) nav.push(['Administration', [['#/admin', '⌘', 'Administration']]]);
  const navEl = h('nav', { class: 'nav', 'aria-label': 'Main' });
  for (const [group, items] of nav) {
    navEl.append(h('div', { class: 'nav-label', text: group }));
    for (const [href, icon, label] of items) {
      navEl.append(h('a', { href, 'data-nav': href, class: '' }, h('span', { class: 'nav-icon', 'aria-hidden': 'true', text: icon }), h('span', { text: label })));
    }
  }
  const bell = isStaff() ? h('button', { class: 'icon-btn', id: 'bell', 'aria-label': 'Notifications', title: 'Notifications', onclick: toggleNotifications },
    h('span', { 'aria-hidden': 'true', text: '🔔' }),
    h('span', { class: 'badge-count', id: 'bell-count', hidden: state.unread === 0, text: String(state.unread) })) : null;
  const search = h('input', {
    type: 'search', 'aria-label': 'Search issues or enter an issue ID', placeholder: 'Search issues or enter ISS-0001',
    onkeydown: (e) => {
      if (e.key !== 'Enter') return;
      const q = e.currentTarget.value.trim();
      if (/^ISS-\d+$/i.test(q)) location.hash = '#/issues/' + q.toUpperCase();
      else setHash('/issues', { q });
    },
  });
  $('#app').replaceChildren(
    h('aside', { class: 'sidebar' },
      h('div', { class: 'brand' }, h('span', { class: 'brand-name', text: 'Veyra' })),
      navEl,
      h('div', { class: 'sidebar-foot' },
        h('div', { class: 'me' },
          h('div', { class: 'avatar', 'aria-hidden': 'true', text: initials(state.me.fullName) }),
          h('div', null,
            h('div', { class: 'me-name', text: state.me.fullName }),
            h('div', { class: 'small muted', text: state.me.roleLabel + (state.me.orgId ? ' · ' + (state.orgs[0] ? state.orgs[0].name : '') : '') }))),
        h('button', { class: 'btn btn-ghost block', id: 'logout', text: 'Sign out', onclick: logout }))),
    h('div', { class: 'main-wrap' },
      h('header', { class: 'topbar' },
        h('div', { class: 'search' }, search),
        h('div', { class: 'spacer' }),
        h('button', { class: 'btn', id: 'theme', 'aria-label': 'Toggle colour theme', onclick: cycleTheme, text: 'Theme' }),
        bell),
      h('main', { id: 'main', class: 'main', tabindex: '-1' })),
    h('div', { class: 'notif-panel', id: 'notif-panel', hidden: true }));
  // The active nav item is marked by route().
  $('#app').hidden = false;
  state.timers.push(setInterval(refreshUnread, 30000));
  refreshUnread();
}

export function stopTimers() {
  for (const t of state.timers) clearInterval(t);
  state.timers = [];
}

export async function logout() {
  try { await api('POST', '/api/auth/logout'); } catch { /* session may already be gone */ }
  state.me = null;
  showLogin('You have signed out.');
}

export async function refreshUnread() {
  if (!state.me || !isStaff()) return;
  try {
    const res = await api('GET', '/api/notifications', undefined, { quiet: true });
    state.unread = res.unreadCount;
    const badge = $('#bell-count');
    if (badge) { badge.textContent = String(res.unreadCount); badge.hidden = res.unreadCount === 0; }
    if (state.notifOpen) renderNotifications(res.items);
  } catch { /* transient */ }
}

export async function toggleNotifications() {
  const panel = $('#notif-panel');
  state.notifOpen = panel.hidden;
  panel.hidden = !state.notifOpen;
  if (state.notifOpen) {
    try {
      const res = await api('GET', '/api/notifications');
      renderNotifications(res.items);
    } catch (err) { toast(err.message, 'error'); }
  }
}

export function renderNotifications(items) {
  const panel = $('#notif-panel');
  const unread = items.filter((i) => !i.read).length;
  const list = items.length
    ? items.map((n) => h('button', {
      class: `notif-item ${n.read ? '' : 'unread'}`,
      onclick: async () => {
        try { await api('POST', '/api/notifications/read', { ids: [n.id] }); } catch { /* ignore */ }
        panel.hidden = true; state.notifOpen = false;
        if (n.issueKey) location.hash = '#/issues/' + n.issueKey;
        refreshUnread();
      },
    }, h('span', { class: 'small muted', text: `${ago(n.createdAt)} · ${n.type.replace(/_/g, ' ')}` }), h('span', { text: n.message })))
    : [h('div', { class: 'empty', text: 'You are all caught up.' })];
  panel.replaceChildren(
    h('div', { class: 'notif-head' }, h('strong', { text: 'Notifications' }),
      h('button', { class: 'btn btn-ghost btn-sm', disabled: !unread, text: 'Mark all read', onclick: async () => {
        await api('POST', '/api/notifications/read', { all: true });
        refreshUnread();
      } })),
    ...list);
}

export function cycleTheme() {
  const root = document.documentElement;
  const current = root.dataset.theme || 'system';
  const next = current === 'system' ? 'dark' : current === 'dark' ? 'light' : 'system';
  if (next === 'system') delete root.dataset.theme; else root.dataset.theme = next;
  try { localStorage.setItem('theme', next); } catch { /* private mode */ }
  toast(`Theme: ${next === 'system' ? 'match system' : next}`);
}

export function applySavedTheme() {
  try {
    const t = localStorage.getItem('theme');
    if (t === 'dark' || t === 'light') document.documentElement.dataset.theme = t;
  } catch { /* ignore */ }
}
