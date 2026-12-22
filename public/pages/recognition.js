import { api } from '../http/client.js';
import { route, setHash } from '../app/routing.js';
import { barChart } from '../components/charts.js';
import { $, h, setMain } from '../components/dom.js';
import { toast } from '../components/feedback.js';
import { fmtDateTime } from '../lib/format.js';
import { isLead, isStaff, state } from '../state/store.js';

// Recognition: appreciation and points.

// ---------- recognition ----------
export async function viewRecognition(main, token, params) {
  const profile = await api('GET', '/api/recognition/me');
  const lead = isLead();
  const dash = lead ? await api('GET', '/api/recognition/dashboard?' + params.toString()) : null;
  const config = lead ? await api('GET', '/api/recognition/config') : null;
  if (token !== state.routeToken) return;
  const tile = (label, value) => h('div', { class: 'tile' }, h('span', { class: 'value', text: String(value) }), h('span', { class: 'label', text: label }));
  const historyRow = (r) => h('article', { class: 'appr' + (r.withdrawn ? ' withdrawn' : '') },
    h('div', { class: 'appr-head' },
      h('a', { href: '#/issues/' + r.issue.key, text: `${r.issue.key} · ${r.issue.title}` }),
      h('span', { class: 'pill', text: `${r.categoryName} · ${r.points} pts` }),
      r.withdrawn ? h('span', { class: 'pill closed', text: 'Withdrawn' }) : null),
    r.message ? h('p', { class: 'appr-msg', text: `“${r.message}”` }) : null,
    h('small', { class: 'muted', text: `${r.orgName} · ${r.clientName} · ${fmtDateTime(r.createdAt)}` }));
  const own = h('section', { class: 'card' },
    h('div', { class: 'card-head' }, h('div', null, h('h2', { text: 'My recognition' }), h('p', { text: 'Appreciation you have received from clients. Only you and managers see your totals.' }))),
    h('div', { class: 'tiles' }, tile('Total points', profile.totalPoints), tile('This month', profile.monthPoints), tile('This year', profile.yearPoints), tile('Client appreciations', profile.activeAppreciations)),
    profile.organisations.length ? h('p', { class: 'small muted', text: 'Appreciated by: ' + profile.organisations.join(', ') }) : null,
    profile.history.length ? h('div', { class: 'appr-list' }, profile.history.map(historyRow)) : h('p', { class: 'small muted', text: 'No client appreciation yet.' }));
  if (!lead) return setMain(main, token, h('div', { class: 'page-head' }, h('div', null, h('h1', { text: 'Recognition' }))), own);

  const f = (name) => params.get(name) || '';
  const sel = (name, label, options, value) => h('label', { class: 'field' }, h('span', { text: label }),
    h('select', { name, 'aria-label': label }, h('option', { value: '', text: 'All' }), options.map((o) => h('option', { value: o.value, text: o.label, selected: o.value === value }))));
  const form = h('div', { class: 'filters' },
    sel('employee', 'Employee', state.staff.map((s) => ({ value: String(s.id), label: s.fullName })), f('employee')),
    sel('team', 'Team', state.meta.teams.map((t) => ({ value: t, label: t })), f('team')),
    sel('org', 'Client organisation', state.orgs.map((o) => ({ value: String(o.id), label: o.name })), f('org')),
    sel('category', 'Category', config.categories.map((c) => ({ value: c.name, label: c.name })), f('category')),
    h('label', { class: 'field' }, h('span', { text: 'From' }), h('input', { type: 'date', name: 'from', value: f('from') })),
    h('label', { class: 'field' }, h('span', { text: 'To' }), h('input', { type: 'date', name: 'to', value: f('to') })),
    h('div', { class: 'field' }, h('span', { text: ' ' }), h('button', { class: 'btn btn-primary', text: 'Apply filters', onclick: () => {
      const v = {};
      for (const el of form.querySelectorAll('select, input')) if (el.value) v[el.name || el.getAttribute('aria-label')] = el.value;
      setHash('/recognition', v);
    } })));
  const t = dash.totals;
  const rank = (rows, label) => rows.length ? h('div', { class: 'hbars' }, rows.map((r) => h('div', { class: 'hbar' },
    h('span', { class: 'hbar-label', text: r.name }),
    h('span', { class: 'hbar-track' }, h('span', { class: 'hbar-fill', style: `width:${Math.round((r.points / Math.max(1, ...rows.map((x) => x.points))) * 100)}%` })),
    h('span', { class: 'hbar-value', text: `${r.points} pts · ${r.appreciations}` })))) : h('p', { class: 'small muted', text: `No ${label} in this period.` });
  const leaders = dash.leaders.length ? h('table', null, h('thead', null, h('tr', null, h('th', { text: 'Employee' }), h('th', { text: 'Points' }), h('th', { text: 'Appreciations' }))),
    h('tbody', null, dash.leaders.map((r) => h('tr', null, h('td', { text: r.name }), h('td', { text: String(r.points) }), h('td', { text: String(r.appreciations) }))))) : h('p', { class: 'small muted', text: 'No appreciations match these filters.' });
  const trendBars = barChart(dash.trend.map((m) => ({ label: m.month.slice(5), points: m.points })), { value: 'points', label: 'label', name: 'Points by month' });
  setMain(main, token,
    h('div', { class: 'page-head' }, h('div', null, h('h1', { text: 'Recognition' }), h('p', { text: 'Client appreciation for the support team. Records are kept permanently; corrections are shown as withdrawals.' }))),
    own,
    h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', { text: 'Recognition dashboard' })), form,
      h('div', { class: 'tiles' }, tile('Appreciations', t.appreciations), tile('Net points', t.points), tile('Withdrawn', t.withdrawn))),
    h('div', { class: 'grid-2' },
      h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', { text: 'Top employees' })), leaders),
      h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('div', null, h('h2', { text: 'Monthly points' }), h('p', { text: 'Last 12 months' }))), trendBars)),
    h('div', { class: 'grid-3' },
      h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', { text: 'By organisation' })), rank(dash.byOrg, 'organisation appreciations')),
      h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', { text: 'By category' })), rank(dash.byCategory, 'category appreciations')),
      h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', { text: 'By team' })), rank(dash.byTeam, 'team appreciations'))),
    h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', { text: 'Recent client messages' })),
      dash.recent.length ? h('div', { class: 'appr-list' }, dash.recent.map((r) => h('article', { class: 'appr' + (r.withdrawn ? ' withdrawn' : '') },
        h('div', { class: 'appr-head' }, h('strong', { text: r.employeeName }), h('span', { class: 'pill', text: `${r.categoryName} · ${r.points} pts` }), r.withdrawn ? h('span', { class: 'pill closed', text: 'Withdrawn' }) : null),
        r.message ? h('p', { class: 'appr-msg', text: `“${r.message}”` }) : null,
        h('small', { class: 'muted', text: `${r.orgName} · ${r.clientName} · ${r.issue.key} · ${fmtDateTime(r.createdAt)}` })))) : h('p', { class: 'small muted', text: 'No recent messages.' })),
    h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', { text: 'Employee appreciation history' }), h('p', { text: 'Personal histories are visible to each employee and to administrators.' })),
      h('p', { class: 'small muted', text: 'Open an employee’s profile from the Settings page or ask an administrator for the full history.' })));
}

