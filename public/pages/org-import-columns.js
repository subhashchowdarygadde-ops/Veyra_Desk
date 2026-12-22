import { api } from '../http/client.js';
import { h } from '../components/dom.js';
import { toast } from '../components/feedback.js';
import { state } from '../state/store.js';

// The columns of the organisation import for this workspace: rename, require, reorder, turn off, and add new ones.
// Changes stay on this page until they are saved; the server checks the whole list.
export async function renderColumns(main, token, home) {
  const { items } = await api('GET', '/api/org-import-columns');
  if (token !== state.routeToken) return;
  draw(main, home, items);
}

function draw(main, home, columns, focus) {
  const redraw = (next) => draw(main, home, columns, next);
  const move = (i, step) => {
    [columns[i], columns[i + step]] = [columns[i + step], columns[i]];
    redraw(`org-column-${i + step}`);
  };
  const rows = columns.map((c, i) => {
    const locked = c.key === 'name';
    const label = c.label || `column ${i + 1}`;
    return h('tr', null,
      h('td', null, h('input', { type: 'text', id: `org-column-${i}`, value: c.label, maxlength: 60, placeholder: 'Column name', 'aria-label': `Name of column ${i + 1}`,
        oninput: (e) => { c.label = e.currentTarget.value; } })),
      h('td', { class: 'small muted', text: c.custom ? 'Added by you' : 'Standard' }),
      h('td', null, h('input', { type: 'checkbox', checked: c.active, disabled: locked, 'aria-label': `Use ${label}`, onchange: (e) => { c.active = e.currentTarget.checked; redraw(); } })),
      h('td', null, h('input', { type: 'checkbox', checked: c.required, disabled: locked || !c.active, 'aria-label': `Require ${label}`, onchange: (e) => { c.required = e.currentTarget.checked; } })),
      h('td', null, h('div', { class: 'row' },
        h('button', { class: 'btn btn-sm', text: '↑', 'aria-label': `Move ${label} up`, disabled: i === 0, onclick: () => move(i, -1) }),
        h('button', { class: 'btn btn-sm', text: '↓', 'aria-label': `Move ${label} down`, disabled: i === columns.length - 1, onclick: () => move(i, 1) }),
        c.key ? null : h('button', { class: 'btn btn-sm', text: 'Remove', 'aria-label': `Remove ${label}`, onclick: () => { columns.splice(i, 1); redraw(); } }))));
  });
  const save = h('button', { class: 'btn btn-primary', text: 'Save columns', onclick: async () => {
    save.disabled = true;
    try {
      await api('PUT', '/api/org-import-columns', { columns });
      toast('Columns saved. New templates use them.');
      location.hash = home;
    } catch (err) {
      toast(err.message, 'error');
      save.disabled = false;
    }
  } });
  main.replaceChildren(h('div', { class: 'stack' },
    h('p', null, h('a', { href: home, text: '← Import organisations' })),
    h('section', { class: 'card' },
      h('div', { class: 'card-head' }, h('div', null, h('h2', { text: 'Import columns' }),
        h('p', { text: 'These columns make up the template and are checked in every organisation import, for everyone in this workspace.' }))),
      h('div', { class: 'table-wrap' }, h('table', null,
        h('thead', null, h('tr', null, ['Column', 'Type', 'Use', 'Required', 'Actions'].map((x) => h('th', { text: x })))),
        h('tbody', null, rows))),
      h('p', { class: 'hint', text: 'Turn a column off to leave it out of new imports; organisations keep the values they already have. Columns you add hold text of up to 500 characters.' }),
      h('div', { class: 'row' },
        h('button', { class: 'btn', text: 'Add a column', onclick: () => {
          columns.push({ label: '', required: false, active: true, custom: true });
          redraw(`org-column-${columns.length - 1}`);
        } }),
        save, h('a', { class: 'btn', href: home, text: 'Cancel' })))));
  if (focus) document.getElementById(focus)?.focus();
}
