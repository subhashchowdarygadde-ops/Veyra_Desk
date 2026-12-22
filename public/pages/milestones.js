import { api } from '../http/client.js';
import { route, setHash } from '../app/routing.js';
import { $, h, setMain } from '../components/dom.js';
import { toast } from '../components/feedback.js';
import { fmtDate } from '../lib/format.js';
import { isLead, state } from '../state/store.js';

// Personal milestones (staff only).

// ---------- personal milestones (staff only) ----------
export const MS_CATEGORIES = [
  ['complex_investigation', 'Complex technical investigation'], ['client_resolution', 'Client issue resolution'],
  ['production_support', 'Production support'], ['process_improvement', 'Process improvement'],
  ['operational_efficiency', 'Operational efficiency'], ['client_appreciation', 'Client appreciation'],
  ['cross_team', 'Cross-team collaboration'], ['product_expertise', 'Product expertise'],
  ['initiative', 'Initiative'], ['leadership', 'Leadership'],
];
export const MS_SIGNIFICANCE = ['Low', 'Medium', 'High', 'Critical'];

export function milestoneAddPanel(data) {
  const i = data.issue;
  const cat = h('select', { 'aria-label': 'Milestone category' }, MS_CATEGORIES.map(([v, l]) => h('option', { value: v, text: l })));
  const title = h('input', { type: 'text', maxlength: '120', placeholder: 'Short title (optional)', 'aria-label': 'Milestone title' });
  const add = h('button', { class: 'btn btn-sm', type: 'button', text: 'Add to My Milestones', onclick: async () => {
    try {
      await api('POST', `/api/issues/${i.id}/milestone`, { category: cat.value, title: title.value.trim() || undefined });
      toast('Added to your private milestones. Complete it before you submit it.');
      title.value = '';
    } catch (err) { toast(err.message, 'error'); }
  } });
  return h('section', { class: 'card', id: 'milestone-add' },
    h('div', { class: 'card-head' }, h('div', null, h('h2', { text: 'Personal milestone' }),
      h('p', { text: 'Private to you. Only you can see it until you submit it for your performance review. Requires your own comment or status change on this ticket.' }))),
    h('div', { class: 'ms-add' },
      h('label', { class: 'field' }, h('span', { text: 'Category' }), cat),
      h('label', { class: 'field' }, h('span', { text: 'Title' }), title),
      add));
}

export async function viewMilestones(main, token, params) {
  const f = { year: params.get('year') || String(new Date().getFullYear()), status: params.get('status') || '', category: params.get('category') || '' };
  const qs = new URLSearchParams(Object.entries(f).filter(([, v]) => v)).toString();
  const [mine, shared] = await Promise.all([
    api('GET', '/api/milestones?' + qs),
    isLead() ? api('GET', '/api/milestones/shared') : Promise.resolve(null),
  ]);
  if (token !== state.routeToken) return;
  const s = mine.summary;
  const tile = (label, value) => h('div', { class: 'tile' }, h('span', { class: 'value', text: String(value) }), h('span', { class: 'label', text: label }));
  const list = mine.items.length
    ? h('div', { class: 'ms-list' }, mine.items.map((m) => milestoneCard(m)))
    : h('div', { class: 'empty', text: 'No milestones for these filters. Add one from a ticket you worked on.' });
  const sharedSection = shared ? h('section', { class: 'card' },
    h('div', { class: 'card-head' }, h('div', null, h('h2', { text: 'Shared with me' }),
      h('p', { text: 'Submitted milestones from your organisations, for performance reviews. Read only.' }))),
    shared.items.length
      ? h('div', { class: 'ms-list' }, shared.items.map((m) => h('div', { class: 'ms-card readonly' },
        h('div', { class: 'tc-top' }, h('span', { class: 'id', text: m.issue.key }), h('span', { class: 'pill done', text: 'Submitted' })),
        h('div', { class: 'tc-title', text: m.title }),
        h('div', { class: 'tc-sub', text: `${m.employeeName} · ${m.categoryLabel} · ${m.significance} · ${fmtDate(m.achievementDate)}` }))))
      : h('div', { class: 'empty', text: 'Nothing has been submitted yet.' })) : null;
  const pdfHref = '/api/milestones/report.pdf' + (qs ? '?' + qs : '');
  setMain(main, token,
    h('div', { class: 'page-head' },
      h('div', null, h('h1', { text: 'My milestones' }),
        h('p', { text: 'Private to you. Submit a milestone to share it with your team lead for performance review.' })),
      h('a', { class: 'btn btn-sm pdf-link', href: pdfHref, download: 'performance-review.pdf', text: 'Download performance PDF' })),
    h('div', { class: 'tiles' }, tile('Milestones', s.total), tile('Drafts', s.drafts), tile('Submitted', s.submitted), tile('With appreciation', s.appreciations)),
    h('section', { class: 'card' },
      h('div', { class: 'filters' },
        h('label', { class: 'field' }, h('span', { text: 'Year' }), h('input', { type: 'number', min: '2000', max: '2100', value: f.year, onchange: (e) => { f.year = e.currentTarget.value; setHash('/milestones', f); } })),
        h('label', { class: 'field' }, h('span', { text: 'Status' }), h('select', { onchange: (e) => { f.status = e.currentTarget.value; setHash('/milestones', f); } },
          h('option', { value: '', text: 'All' }), h('option', { value: 'draft', text: 'Draft', selected: f.status === 'draft' }), h('option', { value: 'submitted', text: 'Submitted', selected: f.status === 'submitted' }))),
        h('label', { class: 'field' }, h('span', { text: 'Category' }), h('select', { onchange: (e) => { f.category = e.currentTarget.value; setHash('/milestones', f); } },
          h('option', { value: '', text: 'All' }), MS_CATEGORIES.map(([v, l]) => h('option', { value: v, text: l, selected: f.category === v }))))),
      h('div', { class: 'stack', style: null }, list)),
    sharedSection || '');
}

