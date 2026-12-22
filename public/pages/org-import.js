import { api } from '../http/client.js';
import { loadReference } from '../app/shell.js';
import { h } from '../components/dom.js';
import { toast } from '../components/feedback.js';
import { fmtDateTime } from '../lib/format.js';
import { state } from '../state/store.js';
import { renderColumns } from './org-import-columns.js';

// Bulk organisation import, opened from Administration > Client organisations: the entry screen (template, upload,
// history) and the screen for one import (mapping, review, outcome). The server checks every row; this screen only
// shows its answers, and nothing is created until the administrator confirms the count shown.
const HOME = '#/admin/import-orgs';
const STATUS = {
  mapping: ['Mapping columns', 'waiting'], ready: ['Ready to review', 'waiting'],
  completed: ['Completed', 'done'], completed_with_errors: ['Completed with errors', 'waiting'], cancelled: ['Cancelled', 'closed'],
};
const CLASS = {
  new: ['New organisation', 'done'], existing: ['Already exists', 'closed'], duplicate_in_file: ['Duplicate in file', 'closed'],
  invalid: ['Needs fixing', 'waiting'], excluded: ['Left out', 'closed'],
};
const FILTERS = [['', 'All rows'], ['new', 'New organisations'], ['existing', 'Already exist'], ['duplicate_in_file', 'Duplicates'],
  ['invalid', 'Needs fixing'], ['excluded', 'Left out']];
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const pill = ([label, tone]) => h('span', { class: `pill ${tone}`, text: label });
const stat = (label, n) => h('div', { class: 'stat' }, h('div', { class: 'value', text: String(n) }), h('div', { class: 'label', text: label }));

export async function viewOrgImport(main, token, id) {
  if (id === 'columns') return renderColumns(main, token, HOME);
  return id ? renderJob(main, token, id, {}) : renderStart(main, token);
}

// Start screen: the template, the upload, and the imports already made.
async function renderStart(main, token) {
  const history = await api('GET', '/api/org-imports');
  if (token !== state.routeToken) return;
  const file = h('input', { type: 'file', id: 'org-import-file', accept: '.xlsx,.csv', 'aria-describedby': 'org-import-hint' });
  const status = h('p', { class: 'hint', role: 'status' });
  let chosen = null;
  const choose = (f) => { chosen = f || null; status.textContent = f ? `${f.name} selected` : ''; };
  file.onchange = () => choose(file.files[0]);
  const drop = h('div', { class: 'drop-zone' }, h('p', { text: 'Drop an Excel (.xlsx) or CSV file here' }),
    h('p', { class: 'small muted', text: 'or choose a file below. Up to 5 MB and 1,000 organisations.' }), file);
  drop.ondragover = (e) => { e.preventDefault(); drop.classList.add('over'); };
  drop.ondragleave = () => drop.classList.remove('over');
  drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove('over'); if (e.dataTransfer.files[0]) choose(e.dataTransfer.files[0]); };
  const send = h('button', { class: 'btn btn-primary', text: 'Upload and check', onclick: async () => {
    if (!chosen) return toast('Choose a file to upload first.', 'error');
    const f = chosen;
    send.disabled = true;
    status.textContent = 'Checking the file…';
    try {
      // The server needs the name only for its extension, and accepts at most 200 characters.
      const res = await api('POST', '/api/org-imports', undefined, { raw: f, headers: { 'X-Filename': encodeURIComponent(f.name).slice(-200) } });
      if (token === state.routeToken) location.hash = `${HOME}/${res.id}`;
    } catch (err) {
      status.textContent = `${f.name} selected`;
      toast(err.message, 'error');
      send.disabled = false;
    }
  } });

  main.replaceChildren(h('div', { class: 'stack' },
    h('p', null, h('a', { href: '#/admin/orgs', text: '← Client organisations' })),
    h('section', { class: 'card' },
      h('div', { class: 'card-head' }, h('div', null, h('h2', { text: 'Import organisations' }),
        h('p', { text: 'Add many client organisations at once. Nothing is created until you have reviewed the file and confirmed.' }))),
      h('ol', { class: 'steps' },
        h('li', null, h('strong', { text: 'Get the template. ' }), 'Fill in one row per organisation. The template has the columns set up for this workspace.',
          h('p', null, h('a', { class: 'btn btn-sm', href: '/api/org-imports/template/xlsx', download: '', text: 'Download Excel template' }), ' ',
            h('a', { class: 'btn btn-sm', href: '/api/org-imports/template/csv', download: '', text: 'Download CSV template' }), ' ',
            h('a', { class: 'btn btn-sm', href: `${HOME}/columns`, text: 'Edit columns' }))),
        h('li', null, h('strong', { text: 'Upload the file. ' }), 'We check every row and show what will happen before anything changes.',
          h('div', { class: 'field' }, h('label', { for: 'org-import-file', text: 'File' }), drop),
          h('p', { id: 'org-import-hint', class: 'hint', text: 'Excel (.xlsx) or CSV, saved as UTF-8. Status is active or inactive; blank means active.' }),
          h('div', { class: 'row' }, send, status))),
      h('p', { class: 'hint', text: 'Organisations are matched by name, ignoring capitals. Ones that already exist are never changed.' })),
    h('section', { class: 'card' },
      h('div', { class: 'card-head' }, h('h2', { text: 'Recent imports' })),
      history.items.length ? h('div', { class: 'table-wrap' }, h('table', null,
        h('thead', null, h('tr', null, ['Import', 'Status', 'Rows', 'Started by', 'When'].map((x) => h('th', { text: x })))),
        h('tbody', null, history.items.map((j) => h('tr', null,
          h('td', null, h('a', { href: `${HOME}/${j.id}`, text: `Import ${j.id}` })),
          h('td', null, pill(STATUS[j.status] || [j.status, 'closed'])),
          h('td', { text: String(j.totalRows) }),
          h('td', { text: j.createdBy }),
          h('td', { class: 'small nowrap', text: fmtDateTime(j.createdAt) })))))) : h('p', { class: 'empty', text: 'No imports yet.' }))));
}

