import { api } from '../http/client.js';
import { h } from '../components/dom.js';
import { showOnce, toast } from '../components/feedback.js';
import { ago, fmtDateTime } from '../lib/format.js';
import { route } from '../app/routing.js';
import { state } from '../state/store.js';
import { staffAccess } from './recognition.js';
import { fullLink } from './invitations.js';

// The People list on the Users tab. Each page, search, filter and sort is answered by the server (/api/admin/users),
// so the browser holds one page at a time. Selection can span pages; bulk actions apply to the whole selection.
const SORTS = [['name', 'Name'], ['email', 'Email'], ['role', 'Role'], ['status', 'Status'], ['lastLogin', 'Last sign-in'], ['created', 'Created']];
const ROLE_FILTERS = [['', 'All roles'], ['staff', 'Staff'], ['team_lead', 'Team Lead'], ['administrator', 'Administrator'], ['client', 'Client']];
const STATUS_FILTERS = [['all', 'All statuses'], ['active', 'Active'], ['inactive', 'Deactivated']];
const ROLE_NAME = { staff: 'Staff', team_lead: 'Team Lead', administrator: 'Administrator', client: 'Client' };

const view = { q: '', status: 'all', role: '', team: '', org: '', sort: 'name', dir: 'asc', page: 1, pageSize: 10 };
const selected = new Map(); // user id -> display name, across pages
let lastResult = null;

export async function peopleDirectory() {
  const [catalogue] = await Promise.all([api('GET', '/api/config/catalogue')]);
  const container = h('section', { class: 'card', id: 'people' });
  await draw(container, catalogue.teams);
  return container;
}

async function draw(container, teams) {
  const qs = new URLSearchParams({ ...view, pageSize: String(view.pageSize) }).toString();
  const data = await api('GET', `/api/admin/users?${qs}`);
  // replaceChildren would print a null argument as text, so optional parts are filtered out first.
  container.replaceChildren(...[
    h('div', { class: 'card-head' }, h('div', null, h('h2', { text: 'People' }),
      h('p', { text: 'Roles control what each person can see and change. Client users only ever see their own organisation.' })),
    h('a', { class: 'btn btn-primary btn-sm', href: '#/import', text: 'Bulk onboard employees' })),
    seatLine(data.seats),
    metrics(data.summary),
    filters(container, teams),
    lastResult ? skippedPanel() : null,
    selected.size ? bulkBar(container, teams) : null,
    table(container, data, teams),
    pager(container, data, teams)].filter(Boolean));
}

// Seat position for the workspace's plan. Pending invitations are shown but take no seat until they are accepted.
const seatLine = (s) => {
  if (!s) return null;
  const plan = s.limit === null ? `${s.activeUsers} active users (no plan limit)` : `${s.activeUsers} of ${s.limit} seats used · ${s.remaining} remaining`;
  const pending = `${s.pendingInvitations} pending invitation${s.pendingInvitations === 1 ? '' : 's'} (not counted until accepted)`;
  return h('p', { class: 'hint', role: 'status', text: `${plan} · ${pending}` });
};

const metrics = (s) => h('div', { class: 'stat-row import-stats' },
  tile('Active', s.active), tile('Deactivated', s.inactive), tile('Pending invitations', s.pendingInvitations),
  tile('Staff', s.staff), tile('Team Leads', s.teamLeads), tile('Clients', s.clients), tile('Without a team', s.withoutTeam));
const tile = (label, n) => h('div', { class: 'stat' }, h('div', { class: 'value', text: String(n) }), h('div', { class: 'label', text: label }));

function filters(container, teams) {
  const rerun = () => { view.page = 1; draw(container, teams).catch(showError); };
  const search = h('input', { type: 'search', 'aria-label': 'Search people', value: view.q, placeholder: 'Name, username or email' });
  const select = (label, options, key) => h('select', { 'aria-label': label, onchange: (e) => { view[key] = e.currentTarget.value; rerun(); } },
    options.map(([v, l]) => h('option', { value: v, text: l, selected: view[key] === v })));
  const dirBtn = h('button', { class: 'btn btn-sm', text: view.dir === 'asc' ? 'Ascending' : 'Descending', 'aria-label': 'Sort direction', onclick: () => {
    view.dir = view.dir === 'asc' ? 'desc' : 'asc'; rerun();
  } });
  return h('div', { class: 'row people-filters' },
    h('div', { class: 'field' }, h('label', { text: 'Search' }), search),
    h('button', { class: 'btn btn-sm', text: 'Search', onclick: () => { view.q = search.value.trim(); rerun(); } }),
    select('Status', STATUS_FILTERS, 'status'), select('Role', ROLE_FILTERS, 'role'),
    select('Team', [['', 'All teams'], ...teams.map((t) => [String(t.id), t.name])], 'team'),
    select('Organisation', [['', 'All organisations'], ...state.orgs.map((o) => [String(o.id), o.name])], 'org'),
    select('Sort by', SORTS, 'sort'), dirBtn,
    select('Rows per page', [['10', '10'], ['50', '50'], ['100', '100']], 'pageSize'));
}

