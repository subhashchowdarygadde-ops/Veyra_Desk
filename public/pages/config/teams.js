// Teams: searchable, paged list. In an organisation scope a team can be made available or unavailable for that
// organisation only. Membership is shared across the tenant, so people are added and removed from tenant defaults.
import { api } from '../../http/client.js';
import { loadReference } from '../../app/shell.js';
import { h } from '../../components/dom.js';
import { toast } from '../../components/feedback.js';
import { act, badge, keepFocus, pageSizeSelect, pager, queryOf, searchBox, selectField } from './shared.js';

const state = { q: '', status: 'all', pageSize: 25, page: 1, open: null, scope: undefined };

// ctx: { scope: {orgId, name}, redraw() }
export async function renderTeams(container, ctx) {
  const { scope } = ctx;
  const tenant = scope.orgId == null;
  if (state.scope !== scope.orgId) Object.assign(state, { q: '', status: 'all', page: 1, open: null, scope: scope.orgId });
  const list = await api('GET', `/api/config/lists/teams?${queryOf({
    q: state.q, status: state.status, pageSize: state.pageSize, page: state.page, orgId: scope.orgId,
  })}`);
  const redraw = () => renderTeams(container, ctx);
  const wasSearching = state.searching;
  state.searching = false;
  const search = searchBox(state.q, (q) => { state.q = q; state.page = 1; state.searching = true; redraw(); }, 'Search teams by name');

  const restore = !tenant && list.restricted ? h('div', { class: 'config-panel' },
    h('p', { text: `${scope.name} can only use the teams ticked below. Restore the tenant default to make every active team available again.` }),
    h('button', { class: 'btn btn-sm', text: 'Restore tenant default availability', onclick: () => {
      if (!confirm(`Restore the tenant default team availability for ${scope.name}? Only its own team setting is removed. Tickets are not changed.`)) return;
      return act('Team availability restored.', () => api('POST', `/api/config/organisations/${scope.orgId}/team-availability/restore`, { confirm: true }), redraw);
    } })) : null;

  const create = tenant ? createTeam(redraw) : null;
  const tools = h('div', { class: 'config-tools' },
    search,
    selectField('Status', [['all', 'All'], ['active', 'Active'], ['inactive', 'Deactivated']], state.status, (v) => { state.status = v; state.page = 1; redraw(); }),
    pageSizeSelect(state.pageSize, (n) => { state.pageSize = n; state.page = 1; redraw(); }));

  let body;
  if (!list.items.length) {
    body = h('p', { class: 'hint', text: state.q || state.status !== 'all' ? 'No teams match. Clear the search or change the filter.' : 'No teams yet. Teams own tickets. Add one above.' });
  } else {
    body = h('div', { class: 'table-wrap' }, h('table', null,
      h('thead', null, h('tr', null,
        h('th', { text: 'Name' }), h('th', { text: 'Status' }), h('th', { text: 'Members' }),
        h('th', { text: tenant ? 'Availability' : `Available to ${scope.name}` }), h('th', { text: 'Actions' }))),
      h('tbody', null, list.items.map((t) => teamRow(t, ctx, redraw)))));
  }

  container.replaceChildren(
    h('p', { class: 'hint', text: 'Teams own tickets. A team with open tickets cannot be deactivated until those tickets are reassigned. A person belongs to a team explicitly; a role never grants it.' }),
    restore,
    create,
    tools,
    body,
    list.items.length ? pager(list, (page) => { state.page = page; redraw(); }) : null);
  keepFocus(search, wasSearching);
}

function createTeam(redraw) {
  const name = h('input', { type: 'text', 'aria-label': 'New team name', placeholder: 'Team name', maxlength: 80 });
  return h('div', { class: 'config-create' },
    h('div', { class: 'field' }, h('label', { text: 'Team name' }), name),
    h('button', { class: 'btn btn-primary btn-sm', text: 'Add team', onclick: () => act('Team added.', () => api('POST', '/api/config/teams', { name: name.value.trim() }), async () => {
      name.value = '';
      await loadReference();
      await redraw();
    }) }));
}

