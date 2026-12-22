// Products, categories and subcategories: searchable, paged lists with rename, activate, restore, offers and moves.
// Tenant defaults and one organisation's overrides use the same list; the scope decides which API is called.
import { api } from '../../http/client.js';
import { loadReference } from '../../app/shell.js';
import { h } from '../../components/dom.js';
import { toast } from '../../components/feedback.js';
import { act, badge, keepFocus, pageSizeSelect, pager, queryOf, searchBox, selectField, statusBadges } from './shared.js';

const LABEL = { products: 'Product', categories: 'Category', subcategories: 'Subcategory' };
const PLURAL = { products: 'Products', categories: 'Categories', subcategories: 'Subcategories' };
const ENTITY = { products: 'product', categories: 'category', subcategories: 'subcategory' };
const HELP = {
  products: 'Products are what a ticket is about. Each product offers the categories chosen for it.',
  categories: 'Categories classify the issue. A product can only use a category it offers.',
  subcategories: 'Optional detail under one category. A subcategory can be moved, but not while an organisation overrides it.',
};
// The list on the other side of a product-category pair.
const OTHER = {
  products: { kind: 'categories', param: 'forProduct', label: 'Categories offered' },
  categories: { kind: 'products', param: 'forCategory', label: 'Products offering this category' },
};
const CONFIRM_NOTE = 'Tickets keep the names they were raised with.';

// List state per kind, kept while the user moves between tabs.
const states = {};
function stateFor(kind, orgId) {
  const st = states[kind] || (states[kind] = { q: '', status: 'all', pageSize: 25, page: 1, parentId: '', open: null, scope: undefined });
  if (st.scope !== orgId) Object.assign(st, { q: '', status: 'all', page: 1, open: null, scope: orgId });
  return st;
}

// ctx: { kind, scope: {orgId, name}, goToScope(orgId, name), redraw() }
export async function renderRecords(container, ctx) {
  const { kind, scope } = ctx;
  const st = stateFor(kind, scope.orgId);
  const tenant = scope.orgId == null;
  const [list, categories] = await Promise.all([
    api('GET', `/api/config/lists/${kind}?${queryOf({
      q: st.q, status: st.status, pageSize: st.pageSize, page: st.page, orgId: scope.orgId,
      parentId: kind === 'subcategories' ? st.parentId : '',
    })}`),
    kind === 'subcategories' ? api('GET', `/api/config/lists/categories?${queryOf({ pageSize: 100, orgId: scope.orgId })}`) : null,
  ]);
  const redraw = () => renderRecords(container, ctx);
  const changed = (fn) => { st.page = 1; fn(); return redraw(); };

  const statuses = tenant
    ? [['all', 'All'], ['active', 'Active'], ['inactive', 'Deactivated']]
    : [['all', 'All'], ['active', 'Active'], ['inactive', 'Deactivated'], ['overridden', 'Overridden here'], ['inherited', 'Inherited']];
  const wasSearching = st.searching;
  st.searching = false;
  const search = searchBox(st.q, (q) => { st.q = q; st.searching = true; changed(() => {}); }, `Search ${PLURAL[kind].toLowerCase()} by name`);

  const tools = h('div', { class: 'config-tools' },
    search,
    selectField('Status', statuses, st.status, (v) => changed(() => { st.status = v; })),
    kind === 'subcategories' ? selectField('Category', [['', 'All categories'], ...categories.items.map((c) => [c.id, c.name])], st.parentId,
      (v) => changed(() => { st.parentId = v; })) : null,
    pageSizeSelect(st.pageSize, (n) => changed(() => { st.pageSize = n; })));

  const create = tenant ? createForm(kind, categories, redraw) : null;
  const note = scope.orgId == null ? null : h('p', { class: 'hint', text: 'Organisation changes are shown here. Rename, switch off or restore a record without touching the tenant defaults.' });

  let body;
  if (!list.items.length) {
    const filtered = st.q || st.status !== 'all' || st.parentId;
    body = h('p', { class: 'hint', text: filtered
      ? `No ${PLURAL[kind].toLowerCase()} match. Clear the search or change the filters.`
      : `No ${PLURAL[kind].toLowerCase()} yet. ${HELP[kind]}` });
  } else {
    body = h('div', { class: 'table-wrap' }, h('table', null,
      h('thead', null, h('tr', null,
        h('th', { text: 'Name' }), kind === 'subcategories' ? h('th', { text: 'Category' }) : null,
        h('th', { text: 'Status' }), h('th', { text: 'In use' }), h('th', { text: 'Actions' }))),
      h('tbody', null, list.items.map((r) => recordRow(kind, r, ctx, redraw)))));
  }

  container.replaceChildren(
    h('p', { class: 'hint', text: HELP[kind] }),
    note,
    create,
    tools,
    body,
    list.items.length ? pager(list, (page) => { st.page = page; redraw(); }) : null);
  keepFocus(search, wasSearching);
}

