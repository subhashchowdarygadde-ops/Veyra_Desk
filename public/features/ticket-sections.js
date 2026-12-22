import { api } from '../http/client.js';
import { $, h } from '../components/dom.js';
import { toast } from '../components/feedback.js';
import { fmtDateTime } from '../lib/format.js';
import { renderIssue } from '../pages/issue-detail.js';
import { SOLVED_STATUSES } from '../pages/organisations.js';
import { isStaff, state } from '../state/store.js';

// Ticket sections: summary, resolution and appreciation.

// ---------- ticket sections ----------
export function buildSummary(data) {
  const i = data.issue;
  const staff = isStaff();
  const item = (label, text) => (text ? h('div', { class: 'sum-item' }, h('dt', { text: label }), h('dd', { class: 'pre', text })) : null);
  const expected = h('textarea', { 'aria-label': 'Expected behaviour', rows: 2 }); expected.value = i.expectedBehaviour || '';
  const actual = h('textarea', { 'aria-label': 'Actual behaviour', rows: 2 }); actual.value = i.actualBehaviour || '';
  const env = h('input', { type: 'text', 'aria-label': 'Environment or system affected' }); env.value = i.environment || '';
  const impact = h('textarea', { 'aria-label': 'Business impact', rows: 2 }); impact.value = i.impact || '';
  const editor = staff ? h('details', { class: 'edit-box' }, h('summary', { text: 'Edit summary' }),
    h('div', { class: 'field' }, h('label', { text: 'Expected behaviour' }), expected),
    h('div', { class: 'field' }, h('label', { text: 'Actual behaviour' }), actual),
    h('div', { class: 'field' }, h('label', { text: 'Environment or system affected' }), env),
    h('div', { class: 'field' }, h('label', { text: 'Business impact' }), impact),
    h('button', { class: 'btn btn-primary btn-sm', text: 'Save summary', onclick: async () => {
      try {
        await api('PATCH', `/api/issues/${i.id}`, { expectedBehaviour: expected.value.trim(), actualBehaviour: actual.value.trim(), environment: env.value.trim(), impact: impact.value.trim() });
        toast('Summary saved.');
        renderIssue($('#main'), state.routeToken, await api('GET', `/api/issues/${i.id}`));
      } catch (err) { toast(err.message, 'error'); }
    } })) : null;
  return h('section', { class: 'card', id: 'summary' },
    h('div', { class: 'card-head' }, h('h2', { text: 'Summary' })),
    h('div', { class: 'sum-block' }, h('h3', { text: 'Original request' }), h('p', { class: 'desc pre', text: i.description })),
    h('dl', { class: 'sum-grid' }, item('Expected behaviour', i.expectedBehaviour), item('Actual behaviour', i.actualBehaviour),
      item('Environment or system affected', i.environment), item('Business impact', i.impact)),
    editor);
}

export function buildResolution(data) {
  const i = data.issue;
  const staff = isStaff();
  const solved = SOLVED_STATUSES.includes(i.status);
  const rows = [['Root cause (team only)', i.rootCause], ['Investigation summary (team only)', i.investigationSummary],
    ['Resolution steps', i.resolutionSteps], ['Final outcome', i.finalOutcome], ['Resolution summary', i.resolutionSummary]];
  const shown = rows.filter(([, v]) => v).map(([label, v]) => h('div', { class: 'sum-item' }, h('dt', { text: label }), h('dd', { class: 'pre', text: v })));
  const confirmBtn = !staff && solved && !i.clientConfirmedAt ? h('button', { class: 'btn btn-primary', text: 'Confirm the resolution works', onclick: async () => {
    try {
      await api('POST', `/api/issues/${i.id}/confirm`);
      toast('Thank you. The team has been told the resolution works.');
      renderIssue($('#main'), state.routeToken, await api('GET', `/api/issues/${i.id}`));
    } catch (err) { toast(err.message, 'error'); }
  } }) : null;
  const confirmed = i.clientConfirmedAt ? h('p', { class: 'small muted', text: `Client confirmed the resolution on ${fmtDateTime(i.clientConfirmedAt)}.` }) : null;
  let editor = null;
  if (staff) {
    const fields = [['rootCause', 'Root cause', i.rootCause], ['investigationSummary', 'Investigation summary', i.investigationSummary],
      ['resolutionSteps', 'Resolution steps', i.resolutionSteps], ['finalOutcome', 'Final outcome', i.finalOutcome]];
    const boxes = fields.map(([key, label, value]) => {
      const t = h('textarea', { 'aria-label': label, rows: 3 }); t.value = value || '';
      return { key, el: h('div', { class: 'field' }, h('label', { text: label }), t), t };
    });
    editor = h('details', { class: 'edit-box' }, h('summary', { text: 'Edit resolution record' }),
      boxes.map((b) => b.el),
      h('p', { class: 'small muted', text: 'Root cause and investigation notes are visible to the team only. Resolution steps and final outcome are shared with the client.' }),
      h('button', { class: 'btn btn-primary btn-sm', text: 'Save resolution', onclick: async () => {
        const body = Object.fromEntries(boxes.map((b) => [b.key, b.t.value.trim()]));
        try {
          await api('PATCH', `/api/issues/${i.id}`, body);
          toast('Resolution saved.');
          renderIssue($('#main'), state.routeToken, await api('GET', `/api/issues/${i.id}`));
        } catch (err) { toast(err.message, 'error'); }
      } }));
  }
  return h('section', { class: solved ? 'card resolved-card' : 'card', id: 'resolution' },
    h('div', { class: 'card-head' }, h('div', null, h('h2', { text: 'Resolution' }),
      h('p', { text: solved ? 'A solution has been provided for this ticket.' : 'Recorded here once a solution is provided.' }))),
    shown.length ? h('dl', { class: 'sum-grid' }, shown) : h('p', { class: 'small muted', text: 'Nothing recorded yet.' }),
    confirmed, confirmBtn, editor);
}