// Staff access to client organisations, shown on each user row in administration.
export function staffAccess(u) {
  if (u.role === 'client' || u.role === 'administrator') return null;
  const allBox = h('input', { type: 'checkbox', 'aria-label': `All organisations for ${u.fullName}` });
  allBox.checked = !!u.allOrgs;
  const boxes = state.orgs.map((o) => {
    const cb = h('input', { type: 'checkbox', 'aria-label': `${o.name} access for ${u.fullName}` });
    cb.checked = (u.orgIds || []).includes(o.id);
    return { id: o.id, cb, label: h('label', { class: 'check' }, cb, o.name) };
  });
  const save = h('button', { class: 'btn btn-sm', text: 'Save access', onclick: async () => {
    try {
      await api('PATCH', `/api/users/${u.id}`, { allOrgs: allBox.checked, orgIds: boxes.filter((b) => b.cb.checked).map((b) => b.id) });
      toast('Organisation access saved.');
      route();
    } catch (err) { toast(err.message, 'error'); }
  } });
  return h('details', { class: 'edit-box access-box' }, h('summary', { text: `Organisation access${u.allOrgs ? ' (all)' : ''}` }),
    h('label', { class: 'check' }, allBox, 'All organisations'),
    h('div', { class: 'org-checks' }, boxes.map((b) => b.label)),
    h('p', { class: 'small muted', text: 'Tick the organisations this person may support. Ticking all grants access to every organisation, including future ones.' }),
    save);
}