function table(container, data, teams) {
  const pageIds = data.items.map((u) => u.id);
  const allOnPage = pageIds.length > 0 && pageIds.every((id) => selected.has(id));
  const all = h('input', { type: 'checkbox', 'aria-label': 'Select everyone on this page', checked: allOnPage, onchange: (e) => {
    for (const u of data.items) { if (e.currentTarget.checked) selected.set(u.id, u.fullName); else selected.delete(u.id); }
    draw(container, teams).catch(showError);
  } });
  if (!data.items.length) return h('p', { class: 'empty', text: 'No people match these filters.' });
  return h('div', { class: 'table-wrap' }, h('table', null,
    h('thead', null, h('tr', null, h('th', null, all), h('th', { text: 'Person' }), h('th', { text: 'Role & organisation' }),
      h('th', { text: 'Teams' }), h('th', { text: 'Status' }), h('th', { text: 'Last sign-in' }), h('th', { text: 'Profile' }))),
    h('tbody', null, data.items.map((u) => {
      const box = h('input', { type: 'checkbox', 'aria-label': `Select ${u.fullName}`, checked: selected.has(u.id), onchange: (e) => {
        if (e.currentTarget.checked) selected.set(u.id, u.fullName); else selected.delete(u.id);
        draw(container, teams).catch(showError);
      } });
      return h('tr', null,
        h('td', null, box),
        h('td', null, h('strong', { text: u.fullName }), h('br'), h('span', { class: 'small muted', text: `${u.username} · ${u.email}` })),
        h('td', null, h('span', { text: u.roleLabel }), u.homeOrgName ? h('br') : null, u.homeOrgName ? h('span', { class: 'small muted', text: u.homeOrgName }) : null),
        h('td', { text: u.teamCount ? String(u.teamCount) : 'None' }),
        h('td', null, u.active ? h('span', { class: 'pill done', text: 'Active' }) : h('span', { class: 'pill closed', text: 'Deactivated' }),
          u.mustChangePassword ? h('span', { class: 'pill waiting', text: 'Must change password' }) : null),
        h('td', { class: 'small nowrap', text: u.lastLoginAt ? ago(u.lastLoginAt) : 'Never' }),
        h('td', null, h('button', { class: 'btn btn-sm', text: 'Open', 'aria-label': `Open profile of ${u.fullName}`, onclick: () => openProfile(u.id, teams, () => draw(container, teams)) })));
    }))));
}

function pager(container, data, teams) {
  const go = (page) => { view.page = page; draw(container, teams).catch(showError); };
  return h('div', { class: 'row people-filters' },
    h('button', { class: 'btn btn-sm', text: 'Previous', disabled: data.page <= 1, onclick: () => go(data.page - 1) }),
    h('span', { class: 'small muted', text: `Page ${data.page} of ${data.pages} · ${data.total} people` }),
    h('button', { class: 'btn btn-sm', text: 'Next', disabled: data.page >= data.pages, onclick: () => go(data.page + 1) }));
}

