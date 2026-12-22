import { api } from '../http/client.js';
import { h } from '../components/dom.js';
import { toast } from '../components/feedback.js';
import { state } from '../state/store.js';

// The two steps before anything is created: choosing which column holds which field, and reviewing what each row
// will do. Corrections are made row by row; nothing is created until the administrator confirms the counts shown.
const CLASS = {
  new: ['New account', 'done'], add_org: ['Add to organisation', 'waiting'], existing: ['Already in workspace', 'closed'],
  duplicate: ['Duplicate in file', 'closed'], invalid: ['Needs fixing', 'waiting'], excluded: ['Left out', 'closed'],
};
const ACTION = { use: 'Existing team', grant: 'Existing team; grant to organisation', create: 'New team', blocked: 'Inactive: cannot be used' };
const FILTERS = [['all', 'All rows'], ['new', 'New accounts'], ['add_org', 'Add to organisation'], ['existing', 'Already in workspace'],
  ['duplicate', 'Duplicates'], ['invalid', 'Needs fixing'], ['excluded', 'Left out']];
const ROLES = [['', 'Use the default'], ['staff', 'Staff'], ['team_lead', 'Team Lead']];
const EDIT = ['fullName', 'email', 'team', 'employeeId', 'jobTitle', 'role', 'permissionTemplate', 'additionalTeams'];

export function mappingScreen(view, again) {
  const optionList = (selected) => [
    h('option', { value: '', text: '— not in this file —', selected: selected == null }),
    ...view.mapping.headers.map((head, i) => h('option', { value: String(i), text: head || `Column ${i + 1}`, selected: selected === i })),
  ];
  const selects = {};
  const fields = Object.keys(view.fieldLabels).map((key) => {
    const current = view.mapping.fields[key];
    const required = view.mapping.required.includes(key);
    selects[key] = h('select', { id: `map-${key}`, 'aria-label': view.fieldLabels[key] }, optionList(current));
    return h('div', { class: 'field' }, h('label', { for: `map-${key}`, text: view.fieldLabels[key] + (required ? ' (required)' : '') }), selects[key]);
  });
  const sample = h('div', { class: 'table-wrap' }, h('table', null,
    h('thead', null, h('tr', null, h('th', { text: 'Row' }), view.mapping.headers.map((head, i) => h('th', { text: head || `Column ${i + 1}` })))),
    h('tbody', null, (view.sample || []).map((r) => h('tr', null, h('td', { text: String(r.rowNo) }),
      r.cells.map((c) => h('td', { text: c })))))));
  return h('div', { class: 'stack' },
    h('p', { text: 'Choose the column that holds each field. Names and emails are required; the rest are optional.' }),
    h('div', { class: 'grid-2' }, fields),
    h('div', { class: 'row' }, h('button', { class: 'btn btn-primary', text: 'Save columns and check the file', onclick: async () => {
      const fieldsMap = Object.fromEntries(Object.entries(selects).map(([k, s]) => [k, s.value]));
      try { await api('POST', `/api/imports/${view.id}/mapping`, { fields: fieldsMap }); toast('Columns saved. The file has been checked.'); again(); }
      catch (err) { toast(err.message, 'error'); }
    } })),
    h('h3', { text: 'First rows of the file' }), sample);
}

export function reviewScreen(view, again, params) {
  const c = view.counts;
  const toReview = c.new + c.add_org;
  return h('div', { class: 'stack' },
    h('div', { class: 'stat-row import-stats' },
      stat('New accounts', c.new), stat('Add to organisation', c.add_org), stat('Already in workspace', c.existing),
      stat('Duplicates', c.duplicate), stat('Need fixing', c.invalid), stat('Left out', c.excluded)),
    optionsPanel(view, again, params),
    teamsPanel(view, again, params),
    rowsPanel(view, again, params),
    confirmPanel(view, again, params, toReview));
}

const stat = (label, n) => h('div', { class: 'stat' }, h('div', { class: 'value', text: String(n) }), h('div', { class: 'label', text: label }));

function optionsPanel(view, again, params) {
  const role = h('select', { id: 'import-default-role', 'aria-label': 'Default role', onchange: (e) => save({ defaultRole: e.currentTarget.value }) },
    [['staff', 'Staff'], ['team_lead', 'Team Lead']].map(([v, l]) => h('option', { value: v, text: l, selected: view.options.defaultRole === v })));
  const template = h('select', { id: 'import-default-template', 'aria-label': 'Default permission template', onchange: (e) => save({ defaultTemplate: e.currentTarget.value }) },
    [h('option', { value: '', text: 'None: each staff row must give one', selected: !view.options.defaultTemplate })],
    view.templates.map((t) => h('option', { value: t.key, text: t.name, selected: view.options.defaultTemplate === t.key })));
  const existing = h('input', { type: 'checkbox', id: 'import-add-existing', checked: view.options.addExistingToOrg, onchange: (e) => save({ addExistingToOrg: e.currentTarget.checked }) });
  async function save(changes) {
    try { await api('PATCH', `/api/imports/${view.id}/options`, changes); again(params); }
    catch (err) { toast(err.message, 'error'); }
  }
  return h('section', { class: 'card' },
    h('div', { class: 'card-head' }, h('h2', { text: 'Choices for this file' }), h('p', { text: 'These apply only to rows that leave the column blank.' })),
    h('div', { class: 'grid-2' },
      h('div', { class: 'field' }, h('label', { for: 'import-default-role', text: 'Default role' }), role),
      h('div', { class: 'field' }, h('label', { for: 'import-default-template', text: 'Default permission template (staff)' }), template)),
    h('label', { class: 'row', for: 'import-add-existing' }, existing,
      h('span', { text: ' Add people who already have an account but are not in this organisation' })));
}