// Fetches one import and draws the screen for its current step. `again` re-draws it after a change.
async function renderJob(main, token, id, params) {
  const query = new URLSearchParams({ page: params.page || 1, classification: params.filter || '', q: params.q || '' });
  const view = await api('GET', `/api/org-imports/${encodeURIComponent(id)}?${query}`);
  if (token !== state.routeToken) return;
  const again = (next = params) => renderJob(main, token, id, next).catch((err) => toast(err.message, 'error'));
  const mapping = view.status === 'mapping' || (view.status === 'ready' && params.remap);
  main.replaceChildren(h('div', { class: 'stack' },
    h('p', null, h('a', { href: HOME, text: '← All organisation imports' })),
    h('section', { class: 'card' },
      h('div', { class: 'card-head' }, h('div', null, h('h2', { text: `Organisation import ${view.id}` }),
        h('p', { text: `${plural(view.totalRows, 'row')} · uploaded by ${view.createdBy} ${fmtDateTime(view.createdAt)}` })),
      pill(STATUS[view.status] || [view.status, 'closed'])),
      mapping ? mappingScreen(view, again, params) : reviewScreen(view, again, params))));
}

function mappingScreen(view, again, params) {
  const selects = {};
  const fields = view.columns.map(({ key, label, required }) => {
    selects[key] = h('select', { id: `org-map-${key}` },
      h('option', { value: '', text: '— not in this file —' }),
      view.headers.map((head, i) => h('option', { value: String(i), text: head || `Column ${i + 1}`, selected: view.mapping[key] === i })));
    return h('div', { class: 'field' }, h('label', { for: `org-map-${key}`, text: label + (required ? ' (required)' : '') }), selects[key]);
  });
  return h('div', { class: 'stack' },
    h('p', { text: 'Choose the column of your file that holds each field.' }),
    h('div', { class: 'grid-2' }, fields),
    h('div', { class: 'row' },
      h('button', { class: 'btn btn-primary', text: 'Save columns and check the file', onclick: async () => {
        const mapping = Object.fromEntries(Object.entries(selects).filter(([, s]) => s.value !== '').map(([k, s]) => [k, Number(s.value)]));
        try { await api('POST', `/api/org-imports/${view.id}/mapping`, { mapping }); toast('Columns saved. The file has been checked.'); again({}); }
        catch (err) { toast(err.message, 'error'); }
      } }),
      params.remap ? h('button', { class: 'btn', text: 'Cancel', onclick: () => again({}) }) : null));
}