function bulkBar(container, teams) {
  const teamPick = h('select', { 'aria-label': 'Team for bulk change' },
    teams.map((t) => h('option', { value: String(t.id), text: t.active ? t.name : `${t.name} (inactive)` })));
  const run = (action, extra = {}) => async () => {
    const names = [...selected.values()];
    if ((action === 'deactivate' || action === 'team_remove') && !confirm(`${action === 'deactivate' ? 'Deactivate' : 'Remove from the team'} ${names.length} selected ${names.length === 1 ? 'person' : 'people'}?`)) return;
    try {
      const res = await api('POST', '/api/admin/users/bulk', { action, userIds: [...selected.keys()], ...extra });
      lastResult = { action, done: res.done, skipped: res.skipped, total: selected.size };
      selected.clear();
      toast(`${res.done} changed${res.skipped.length ? `, ${res.skipped.length} skipped` : ''}.`);
      draw(container, teams).catch(showError);
    } catch (err) { toast(err.message, 'error'); }
  };
  return h('div', { class: 'card bulk-bar', role: 'region', 'aria-label': 'Bulk actions' },
    h('p', { text: `${selected.size} selected` }),
    h('div', { class: 'row' },
      h('button', { class: 'btn btn-sm', text: 'Activate', onclick: run('activate') }),
      h('button', { class: 'btn btn-sm', text: 'Deactivate', onclick: run('deactivate') }),
      teamPick,
      h('button', { class: 'btn btn-sm', text: 'Add to team', onclick: run('team_add', { teamId: Number(teamPick.value) }) }),
      h('button', { class: 'btn btn-sm', text: 'Remove from team', onclick: run('team_remove', { teamId: Number(teamPick.value) }) }),
      h('button', { class: 'btn btn-sm', text: 'Clear selection', onclick: () => { selected.clear(); draw(container, teams).catch(showError); } })));
}

function skippedPanel() {
  const r = lastResult;
  if (!r.skipped.length) return null;
  return h('details', { class: 'card', open: true }, h('summary', { text: `${r.skipped.length} of ${r.total} not changed` }),
    h('ul', null, r.skipped.map((s) => h('li', null, h('strong', { text: s.name || 'Person' }), ` ${s.reason}`))),
    h('button', { class: 'btn btn-sm', text: 'Dismiss', onclick: (e) => { lastResult = null; e.currentTarget.closest('details').remove(); } }));
}

// The profile drawer: one person's details, access and history, with the per-person changes.
async function openProfile(id, teams, refresh) {
  const detail = await api('GET', `/api/admin/users/${id}`);
  const u = detail.user;
  const close = () => { overlay.remove(); if (typeof refresh === 'function') refresh(); };
  const overlay = h('div', { class: 'drawer-overlay', onclick: (e) => { if (e.target === overlay) close(); } });
  const panel = h('aside', { class: 'drawer', role: 'dialog', 'aria-modal': 'true', 'aria-label': `Profile of ${u.fullName}` },
    h('div', { class: 'drawer-head' }, h('div', null, h('h2', { text: u.fullName }), h('p', { class: 'small muted', text: `${u.username} · ${u.email}` })),
      h('button', { class: 'btn btn-sm', text: 'Close', onclick: close })),
    h('p', null, h('span', { class: `pill ${u.active ? 'done' : 'closed'}`, text: u.active ? 'Active' : 'Deactivated' }), ' ',
      h('span', { class: 'pill', text: u.roleLabel }), u.mustChangePassword ? h('span', { class: 'pill waiting', text: 'Must change password' }) : null),
    accessSection(u, detail, close),
    teamsSection(u, detail, teams, close),
    h('section', null, h('h3', { text: 'Account' }),
      h('div', { class: 'row' },
        h('button', { class: 'btn btn-sm', text: u.active ? 'Deactivate' : 'Reactivate', disabled: u.id === state.me.id, onclick: async () => {
          if (u.active && !confirm(`Deactivate ${u.fullName}? They will be signed out immediately.`)) return;
          try { await api('PATCH', `/api/users/${u.id}`, { active: !u.active }); toast(u.active ? 'User deactivated.' : 'User reactivated.'); close(); } catch (err) { toast(err.message, 'error'); }
        } }),
        h('button', { class: 'btn btn-sm', text: 'Reset password', onclick: async () => {
          if (!confirm(`Reset the password for ${u.fullName}? Their current sessions will end.`)) return;
          try { const res = await api('POST', `/api/users/${u.id}/reset-password`); showOnce('Temporary password', `Share this with ${u.fullName} securely. It is shown only once.`, res.temporaryPassword); }
          catch (err) { toast(err.message, 'error'); }
        } }))),
    h('section', null, h('h3', { text: 'Permissions' }),
      h('details', null, h('summary', { text: `${detail.permissions.count} permissions${u.permissionTemplate ? ` from the ${u.permissionTemplate.replace(/_/g, ' ')} template` : ''}` }),
        h('ul', { class: 'small' }, detail.permissions.keys.map((k) => h('li', { text: k }))))),
    h('section', null, h('h3', { text: 'Recent activity' }),
      detail.activity.length ? h('ul', { class: 'small' }, detail.activity.map((a) => h('li', null, h('span', { class: 'muted', text: fmtDateTime(a.at) }), ` ${a.action.replace(/_/g, ' ')} by ${a.by}`)))
        : h('p', { class: 'small muted', text: 'No changes recorded yet.' })));
  overlay.append(panel);
  document.body.append(overlay);
  panel.querySelector('button').focus();
  document.addEventListener('keydown', function esc(e) { if (e.key === 'Escape' && overlay.isConnected) { close(); document.removeEventListener('keydown', esc); } });
}

