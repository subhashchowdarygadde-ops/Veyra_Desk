import { api } from '../http/client.js';
import { route } from '../app/routing.js';
import { loadReference, mountShell } from '../app/shell.js';
import { $, h, setMain } from '../components/dom.js';
import { showOnce, toast } from '../components/feedback.js';
import { announceInvitation } from './invitations.js';
import { fmtDateTime } from '../lib/format.js';
import { adminRecognition } from './recognition.js';
import { peopleDirectory } from './users-directory.js';
import { adminInvitations } from './invitations.js';
import { adminConfiguration } from './configuration.js';
import { isAdmin, isStaff, state } from '../state/store.js';

// Settings and administration (users, organisations, templates, audit).

// ---------- settings & administration ----------
export async function viewSettings(main, token) {
  const me = (await api('GET', '/api/auth/me')).user;
  state.me = me;
  const name = h('input', { type: 'text', value: me.fullName, 'aria-label': 'Full name', maxlength: 120 });
  const email = h('input', { type: 'email', value: me.email, 'aria-label': 'Email' });
  const prefs = {};
  const prefBox = (key, label) => {
    prefs[key] = h('input', { type: 'checkbox', checked: me.notifyPrefs[key] });
    return h('label', { class: 'check' }, prefs[key], label);
  };
  const profileCard = h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('div', null, h('h2', { text: 'Your profile' }),
    h('p', { text: `Signed in as ${me.username} · ${me.roleLabel}. Your name is attached to everything you write, so keep it accurate.` }))),
    h('div', { class: 'grid-2' }, h('div', { class: 'field' }, h('label', { text: 'Full name' }), name), h('div', { class: 'field' }, h('label', { text: 'Email' }), email)),
    isStaff() ? h('div', { class: 'field' }, h('span', { text: 'Notify me about' }),
      h('div', { class: 'stack', style: null }, prefBox('mention', 'Mentions by colleagues'), prefBox('assignment', 'Issues assigned or reassigned to me'),
        prefBox('clientReply', 'Client replies on my issues'), prefBox('sla', 'SLA breaches, overdue issues and client follow-up reminders'))) : null,
    h('div', { class: 'form-actions' }, h('button', { class: 'btn btn-primary', text: 'Save profile', onclick: async () => {
      try {
        const notifyPrefs = isStaff() ? Object.fromEntries(Object.entries(prefs).map(([k, el]) => [k, el.checked])) : undefined;
        const res = await api('PATCH', '/api/me', { fullName: name.value.trim(), email: email.value.trim(), notifyPrefs });
        state.me = res.user;
        toast('Profile saved.');
        mountShell(); route();
      } catch (err) { toast(err.message, 'error'); }
    } })));

  const cur = h('input', { type: 'password', autocomplete: 'current-password', 'aria-label': 'Current password' });
  const next = h('input', { type: 'password', autocomplete: 'new-password', 'aria-label': 'New password' });
  const passCard = h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', { text: 'Password' })),
    h('div', { class: 'grid-2' }, h('div', { class: 'field' }, h('label', { text: 'Current password' }), cur), h('div', { class: 'field' }, h('label', { text: 'New password' }), next)),
    h('p', { class: 'hint', text: 'At least 12 characters, with a letter and a number. Other sessions are signed out when you change it.' }),
    h('div', { class: 'form-actions' }, h('button', { class: 'btn', text: 'Change password', onclick: async () => {
      try {
        await api('POST', '/api/me/password', { currentPassword: cur.value, newPassword: next.value });
        cur.value = ''; next.value = '';
        toast('Password changed.');
      } catch (err) { toast(err.message, 'error'); }
    } })));
  const sections = [profileCard, passCard];
  const body = h('div', { class: 'stack' }, h('div', { class: 'page-head' }, h('div', null, h('h1', { text: 'Settings' }))), sections);
  setMain(main, token, body);
}

