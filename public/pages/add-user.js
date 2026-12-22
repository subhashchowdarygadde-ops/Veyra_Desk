// Guided "add a user": four steps (details, role and permissions, access and teams, review). The server checks
// every choice; the review step asks the server to check the whole request before anything is created. Access is
// by invitation only, so no password is chosen or shown here.
import { api } from '../http/client.js';
import { route } from '../app/routing.js';
import { h } from '../components/dom.js';
import { errorBox, toast } from '../components/feedback.js';
import { announceInvitation } from './invitations.js';
import { state } from '../state/store.js';

const STEPS = ['Details', 'Role and permissions', 'Access and teams', 'Review and send'];
const TEMPLATE_LABELS = { support_engineer: 'Support engineer', senior_support_engineer: 'Senior support engineer', team_manager: 'Team manager' };

export async function viewAddUser(main, token) {
  const catalogue = await api('GET', '/api/config/catalogue');
  if (token !== state.routeToken) return;
  const teams = (catalogue.teams || []).filter((t) => t.active);
  const draft = { fullName: '', username: '', email: '', employeeId: '', jobTitle: '', role: 'staff', permissionTemplate: 'support_engineer', clientOrgId: '', orgIds: [], teamIds: [] };
  let step = 0;
  const body = h('div', { class: 'stack' });
  // Step 4 is the review, which is asynchronous because it asks the server to check the whole request.
  const render = () => {
    if (step === 3) return renderReview();
    body.replaceChildren(stepper(), h('section', { class: 'card' }, ...stepContent()));
    return undefined;
  };

  // Each step reads its fields into the draft before moving on, so nothing typed is lost when going back.
  function stepContent() {
    if (step === 0) return detailsStep();
    if (step === 1) return roleStep();
    return accessStep();
  }

  function stepper() {
    return h('ol', { class: 'wizard-steps', 'aria-label': 'Steps' }, STEPS.map((name, i) => h('li', {
      class: i === step ? 'step current' : i < step ? 'step done' : 'step',
      ...(i === step ? { 'aria-current': 'step' } : {}),
      text: `${i + 1}. ${name}`,
    })));
  }

  function nav(onNext, nextLabel = 'Next') {
    const back = step > 0 ? h('button', { class: 'btn', text: 'Back', onclick: () => { step -= 1; render(); } }) : h('a', { class: 'btn', href: '#/admin', text: 'Cancel' });
    return h('div', { class: 'form-actions' }, back, h('button', { class: 'btn btn-primary', text: nextLabel, onclick: onNext }));
  }

  function field(label, input) { return h('div', { class: 'field' }, h('label', { text: label }), input); }

  function detailsStep() {
    const fullName = h('input', { type: 'text', value: draft.fullName, autocomplete: 'off', required: true });
    const username = h('input', { type: 'text', value: draft.username, autocomplete: 'off', required: true });
    const email = h('input', { type: 'email', value: draft.email, autocomplete: 'off', required: true });
    const employeeId = h('input', { type: 'text', value: draft.employeeId, autocomplete: 'off' });
    const jobTitle = h('input', { type: 'text', value: draft.jobTitle, autocomplete: 'off' });
    // Suggests a username from the email the first time, and only while the username is still empty.
    email.addEventListener('blur', () => { if (!username.value && email.value.includes('@')) username.value = email.value.split('@')[0].replace(/[^a-zA-Z0-9._-]/g, ''); });
    return [
      h('h2', { text: 'Employee details' }),
      h('div', { class: 'grid-2' }, field('Full name', fullName), field('Username', username), field('Email', email), field('Employee ID (optional)', employeeId), field('Job title (optional)', jobTitle)),
      h('p', { class: 'muted', text: 'The invitation is sent to this email address. The username is used to sign in.' }),
      nav(() => {
        draft.fullName = fullName.value.trim();
        draft.username = username.value.trim();
        draft.email = email.value.trim();
        draft.employeeId = employeeId.value.trim();
        draft.jobTitle = jobTitle.value.trim();
        if (!draft.fullName || !draft.username || !draft.email) return toast('Enter the full name, username and email.', 'error');
        step = 1; render();
      }),
    ];
  }

  function roleStep() {
    const role = h('select', { 'aria-label': 'Role' }, Object.entries(state.meta.roles || {}).map(([v, l]) => h('option', { value: v, text: l, selected: v === draft.role })));
    const template = h('select', { 'aria-label': 'Permission template' }, (state.meta.permissionTemplates || []).map((t) => h('option', { value: t.key, text: TEMPLATE_LABELS[t.key] || t.name, selected: t.key === draft.permissionTemplate })));
    const client = h('select', { 'aria-label': 'Client organisation' }, [h('option', { value: '', text: 'Choose an organisation' }), ...state.orgs.map((o) => h('option', { value: String(o.id), text: o.name, selected: String(o.id) === String(draft.clientOrgId) }))]);
    const staffPart = h('div', { class: 'field' }, h('label', { text: 'Permission template' }), template,
      h('p', { class: 'muted', text: 'The template sets what staff can do. It is chosen here, never inferred from a team.' }));
    const clientPart = h('div', { class: 'field' }, h('label', { text: 'Client organisation' }), client);
    const sync = () => { staffPart.hidden = role.value !== 'staff'; clientPart.hidden = role.value !== 'client'; };
    role.addEventListener('change', sync);
    sync();
    return [
      h('h2', { text: 'Role and permissions' }),
      h('div', { class: 'grid-2' }, field('Role', role), staffPart, clientPart),
      nav(() => {
        draft.role = role.value;
        draft.permissionTemplate = template.value;
        draft.clientOrgId = client.value;
        if (draft.role === 'client' && !draft.clientOrgId) return toast('Choose the client organisation for this user.', 'error');
        step = 2; render();
      }),
    ];
  }

  function accessStep() {
    if (draft.role === 'client') {
      draft.orgIds = []; draft.teamIds = [];
      return [
        h('h2', { text: 'Access and teams' }),
        h('p', { text: `Client users see only ${state.orgs.find((o) => String(o.id) === String(draft.clientOrgId))?.name || 'their organisation'}. They cannot be team members.` }),
        nav(() => { step = 3; render(); }),
      ];
    }
    const orgBoxes = state.orgs.map((o) => checkbox(o.name, draft.orgIds.includes(o.id), (on) => toggle(draft.orgIds, o.id, on)));
    // Team order matters: the first team chosen is the primary team, shown in the list below.
    const teamBoxes = teams.map((t) => checkbox(t.name, draft.teamIds.includes(t.id), (on) => toggle(draft.teamIds, t.id, on)));
    return [
      h('h2', { text: 'Access and teams' }),
      h('h3', { text: 'Organisations' }),
      h('p', { class: 'muted', text: 'Staff see tickets only for the organisations chosen here. Team membership alone does not grant access.' }),
      h('div', { class: 'stack' }, orgBoxes.length ? orgBoxes : h('p', { class: 'muted', text: 'No organisations yet.' })),
      h('h3', { text: 'Teams' }),
      h('p', { class: 'muted', text: 'Tick the teams in order of importance. The first one is the primary team.' }),
      h('div', { class: 'stack' }, teamBoxes.length ? teamBoxes : h('p', { class: 'muted', text: 'No active teams. Create teams under Configuration first.' })),
      nav(() => { step = 3; render(); }),
    ];
  }

  function checkbox(label, checked, onChange) {
    return h('label', { class: 'check' }, h('input', { type: 'checkbox', checked, onchange: (e) => { onChange(e.currentTarget.checked); } }), h('span', { text: ` ${label}` }));
  }

  function toggle(list, id, on) {
    const i = list.indexOf(id);
    if (on && i < 0) list.push(id);
    if (!on && i >= 0) list.splice(i, 1);
  }

  // Review asks the server to check the complete request. Nothing is written by this call.
  async function renderReview() {
    body.replaceChildren(stepper(), h('section', { class: 'card' }, h('p', { class: 'loading', text: 'Checking…' })));
    const nodes = await reviewStep();
    if (token === state.routeToken) body.replaceChildren(stepper(), h('section', { class: 'card' }, ...nodes));
  }

  async function reviewStep() {
    const requestBody = payload();
    try {
      const res = await api('POST', '/api/users/guided/review', requestBody);
      if (token !== state.routeToken) return;
      const s = res.summary;
      const rows = [
        ['Name', s.fullName], ['Username', s.username], ['Email', s.email], ['Role', s.roleLabel],
        ['Permission template', s.permissionTemplate ? (TEMPLATE_LABELS[s.permissionTemplate] || s.permissionTemplate) : '—'],
        ['Client organisation', s.client ? s.client.name : '—'],
        ['Organisations', s.organisations.length ? s.organisations.map((o) => o.name).join(', ') : 'None'],
        ['Teams', s.teams.length ? s.teams.map((t, i) => (i === 0 ? `${t.name} (primary)` : t.name)).join(', ') : 'None'],
        ['Seats', `${s.seats.activeUsers} of ${s.seats.limit} used · ${s.seats.remaining} remaining`],
      ];
      const send = h('button', { class: 'btn btn-primary', text: 'Create and send invitation', onclick: async (e) => {
        e.currentTarget.disabled = true;
        try {
          const made = await api('POST', '/api/users/guided', requestBody);
          announceInvitation(made, made.user.fullName, made.user.email);
          route();
        } catch (err) { e.currentTarget.disabled = false; toast(err.message, 'error'); }
      } });
      return [
        h('h2', { text: 'Review and send' }),
        h('dl', { class: 'summary' }, rows.flatMap(([k, v]) => [h('dt', { text: k }), h('dd', { text: v })])),
        ...res.warnings.map((w) => h('p', { class: 'warning', role: 'status', text: w })),
        h('p', { class: 'muted', text: 'The account is created now, but it cannot sign in until the person sets a password through the invitation. The link is emailed to them when email is configured; otherwise it is shown to you once.' }),
        h('div', { class: 'form-actions' }, h('button', { class: 'btn', text: 'Back', onclick: () => { step = 2; render(); } }), send),
      ];
    } catch (err) {
      return [h('h2', { text: 'Review and send' }), errorBox(err), h('div', { class: 'form-actions' }, h('button', { class: 'btn', text: 'Back to fix this', onclick: () => { step = draft.role === 'client' ? 1 : 2; render(); } }))];
    }
  }

  function payload() {
    const b = { fullName: draft.fullName, username: draft.username, email: draft.email, role: draft.role, employeeId: draft.employeeId || undefined, jobTitle: draft.jobTitle || undefined };
    if (draft.role === 'staff') { b.permissionTemplate = draft.permissionTemplate; b.orgIds = [...draft.orgIds]; b.teamIds = [...draft.teamIds]; }
    if (draft.role === 'client') b.orgId = Number(draft.clientOrgId);
    return b;
  }

  main.replaceChildren(
    h('div', { class: 'stack' },
      h('header', { class: 'page-head' }, h('h1', { text: 'Add a user' }), h('p', { class: 'muted', text: 'Guided setup. The person receives a single-use invitation link; you never see or choose their password.' })),
      body));
  render();
}