export async function adminRecognition() {
  const cfg = await api('GET', '/api/recognition/config');
  const rows = cfg.categories.map((c) => {
    const name = h('input', { type: 'text', 'aria-label': `Name of ${c.name}` }); name.value = c.name;
    const desc = h('input', { type: 'text', 'aria-label': `Description of ${c.name}` }); desc.value = c.description;
    const pts = h('input', { type: 'number', min: '1', max: '100', 'aria-label': `Points for ${c.name}` }); pts.value = String(c.points);
    const active = h('input', { type: 'checkbox', 'aria-label': `Offered: ${c.name}` }); active.checked = c.active;
    return h('tr', null,
      h('td', null, name), h('td', null, desc), h('td', null, pts),
      h('td', null, h('label', { class: 'check' }, active, 'Offered')),
      h('td', null, h('button', { class: 'btn btn-sm', text: 'Save', onclick: async () => {
        try {
          await api('PATCH', `/api/recognition/categories/${c.id}`, { name: name.value.trim(), description: desc.value.trim(), points: Number(pts.value), active: active.checked });
          toast('Category saved.');
          route();
        } catch (err) { toast(err.message, 'error'); }
      } })));
  });
  const nName = h('input', { type: 'text', 'aria-label': 'New category name' });
  const nDesc = h('input', { type: 'text', 'aria-label': 'New category description' });
  const nPts = h('input', { type: 'number', min: '1', max: '100', 'aria-label': 'New category points' }); nPts.value = '5';
  const policy = h('select', { 'aria-label': 'Duplicate appreciation policy' },
    h('option', { value: 'once_per_ticket', text: 'Once per person per ticket (recommended)' }),
    h('option', { value: 'unlimited', text: 'Allow repeat appreciations on the same ticket' }));
  policy.value = cfg.policy;
  return h('div', { class: 'stack' },
    h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('div', null, h('h2', { text: 'Appreciation categories and points' }),
      h('p', { text: 'Points apply to appreciations made from now on. Existing records keep the points they were given with.' }))),
      h('div', { class: 'table-wrap' }, h('table', null,
        h('thead', null, h('tr', null, h('th', { text: 'Name' }), h('th', { text: 'Description' }), h('th', { text: 'Points' }), h('th', { text: 'Status' }), h('th', { text: 'Save' }))),
        h('tbody', null, rows)))),
    h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', { text: 'Add a category' })),
      h('div', { class: 'row' }, nName, nDesc, nPts, h('button', { class: 'btn btn-primary', text: 'Add category', onclick: async () => {
        try {
          await api('POST', '/api/recognition/categories', { name: nName.value.trim(), description: nDesc.value.trim(), points: Number(nPts.value) });
          toast('Category added.');
          route();
        } catch (err) { toast(err.message, 'error'); }
      } }))),
    h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('div', null, h('h2', { text: 'Duplicate policy' }), h('p', { text: 'Controls whether a client can appreciate the same person more than once on one ticket.' }))),
      h('div', { class: 'row' }, policy, h('button', { class: 'btn', text: 'Save policy', onclick: async () => {
        try { await api('PUT', '/api/recognition/policy', { duplicatePolicy: policy.value }); toast('Policy saved.'); } catch (err) { toast(err.message, 'error'); }
      } }))));
}

export function quickChips(f, reload) {
  const items = isStaff()
    ? [['All', ''], ['My tickets', 'mine'], ['Unassigned', 'unassigned'], ['Open', 'open'], ['In progress', 'in_progress'],
      ['Waiting for client', 'waiting_client'], ['Waiting for internal team', 'waiting_internal'], ['Resolved', 'resolved'], ['Closed', 'closed'], ['Overdue', 'overdue']]
    : [['All', ''], ['Open', 'open'], ['Waiting for my reply', 'waiting_client'], ['Being investigated', 'in_progress'], ['Resolved or closed', 'done']];
  const active = (v) => (v === 'overdue' ? f.overdue === '1' : v === '' ? !f.group && f.overdue !== '1' : f.group === v);
  return h('div', { class: 'chips', role: 'group', 'aria-label': 'Quick filters' }, items.map(([label, v]) => h('button', {
    type: 'button', class: 'chip', 'aria-pressed': String(active(v)), text: label,
    onclick: () => {
      if (v === 'overdue') { f.overdue = f.overdue === '1' ? '' : '1'; f.group = ''; } else { f.group = v; f.overdue = ''; }
      reload();
    },
  })));
}
