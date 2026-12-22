import { api } from '../http/client.js';
import { h } from '../components/dom.js';
import { showOnce, toast } from '../components/feedback.js';
import { fmtDateTime } from '../lib/format.js';

// Administrator's view of invitation links, kept apart from active accounts so pending people are easy to find.
const FILTERS = [['all', 'All'], ['pending', 'Pending'], ['expired', 'Expired'], ['accepted', 'Accepted'], ['revoked', 'Revoked']];
const PILL = { pending: ['Pending', 'waiting'], expired: ['Expired', 'closed'], accepted: ['Accepted', 'done'], revoked: ['Revoked', 'closed'] };

// The full link as the person will open it: the address of this app plus the invitation fragment.
export const fullLink = (inviteUrl) => `${location.origin}${location.pathname}${inviteUrl}`;

// Shows the outcome of creating or resending an invitation. The link is shown only when it was not emailed.
export function announceInvitation(res, name, email) {
  const delivery = res.delivery || { status: 'not_configured' };
  if (delivery.status === 'sent') {
    toast(`Invitation emailed to ${email}.`);
  } else if (res.inviteUrl) {
    const why = delivery.status === 'failed' ? `The email could not be sent (${delivery.reason || 'unknown reason'}). Send this link to ${name} yourself.` : `Send this link to ${name}.`;
    showOnce('Invitation link', `${why} It opens once, works for 7 days and is shown only now.`, fullLink(res.inviteUrl));
  } else {
    toast('Invitation created.');
  }
}

const DELIVERY_TEXT = {
  sent: 'Emailed', delivered: 'Delivered', delayed: 'Delivery delayed', bounced: 'Bounced', complained: 'Marked as spam',
  failed: 'Not emailed', not_sent: 'Link only', not_configured: 'Link only',
};

export async function adminInvitations() {
  const summary = h('p', { class: 'hint', role: 'status' });
  const list = h('div');
  const select = h('select', { 'aria-label': 'Filter invitations by status', onchange: (e) => load(list, summary, e.currentTarget.value) },
    FILTERS.map(([value, label]) => h('option', { value, text: label })));
  await load(list, summary, 'all');
  return h('section', { class: 'card' },
    h('div', { class: 'card-head' }, h('div', null, h('h2', { text: 'Invitations' }),
      h('p', { text: 'Invitations for new people. A link opens once and works for 7 days. Links are emailed when email is set up; otherwise they are shown once, when created or resent. Accepted invitations stay here as a record.' }))),
    h('div', { class: 'row' }, h('div', { class: 'field' }, h('label', { text: 'Show' }), select), summary),
    list);
}

async function load(list, summary, status) {
  const res = await api('GET', `/api/invitations?status=${encodeURIComponent(status)}`);
  const c = res.counts;
  summary.textContent = `Pending ${c.pending} · Expired ${c.expired} · Accepted ${c.accepted} · Revoked ${c.revoked}`;
  if (!res.items.length) {
    list.replaceChildren(h('div', { class: 'empty' },
      h('p', { text: status === 'all' ? 'No invitations yet.' : `No ${status} invitations.` }),
      h('p', { class: 'hint', text: 'To invite someone, open Users, choose Add a user and select "Send an invitation link". The link appears once and the invitation is listed here.' }),
      h('a', { class: 'btn btn-sm', href: '#/admin/users', text: 'Go to Users' })));
    return;
  }
  list.replaceChildren(h('div', { class: 'table-wrap', style: null }, h('table', null,
    h('thead', null, h('tr', null, h('th', { text: 'Person' }), h('th', { text: 'Status' }), h('th', { text: 'Email' }), h('th', { text: 'Last sent' }), h('th', { text: 'Expires' }), h('th', { text: 'Actions' }))),
    h('tbody', null, res.items.map((inv) => invitationRow(inv, list, summary, status))))));
}

function invitationRow(inv, list, summary, status) {
  const [label, tone] = PILL[inv.status];
  const reload = () => load(list, summary, status);
  const resend = h('button', { class: 'btn btn-sm', text: inv.status === 'revoked' ? 'Reactivate and resend' : 'Resend link', onclick: async () => {
    try {
      const res = await api('POST', `/api/invitations/${inv.id}/resend`);
      announceInvitation(res, inv.fullName, inv.email);
      reload();
    } catch (err) { toast(err.message, 'error'); }
  } });
  const revoke = h('button', { class: 'btn btn-sm', text: 'Revoke', onclick: async () => {
    if (!confirm(`Revoke the invitation for ${inv.fullName}? Their account will be deactivated until you resend.`)) return;
    try { await api('POST', `/api/invitations/${inv.id}/revoke`); toast('Invitation revoked.'); reload(); } catch (err) { toast(err.message, 'error'); }
  } });
  return h('tr', null,
    h('td', null, h('strong', { text: inv.fullName }), h('br'), h('span', { class: 'small muted', text: `${inv.email} · ${inv.roleLabel}` })),
    h('td', null, h('span', { class: `pill ${tone}`, text: label })),
    h('td', { class: 'small nowrap', title: inv.delivery && inv.delivery.reason ? inv.delivery.reason : undefined,
      text: DELIVERY_TEXT[(inv.delivery && inv.delivery.status) || 'not_sent'] || 'Unknown' }),
    h('td', { class: 'small nowrap', text: `${fmtDateTime(inv.sentAt)}${inv.sentCount > 1 ? ` · sent ${inv.sentCount} times` : ''}` }),
    h('td', { class: 'small nowrap', text: inv.status === 'accepted' ? '—' : fmtDateTime(inv.expiresAt) }),
    h('td', null, h('div', { class: 'row' }, inv.status === 'accepted' ? h('span', { class: 'small muted', text: 'Password set' }) : null,
      inv.status === 'accepted' ? null : resend, inv.status === 'pending' || inv.status === 'expired' ? revoke : null)));
}
