import { api } from '../http/client.js';
import { h } from '../components/dom.js';
import { toast } from '../components/feedback.js';
import { fmtDateTime } from '../lib/format.js';
import { state } from '../state/store.js';
import { mappingScreen, reviewScreen } from './bulk-import-review.js';

// Bulk onboarding: the entry screen (template, upload, history) and the screen for one import, which follows the
// import through its steps: mapping, review, then progress.
const STATUS = {
  mapping: ['Mapping columns', 'waiting'], ready: ['Ready to review', 'waiting'], processing: ['Creating accounts', 'waiting'],
  completed: ['Completed', 'done'], completed_with_errors: ['Completed with errors', 'waiting'], failed: ['Failed', 'closed'], cancelled: ['Cancelled', 'closed'],
};
const query = (params) => new URLSearchParams(Object.entries(params).filter(([, v]) => v !== '' && v != null)).toString();

export async function viewBulkImport(main, token, id) {
  if (!id) return renderStart(main, token);
  return renderJob(main, token, id, {});
}

// Fetches one import and draws the screen for its current step. `again` re-draws it after a change.
export async function renderJob(main, token, id, params) {
  const view = await api('GET', `/api/imports/${id}?${query(params)}`);
  if (token !== state.routeToken) return;
  const again = (next = params) => renderJob(main, token, id, next);
  const [label, tone] = STATUS[view.status] || [view.status, 'closed'];
  main.replaceChildren(h('div', { class: 'stack' },
    h('p', null, h('a', { href: '#/import', text: '← All imports' })),
    h('section', { class: 'card' },
      h('div', { class: 'card-head' }, h('div', null,
        h('h2', { text: view.filename }),
        h('p', { text: `${view.organisation.name} · ${view.totalRows} row${view.totalRows === 1 ? '' : 's'} · uploaded by ${view.createdByName} ${fmtDateTime(view.createdAt)}` })),
        h('span', { class: `pill ${tone}`, text: label })),
      view.status === 'mapping' ? mappingScreen(view, again)
        : view.status === 'ready' ? reviewScreen(view, again, params)
          : progressScreen(view, again))));
  if (view.status === 'processing') {
    setTimeout(() => { if (token === state.routeToken) renderJob(main, token, id, params).catch(() => {}); }, 1500);
  }
}

