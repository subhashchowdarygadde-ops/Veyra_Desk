import { api } from '../http/client.js';
import { route, setHash } from '../app/routing.js';
import { $, h, setMain } from '../components/dom.js';
import { toast } from '../components/feedback.js';
import { overduePill, priorityChip, statusPill } from '../components/status.js';
import { ago, fmtDate } from '../lib/format.js';
import { ticketCard } from './client-home.js';
import { quickChips } from './recognition.js';
import { isStaff, state } from '../state/store.js';

// Issue list: filters, saved views, bulk actions, client cards.

// ---------- issue list ----------
export const LIST_DEFAULTS = { q: '', status: '', priority: '', team: '', product: '', assignee: '', client: '', overdue: '', from: '', to: '', sort: 'updated', group: '', pending: '', updatedFrom: '', updatedTo: '', dueFrom: '', dueTo: '' };

export async function viewIssueList(main, token, params, mineOnly) {
  const f = { ...LIST_DEFAULTS };
  for (const k of Object.keys(f)) if (params.has(k)) f[k] = params.get(k);
  if (mineOnly && isStaff()) f.assignee = 'me';
  let page = Number(params.get('page')) || 1;
  const selected = new Set();
  const staff = isStaff();
  const title = mineOnly ? 'My issues' : staff ? 'All issues' : 'Our issues';

  const select = (name, label, options, value, onchange) => h('label', { class: 'field' },
    h('span', { text: label }),
    h('select', { name, onchange, value }, h('option', { value: '', text: 'All' }), options.map((o) => h('option', { value: o.value ?? o, text: o.label ?? o }))));
  const reload = () => { page = 1; load(); };
  const dateInput = (name, label) => h('label', { class: 'field' }, h('span', { text: label }),
    h('input', { type: 'date', value: f[name], onchange: (e) => { f[name] = e.currentTarget.value; reload(); } }));

  const q = h('input', { type: 'search', placeholder: 'Title, description, client reference, ISS-number or comment text', value: f.q, 'aria-label': 'Search issues', oninput: debounce((e) => { f.q = e.currentTarget.value.trim(); reload(); }, 350) });
  const filterGrid = h('div', { class: 'filter-wrap' }, quickChips(f, () => reload()), h('div', { class: 'filters' },
    h('label', { class: 'field' }, h('span', { text: 'Search' }), q),
    select('status', 'Status', [{ value: 'open', label: 'Open (not resolved)' }, { value: 'closed', label: 'Resolved or closed' }, ...state.meta.statuses], f.status, (e) => { f.status = e.currentTarget.value; reload(); }),
    select('priority', 'Priority', state.meta.priorities, f.priority, (e) => { f.priority = e.currentTarget.value; reload(); }),
    staff ? select('team', 'Responsible team', state.meta.teams, f.team, (e) => { f.team = e.currentTarget.value; reload(); }) : null,
    select('product', 'Product / module', state.meta.products, f.product, (e) => { f.product = e.currentTarget.value; reload(); }),
    staff && !mineOnly ? select('assignee', 'Assigned to', [{ value: 'me', label: 'Me' }, { value: 'none', label: 'Unassigned' }, ...state.staff.map((s) => ({ value: String(s.id), label: s.fullName }))], f.assignee, (e) => { f.assignee = e.currentTarget.value; reload(); }) : null,
    staff ? select('client', 'Client', state.orgs.map((o) => ({ value: String(o.id), label: o.name })), f.client, (e) => { f.client = e.currentTarget.value; reload(); }) : null,
    dateInput('from', 'Reported from'),
    dateInput('to', 'Reported to'),
    dateInput('updatedFrom', 'Updated from'),
    dateInput('updatedTo', 'Updated to'),
    dateInput('dueFrom', 'Due from'),
    dateInput('dueTo', 'Due to'),
    select('pending', 'Response pending', [{ value: 'employee', label: 'Waiting on our reply' }, { value: 'client', label: 'Waiting on client reply' }], f.pending, (e) => { f.pending = e.currentTarget.value; reload(); }),
    select('sort', 'Sort by', [{ value: 'updated', label: 'Last updated' }, { value: 'reported', label: 'Reported (newest)' }, { value: 'target', label: 'Target date' }, { value: 'priority', label: 'Priority' }], f.sort, (e) => { f.sort = e.currentTarget.value; reload(); }),
    h('label', { class: 'field' }, h('span', { text: 'Overdue' }),
      h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: f.overdue === '1', onchange: (e) => { f.overdue = e.currentTarget.checked ? '1' : ''; reload(); } }), 'Only overdue issues'))));

  const savedKey = 'savedViews';
  const readSaved = () => { try { return JSON.parse(localStorage.getItem(savedKey) || '{}'); } catch { return {}; } };
  const saveSelect = h('select', { 'aria-label': 'Saved views', onchange: (e) => {
    const v = readSaved()[e.currentTarget.value];
    if (v) setHash(mineOnly ? '/my' : '/issues', v);
  } });
  const refreshSaved = () => {
    const views = readSaved();
    saveSelect.replaceChildren(h('option', { value: '', text: 'Saved views…' }), ...Object.keys(views).map((n) => h('option', { value: n, text: n })));
  };
  refreshSaved();

  const tableBody = h('tbody', null);
  const cardHost = h('div', { class: 'ticket-cards', id: 'ticket-cards' });
  const bulkHost = h('div', null);
  const pagerHost = h('div', null);
  const count = h('span', { class: 'muted', 'aria-live': 'polite' });
  const selectAll = h('input', { type: 'checkbox', 'aria-label': 'Select all on this page', onchange: (e) => {
    tableBody.querySelectorAll('input[type=checkbox]').forEach((cb) => { cb.checked = e.currentTarget.checked; cb.dispatchEvent(new Event('change')); });
  } });

  const renderBulk = () => {
    bulkHost.replaceChildren();
    if (!staff || !selected.size) return;
    const assignSel = h('select', { 'aria-label': 'Assign to' }, h('option', { value: '', text: 'Assign to…' }), h('option', { value: 'none', text: 'Unassigned' }), state.staff.map((s) => h('option', { value: String(s.id), text: s.fullName })));
    const statusSel = h('select', { 'aria-label': 'Set status' }, h('option', { value: '', text: 'Set status…' }), state.meta.statuses.map((s) => h('option', { value: s, text: s })));
    const prioSel = h('select', { 'aria-label': 'Set priority' }, h('option', { value: '', text: 'Set priority…' }), state.meta.priorities.map((p) => h('option', { value: p, text: p })));
    const run = async (action, value) => {
      if (action === 'status' && ['Resolved', 'Closed'].includes(value)) {
        toast('Resolve issues one at a time so each has a resolution summary.', 'error');
        return;
      }
      try {
        const res = await api('POST', '/api/issues/bulk', { ids: [...selected], action, value: value === 'none' ? null : value });
        toast(`Updated ${res.updated} issue${res.updated === 1 ? '' : 's'}${res.skipped.length ? `, ${res.skipped.length} skipped` : ''}.`);
        selected.clear();
        load();
      } catch (err) { toast(err.message, 'error'); }
    };
    bulkHost.append(h('div', { class: 'bulkbar', role: 'region', 'aria-label': 'Bulk actions' },
      h('strong', { text: `${selected.size} selected` }),
      assignSel, h('button', { class: 'btn btn-sm', text: 'Apply assignee', onclick: () => assignSel.value && run('assign', assignSel.value) }),
      statusSel, h('button', { class: 'btn btn-sm', text: 'Apply status', onclick: () => statusSel.value && run('status', statusSel.value) }),
      prioSel, h('button', { class: 'btn btn-sm', text: 'Apply priority', onclick: () => prioSel.value && run('priority', prioSel.value) }),
      h('button', { class: 'btn btn-ghost btn-sm', text: 'Clear', onclick: () => { selected.clear(); load(); } })));
  };

  const load = async () => {
    const qs = new URLSearchParams({ page: String(page), pageSize: '25' });
    for (const [k, v] of Object.entries(f)) if (v) qs.set(k, v);
    history.replaceState(null, '', '#/' + (mineOnly ? 'my' : 'issues') + '?' + new URLSearchParams(Object.entries(f).filter(([, v]) => v)).toString());
    try {
      const res = await api('GET', '/api/issues?' + qs.toString());
      if (token !== state.routeToken) return;
      count.textContent = `${res.total} issue${res.total === 1 ? '' : 's'}`;
      selectAll.checked = false;
      if (!staff) cardHost.replaceChildren(...(res.items.length ? res.items.map(ticketCard) : [h('div', { class: 'empty', text: 'No requests match these filters.' })]));
      else tableBody.replaceChildren(...(res.items.length ? res.items.map((i) => row(i)) : [h('tr', null, h('td', { colspan: 10 }, h('div', { class: 'empty', text: 'No issues match these filters.' })))]));
      renderBulk();
      const pages = Math.max(1, Math.ceil(res.total / res.pageSize));
      pagerHost.replaceChildren(h('div', { class: 'pager' },
        h('span', { text: `Page ${res.page} of ${pages}` }),
        h('div', { class: 'row' },
          h('button', { class: 'btn btn-sm', disabled: page <= 1, text: 'Previous', onclick: () => { page -= 1; load(); } }),
          h('button', { class: 'btn btn-sm', disabled: page >= pages, text: 'Next', onclick: () => { page += 1; load(); } }))));
    } catch (err) {
      if (token === state.routeToken) toast(err.message, 'error');
    }
  };

  const row = (i) => {
    const cb = h('input', { type: 'checkbox', 'aria-label': `Select ${i.key}`, checked: selected.has(i.id), onchange: (e) => {
      e.stopPropagation();
      if (e.currentTarget.checked) selected.add(i.id); else selected.delete(i.id);
      renderBulk();
      e.currentTarget.closest('tr').classList.toggle('selected', e.currentTarget.checked);
    } });
    return h('tr', { class: `clickable ${selected.has(i.id) ? 'selected' : ''}`, tabindex: 0,
      onclick: () => { location.hash = '#/issues/' + i.key; },
      onkeydown: (e) => { if (e.key === 'Enter') location.hash = '#/issues/' + i.key; },
    },
    staff ? h('td', { onclick: (e) => e.stopPropagation() }, cb) : null,
    h('td', null, h('span', { class: 'id', text: i.key })),
    h('td', null, h('div', { class: 'title-cell' }, h('span', { class: 'title', text: i.title }), h('span', { class: 'sub', text: `${i.product} · ${i.category}` }))),
    h('td', null, i.orgName),
    h('td', null, priorityChip(i.priority)),
    h('td', null, statusPill(i.status), i.overdue ? h('span', { class: 'chip' }, ' ', overduePill()) : null),
    staff ? h('td', null, i.assignee ? i.assignee.name : h('span', { class: 'muted', text: 'Unassigned' })) : null,
    h('td', null, i.responsibleTeam || 'Unassigned'),
    h('td', { class: i.overdue ? 'overdue-text' : '' }, fmtDate(i.targetDate)),
    h('td', null, ago(i.updatedAt)));
  };

  const head = h('tr', null,
    staff ? h('th', { class: 'checkcol' }, selectAll) : null,
    h('th', { text: 'ID' }), h('th', { text: 'Issue' }), h('th', { text: 'Client' }), h('th', { text: 'Priority' }), h('th', { text: 'Status' }),
    staff ? h('th', { text: 'Assignee' }) : null, h('th', { text: 'Team' }), h('th', { text: 'Target' }), h('th', { text: 'Updated' }));

  const newBtn = h('a', { class: 'btn btn-primary', href: '#/new', text: '+ New issue' });
  const savedRow = h('div', { class: 'filter-actions' }, saveSelect,
    h('button', { class: 'btn btn-sm', text: 'Save this view', onclick: () => {
      const name = prompt('Name this view');
      if (!name || !name.trim()) return;
      const views = readSaved();
      views[name.trim()] = Object.fromEntries(Object.entries(f).filter(([, v]) => v));
      try { localStorage.setItem(savedKey, JSON.stringify(views)); } catch { toast('This browser does not allow saving views.', 'error'); }
      refreshSaved();
      toast('View saved on this device.');
    } }),
    h('button', { class: 'btn btn-ghost btn-sm', text: 'Clear filters', onclick: () => {
      Object.assign(f, LIST_DEFAULTS);
      history.replaceState(null, '', '#/' + (mineOnly ? 'my' : 'issues'));
      route();
    } }),
    h('span', { class: 'spacer' }), count);

  setMain(main, token,
    h('div', { class: 'page-head' }, h('div', null, h('h1', { text: title }),
      h('p', { text: staff ? 'Filter, search and act on issues. Select rows for bulk changes.' : 'Track the issues you have raised and reply to our team.' })), newBtn),
    h('section', { class: 'card' }, filterGrid, savedRow),
    staff ? h('div', { class: 'table-wrap', style: null, id: 'issue-table' }, h('table', null, h('thead', null, head), tableBody)) : cardHost,
    pagerHost, bulkHost);
  load();
}

export function debounce(fn, ms) {
  let t;
  return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
}
