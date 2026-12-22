import { api } from '../http/client.js';
import { $, h, setMain } from '../components/dom.js';
import { toast } from '../components/feedback.js';
import { fmtDate } from '../lib/format.js';

// Pending actions.

// ---------- pending ----------
export async function viewPending(main, token) {
  const mine = { value: false };
  const wrap = h('div', null);
  const draw = async () => {
    const d = await api('GET', `/api/pending?mine=${mine.value ? 1 : 0}`);
    const issueLink = (x) => h('a', { href: '#/issues/' + x.key, text: x.key });
    const actionRow = (a) => h('div', null,
      h('span', null, h('strong', { text: a.body }), h('br'), h('span', { class: 'small muted', text: `${a.issue.key} · ${a.issue.title} · ${a.issue.orgName}` })),
      h('button', { class: 'btn btn-sm', text: 'Done', onclick: async () => {
        try { await api('PATCH', `/api/comments/${a.id}`, { done: true }); toast('Action marked done.'); draw(); } catch (err) { toast(err.message, 'error'); }
      } }));
    const issueRow = (x, extra) => h('div', null,
      h('span', null, issueLink(x), ' ', x.title, h('br'), h('span', { class: 'small muted', text: `${x.orgName}${x.assignee ? ' · ' + x.assignee : ''}` })),
      h('span', { class: 'small muted', text: extra }));
    const section = (title, desc, items, render) => h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('div', null, h('h2', { text: `${title} (${items.length})` }), h('p', { text: desc }))),
      items.length ? h('div', { class: 'list-plain' }, items.map(render)) : h('p', { class: 'small muted', text: 'Nothing here.' }));
    wrap.replaceChildren(
      h('div', { class: 'row', style: null }, h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: mine.value, onchange: (e) => { mine.value = e.currentTarget.checked; draw(); } }), 'Only my items')),
      h('div', { class: 'pending-grid', style: null },
        section('Open action items', 'Commitments made in internal notes or to clients.', d.openActions, actionRow),
        section('Waiting for client reply', 'Oldest first. Send a follow-up when this passes 3 days.', d.awaitingClient, (x) => issueRow(x, `${x.daysWaiting} day${x.daysWaiting === 1 ? '' : 's'}`)),
        section('Overdue', 'Past the target resolution date.', d.overdue, (x) => issueRow(x, `Target ${fmtDate(x.targetDate)}`)),
        section('Due in the next 3 days', 'Target dates approaching.', d.dueSoon, (x) => issueRow(x, `Target ${fmtDate(x.targetDate)}`)),
        section('SLA breached', 'Open issues past their resolution target for the priority.', d.breached, (x) => issueRow(x, x.priority))));
  };
  setMain(main, token,
    h('div', { class: 'page-head' }, h('div', null, h('h1', { text: 'Pending actions' }), h('p', { text: 'Everything that needs a next step, in one place.' }))),
    wrap);
  await draw();
}