// Start screen: the template, the upload, and the imports already made.
async function renderStart(main, token) {
  const history = await api('GET', '/api/imports');
  if (token !== state.routeToken) return;
  const orgs = state.orgs || [];
  const org = h('select', { id: 'import-org', 'aria-label': 'Organisation for these employees' },
    orgs.map((o) => h('option', { value: o.id, text: o.name })));
  const file = h('input', { type: 'file', id: 'import-file', accept: '.xlsx,.csv', 'aria-describedby': 'import-file-hint' });
  const status = h('p', { class: 'hint', role: 'status', id: 'import-status' });
  const drop = h('div', { class: 'drop-zone', tabindex: '0', 'aria-label': 'Drop an Excel or CSV file here, or use Choose file' },
    h('p', { text: 'Drop an Excel (.xlsx) or CSV file here' }), h('p', { class: 'small muted', text: 'or choose a file below. Files up to 2 MB.' }), file);
  const choose = (f) => { status.textContent = f ? `${f.name} selected` : ''; drop.dataset.file = f ? f.name : ''; drop.fileObject = f; };
  file.onchange = () => choose(file.files[0]);
  drop.ondragover = (e) => { e.preventDefault(); drop.classList.add('over'); };
  drop.ondragleave = () => drop.classList.remove('over');
  drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove('over'); if (e.dataTransfer.files[0]) choose(e.dataTransfer.files[0]); };
  const send = h('button', { class: 'btn btn-primary', text: 'Upload and check', onclick: async () => {
    const f = drop.fileObject || file.files[0];
    if (!f) return toast('Choose a file to upload first.', 'error');
    if (!org.value) return toast('Choose the organisation these employees belong to.', 'error');
    send.disabled = true;
    status.textContent = 'Checking the file…';
    try {
      const res = await api('POST', '/api/imports', undefined, {
        raw: f, contentType: 'application/octet-stream',
        headers: { 'X-Filename': encodeURIComponent(f.name), 'X-Organisation-Id': org.value },
      });
      location.hash = `#/import/${res.id}`;
    } catch (err) {
      status.textContent = '';
      toast(err.message, 'error');
      send.disabled = false;
    }
  } });

  main.replaceChildren(h('div', { class: 'stack' },
    h('section', { class: 'card' },
      h('div', { class: 'card-head' }, h('div', null, h('h2', { text: 'Bulk onboard employees' }),
        h('p', { text: 'Add many people at once and place each one in their team. Nothing is created until you have reviewed the file and confirmed.' }))),
      h('ol', { class: 'steps' },
        h('li', null, h('strong', { text: '1. Get the template. ' }), 'Fill in one row per employee. The Instructions sheet explains each column.',
          h('p', null, h('a', { class: 'btn btn-sm', href: '/api/imports/template/xlsx', download: '', text: 'Download Excel template' }), ' ',
            h('a', { class: 'btn btn-sm', href: '/api/imports/template/csv', download: '', text: 'Download CSV template' }))),
        h('li', null, h('strong', { text: '2. Upload the file. ' }), 'We check every row and show what will happen before anything changes.',
          h('div', { class: 'grid-2' },
            h('div', { class: 'field' }, h('label', { for: 'import-org', text: 'Organisation' }), org),
            h('div', { class: 'field' }, h('label', { text: 'File' }), drop)),
          h('p', { id: 'import-file-hint', class: 'hint', text: 'Excel (.xlsx) or CSV, saved as UTF-8. Macros and embedded content are ignored.' }),
          h('div', { class: 'row' }, send, status))),
      h('p', { class: 'hint', text: 'Team names are matched to existing teams ignoring capitals and extra spaces. Teams that do not exist yet are proposed for creation, and you approve them.' })),
    h('section', { class: 'card' },
      h('div', { class: 'card-head' }, h('h2', { text: 'Recent imports' })),
      history.items.length ? h('div', { class: 'table-wrap' }, h('table', null,
        h('thead', null, h('tr', null, h('th', { text: 'File' }), h('th', { text: 'Status' }), h('th', { text: 'Rows' }), h('th', { text: 'Started by' }), h('th', { text: 'When' }))),
        h('tbody', null, history.items.map((j) => {
          const [label, tone] = STATUS[j.status] || [j.status, 'closed'];
          return h('tr', null,
            h('td', null, h('a', { href: `#/import/${j.id}`, text: j.filename })),
            h('td', null, h('span', { class: `pill ${tone}`, text: label })),
            h('td', { text: String(j.total_rows) }),
            h('td', { text: j.created_by_name }),
            h('td', { class: 'small nowrap', text: fmtDateTime(j.created_at) }));
        })))) : h('p', { class: 'empty', text: 'No imports yet.' }))));
}

// Shown once the import has been confirmed: progress, the outcome of each row, the reports, and resume.
function progressScreen(view, again) {
  const results = view.results || {};
  const row = (label, n) => h('div', { class: 'stat' }, h('div', { class: 'value', text: String(n || 0) }), h('div', { class: 'label', text: label }));
  const stuck = view.status === 'processing' && !view.running;
  const canResume = stuck || view.status === 'failed' || view.status === 'completed_with_errors';
  return h('div', { class: 'stack' },
    view.status === 'processing' ? h('p', { class: 'hint', role: 'status', text: 'Creating accounts. This page updates by itself, and you can leave it open or come back later.' }) : null,
    stuck ? h('p', { class: 'hint', text: 'This import stopped before it finished. Resume to continue; nobody already created is created twice.' }) : null,
    view.error ? h('p', { class: 'error-text', role: 'alert', text: view.error }) : null,
    h('div', { class: 'stat-row import-stats' },
      row('Accounts created', results.created), row('Added to organisation', results.joined),
      row('Skipped', results.skipped), row('Failed', results.failed), row('Waiting', results.pending)),
    h('div', { class: 'row' },
      canResume ? h('button', { class: 'btn btn-primary', text: 'Resume import', onclick: async () => {
        try { await api('POST', `/api/imports/${view.id}/resume`); toast('Resumed.'); again(); } catch (err) { toast(err.message, 'error'); }
      } }) : null,
      h('a', { class: 'btn btn-sm', href: `/api/imports/${view.id}/report?kind=problems`, download: '', text: 'Download problems (CSV)' }),
      h('a', { class: 'btn btn-sm', href: `/api/imports/${view.id}/report?kind=all`, download: '', text: 'Download full report (CSV)' })),
    h('p', { class: 'hint', text: 'Invitation links are not kept in readable form. Each new person has a pending invitation you can resend from the Invitations tab.' }));
}
