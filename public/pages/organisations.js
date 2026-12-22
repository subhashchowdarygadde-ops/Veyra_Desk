import { api } from '../http/client.js';
import { route } from '../app/routing.js';
import { h, setMain } from '../components/dom.js';
import { errorBox } from '../components/feedback.js';
import { orgPicker } from '../components/org-picker.js';
import { overduePill, priorityChip, statusPill } from '../components/status.js';
import { ago, initials } from '../lib/format.js';
import { getLastOrg, getPinned, getRecent, togglePinned } from '../lib/org-memory.js';
import { isAdmin, state } from '../state/store.js';

// Organisation workspace: a searchable selector at the top, then one organisation's sections.

// ---------- organisations ----------
export const SOLVED_STATUSES = ['Solution Provided', 'Resolved', 'Closed'];

export function nextResponsible(i) {
  if (i.status === 'Awaiting Client') return 'Client';
  if (i.status === 'Closed' || i.status === 'Resolved') return 'Nobody (closed)';
  if (i.status === 'Awaiting Product Team') return 'Product team';
  if (i.status === 'Awaiting Internal Team') return 'Internal team';
  return i.assignee ? i.assignee.name : 'Support queue';
}

const SECTIONS = [
  ['overview', 'Overview', false],
  ['tickets', 'Tickets', false],
  ['contacts', 'Contacts', false],
  ['communication', 'Communication', false],
  ['settings', 'Settings', true],
];

const orgHref = (id, section = 'overview') => `#/orgs/${id}${section === 'overview' ? '' : '/' + section}`;

// Landing page of the Organisations item: the selector, plus organisations opened before.
export async function viewOrganisations(main, token) {
  const ids = [...new Set([...getPinned(), ...getRecent(), ...(getLastOrg() ? [getLastOrg()] : [])])];
  const known = ids.length ? await api('GET', `/api/organisations/picker?ids=${ids.join(',')}`, undefined, { quiet: true }) : { items: [] };
  if (token !== state.routeToken) return;
  const last = getLastOrg();
  const lastOrg = known.items.find((o) => o.id === last);
  const pinned = getPinned();
  const recentOrgs = known.items.filter((o) => o.id !== last || !lastOrg);
  setMain(main, token,
    h('div', { class: 'page-head' }, h('div', null,
      h('h1', { text: 'Organisation Workspace' }),
      h('p', { text: 'Choose an organisation to see its overview, tickets, contacts and communication. You see only the organisations you are authorised to support.' }))),
    h('div', { class: 'org-switch' }, orgPicker({ onSelect: (org) => { location.hash = orgHref(org.id); } })),
    lastOrg ? h('a', { class: 'org-continue card', href: orgHref(lastOrg.id) },
      h('span', { class: 'small muted', text: 'Continue with the organisation you opened last' }),
      h('span', { class: 'row' }, h('span', { class: 'org-mark', 'aria-hidden': 'true', text: initials(lastOrg.name) }), h('strong', { text: lastOrg.name }))) : null,
    recentOrgs.length
      ? h('section', { class: 'org-recent', 'aria-label': 'Pinned and recently opened organisations' },
        h('h2', { class: 'section-title', text: pinned.length ? 'Pinned and recent' : 'Recently opened' }),
        h('div', { class: 'org-grid' }, recentOrgs.map((o) => h('a', { class: 'org-card', href: orgHref(o.id) },
          h('span', { class: 'org-mark', 'aria-hidden': 'true', text: initials(o.name) }),
          h('span', { class: 'org-name', text: o.name }),
          pinned.includes(o.id) ? h('span', { class: 'small muted', text: 'Pinned' }) : null))))
      : h('div', { class: 'empty', text: 'Search above to find an organisation. Organisations you open appear here.' }));
}