function accessSection(u, detail, close) {
  const save = async (body, message) => {
    try { await api('PATCH', `/api/users/${u.id}`, body); toast(message); close(); } catch (err) { toast(err.message, 'error'); }
  };
  const parts = [h('h3', { text: 'Access' })];
  // A client needs an organisation; the first one is used, and the administrator can change it below.
  const changeRole = (role) => save(role === 'client' ? { role, orgId: state.orgs[0] ? state.orgs[0].id : null } : { role }, 'Role updated.');
  parts.push(h('div', { class: 'field' }, h('label', { text: 'Role' }), h('select', { 'aria-label': 'Role', onchange: (e) => changeRole(e.currentTarget.value) },
    Object.entries(state.meta.roles || {}).map(([v, l]) => h('option', { value: v, text: l, selected: v === u.role })))));
  if (u.role === 'staff') {
    parts.push(h('div', { class: 'field' }, h('label', { text: 'Permission template' }), h('select', { 'aria-label': 'Permission template', onchange: (e) => save({ permissionTemplate: e.currentTarget.value }, 'Permission template updated.') },
      (state.meta.permissionTemplates || []).map((t) => h('option', { value: t.key, text: t.name, selected: t.key === u.permissionTemplate })))));
    const granted = detail.organisations.filter((o) => o.via === 'granted').map((o) => o.id);
    parts.push(staffAccess({ id: u.id, fullName: u.fullName, allOrgs: false, orgIds: granted }));
  }
  if (u.role === 'client') {
    const home = detail.organisations.find((o) => o.via === 'home');
    parts.push(h('div', { class: 'field' }, h('label', { text: 'Organisation' }), h('select', { 'aria-label': 'Client organisation', onchange: (e) => save({ orgId: Number(e.currentTarget.value) }, 'Organisation updated.') },
      state.orgs.map((o) => h('option', { value: String(o.id), text: o.name, selected: home && home.id === o.id })))));
  }
  return h('section', null, ...parts);
}

function teamsSection(u, detail, teams, close) {
  const remove = (team) => async () => {
    try {
      const res = await api('POST', '/api/admin/users/bulk', { action: 'team_remove', userIds: [u.id], teamId: team.id });
      if (res.done) toast(`Removed from ${team.name}.`); else toast(res.skipped[0] ? res.skipped[0].reason : 'Not changed.', 'error');
      close();
    } catch (err) { toast(err.message, 'error'); }
  };
  const list = detail.teams.length
    ? h('ul', null, detail.teams.map((t) => h('li', null, h('strong', { text: t.name }), t.primary ? h('span', { class: 'pill', text: 'Primary' }) : null,
      !t.active ? h('span', { class: 'pill closed', text: 'Inactive team' }) : null, ' ',
      h('button', { class: 'btn btn-sm', text: 'Remove', 'aria-label': `Remove ${u.fullName} from ${t.name}`, onclick: remove(t) }))))
    : h('p', { class: 'small muted', text: 'Not in any team.' });
  const pick = h('select', { 'aria-label': 'Team to add' }, teams.filter((t) => t.active).map((t) => h('option', { value: String(t.id), text: t.name })));
  return h('section', null, h('h3', { text: 'Teams' }), list,
    h('div', { class: 'row' }, pick, h('button', { class: 'btn btn-sm', text: 'Add to team', onclick: async () => {
      try {
        const res = await api('POST', '/api/admin/users/bulk', { action: 'team_add', userIds: [u.id], teamId: Number(pick.value) });
        if (res.done) toast('Added to team.'); else toast(res.skipped[0] ? res.skipped[0].reason : 'Not changed.', 'error');
        close();
      } catch (err) { toast(err.message, 'error'); }
    } })));
}

function showError(err) { if (err && err.status !== 401) toast(err.message, 'error'); }