function teamsPanel(view, again, params) {
  if (!view.teams.length) return null;
  return h('section', { class: 'card' },
    h('div', { class: 'card-head' }, h('h2', { text: 'Teams in this file' }),
      h('p', { text: 'Teams that do not exist are created only when you approve them here. Rows for a declined or inactive team are left out.' })),
    h('div', { class: 'table-wrap' }, h('table', null,
      h('thead', null, h('tr', null, h('th', { text: 'Team' }), h('th', { text: 'What happens' }), h('th', { text: 'Approved' }))),
      h('tbody', null, view.teams.map((t) => {
        const decide = t.action === 'create' || t.action === 'grant';
        const box = h('input', { type: 'checkbox', checked: t.approved, 'aria-label': `Approve ${t.name}`, onchange: async (e) => {
          try { await api('PATCH', `/api/imports/${view.id}/teams/${encodeURIComponent(t.key)}`, { approved: e.currentTarget.checked }); again(params); }
          catch (err) { toast(err.message, 'error'); again(params); }
        } });
        return h('tr', null, h('td', { text: t.name }), h('td', { text: ACTION[t.action] }),
          h('td', null, decide ? box : h('span', { class: 'small muted', text: t.action === 'blocked' ? 'Inactive' : 'Not needed' })));
      })))));
}

function rowsPanel(view, again, params) {
  const rows = view.rows;
  const filter = h('select', { id: 'import-filter', 'aria-label': 'Show rows', onchange: (e) => again({ ...params, filter: e.currentTarget.value, page: '1', edit: '' }) },
    FILTERS.map(([v, l]) => h('option', { value: v, text: l, selected: rows.filter === v })));
  const search = h('input', { type: 'search', id: 'import-search', 'aria-label': 'Search rows', value: rows.q, placeholder: 'Name, email or team' });
  const go = () => again({ ...params, q: search.value.trim(), page: '1', edit: '' });
  search.onkeydown = (e) => { if (e.key === 'Enter') go(); };
  const pager = h('div', { class: 'row' },
    h('button', { class: 'btn btn-sm', text: 'Previous', disabled: rows.page <= 1, onclick: () => again({ ...params, page: String(rows.page - 1), edit: '' }) }),
    h('span', { class: 'small muted', text: `Page ${rows.page} of ${rows.pages} · ${rows.total} row${rows.total === 1 ? '' : 's'}` }),
    h('button', { class: 'btn btn-sm', text: 'Next', disabled: rows.page >= rows.pages, onclick: () => again({ ...params, page: String(rows.page + 1), edit: '' }) }));
  const body = rows.items.flatMap((r) => {
    const [label, tone] = CLASS[r.classification] || [r.classification, 'closed'];
    const toggle = h('button', { class: 'btn btn-sm', text: r.excluded ? 'Put back' : 'Leave out', onclick: async () => {
      try { await api('PATCH', `/api/imports/${view.id}/rows/${r.id}`, { excluded: !r.excluded }); again(params); }
      catch (err) { toast(err.message, 'error'); }
    } });
    const edit = h('button', { class: 'btn btn-sm', text: 'Edit', onclick: () => again({ ...params, edit: String(r.id) }) });
    const main = h('tr', null,
      h('td', { text: String(r.rowNo) }), h('td', null, h('strong', { text: r.fields.fullName }), h('br'), h('span', { class: 'small muted', text: r.username ? `@${r.username}` : '' })),
      h('td', { class: 'small', text: r.fields.email }), h('td', { text: r.fields.team }),
      h('td', { class: 'small', text: r.fields.role || 'Default' }),
      h('td', null, h('span', { class: `pill ${tone}`, text: label })),
      h('td', { class: 'small', text: r.messages.join(' ') }),
      h('td', null, h('div', { class: 'row' }, edit, toggle)));
    if (String(r.id) !== params.edit) return [main];
    return [main, h('tr', null, h('td', { colspan: '8' }, editForm(view, r, params, again)))];
  });
  return h('section', { class: 'card' },
    h('div', { class: 'card-head' }, h('h2', { text: 'Rows' })),
    h('div', { class: 'row' }, h('div', { class: 'field' }, h('label', { for: 'import-filter', text: 'Show' }), filter),
      h('div', { class: 'field' }, h('label', { for: 'import-search', text: 'Search' }), search),
      h('button', { class: 'btn btn-sm', text: 'Search', onclick: go })),
    rows.items.length ? h('div', { class: 'table-wrap' }, h('table', null,
      h('thead', null, h('tr', null, h('th', { text: 'Row' }), h('th', { text: 'Employee' }), h('th', { text: 'Email' }), h('th', { text: 'Team' }),
        h('th', { text: 'Role' }), h('th', { text: 'Result' }), h('th', { text: 'Notes' }), h('th', { text: 'Actions' }))),
      h('tbody', null, body))) : h('p', { class: 'empty', text: 'No rows match.' }),
    pager);
}