export async function viewOrgWorkspace(main, token, id, section = 'overview') {
  const s = await api('GET', `/api/organisations/${encodeURIComponent(id)}/summary`);
  if (token !== state.routeToken) return;
  const orgId = s.organisation.id;
  const current = SECTIONS.some(([key, , adminOnly]) => key === section && (!adminOnly || isAdmin())) ? section : 'overview';
  const isPinned = getPinned().includes(orgId);
  const tabs = SECTIONS.filter(([, , adminOnly]) => !adminOnly || isAdmin()).map(([key, label]) => h('a', {
    href: orgHref(orgId, key), role: 'tab', 'aria-selected': String(key === current), class: 'btn btn-sm', text: label,
  }));
  let body;
  try {
    body = await sectionBody(current, s);
  } catch (err) {
    body = errorBox(err);
  }
  if (token !== state.routeToken) return;
  const pinButton = h('button', {
    type: 'button', class: 'btn', 'aria-pressed': String(isPinned),
    text: isPinned ? 'Unpin' : 'Pin',
    onclick: () => { togglePinned(orgId); route(); },
  });
  setMain(main, token,
    h('div', { class: 'org-switch' }, orgPicker({
      currentId: orgId,
      currentName: s.organisation.name,
      // Keep the section the user is on when switching organisations.
      onSelect: (org) => { location.hash = orgHref(org.id, current); },
    })),
    h('div', { class: 'page-head' }, h('div', null,
      h('h1', { text: s.organisation.name }),
      h('p', { text: `Ticket workspace · average resolution ${s.avgResolutionDays === null ? 'not yet known' : s.avgResolutionDays + ' days'}` })),
    h('div', { class: 'row' }, pinButton, h('a', { class: 'btn btn-primary', href: `#/new?client=${orgId}`, text: '+ New issue' }))),
    h('div', { class: 'segmented org-tabs', role: 'tablist', 'aria-label': 'Organisation sections' }, tabs),
    body);
}

async function sectionBody(section, s) {
  const id = s.organisation.id;
  if (section === 'tickets') return ticketsBody(id);
  if (section === 'contacts') return contactsBody(id);
  if (section === 'communication') return communicationBody(id);
  if (section === 'settings') return settingsBody(s.organisation, (await api('GET', `/api/organisations/${id}/details`)).items);
  return overviewBody(s);
}

function overviewBody(s) {
  const c = s.counts;
  const id = s.organisation.id;
  const ws = `#/issues?client=${id}`;
  const tile = (label, value, href, tone = '') => {
    const inner = [h('span', { class: 'value', text: String(value) }), h('span', { class: 'label', text: label })];
    return href ? h('a', { class: `tile ${tone}`, href }, ...inner) : h('div', { class: `tile ${tone}` }, ...inner);
  };
  const maxAge = Math.max(1, ...s.ageing.map((a) => a.count));
  const bar = (label, count, max) => h('div', { class: 'hbar' },
    h('span', { class: 'hbar-label', text: label }),
    h('span', { class: 'hbar-track' }, h('span', { class: 'hbar-fill', style: `width:${Math.round((count / max) * 100)}%` })),
    h('span', { class: 'hbar-value', text: String(count) }));
  const issueRow = (r) => h('a', { class: 'mini-row', href: '#/issues/' + r.key },
    h('span', { class: 'mono small', text: r.key }),
    h('span', { class: 'mini-title', text: r.title }),
    statusPill(r.status),
    r.overdue ? overduePill() : null,
    h('span', { class: 'small muted', text: r.assignee || 'Unassigned' }));
  const maxLoad = Math.max(1, ...s.workload.map((w) => w.open));
  return h('div', null,
    h('div', { class: 'tiles' },
      tile('Total', c.total, ws),
      tile('Open', c.open, `${ws}&status=open`),
      tile('In progress', c.inProgress, `${ws}&group=in_progress`),
      tile('Waiting for client', c.waitingClient, `${ws}&group=waiting_client`),
      tile('Waiting for internal team', c.waitingInternal, `${ws}&group=waiting_internal`),
      tile('Resolved', c.resolved, `${ws}&group=resolved`),
      tile('Closed', c.closed, `${ws}&group=closed`),
      tile('Overdue', c.overdue, `${ws}&overdue=1`, c.overdue ? 'tile-alert' : ''),
      tile('Escalated to product', c.escalated, null)),
    h('div', { class: 'grid-2' },
      h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('div', null, h('h2', { text: 'Ticket ageing' }), h('p', { text: 'Open tickets by days since they were reported' }))),
        h('div', { class: 'hbars' }, s.ageing.map((a) => bar(a.label, a.count, maxAge)))),
      h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('div', null, h('h2', { text: 'Workload' }), h('p', { text: 'Open tickets by assignee' }))),
        s.workload.length
          ? h('div', { class: 'hbars' }, s.workload.map((w) => bar(w.name, w.open, maxLoad)))
          : h('p', { class: 'small muted', text: 'No open tickets.' }))),
    h('div', { class: 'grid-2' },
      h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('div', null, h('h2', { text: 'Priority tickets' }), h('p', { text: 'Open critical and high priority issues' }))),
        s.priority.length ? h('div', { class: 'mini-list' }, s.priority.map(issueRow)) : h('p', { class: 'small muted', text: 'No open critical or high priority tickets.' })),
      h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('div', null, h('h2', { text: 'Recent activity' }), h('p', { text: 'Most recently updated tickets' }))),
        s.recent.length ? h('div', { class: 'mini-list' }, s.recent.map(issueRow)) : h('p', { class: 'small muted', text: 'No tickets yet.' }))));
}