export function milestoneCard(m) {
  const locked = m.status === 'submitted';
  const reload = () => route();
  const field = (k, v) => h('div', { class: 'ms-field' }, h('span', { class: 'ms-k', text: k }), h('p', { text: v || 'Not recorded' }));
  const readView = () => h('div', { class: 'ms-body' },
    h('div', { class: 'tc-top' }, h('span', { class: 'id', text: m.issue.key }), h('span', { class: `pill ${m.status === 'submitted' ? 'done' : 'new'}`, text: m.status === 'submitted' ? 'Submitted' : 'Draft' }), h('span', { class: 'pill', text: m.significance })),
    h('div', { class: 'tc-title', text: m.title }),
    h('div', { class: 'tc-sub', text: `${m.categoryLabel} · ${fmtDate(m.achievementDate)} · ${m.orgName}` }),
    m.appreciations > 0 ? h('div', { class: 'small', text: `★ Appreciated ${m.appreciations} time${m.appreciations === 1 ? '' : 's'} by clients` }) : null,
    h('div', { class: 'ms-grid' }, field('Contribution', m.contribution), field('Challenge', m.challenge), field('Actions and solution', m.actions), field('Impact', m.impact)),
    m.missing.length && m.status === 'draft' ? h('div', { class: 'ms-warn', role: 'note', text: `Still needed before submitting: ${m.missing.join(', ')}.` }) : null,
    h('div', { class: 'ms-actions' },
      h('a', { class: 'btn btn-sm', href: '#/issues/' + m.issue.key, text: 'Open ticket' }),
      locked ? null : h('button', { class: 'btn btn-sm', type: 'button', text: 'Edit', onclick: () => card.replaceChildren(editView()) }),
      m.status === 'draft' ? h('button', { class: 'btn btn-primary btn-sm', type: 'button', text: 'Submit for review', onclick: async () => {
        try { await api('POST', `/api/milestones/${m.id}/submit`); toast('Submitted for your review.'); reload(); } catch (err) { toast(err.message, 'error'); }
      } }) : h('button', { class: 'btn btn-sm', type: 'button', text: 'Return to draft', onclick: async () => {
        try { await api('POST', `/api/milestones/${m.id}/unsubmit`); toast('Returned to draft. You can edit it again.'); reload(); } catch (err) { toast(err.message, 'error'); }
      } }),
      h('button', { class: 'btn btn-ghost btn-sm', type: 'button', text: 'Remove', onclick: async () => {
        if (!confirm('Remove this milestone? Only your private record is deleted. The ticket is not changed.')) return;
        try { await api('DELETE', `/api/milestones/${m.id}`); toast('Milestone removed.'); reload(); } catch (err) { toast(err.message, 'error'); }
      } })));

  const editView = () => {
    const inputs = {
      title: h('input', { type: 'text', maxlength: '120', value: m.title, 'aria-label': 'Title' }),
      category: h('select', { 'aria-label': 'Category' }, MS_CATEGORIES.map(([v, l]) => h('option', { value: v, text: l, selected: m.category === v }))),
      significance: h('select', { 'aria-label': 'Significance' }, MS_SIGNIFICANCE.map((s) => h('option', { value: s, text: s, selected: m.significance === s }))),
      achievementDate: h('input', { type: 'date', value: m.achievementDate, 'aria-label': 'Date of achievement' }),
      contribution: h('textarea', { rows: '3', maxlength: '3000', value: m.contribution || '', 'aria-label': 'Contribution' }),
      challenge: h('textarea', { rows: '2', maxlength: '2000', value: m.challenge || '', 'aria-label': 'Challenge' }),
      actions: h('textarea', { rows: '3', maxlength: '3000', value: m.actions || '', 'aria-label': 'Actions and solution' }),
      impact: h('textarea', { rows: '2', maxlength: '2000', value: m.impact || '', 'aria-label': 'Impact' }),
    };
    const labelled = (text, el) => h('label', { class: 'field' }, h('span', { text }), el);
    return h('div', { class: 'ms-body' },
      h('div', { class: 'ms-form' },
        labelled('Title', inputs.title), labelled('Category', inputs.category), labelled('Significance', inputs.significance), labelled('Date of achievement', inputs.achievementDate),
        labelled('Description of my contribution', inputs.contribution), labelled('Challenge (optional)', inputs.challenge),
        labelled('Actions taken and solution delivered', inputs.actions), labelled('Business or client impact', inputs.impact)),
      h('div', { class: 'ms-actions' },
        h('button', { class: 'btn btn-primary btn-sm', type: 'button', text: 'Save', onclick: async () => {
          const body = Object.fromEntries(Object.entries(inputs).map(([k, el]) => [k, el.value]));
          try { await api('PATCH', `/api/milestones/${m.id}`, body); toast('Saved.'); reload(); } catch (err) { toast(err.message, 'error'); }
        } }),
        h('button', { class: 'btn btn-ghost btn-sm', type: 'button', text: 'Cancel', onclick: () => card.replaceChildren(readView()) })));
  };

  const card = h('article', { class: 'ms-card' }, readView());
  return card;
}