export async function viewAdmin(main, token, tab) {
  const tabs = [['users', 'Users', true], ['invitations', 'Invitations', true], ['config', 'Configuration', true], ['orgs', 'Client organisations', true], ['recognition', 'Recognition', true], ['templates', 'Email templates', true], ['audit', 'Audit log', true]]
    .filter(([key]) => (key === 'users' || key === 'invitations' || key === 'orgs' || key === 'recognition' || key === 'config') ? isAdmin() : true);
  const nav = h('div', { class: 'segmented', role: 'tablist', 'aria-label': 'Administration sections' }, tabs.map(([key, label]) => h('a', {
    href: '#/admin/' + key, role: 'tab', 'aria-selected': String(key === tab), class: 'btn btn-sm', style: null,
    text: label,
  })));
  let content;
  if (tab === 'invitations' && isAdmin()) content = await adminInvitations();
  else if (tab === 'config' && isAdmin()) content = await adminConfiguration();
  else if (tab === 'orgs' && isAdmin()) content = await adminOrgs();
  else if (tab === 'recognition' && isAdmin()) content = await adminRecognition();
  else if (tab === 'templates') content = await adminTemplates();
  else if (tab === 'audit') content = await adminAudit();
  else content = isAdmin() ? await adminUsers() : await adminAudit();
  setMain(main, token, h('div', { class: 'page-head' }, h('div', null, h('h1', { text: 'Administration' }), h('p', { text: 'Manage people, access and the standard wording used with clients.' }))), nav, content);
}

export async function adminUsers() {
  const orgs = state.orgs;
  const roleOptions = (sel) => state.meta.roles ? Object.entries(state.meta.roles).map(([v, l]) => h('option', { value: v, text: l, selected: v === sel })) : [];
  const templateOptions = (sel) => (state.meta.permissionTemplates || []).map((t) => h('option', { value: t.key, text: t.name, selected: t.key === sel }));
  const people = await peopleDirectory();
  const nu = { username: h('input', { type: 'text', 'aria-label': 'Username' }), fullName: h('input', { type: 'text', 'aria-label': 'Full name' }), email: h('input', { type: 'email', 'aria-label': 'Email' }),
    role: h('select', { 'aria-label': 'Role' }, roleOptions('staff')),
    template: h('select', { 'aria-label': 'Permission template (staff only)' }, templateOptions('support_engineer')), org: h('select', { 'aria-label': 'Client organisation' }, orgs.map((o) => h('option', { value: String(o.id), text: o.name }))),
    temp: h('input', { type: 'text', 'aria-label': 'Temporary password (optional)', placeholder: 'Leave blank to generate one' }),
    signin: h('select', { 'aria-label': 'How they sign in', onchange: (e) => { tempField.hidden = e.currentTarget.value === 'invitation'; } },
      h('option', { value: 'invitation', text: 'Send an invitation link (recommended)' }), h('option', { value: 'temporary', text: 'Set a temporary password' })) };
  // Invitations are the default, so the temporary password field starts hidden.
  const tempField = h('div', { class: 'field', hidden: true }, h('label', { text: 'Temporary password' }), nu.temp);
  return h('div', { class: 'stack' },
    people,
    h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', { text: 'Add a user' }), h('a', { class: 'btn btn-primary', href: '#/admin/add-user', text: 'Guided setup' })),
      h('div', { class: 'grid-2' },
        h('div', { class: 'field' }, h('label', { text: 'Full name' }), nu.fullName), h('div', { class: 'field' }, h('label', { text: 'Username' }), nu.username),
        h('div', { class: 'field' }, h('label', { text: 'Email' }), nu.email), h('div', { class: 'field' }, h('label', { text: 'Role' }), nu.role),
        h('div', { class: 'field' }, h('label', { text: 'Permission template (staff only)' }), nu.template),
        h('div', { class: 'field' }, h('label', { text: 'Client organisation (client users only)' }), nu.org),
        h('div', { class: 'field' }, h('label', { text: 'How they sign in' }), nu.signin), tempField),
      h('div', { class: 'form-actions' }, h('button', { class: 'btn btn-primary', text: 'Create user', onclick: async () => {
        const body = { username: nu.username.value.trim(), fullName: nu.fullName.value.trim(), email: nu.email.value.trim(), role: nu.role.value, temporaryPassword: nu.temp.value || undefined };
        if (body.role === 'client') body.orgId = Number(nu.org.value);
        if (body.role === 'staff') body.permissionTemplate = nu.template.value;
        try {
          if (nu.signin.value === 'invitation') {
            delete body.temporaryPassword;
            const res = await api('POST', '/api/invitations', body);
            announceInvitation(res, res.user.fullName, res.user.email);
            return route();
          }
          const res = await api('POST', '/api/users', body);
          showOnce('User created', `${res.user.fullName} must change this temporary password at first sign-in.`, res.temporaryPassword);
          route();
        } catch (err) { toast(err.message, 'error'); }
      } }))));
}