function createForm(kind, categories, redraw) {
  const label = LABEL[kind].toLowerCase();
  const name = h('input', { type: 'text', 'aria-label': `New ${label} name`, placeholder: `${LABEL[kind]} name`, maxlength: 80 });
  const parent = kind === 'subcategories'
    ? selectField('Category for the new subcategory', categories.items.filter((c) => c.active).map((c) => [c.id, c.name]), '', () => {})
    : null;
  const add = h('button', { class: 'btn btn-primary btn-sm', text: `Add ${label}`, onclick: () => {
    const body = { name: name.value.trim() };
    if (kind === 'subcategories') {
      if (!parent || !parent.value) return toast('Add a category first.', 'error');
      body.categoryId = Number(parent.value);
    }
    return act(`${LABEL[kind]} added.`, () => api('POST', `/api/config/${kind}`, body), async () => { name.value = ''; await loadReference(); await redraw(); });
  } });
  return h('div', { class: 'config-create' },
    h('div', { class: 'field' }, h('label', { text: `${LABEL[kind]} name` }), name),
    parent ? h('div', { class: 'field' }, h('label', { text: 'Category' }), parent) : null,
    add);
}

function recordRow(kind, r, ctx, redraw) {
  const { scope } = ctx;
  const tenant = scope.orgId == null;
  const st = states[kind];
  const nameInput = h('input', { type: 'text', value: r.name, maxlength: 80, 'aria-label': `Name of ${r.name}` });
  const rename = h('button', { class: 'btn btn-sm', text: 'Save name', onclick: () => {
    const next = nameInput.value.trim();
    if (next === r.name) return toast('No change to save.');
    return save(kind, ctx, r, { name: next }, `${LABEL[kind]} renamed.`, redraw);
  } });
  const toggle = h('button', { class: 'btn btn-sm', text: r.active ? 'Deactivate' : 'Reactivate', onclick: () => {
    if (r.active && !confirm(`Deactivate "${r.name}"${tenant ? '' : ` for ${scope.name}`}? It will no longer be offered for new tickets. ${CONFIRM_NOTE}`)) return;
    return save(kind, ctx, r, { active: !r.active }, r.active ? `${LABEL[kind]} deactivated.` : `${LABEL[kind]} reactivated.`, redraw);
  } });
  const overridden = !!(r.overridden && (r.overridden.name || r.overridden.active));
  const restore = !tenant && overridden ? h('button', { class: 'btn btn-sm', text: 'Restore default', onclick: () => {
    if (!confirm(`Restore the tenant default for "${r.tenant ? r.tenant.name : r.name}" for ${scope.name}? This removes only ${scope.name}'s own setting for it. ${CONFIRM_NOTE}`)) return;
    return act('Restored to the tenant default.', () => api('POST', `/api/config/organisations/${scope.orgId}/overrides/${ENTITY[kind]}/${r.id}/restore`, { confirm: true }), redraw);
  } }) : null;
  const offers = kind === 'subcategories' ? null : h('button', { class: 'btn btn-sm', text: kind === 'products' ? 'Categories' : 'Products', 'aria-expanded': String(st.open === r.id), onclick: () => {
    st.open = st.open === r.id ? null : r.id;
    redraw();
  } });
  const move = kind === 'subcategories' && tenant ? h('button', { class: 'btn btn-sm', text: 'Move', 'aria-expanded': String(st.open === `move:${r.id}`), onclick: () => {
    st.open = st.open === `move:${r.id}` ? null : `move:${r.id}`;
    redraw();
  } }) : null;

  const rows = [h('tr', null,
    h('td', null, h('div', { class: 'row' }, nameInput, rename)),
    kind === 'subcategories' ? h('td', { text: r.categoryName || '' }) : null,
    h('td', null, h('div', { class: 'config-badges' }, statusBadges(r, scope))),
    h('td', { text: usage(kind, r) }),
    h('td', null, h('div', { class: 'config-actions' }, toggle, restore, offers, move)))];
  if (st.open === r.id && kind !== 'subcategories') rows.push(detailRow(kind, r, ctx, redraw));
  if (st.open === `move:${r.id}`) rows.push(detailRow(kind, r, ctx, redraw, 'move'));
  return rows;
}

function usage(kind, r) {
  if (kind === 'products') return `${r.categoryCount} categories offered`;
  if (kind === 'categories') return `${r.productCount} products · ${r.subcategoryCount} subcategories`;
  return `Under ${r.categoryName || 'no category'}`;
}

// Saves a change: a tenant default when the scope is the tenant, otherwise an override for the organisation.
function save(kind, ctx, r, change, message, redraw) {
  const { scope } = ctx;
  const tenant = scope.orgId == null;
  return act(message, () => (tenant
    ? api('PATCH', `/api/config/${kind}/${r.id}`, change)
    : api('PUT', `/api/config/organisations/${scope.orgId}/overrides/${ENTITY[kind]}/${r.id}`, change)),
  async () => { if (tenant) await loadReference(); await redraw(); });
}

function detailRow(kind, r, ctx, redraw, mode) {
  const slot = h('div', { class: 'config-panel' }, h('p', { class: 'hint', text: 'Loading…' }));
  const cell = h('td', { colspan: 5 }, slot);
  const panel = mode === 'move' ? movePanel(r, ctx, redraw) : offersPanel(kind, r, ctx, redraw);
  panel.then((node) => slot.replaceChildren(node)).catch((err) => slot.replaceChildren(h('p', { class: 'error', text: err.message })));
  return h('tr', { class: 'config-detail' }, cell);
}