function reviewScreen(view, again, params) {
  const s = view.summary;
  const open = view.status === 'ready';
  const outcome = {
    completed: `${plural(s.new, 'organisation')} created. ${s.new === 1 ? 'It is' : 'They are'} now listed under Client organisations.`,
    completed_with_errors: 'Some organisations could not be created. The Result column shows which ones, and why.',
    cancelled: 'This import was not confirmed in time and was cancelled. Nothing was created.',
  }[view.status];
  return h('div', { class: 'stack' },
    outcome ? h('p', { role: 'status', text: outcome }) : null,
    h('div', { class: 'stat-row import-stats' },
      stat(view.status === 'completed' ? 'Created' : 'New organisations', s.new), stat('Already exist', s.existing),
      stat('Duplicates', s.duplicate_in_file), stat('Need fixing', s.invalid), stat('Left out', s.excluded)),
    rowsPanel(view, again, params, open),
    open ? confirmPanel(view, again) : h('div', { class: 'row' }, h('a', { class: 'btn', href: '#/admin/orgs', text: 'View client organisations' })));
}

function rowsPanel(view, again, params, open) {
  const { rows } = view;
  const show = (changes) => again({ ...params, edit: '', ...changes });
  const filter = h('select', { id: 'org-import-filter', onchange: (e) => show({ filter: e.currentTarget.value, page: 1 }) },
    FILTERS.map(([v, l]) => h('option', { value: v, text: l, selected: (params.filter || '') === v })));
  const search = h('input', { type: 'search', id: 'org-import-search', value: params.q || '', placeholder: 'Name, code or contact' });
  const go = () => show({ q: search.value.trim(), page: 1 });
  search.onkeydown = (e) => { if (e.key === 'Enter') go(); };
  const has = (key) => view.columns.some((c) => c.key === key);
  const custom = view.columns.filter((c) => c.custom);
  const heads = ['Row', 'Organisation', has('code') && 'Code', (has('contactName') || has('contactEmail')) && 'Contact', custom.length > 0 && 'Your columns',
    'Result', 'Notes', open && 'Actions'].filter(Boolean);
  const body = rows.items.flatMap((r) => {
    const v = r.values;
    const result = r.result === 'created' ? ['Created', 'done'] : r.result === 'failed' ? ['Failed', 'waiting'] : CLASS[r.classification];
    const out = r.classification === 'excluded';
    const actions = open ? h('td', null, h('div', { class: 'row' },
      out ? null : h('button', { class: 'btn btn-sm', text: 'Edit', 'aria-label': `Edit row ${r.rowNumber}`, onclick: () => again({ ...params, edit: r.id }) }),
      h('button', { class: 'btn btn-sm', text: out ? 'Put back' : 'Leave out', 'aria-label': `${out ? 'Put back' : 'Leave out'} row ${r.rowNumber}`, onclick: async () => {
        try { await api('POST', `/api/org-imports/${view.id}/rows/${r.id}/${out ? 'restore' : 'remove'}`); show({}); }
        catch (err) { toast(err.message, 'error'); }
      } }))) : null;
    const line = h('tr', null, h('td', { text: String(r.rowNumber) }), h('td', null, h('strong', { text: v.name || '—' })), heads.includes('Code') ? h('td', { class: 'small', text: v.code || '' }) : null,
      heads.includes('Contact') ? h('td', { class: 'small' }, v.contactName || '', v.contactName && v.contactEmail ? h('br') : null, v.contactEmail || '') : null,
      custom.length ? h('td', { class: 'small' }, custom.filter((c) => v[c.key]).map((c) => h('div', null, h('span', { class: 'muted', text: `${c.label}: ` }), v[c.key]))) : null,
      h('td', null, pill(result)), h('td', { class: 'small', text: r.messages.join(' ') }), actions);
    return open && params.edit === r.id ? [line, h('tr', null, h('td', { colspan: String(heads.length) }, editForm(view, r, show)))] : [line];
  });
  return h('section', { class: 'card' },
    h('div', { class: 'card-head' }, h('h2', { text: 'Rows' }),
      open ? h('button', { class: 'btn btn-sm', text: 'Match columns', onclick: () => again({ remap: true }) }) : null),
    h('div', { class: 'row' }, h('div', { class: 'field' }, h('label', { for: 'org-import-filter', text: 'Show' }), filter),
      h('div', { class: 'field' }, h('label', { for: 'org-import-search', text: 'Search' }), search),
      h('button', { class: 'btn btn-sm', text: 'Search', onclick: go })),
    rows.items.length ? h('div', { class: 'table-wrap' }, h('table', null,
      h('thead', null, h('tr', null, heads.map((x) => h('th', { text: x })))), h('tbody', null, body))) : h('p', { class: 'empty', text: 'No rows match.' }),
    h('div', { class: 'row' },
      h('button', { class: 'btn btn-sm', text: 'Previous', disabled: rows.page <= 1, onclick: () => show({ page: rows.page - 1 }) }),
      h('span', { class: 'small muted', text: `Page ${rows.page} of ${rows.pages} · ${plural(rows.total, 'row')}` }),
      h('button', { class: 'btn btn-sm', text: 'Next', disabled: rows.page >= rows.pages, onclick: () => show({ page: rows.page + 1 }) })));
}