function teamRow(t, ctx, redraw) {
  const { scope } = ctx;
  const tenant = scope.orgId == null;
  const nameInput = h('input', { type: 'text', value: t.name, maxlength: 80, 'aria-label': `Name of ${t.name}`, disabled: !tenant });
  const rename = tenant ? h('button', { class: 'btn btn-sm', text: 'Save name', onclick: () => {
    const next = nameInput.value.trim();
    if (next === t.name) return toast('No change to save.');
    return act('Team renamed.', () => api('PATCH', `/api/config/teams/${t.id}`, { name: next }), async () => { await loadReference(); await redraw(); });
  } }) : null;
  const toggle = tenant ? h('button', { class: 'btn btn-sm', text: t.active ? 'Deactivate' : 'Reactivate', onclick: () => {
    if (t.active && !confirm(`Deactivate "${t.name}"? It cannot take new tickets. Existing tickets keep it.`)) return;
    return act(t.active ? 'Team deactivated.' : 'Team reactivated.', () => api('PATCH', `/api/config/teams/${t.id}`, { active: !t.active }), async () => { await loadReference(); await redraw(); });
  } }) : null;
  const available = tenant
    ? h('span', { class: 'hint', text: 'Tenant default' })
    : h('button', { class: 'btn btn-sm', 'aria-pressed': String(!!t.available), text: t.available ? 'Available' : 'Not available', onclick: () =>
      act(t.available ? 'Team switched off for this organisation.' : 'Team switched on for this organisation.',
        () => api('PUT', `/api/config/organisations/${scope.orgId}/teams/${t.id}`, { available: !t.available }), redraw) });
  const members = h('button', { class: 'btn btn-sm', text: `Members (${t.members})`, 'aria-expanded': String(state.open === t.id), onclick: () => {
    state.open = state.open === t.id ? null : t.id;
    redraw();
  } });
  const rows = [h('tr', null,
    h('td', null, h('div', { class: 'row' }, nameInput, rename)),
    h('td', null, h('div', { class: 'config-badges' }, t.active ? badge('Active', 'ok') : badge('Deactivated', 'off'),
      !tenant && t.overridden && t.overridden.available ? badge('Restricted here', 'override') : null)),
    h('td', { text: String(t.members) }),
    h('td', null, available),
    h('td', null, h('div', { class: 'config-actions' }, toggle, members)))];
  if (state.open === t.id) rows.push(h('tr', { class: 'config-detail' }, h('td', { colspan: 5 }, membersPanel(t, ctx))));
  return rows;
}

// One team's members: searchable and paged. Adding and removing is tenant-level, so it is offered in tenant defaults.
function membersPanel(team, ctx) {
  const tenant = ctx.scope.orgId == null;
  const p = { q: '', page: 1, pageSize: 25 };
  const panel = h('div', { class: 'config-panel' });
  const load = async () => {
    const res = await api('GET', `/api/config/teams/${team.id}/members?${queryOf({ q: p.q, page: p.page, pageSize: p.pageSize })}`);
    const search = searchBox(p.q, (q) => { p.q = q; p.page = 1; load(); }, `Search members of ${team.name}`);
    panel.replaceChildren(
      h('h4', { text: `Members of ${team.name}` }),
      tenant ? null : h('p', { class: 'hint', text: 'Membership applies across the whole workspace. Change it from tenant defaults.' }),
      h('div', { class: 'config-tools' }, search, pageSizeSelect(p.pageSize, (n) => { p.pageSize = n; p.page = 1; load(); })),
      res.items.length ? h('ul', { class: 'config-offers' }, res.items.map((m) => h('li', { class: 'config-offer' },
        h('span', { text: `${m.name} (${m.username})` }),
        h('div', { class: 'config-badges' }, m.isPrimary ? badge('Primary', 'ok') : null,
          tenant ? h('button', { class: 'btn btn-sm', text: 'Remove', onclick: () => {
            if (!confirm(`Remove ${m.name} from ${team.name}?`)) return;
            return act('Member removed.', () => api('DELETE', `/api/config/teams/${team.id}/members/${m.userId}`), load);
          } }) : null)))) : h('p', { class: 'hint', text: 'No members match.' }),
      pager(res, (page) => { p.page = page; load(); }),
      tenant ? addMember(team, load) : null);
    keepFocus(search, false);
  };
  load().catch((err) => panel.replaceChildren(h('p', { class: 'error', text: err.message })));
  return panel;
}

// Find a person by name or username, then add them. Clients are not shown: they cannot be team members.
function addMember(team, reload) {
  const results = h('ul', { class: 'config-offers' });
  const query = h('input', { type: 'search', 'aria-label': 'Find a person to add', placeholder: 'Find a person by name', maxlength: 100 });
  let timer;
  query.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const q = query.value.trim();
      if (!q) return results.replaceChildren();
      const found = await api('GET', `/api/admin/users?${queryOf({ q, pageSize: 10 })}`);
      const people = (found.items || []).filter((u) => u.role !== 'client' && u.active);
      results.replaceChildren(...(people.length ? people : [null]).map((u) => (u
        ? h('li', { class: 'config-offer' }, h('span', { text: `${u.fullName} (${u.username})` }),
          h('button', { class: 'btn btn-sm', text: 'Add to team', onclick: () => act('Member added.', () => api('POST', `/api/config/teams/${team.id}/members`, { userId: u.id, primary: false, reason: '' }), async () => {
            query.value = '';
            results.replaceChildren();
            await reload();
          }) }))
        : h('li', { class: 'hint', text: 'No one matches, or the match cannot be a team member.' }))));
    }, 250);
  });
  return h('div', { class: 'config-add' }, h('h4', { text: 'Add a person' }), query, results);
}