function editForm(view, r, params, again) {
  const inputs = {};
  const roleSel = h('select', { 'aria-label': 'Role', id: `edit-role-${r.id}` }, ROLES.map(([v, l]) => h('option', { value: v, text: l, selected: (r.fields.role || '') === v })));
  const tmplSel = h('select', { 'aria-label': 'Permission template', id: `edit-template-${r.id}` },
    [h('option', { value: '', text: 'Use the default' }), ...view.templates.map((t) => h('option', { value: t.key, text: t.name, selected: r.fields.permissionTemplate === t.key }))]);
  const labels = { fullName: 'Employee name', email: 'Email address', team: 'Team', employeeId: 'Employee ID', jobTitle: 'Job title', additionalTeams: 'Additional teams (separate with ;)' };
  const fields = Object.entries(labels).map(([key, label]) => {
    inputs[key] = h('input', { id: `edit-${key}-${r.id}`, value: r.fields[key] || '' });
    return h('div', { class: 'field' }, h('label', { for: `edit-${key}-${r.id}`, text: label }), inputs[key]);
  });
  return h('div', { class: 'stack' },
    h('div', { class: 'grid-2' }, fields,
      h('div', { class: 'field' }, h('label', { for: `edit-role-${r.id}`, text: 'Role' }), roleSel),
      h('div', { class: 'field' }, h('label', { for: `edit-template-${r.id}`, text: 'Permission template (staff)' }), tmplSel)),
    h('div', { class: 'row' },
      h('button', { class: 'btn btn-primary btn-sm', text: 'Save row', onclick: async () => {
        const body = { ...Object.fromEntries(Object.entries(inputs).map(([k, el]) => [k, el.value])), role: roleSel.value, permissionTemplate: tmplSel.value };
        try { await api('PATCH', `/api/imports/${view.id}/rows/${r.id}`, body); toast('Row saved and checked again.'); again({ ...params, edit: '' }); }
        catch (err) { toast(err.message, 'error'); }
      } }),
      h('button', { class: 'btn btn-sm', text: 'Cancel', onclick: () => again({ ...params, edit: '' }) })));
}

function confirmPanel(view, again, params, toReview) {
  const c = view.counts;
  const teams = view.teamCounts;
  const check = h('input', { type: 'checkbox', id: 'import-reviewed' });
  const overPlan = view.capacity.remaining !== null && c.new > view.capacity.remaining;
  const button = h('button', { class: 'btn btn-primary', text: 'Create accounts', disabled: true, onclick: async () => {
    const expected = { ...c, teamCreate: teams.create, teamGrant: teams.grant };
    button.disabled = true;
    try {
      await api('POST', `/api/imports/${view.id}/confirm`, { expected });
      toast('Import started.');
      again({});
    } catch (err) { toast(err.message, 'error'); button.disabled = !check.checked; }
  } });
  check.onchange = () => { button.disabled = !check.checked || toReview === 0 || overPlan; };
  if (toReview === 0 || overPlan) button.disabled = true;
  return h('section', { class: 'card' },
    h('div', { class: 'card-head' }, h('h2', { text: 'Confirm' })),
    h('p', { text: `This will create ${c.new} new account${c.new === 1 ? '' : 's'}, add ${c.add_org} existing ${c.add_org === 1 ? 'person' : 'people'} to this organisation, create ${teams.create} team${teams.create === 1 ? '' : 's'} and grant ${teams.grant} team${teams.grant === 1 ? '' : 's'}. Each new person gets an invitation to set their own password.` }),
    h('p', { class: 'hint', text: 'Rows that need fixing, duplicates and people left out are not changed.' }),
    toReview === 0 ? h('p', { class: 'hint', role: 'status', text: 'Nothing to create yet. Fix the rows or choices above.' }) : null,
    overPlan ? h('p', { class: 'error-text', role: 'alert', text: `Your plan has room for ${view.capacity.remaining} more active users, and this import would create ${c.new}. Leave some rows out, or ask your administrator to change the subscription.` }) : null,
    h('label', { class: 'row', for: 'import-reviewed' }, check, h('span', { text: ' I have checked these numbers' })),
    h('div', { class: 'row' }, button));
}