export async function adminOrgs() {
  const name = h('input', { type: 'text', 'aria-label': 'Organisation name', placeholder: 'Legal name of the client organisation' });
  return h('div', { class: 'stack' },
    h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('div', null, h('h2', { text: 'Client organisations' }), h('p', { text: 'Client users belong to exactly one organisation and cannot see any other.' })),
      h('a', { class: 'btn btn-primary btn-sm', href: '#/admin/import-orgs', text: 'Import organisations' })),
      h('div', { class: 'list-plain' }, state.orgs.map((o) => h('div', null, h('span', { text: o.name }), h('span', { class: 'small muted', text: `ID ${o.id}` }))))),
    h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', { text: 'Add an organisation' })),
      h('div', { class: 'row' }, name, h('button', { class: 'btn btn-primary', text: 'Add', onclick: async () => {
        try { await api('POST', '/api/orgs', { name: name.value.trim() }); toast('Organisation added.'); await loadReference(); route(); } catch (err) { toast(err.message, 'error'); }
      } }))));
}

export async function adminTemplates() {
  const res = await api('GET', '/api/templates');
  state.templates = res.items;
  return h('div', { class: 'stack' }, res.items.map((t) => {
    const subj = h('input', { type: 'text', value: t.subject, 'aria-label': `Subject for ${t.name}` });
    const body = h('textarea', { rows: 6, 'aria-label': `Body for ${t.name}` });
    body.value = t.body;
    return h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', { text: t.name }),
      h('span', { class: 'small muted', text: 'Placeholders: {{client_name}} {{issue_key}} {{issue_title}} {{client_ref}} {{sender_name}} {{target_date}}' })),
    h('div', { class: 'field' }, h('label', { text: 'Subject' }), subj), h('div', { class: 'field' }, h('label', { text: 'Body' }), body),
    h('div', { class: 'form-actions' }, h('button', { class: 'btn btn-primary btn-sm', text: 'Save template', onclick: async () => {
      try { await api('PUT', `/api/templates/${t.id}`, { name: t.name, subject: subj.value, body: body.value }); toast('Template saved.'); }
      catch (err) { toast(err.message, 'error'); }
    } })));
  }));
}

export async function adminAudit() {
  const res = await api('GET', '/api/audit?limit=300');
  return h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('div', null, h('h2', { text: 'Audit log' }), h('p', { text: 'Every change, sign-in and download, with the verified user who made it. Most recent first.' }))),
    h('div', { class: 'table-wrap', style: null }, h('table', null,
      h('thead', null, h('tr', null, h('th', { text: 'When' }), h('th', { text: 'Who' }), h('th', { text: 'Action' }), h('th', { text: 'Item' }), h('th', { text: 'Detail' }))),
      h('tbody', null, res.items.map((a) => h('tr', null,
        h('td', { class: 'small', text: fmtDateTime(a.at) }), h('td', { text: a.actor }),
        h('td', { class: 'mono', text: a.action }), h('td', { text: a.issueKey || a.entity + (a.entityId ? ' ' + a.entityId : '') }),
        h('td', { class: 'small muted', text: a.detail ? JSON.stringify(a.detail).slice(0, 140) : '' })))))));
}
