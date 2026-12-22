// Administrator configuration. The scope decides what is being changed: the tenant defaults, or one organisation.
// The banner above the lists always names the scope. Lists are searched and paged on the server (25, 50 or 100 rows).
// Rules: services/config-resolution.js and services/config-overrides.js; permissions: auth/configuration-access.js.
import { api } from '../http/client.js';
import { h } from '../components/dom.js';
import { renderRecords } from './config/records.js';
import { renderTeams } from './config/teams.js';
import { badge, keepFocus, pageSizeSelect, pager, queryOf, scopeBanner, searchBox } from './config/shared.js';

const TABS = [['products', 'Products'], ['categories', 'Categories'], ['subcategories', 'Subcategories'], ['teams', 'Teams']];
const view = { tab: 'products', scope: { orgId: null, name: null }, orgs: { q: '', page: 1, pageSize: 25, searching: false } };

export async function adminConfiguration() {
  const root = h('div', { class: 'stack config-screen' });

  const goToScope = (orgId, name) => {
    view.scope = orgId == null ? { orgId: null, name: null } : { orgId, name: name || `organisation ${orgId}` };
    return draw();
  };

  const draw = async () => {
    const tabs = h('div', { class: 'config-tabs', role: 'tablist', 'aria-label': 'Configuration sections' }, TABS.map(([id, label]) => h('button', {
      class: 'config-tab', role: 'tab', 'aria-selected': String(view.tab === id), text: label,
      onclick: () => { view.tab = id; draw(); },
    })));
    const content = h('div', { class: 'config-body', role: 'tabpanel' });
    root.replaceChildren(scopeCard(goToScope), scopeBanner(view.scope), tabs, content);
    const ctx = { scope: view.scope, goToScope, redraw: draw };
    try {
      if (view.tab === 'teams') await renderTeams(content, ctx);
      else await renderRecords(content, { ...ctx, kind: view.tab });
    } catch (err) {
      content.replaceChildren(h('p', { class: 'error', text: err.message }));
    }
  };

  await draw();
  return root;
}

function scopeCard(goToScope) {
  return h('section', { class: 'card' },
    h('div', { class: 'card-head' }, h('div', null,
      h('h2', { text: 'Scope' }),
      h('p', { text: 'Change the tenant defaults, or one organisation. An organisation change never alters the defaults or other organisations.' }))),
    h('div', { class: 'config-tools' }, h('button', {
      class: view.scope.orgId == null ? 'btn btn-primary btn-sm' : 'btn btn-sm',
      text: 'Tenant defaults', 'aria-pressed': String(view.scope.orgId == null), onclick: () => goToScope(null),
    })),
    orgPicker(goToScope));
}

// Organisations of the tenant, searchable and paged, with how many settings each one changes.
function orgPicker(goToScope) {
  const o = view.orgs;
  const slot = h('div', { class: 'config-orgs' }, h('p', { class: 'hint', text: 'Loading organisations…' }));
  const load = async () => {
    const wasSearching = o.searching;
    o.searching = false;
    const res = await api('GET', `/api/config/organisations?${queryOf({ q: o.q, page: o.page, pageSize: o.pageSize })}`);
    const search = searchBox(o.q, (q) => { o.q = q; o.page = 1; o.searching = true; load(); }, 'Search organisations by name');
    const rows = res.items.map((org) => h('tr', null,
      h('td', { text: org.name }),
      h('td', { text: `${org.overrideCount} changed` }),
      h('td', null, view.scope.orgId === org.id
        ? badge('Selected', 'ok')
        : h('button', { class: 'btn btn-sm', text: 'Configure', onclick: () => goToScope(org.id, org.name) }))));
    slot.replaceChildren(
      h('h3', { text: 'Organisations' }),
      h('div', { class: 'config-tools' }, search, pageSizeSelect(o.pageSize, (n) => { o.pageSize = n; o.page = 1; load(); })),
      rows.length
        ? h('div', { class: 'table-wrap' }, h('table', null,
          h('thead', null, h('tr', null, h('th', { text: 'Organisation' }), h('th', { text: 'Changed here' }), h('th', { text: 'Scope' }))),
          h('tbody', null, rows)))
        : h('p', { class: 'hint', text: 'No organisations match.' }),
      pager(res, (page) => { o.page = page; load(); }));
    keepFocus(search, wasSearching);
  };
  load().catch((err) => slot.replaceChildren(h('p', { class: 'error', text: err.message })));
  return slot;
}
