import { api } from '../http/client.js';
import { $, h, setMain } from '../components/dom.js';
import { toast } from '../components/feedback.js';
import { debounce } from './issue-list.js';
import { isStaff, state } from '../state/store.js';

// Raise a new issue.

// ---------- new issue ----------
export async function viewNewIssue(main, token, params) {
  const staff = isStaff();
  const today = new Date().toISOString().slice(0, 10);
  const org = h('select', { name: 'orgId', 'aria-label': 'Client organisation', required: true }, state.orgs.map((o) => h('option', { value: String(o.id), text: o.name })));
  const title = h('input', { type: 'text', name: 'title', maxlength: 200, required: true, 'aria-label': 'Issue title', placeholder: 'A short summary, for example "Benchmark return differs from index file"' });
  const suggest = h('div', { role: 'status' });
  const checkDuplicates = debounce(async () => {
    const t = title.value.trim();
    suggest.replaceChildren();
    if (t.length < 8) return;
    try {
      const qs = new URLSearchParams({ title: t });
      if (staff) qs.set('orgId', org.value);
      const res = await api('GET', '/api/issues/similar?' + qs.toString());
      if (!res.items.length) return;
      suggest.replaceChildren(h('div', { class: 'suggest' },
        h('strong', { text: 'Is this already reported?' }),
        res.items.map((s) => h('span', null, h('a', { href: '#/issues/' + s.key, text: s.key }), ` · ${s.title} · ${s.status}`)),
        h('span', { class: 'small muted', text: 'If one of these is the same problem, open it and add your detail instead.' })));
    } catch { /* optional helper */ }
  }, 400);
  title.addEventListener('input', checkDuplicates);
  const desc = h('textarea', { name: 'description', rows: 6, required: true, 'aria-label': 'Description', placeholder: 'What happened, what you expected, which accounts or portfolios are affected, and any reference numbers.' });
  const product = h('select', { name: 'product', 'aria-label': 'Product or module', value: params.get('product') || '' }, state.meta.products.map((p) => h('option', { value: p, text: p })));
  // Categories follow the chosen product, and subcategories follow the chosen category. The server checks both again.
  const category = h('select', { name: 'category', 'aria-label': 'Category' });
  const subcategory = h('select', { name: 'subcategory', 'aria-label': 'Subcategory' });
  const subcategoryField = state.meta.fields && state.meta.fields.subcategory;
  const fillSubcategories = () => {
    const subs = (state.meta.subcategories || []).filter((x) => x.category === category.value);
    subcategory.replaceChildren(h('option', { value: '', text: 'None' }), ...subs.map((x) => h('option', { value: x.name, text: x.name })));
    subcategory.parentElement && (subcategory.parentElement.hidden = subs.length === 0 || (subcategoryField && !subcategoryField.visible));
  };
  const fillCategories = () => {
    const list = (state.meta.productCategories || []).filter(([p]) => p === product.value).map(([, c]) => c);
    const names = list.length ? list : state.meta.categories;
    category.replaceChildren(...names.map((c) => h('option', { value: c, text: c })));
    fillSubcategories();
  };
  product.addEventListener('change', fillCategories);
  category.addEventListener('change', fillSubcategories);
  fillCategories();
  const priority = h('select', { name: 'priority', 'aria-label': 'Priority', value: 'Medium' }, state.meta.priorities.map((p) => h('option', { value: p, text: p })));
  const priorityHint = h('span', { class: 'hint' });
  const updateHint = () => {
    const sla = state.meta.slaHours[priority.value];
    priorityHint.textContent = sla ? `We aim to respond within ${sla.response} hours and resolve within ${sla.resolve / 24} days.` : '';
  };
  priority.addEventListener('change', updateHint);
  updateHint();
  const clientRef = h('input', { type: 'text', name: 'clientRef', maxlength: 100, 'aria-label': 'Your reference or ticket number', placeholder: 'Optional' });
  const impact = h('input', { type: 'text', name: 'impact', maxlength: 2000, 'aria-label': 'Business impact', placeholder: 'For example: client reporting deadline on Friday' });
  // The default is the suggested team from the organisation's assignment rules. A different team is sent only when chosen.
  const team = h('select', { name: 'responsibleTeam', 'aria-label': 'Responsible team' },
    h('option', { value: '', text: 'Use the suggested team (or leave unassigned)' }),
    state.meta.teams.map((t) => h('option', { value: t, text: t })));
  const assignee = h('select', { name: 'assigneeId', 'aria-label': 'Assign to' }, h('option', { value: '', text: 'Unassigned (triaged by the support team)' }), state.staff.map((s) => h('option', { value: String(s.id), text: s.fullName })));
  const reported = h('input', { type: 'date', name: 'reportedAt', max: today, value: today, 'aria-label': 'Date reported' });
  const target = h('input', { type: 'date', name: 'targetDate', 'aria-label': 'Target resolution date' });
  const err = h('div', { role: 'alert' });
  const submit = h('button', { class: 'btn btn-primary', type: 'submit', text: 'Create issue', disabled: !state.meta.products.length });

  const form = h('form', { class: 'card form-narrow', onsubmit: async (e) => {
    e.preventDefault();
    err.replaceChildren();
    submit.disabled = true;
    const body = {
      title: title.value.trim(), description: desc.value.trim(), product: product.value, category: category.value,
      priority: priority.value, clientRef: clientRef.value.trim(), impact: impact.value.trim(),
    };
    if (subcategory.value) body.subcategory = subcategory.value;
    if (staff) {
      body.orgId = Number(org.value);
      body.responsibleTeam = team.value;
      if (assignee.value) body.assigneeId = Number(assignee.value);
      if (reported.value && reported.value !== today) body.reportedAt = reported.value;
      if (target.value) body.targetDate = target.value;
    }
    try {
      const res = await api('POST', '/api/issues', body);
      toast(`${res.issue.key} created. Your details were recorded automatically.`);
      location.hash = '#/issues/' + res.issue.key;
    } catch (ex) {
      err.append(h('p', { class: 'error', text: ex.message }));
      submit.disabled = false;
    }
  } },
  h('div', { class: 'page-head', style: null }, h('div', null, h('h1', { text: 'Raise an issue' }),
    h('p', { class: 'muted', text: staff ? 'Log an issue for a client. Your name is recorded automatically.' : 'Tell us what is happening. Your name and organisation are recorded automatically.' }))),
  err,
  staff ? h('div', { class: 'grid-2' }, h('div', { class: 'field' }, h('label', { text: 'Client organisation' }), org)) : null,
  h('div', { class: 'field' }, h('label', { text: 'Title' }), title), suggest,
  h('div', { class: 'field' }, h('label', { text: 'Description' }), desc),
  h('div', { class: 'grid-2' },
    h('div', { class: 'field' }, h('label', { text: 'Product / module' }),
      state.meta.products.length ? product : h('p', { class: 'hint', text: 'No products are set up for your organisation yet. Ask your administrator to add them before raising an issue.' })),
    h('div', { class: 'field' }, h('label', { text: 'Category' }), category),
    h('div', { class: 'field' }, h('label', { text: 'Subcategory' }), subcategory),
    h('div', { class: 'field' }, h('label', { text: 'Priority' }), priority, priorityHint),
    h('div', { class: 'field' }, h('label', { text: 'Your reference or ticket number' }), clientRef)),
  h('div', { class: 'field' }, h('label', { text: 'Business impact & urgency' }), impact),
  staff ? h('div', { class: 'grid-3' },
    h('div', { class: 'field' }, h('label', { text: 'Responsible team' }), team),
    h('div', { class: 'field' }, h('label', { text: 'Assign to' }), assignee),
    h('div', { class: 'field' }, h('label', { text: 'Date reported' }), reported)) : null,
  staff ? h('div', { class: 'field' }, h('label', { text: 'Target resolution date (optional)' }), target, h('span', { class: 'hint', text: 'Leave blank to use the target for the chosen priority.' })) : null,
  h('div', { class: 'form-actions' }, h('a', { class: 'btn', href: '#/issues', text: 'Cancel' }), submit));
  setMain(main, token, form);
}
