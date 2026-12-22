import { api } from '../http/client.js';
import { $, h, setMain } from '../components/dom.js';
import { statusPill } from '../components/status.js';
import { ago, fmtDate, fmtDateTime, initials } from '../lib/format.js';
import { state } from '../state/store.js';

// Client home, ticket cards and progress tracker.

// ---------- client home, ticket cards and progress ----------
// Ticket card used by the client home and the client ticket list.
export const ticketCard = (i) => h('a', { class: 'ticket-card', href: '#/issues/' + i.key },
  h('div', { class: 'tc-top' }, h('span', { class: 'id', text: i.key }), statusPill(i.status)),
  h('div', { class: 'tc-title', text: i.title }),
  h('div', { class: 'tc-sub', text: `${i.product} · ${i.category}` }),
  h('div', { class: 'tc-foot' },
    i.status === 'Awaiting Client' ? h('span', { class: 'pill client', text: 'Reply needed' }) : null,
    h('span', { text: `Updated ${ago(i.updatedAt)}` }),
    i.targetDate ? h('span', { class: i.overdue ? 'overdue-text' : '', text: `Target ${fmtDate(i.targetDate)}` }) : null));

export async function viewClientHome(main, token) {
  const [home, waiting] = await Promise.all([
    api('GET', '/api/client/home'),
    api('GET', '/api/issues?group=waiting_client&pageSize=5'),
  ]);
  if (token !== state.routeToken) return;
  const c = home.counts;
  const tile = (label, value, href, tone = '') => h('a', { class: `tile ${tone}`, href }, h('span', { class: 'value', text: String(value) }), h('span', { class: 'label', text: label }));
  const contacts = home.supportTeam.length
    ? h('ul', { class: 'plain-list' }, home.supportTeam.map((p) => h('li', null,
      h('span', { class: 'avatar', 'aria-hidden': 'true', text: initials(p.name) }),
      h('span', null, h('strong', { text: p.name }), h('br', null), h('span', { class: 'small muted', text: `${p.roleLabel} · ${p.tickets} of your requests` })))))
    : h('div', { class: 'empty', text: 'A support contact will appear here once one is assigned to your requests.' });
  const appr = home.appreciations.length
    ? h('ul', { class: 'plain-list' }, home.appreciations.map((a) => h('li', null,
      h('span', { class: 'appr-star', 'aria-hidden': 'true', text: '★' }),
      h('span', null, h('strong', { text: a.employeeName }), ` · ${a.categoryName}`, h('br', null),
        h('span', { class: 'small muted', text: a.message || 'No message' }), h('br', null),
        h('a', { class: 'small', href: '#/issues/' + a.issue.key, text: `${a.issue.key} · ${a.issue.title}` })))))
    : h('div', { class: 'empty', text: 'Appreciations for our team will appear here after your requests are solved.' });
  setMain(main, token,
    h('div', { class: 'page-head' },
      h('div', null, h('h1', { text: `Welcome back, ${home.user.firstName}` }), h('p', { text: `${home.organisation} · support overview` })),
      h('a', { class: 'btn btn-primary', href: '#/new', text: '+ Raise a request' })),
    h('div', { class: 'tiles' },
      tile('All requests', c.total, '#/issues'),
      tile('Open', c.open, '#/issues?group=open'),
      tile('Waiting for your reply', c.awaitingYou, '#/issues?group=waiting_client', c.awaitingYou ? 'warn' : ''),
      tile('Being investigated', c.investigating, '#/issues?group=in_progress'),
      tile('Resolved or closed', c.resolved, '#/issues?group=done')),
    h('section', { class: 'card' },
      h('div', { class: 'card-head' }, h('div', null, h('h2', { text: 'Needs your response' }), h('p', { text: 'Our team is waiting for information or confirmation from you.' }))),
      waiting.items.length
        ? h('div', { class: 'ticket-cards' }, waiting.items.map(ticketCard))
        : h('div', { class: 'empty', text: 'Nothing is waiting on you right now.' })),
    h('div', { class: 'home-grid' },
      h('section', { class: 'card' },
        h('div', { class: 'card-head' }, h('div', null, h('h2', { text: 'Recent updates' }), h('p', { text: 'Your most recently changed requests.' }))),
        home.recent.length ? h('div', { class: 'ticket-cards' }, home.recent.map(ticketCard)) : h('div', { class: 'empty', text: 'No requests yet. Raise one when something needs attention.' })),
      h('div', { class: 'stack' },
        h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', { text: 'Your support team' })), contacts),
        h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', { text: 'Appreciations' })), appr))));
}

// Progress is derived only from recorded status changes and the report date.
export const RANK = { New: 0, Acknowledged: 1, 'Under Investigation': 2, 'Awaiting Internal Team': 2, 'Awaiting Product Team': 2, 'Awaiting Client': 2, 'Solution Provided': 3, Monitoring: 3, Resolved: 4, Closed: 5 };
export const PROGRESS_STEPS = [['Submitted', 0], ['Acknowledged', 1], ['In progress', 2], ['Solved', 3], ['Closed', 5]];
export function progressTracker(data) {
  const i = data.issue;
  const hist = (data.statusHistory || []).map((e) => ({ rank: RANK[e.to] ?? -1, at: e.at }));
  const currentRank = RANK[i.status] ?? 0;
  const steps = PROGRESS_STEPS.map(([label, min]) => {
    const hit = hist.find((e) => e.rank >= min);
    const reached = currentRank >= min || !!hit;
    const at = min === 0 ? (i.reportedAt || i.createdAt) : hit ? hit.at : null;
    return { label, reached, at };
  });
  // A solved ticket stays on the Solved step until it is closed, so the client sees what is still pending.
  const awaitingClosure = currentRank >= 3 && currentRank < 5;
  const cur = awaitingClosure ? 3 : steps.findIndex((s) => !s.reached);
  return h('section', { class: 'card', id: 'progress', 'aria-label': 'Progress' },
    h('div', { class: 'card-head' }, h('div', null, h('h2', { text: 'Progress' }), h('p', { text: 'Dates come from recorded status changes. A step without a date has none on record.' }))),
    h('ol', { class: 'progress' }, steps.map((s, idx) => {
      const st = idx === cur ? 'current' : s.reached ? 'done' : 'todo';
      const dated = s.at ? fmtDateTime(s.at) : 'Date not recorded';
      let note;
      if (idx === cur && awaitingClosure) {
        note = (s.at ? dated + ' · ' : '') + (i.clientConfirmedAt ? 'You confirmed this works' : 'Waiting for your confirmation');
      } else if (idx === cur) {
        note = i.status === 'Awaiting Client' ? 'Waiting for your reply' : 'Current step';
      } else {
        note = s.reached ? dated : 'Not yet';
      }
      return h('li', { class: `pstep ${st}`, 'aria-current': idx === cur ? 'step' : null },
        h('span', { class: 'pdot', 'aria-hidden': 'true', text: s.reached ? '✓' : '' }),
        h('div', null, h('div', { class: 'plabel', text: s.label }), h('div', { class: 'small muted', text: note })));
    })));
}
