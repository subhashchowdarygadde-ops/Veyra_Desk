import { api } from '../http/client.js';
import { h } from './dom.js';
import { initials } from '../lib/format.js';
import { getPinned, getRecent, rememberOrg } from '../lib/org-memory.js';

// Searchable organisation selector. Matches come from the server, one page at a time, so the
// selector stays fast with 10, 100 or 1,000 organisations. Options are buttons in a listbox:
// arrow keys move, Enter selects, Escape closes.

const PAGE = 20;

export function orgPicker({ currentId = null, currentName = '', onSelect }) {
  let isOpen = false;
  let requestNo = 0;
  let options = [];
  let activeIndex = -1;
  let timer = null;

  const mark = h('span', { class: 'org-mark', 'aria-hidden': 'true', text: currentName ? initials(currentName) : '▦' });
  const label = h('span', { class: 'org-picker-name', text: currentName || 'Select an organisation' });
  const button = h('button', {
    type: 'button', class: 'org-picker-btn', id: 'org-picker-btn', 'aria-haspopup': 'listbox', 'aria-expanded': 'false', 'aria-controls': 'org-picker-panel',
    onclick: () => (isOpen ? close() : open()),
    onkeydown: (e) => { if (e.key === 'ArrowDown') { e.preventDefault(); open(); } },
  }, mark, label, h('span', { class: 'org-picker-caret', 'aria-hidden': 'true', text: '▾' }));

  const input = h('input', {
    type: 'search', class: 'org-picker-search', placeholder: 'Search organisations', 'aria-label': 'Search organisations',
    autocomplete: 'off', 'aria-controls': 'org-picker-list', 'aria-autocomplete': 'list',
    oninput: () => { clearTimeout(timer); timer = setTimeout(load, 180); },
    onkeydown: onInputKey,
  });
  const list = h('div', { id: 'org-picker-list', class: 'org-picker-list', role: 'listbox', 'aria-label': 'Organisations' });
  const panel = h('div', { id: 'org-picker-panel', class: 'org-picker-panel', hidden: true }, input, list);
  const wrap = h('div', { class: 'org-picker' }, button, panel);

  wrap.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && isOpen) { e.preventDefault(); close(true); }
  });

  function open() {
    if (isOpen) return;
    isOpen = true;
    panel.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    input.value = '';
    document.addEventListener('pointerdown', onOutside, true);
    load();
    input.focus();
  }

  function close(returnFocus = false) {
    if (!isOpen) return;
    isOpen = false;
    panel.hidden = true;
    button.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', onOutside, true);
    requestNo++; // responses still on their way are ignored
    if (returnFocus) button.focus();
  }

  function onOutside(e) {
    if (!wrap.contains(e.target)) close();
  }

  async function load() {
    const no = ++requestNo;
    const term = input.value.trim();
    const sections = [];
    let hasMore = false;
    try {
      if (term) {
        const res = await api('GET', `/api/organisations/picker?q=${encodeURIComponent(term)}&limit=${PAGE}`, undefined, { quiet: true });
        if (no !== requestNo) return;
        sections.push(['Matches', res.items]);
        hasMore = res.hasMore;
      } else {
        const pinned = getPinned();
        const recent = getRecent();
        const ids = [...new Set([...pinned, ...recent])];
        const [known, all] = await Promise.all([
          ids.length ? api('GET', `/api/organisations/picker?ids=${ids.join(',')}`, undefined, { quiet: true }) : Promise.resolve({ items: [] }),
          api('GET', `/api/organisations/picker?limit=${PAGE}`, undefined, { quiet: true }),
        ]);
        if (no !== requestNo) return;
        const byId = new Map(known.items.map((o) => [o.id, o]));
        const pick = (list) => list.map((id) => byId.get(id)).filter(Boolean);
        const pinnedItems = pick(pinned);
        const recentItems = pick(recent).filter((o) => !pinned.includes(o.id));
        if (pinnedItems.length) sections.push(['Pinned', pinnedItems]);
        if (recentItems.length) sections.push(['Recently opened', recentItems]);
        sections.push(['All organisations', all.items]);
        hasMore = all.hasMore;
      }
    } catch (err) {
      if (no === requestNo) list.replaceChildren(h('p', { class: 'org-picker-note error', text: err.message }));
      return;
    }
    render(sections, hasMore, term);
  }

  function render(sections, hasMore, term) {
    options = [];
    activeIndex = -1;
    const nodes = [];
    for (const [title, items] of sections) {
      if (!items.length) continue;
      nodes.push(h('div', { class: 'org-picker-group', role: 'presentation', text: title }));
      for (const org of items) {
        const idx = options.length;
        const el = h('button', {
          type: 'button', role: 'option', class: 'org-option', id: `org-opt-${idx}`, 'aria-selected': 'false',
          'aria-current': org.id === currentId ? 'true' : null,
          onclick: () => choose(org),
          onmouseenter: () => setActive(idx),
        },
        h('span', { class: 'org-mark', 'aria-hidden': 'true', text: initials(org.name) }),
        h('span', { class: 'org-option-name', text: org.name }),
        org.id === currentId ? h('span', { class: 'small muted', text: 'Current' }) : null);
        options.push({ el, org });
        nodes.push(el);
      }
    }
    if (!options.length) {
      nodes.push(h('p', {
        class: 'org-picker-note',
        text: term ? `No organisation matches "${term}". Check the spelling or clear the search.` : 'No organisations are assigned to your account yet. Ask an administrator to grant access.',
      }));
    }
    if (hasMore) nodes.push(h('p', { class: 'org-picker-note', text: `Showing the first ${PAGE}. Keep typing to narrow the list.` }));
    list.replaceChildren(...nodes);
  }

  function setActive(i) {
    if (!options.length) return;
    activeIndex = (i + options.length) % options.length;
    options.forEach((o, n) => o.el.setAttribute('aria-selected', String(n === activeIndex)));
    const el = options[activeIndex].el;
    input.setAttribute('aria-activedescendant', el.id);
    el.scrollIntoView({ block: 'nearest' });
  }

  function onInputKey(e) {
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive(activeIndex + 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(activeIndex < 0 ? options.length - 1 : activeIndex - 1); }
    else if (e.key === 'Enter') {
      const pick = options[activeIndex >= 0 ? activeIndex : 0];
      if (pick) { e.preventDefault(); choose(pick.org); }
    }
  }

  function choose(org) {
    close(true);
    rememberOrg(org.id);
    onSelect(org);
  }

  return wrap;
}