export function buildAppreciation(data) {
  const i = data.issue;
  const staff = isStaff();
  const list = (data.appreciations || []).filter((a) => staff || !a.withdrawn);
  const listEl = list.length ? h('div', { class: 'appr-list' }, list.map((a) => h('article', { class: 'appr' + (a.withdrawn ? ' withdrawn' : '') },
    h('div', { class: 'appr-head' },
      h('strong', { text: a.employeeName }),
      h('span', { class: 'pill', text: `${a.categoryName} · ${a.points} pts` }),
      a.withdrawn ? h('span', { class: 'pill closed', text: 'Withdrawn' }) : null),
    a.message ? h('p', { class: 'appr-msg', text: `“${a.message}”` }) : null,
    h('small', { class: 'muted', text: `From ${a.clientName} · ${fmtDateTime(a.createdAt)}` })))) : h('p', { class: 'small muted', text: 'No one has been appreciated for this ticket yet.' });
  const formHost = h('div', { class: 'appr-form' });
  const card = h('section', { class: 'card', id: 'appreciation' },
    h('div', { class: 'card-head' }, h('div', null, h('h2', { text: 'Appreciation' }),
      h('p', { text: staff ? 'Appreciation from clients for people who worked this ticket.' : 'Thank the people who helped you with this issue.' }))),
    listEl,
    staff ? null : formHost);
  if (!staff) {
    const load = async () => {
      formHost.replaceChildren(h('p', { class: 'small muted', text: 'Loading…' }));
      let o;
      try { o = await api('GET', `/api/issues/${i.id}/recognition`, undefined, { quiet: true }); } catch { formHost.replaceChildren(); return; }
      if (!o.available) {
        formHost.replaceChildren(h('h3', { text: 'Appreciate the support team' }),
          h('p', { class: 'small muted', text: 'You can appreciate the people who worked on this ticket once the support team has provided a solution.' }));
        return;
      }
      if (!o.employees.length) { formHost.replaceChildren(); return; }
      const done = new Set(o.submittedByMe.map((s) => s.employeeId));
      const showForm = (person) => {
        const cat = h('select', { 'aria-label': 'Appreciation category' }, o.categories.map((c) => h('option', { value: String(c.id), text: `${c.name} · ${c.points} points` })));
        const msg = h('textarea', { 'aria-label': 'Personal message (optional)', rows: 3, maxlength: '1000', placeholder: 'Optional: tell them what helped' });
        const points = h('span', { class: 'pill', 'aria-live': 'polite' });
        const updatePoints = () => { const c = o.categories.find((x) => String(x.id) === cat.value); points.textContent = c ? `${c.points} points` : ''; };
        cat.addEventListener('change', updatePoints); updatePoints();
        formHost.replaceChildren(h('div', { class: 'appr-compose' },
          h('h3', { text: `Appreciate ${person.name}` }),
          h('div', { class: 'field' }, h('label', { text: 'Category' }), cat),
          h('div', { class: 'row' }, h('span', { class: 'small muted', text: 'Points awarded:' }), points),
          h('div', { class: 'field' }, h('label', { text: 'Message (optional)' }), msg),
          h('div', { class: 'row' },
            h('button', { class: 'btn btn-primary', text: 'Submit appreciation', onclick: async () => {
              try {
                await api('POST', `/api/issues/${i.id}/appreciations`, { employeeId: person.id, categoryId: Number(cat.value), message: msg.value.trim() });
                toast(`Thank you. ${person.name} has been appreciated.`);
                renderIssue($('#main'), state.routeToken, await api('GET', `/api/issues/${i.id}`));
              } catch (err) { toast(err.message, 'error'); }
            } }),
            h('button', { class: 'btn btn-ghost', text: 'Cancel', onclick: () => load() }))));
      };
      formHost.replaceChildren(
        h('h3', { text: 'Appreciate the support team' }),
        h('p', { class: 'small muted', text: 'Choose a person who helped. Points are shown before you submit. Each person can be appreciated once for this ticket.' }),
        h('div', { class: 'appr-people' }, o.employees.map((e) => {
          const b = h('button', { class: 'btn btn-sm', text: done.has(e.id) ? `${e.name} · appreciated` : e.name, onclick: () => showForm(e) });
          b.disabled = done.has(e.id);
          return b;
        })));
    };
    load();
  }
  return card;
}