async function ticketsBody(id) {
  const res = await api('GET', `/api/issues?client=${id}&pageSize=50&sort=updated`);
  const more = res.total > res.items.length ? h('p', { class: 'small muted', text: `Showing the latest ${res.items.length} of ${res.total} tickets.` }) : null;
  const all = h('a', { class: 'btn btn-sm', href: `#/issues?client=${id}`, text: 'Open the full ticket list' });
  if (!res.items.length) return h('div', null, h('div', { class: 'row' }, all), h('div', { class: 'empty', text: 'No tickets for this organisation yet.' }));
  return h('div', { class: 'stack' },
    h('div', { class: 'row' }, all, more),
    h('div', { class: 'table-wrap' }, h('table', null,
      h('thead', null, h('tr', null, ['Ticket', 'Status', 'Priority', 'Assignee', 'Updated'].map((x) => h('th', { text: x })))),
      h('tbody', null, res.items.map((i) => h('tr', null,
        h('td', null, h('a', { href: '#/issues/' + i.key }, h('span', { class: 'mono small', text: i.key + ' ' }), i.title)),
        h('td', null, statusPill(i.status)),
        h('td', null, priorityChip(i.priority)),
        h('td', { text: i.assignee ? i.assignee.name : 'Unassigned' }),
        h('td', { class: 'small muted', text: ago(i.updatedAt) })))))));

}

async function contactsBody(id) {
  const res = await api('GET', `/api/organisations/${id}/contacts`);
  return h('section', { class: 'card' },
    h('div', { class: 'card-head' }, h('div', null, h('h2', { text: 'Client contacts' }), h('p', { text: 'Client accounts set up for this organisation. Contact details are not shown here.' }))),
    res.items.length
      ? h('div', { class: 'list-plain' }, res.items.map((c) => h('div', null, h('span', { text: c.fullName }), h('span', { class: 'small muted', text: c.active ? 'Active' : 'Inactive' }))))
      : h('p', { class: 'small muted', text: 'No client accounts are set up for this organisation yet.' }));
}

async function communicationBody(id) {
  const res = await api('GET', `/api/conversations?client=${id}`);
  if (!res.items.length) return h('div', { class: 'empty', text: 'No conversations for this organisation yet.' });
  return h('div', { class: 'thread-list' }, res.items.map((i) => h('a', { class: 'thread', href: '#/issues/' + i.key },
    h('div', { class: 'row' }, h('span', { class: 'id', text: i.key }), h('strong', { text: i.title }), h('span', { class: 'spacer' }), statusPill(i.status)),
    h('div', { class: 'small muted', text: i.assignee ? `${i.status} · ${i.assignee.name}` : i.status }),
    h('div', { class: 'last', text: i.lastMessage ? `${i.lastMessage.author}: ${i.lastMessage.body}` : 'No messages yet.' }),
    h('div', { class: 'small muted', text: i.lastMessage ? `Last message ${ago(i.lastMessage.at)}` : '' }))));
}

function settingsBody(org, details) {
  return h('section', { class: 'card' },
    h('div', { class: 'card-head' }, h('div', null, h('h2', { text: 'Organisation settings' }), h('p', { text: 'Visible to administrators only.' }))),
    h('div', { class: 'list-plain' },
      details.map((d) => h('div', null, h('span', { text: d.label }), h('span', { text: d.value || '—' }))),
      h('div', null, h('span', { text: 'Organisation ID' }), h('span', { class: 'mono small', text: String(org.id) }))),
    h('p', { class: 'small muted', text: 'Changing an organisation\'s name or details from here is not supported yet.' }));
}
