// Shared pieces of the configuration screens: search, status filters, paging, scope banner and badges.
// Lists are always paged and searched on the server; these helpers only build the controls.
import { h } from '../../components/dom.js';
import { toast } from '../../components/feedback.js';

export const PAGE_SIZES = [25, 50, 100];

// Builds a query string, leaving out empty, null and "all" values.
export function queryOf(params) {
  const u = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === '' || v === 'all') continue;
    u.set(k, String(v));
  }
  return u.toString();
}

// A search box that reports after a short pause. `onSearch` receives the trimmed text.
export function searchBox(value, onSearch, label = 'Search by name') {
  let timer;
  const input = h('input', { type: 'search', value, placeholder: label, 'aria-label': label, maxlength: 100 });
  input.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => onSearch(input.value.trim()), 250);
  });
  return input;
}

export function selectField(label, options, value, onChange) {
  return h('select', { 'aria-label': label, onchange: (e) => onChange(e.currentTarget.value) },
    options.map(([v, text]) => h('option', { value: String(v), text, selected: String(v) === String(value) })));
}

export function pageSizeSelect(value, onChange) {
  return selectField('Rows per page', PAGE_SIZES.map((n) => [n, `${n} per page`]), value, (v) => onChange(Number(v)));
}

// Previous / next controls with the position in the complete result, not just the page.
export function pager(result, onPage) {
  const from = result.total === 0 ? 0 : (result.page - 1) * result.pageSize + 1;
  const to = Math.min(result.total, result.page * result.pageSize);
  return h('nav', { class: 'config-pager', 'aria-label': 'Pages' },
    h('span', { class: 'hint', text: `${from}–${to} of ${result.total}` }),
    h('button', { class: 'btn btn-sm', text: 'Previous', disabled: result.page <= 1, onclick: () => onPage(result.page - 1) }),
    h('span', { text: `Page ${result.page} of ${result.pageCount}` }),
    h('button', { class: 'btn btn-sm', text: 'Next', disabled: result.page >= result.pageCount, onclick: () => onPage(result.page + 1) }));
}

// Names the scope in every screen, so no one changes an organisation without knowing it.
export function scopeBanner(scope) {
  if (scope.orgId == null) {
    return h('div', { class: 'scope-banner', role: 'status' },
      h('strong', { text: 'Tenant defaults' }), h('span', { text: ' Changes apply to every organisation that inherits them.' }));
  }
  return h('div', { class: 'scope-banner org', role: 'status' },
    h('strong', { text: `Organisation: ${scope.name}` }),
    h('span', { text: ' Changes apply to this organisation only. Restore a record to return it to the tenant default.' }));
}

export function badge(text, tone = '') {
  return h('span', { class: `config-badge ${tone}`.trim(), text });
}

// Active or deactivated, and in an organisation scope whether the record is overridden or inherited.
export function statusBadges(r, scope) {
  const out = [r.active ? badge('Active', 'ok') : badge('Deactivated', 'off')];
  if (scope.orgId != null) {
    const overridden = !!(r.overridden && (r.overridden.name || r.overridden.active));
    out.push(overridden ? badge('Overridden', 'override') : badge('Inherited', 'inherit'));
  }
  return out;
}

// Runs one change, reports the outcome, and then refreshes. Returns whether it succeeded.
export async function act(message, action, after) {
  try {
    await action();
  } catch (err) {
    toast(err.message, 'error');
    return false;
  }
  toast(message);
  if (after) await after();
  return true;
}

// Keeps the caret in a search box when the list is redrawn while the user types.
export function keepFocus(input, wasSearching) {
  if (!wasSearching) return;
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);
}