function editForm(view, r, show) {
  const inputs = {};
  const fields = view.columns.map(({ key, label, required }) => {
    inputs[key] = h('input', { type: 'text', id: `org-edit-${key}`, value: r.values[key] || '' });
    return h('div', { class: 'field' }, h('label', { for: `org-edit-${key}`, text: label + (key === 'status' ? ' (active or inactive)' : '') + (required ? ' (required)' : '') }), inputs[key]);
  });
  return h('div', { class: 'stack' }, h('div', { class: 'grid-2' }, fields),
    h('div', { class: 'row' },
      h('button', { class: 'btn btn-primary btn-sm', text: 'Save row', onclick: async () => {
        // Only edited fields are sent, so the others still follow the column mapping.
        const changes = Object.fromEntries(Object.entries(inputs).filter(([k, el]) => el.value !== (r.values[k] || '')).map(([k, el]) => [k, el.value]));
        try { await api('PATCH', `/api/org-imports/${view.id}/rows/${r.id}`, changes); toast('Row saved and checked again.'); show({}); }
        catch (err) { toast(err.message, 'error'); }
      } }),
      h('button', { class: 'btn btn-sm', text: 'Cancel', onclick: () => show({}) })));
}

function confirmPanel(view, again) {
  const n = view.summary.new;
  const check = h('input', { type: 'checkbox', id: 'org-import-reviewed', onchange: () => { button.disabled = !check.checked || n === 0; } });
  const problem = h('p', { class: 'error-text', role: 'alert' });
  const button = h('button', { class: 'btn btn-primary', text: 'Create organisations', disabled: true, onclick: async () => {
    button.disabled = true;
    problem.textContent = '';
    try {
      await api('POST', `/api/org-imports/${view.id}/confirm`, { confirm: true, expectedNew: n });
    } catch (err) {
      // The numbers changed since they were shown, so the review is drawn again with the current ones.
      if (err.status === 409) { toast(err.message, 'error'); again(); return; }
      problem.textContent = err.message;
      button.disabled = !check.checked;
      return;
    }
    toast('Import finished.');
    // The organisation lists elsewhere in the app come from the reference data, so it is loaded again.
    await loadReference().catch(() => toast('Reload the page to see the new organisations in every list.', 'error'));
    again({});
  } });
  return h('section', { class: 'card' },
    h('div', { class: 'card-head' }, h('h2', { text: 'Confirm' })),
    h('p', { text: `This will create ${plural(n, 'new organisation')}.` }),
    h('p', { class: 'hint', text: 'Organisations that already exist, duplicates, rows that need fixing and rows left out are not created or changed.' }),
    n === 0 ? h('p', { class: 'hint', role: 'status', text: 'Nothing to create yet. Fix the rows above.' }) : null,
    h('label', { class: 'row', for: 'org-import-reviewed' }, check, h('span', { text: ' I have checked this number' })),
    problem, h('div', { class: 'row' }, button));
}