// The other side of the product-category pairs for one record, searchable and paged.
async function offersPanel(kind, r, ctx, redraw) {
  const other = OTHER[kind];
  const { scope } = ctx;
  const p = { q: '', page: 1, pageSize: 25 };
  const panel = h('div', { class: 'config-panel' });
  const load = async () => {
    const res = await api('GET', `/api/config/lists/${other.kind}?${queryOf({ orgId: scope.orgId, q: p.q, page: p.page, pageSize: p.pageSize, [other.param]: r.id })}`);
    const search = searchBox(p.q, (q) => { p.q = q; p.page = 1; load(); }, `Search ${other.label.toLowerCase()}`);
    panel.replaceChildren(
      h('h4', { text: `${other.label} · ${r.name}` }),
      h('div', { class: 'config-tools' }, search, pageSizeSelect(p.pageSize, (n) => { p.pageSize = n; p.page = 1; load(); })),
      res.items.length ? h('ul', { class: 'config-offers' }, res.items.map((item) => offerRow(kind, r, item, ctx, redraw, load))) : h('p', { class: 'hint', text: 'Nothing matches.' }),
      pager(res, (page) => { p.page = page; load(); }));
    keepFocus(search, false);
  };
  await load();
  return panel;
}

function offerRow(kind, r, item, ctx, redraw, reload) {
  const { scope } = ctx;
  const pair = kind === 'products' ? { productId: r.id, categoryId: item.id } : { productId: item.id, categoryId: r.id };
  const url = scope.orgId == null ? '/api/config/product-categories' : `/api/config/organisations/${scope.orgId}/product-categories`;
  const box = h('input', { type: 'checkbox', checked: item.offered, 'aria-label': `Offer ${item.name} for ${r.name}`, onchange: async (e) => {
    const ok = await act(item.offered ? 'Offer switched off.' : 'Offer switched on.', () => api('PUT', url, { ...pair, offered: e.currentTarget.checked }), async () => {
      if (scope.orgId == null) await loadReference();
      await reload();
    });
    if (!ok) e.currentTarget.checked = !e.currentTarget.checked;
  } });
  const restore = scope.orgId != null && item.pairOverridden ? h('button', { class: 'btn btn-sm', text: 'Restore default', onclick: () => {
    if (!confirm(`Restore the tenant default for "${item.name}" with "${r.name}" for ${scope.name}? This removes only ${scope.name}'s own setting for this pair. ${CONFIRM_NOTE}`)) return;
    return act('Restored to the tenant default.', () => api('POST', `${url}/restore`, { ...pair, confirm: true }), reload);
  } }) : null;
  return h('li', { class: 'config-offer' },
    h('label', { class: 'check' }, box, h('span', { text: item.name })),
    h('div', { class: 'config-badges' },
      badge(item.offered ? 'Offered' : 'Not offered', item.offered ? 'ok' : 'off'),
      scope.orgId != null ? badge(item.pairOverridden ? 'Overridden' : 'Inherited', item.pairOverridden ? 'override' : 'inherit') : null,
      restore));
}

// Moves a subcategory under another category. Blocked while any organisation overrides it; the blockers are named.
async function movePanel(r, ctx, redraw) {
  const blockers = await api('GET', `/api/config/subcategories/${r.id}/move-blockers`);
  if (blockers.items.length) {
    return h('div', { class: 'config-panel' },
      h('p', { text: 'This subcategory cannot move while these organisations override it. Review each one and restore the override first:' }),
      h('ul', { class: 'config-offers' }, blockers.items.map((b) => h('li', { class: 'config-offer' },
        h('span', { text: `${b.organisationName} (${b.fields.join(', ')})` }),
        h('button', { class: 'btn btn-sm', text: `Review ${b.organisationName}`, onclick: () => ctx.goToScope(b.organisationId, b.organisationName) })))));
  }
  const categories = await api('GET', `/api/config/lists/categories?${queryOf({ status: 'active', pageSize: 100 })}`);
  const target = selectField('Move to category', categories.items.filter((c) => c.id !== r.categoryId).map((c) => [c.id, c.name]), '', () => {});
  return h('div', { class: 'config-panel' },
    h('p', { class: 'hint', text: 'Future classification options use the new category. Existing tickets keep the category and subcategory they were raised with.' }),
    h('div', { class: 'row' }, h('div', { class: 'field' }, h('label', { text: 'Move to' }), target),
      h('button', { class: 'btn btn-primary btn-sm', text: 'Move subcategory', onclick: () => {
        if (!target.value) return toast('Choose a category.', 'error');
        if (!confirm(`Move "${r.name}" to the chosen category? Existing tickets keep what they were raised with.`)) return;
        return act('Subcategory moved.', () => api('POST', `/api/config/subcategories/${r.id}/move`, { categoryId: Number(target.value), confirm: true }), async () => {
          await loadReference();
          await redraw();
        });
      } })));
}
