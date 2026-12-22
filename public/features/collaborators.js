import { api } from '../http/client.js';
import { $, h } from '../components/dom.js';
import { toast } from '../components/feedback.js';
import { renderIssue } from '../pages/issue-detail.js';
import { state } from '../state/store.js';

// Collaborators on a ticket (staff side panel).

// ---------- collaborators (staff side panel) ----------
// Collaborators help on a ticket; the primary assignee stays in the Assignee field.
export function collaboratorControl(i) {
  const refresh = async () => renderIssue($('#main'), state.routeToken, await api('GET', `/api/issues/${i.id}`));
  const current = i.collaborators || [];
  const chips = current.map((c) => h('span', { class: 'collab-chip' }, c.name,
    h('button', { class: 'collab-x', type: 'button', 'aria-label': `Remove ${c.name} as a collaborator`, text: '×', onclick: async () => {
      try {
        await api('DELETE', `/api/issues/${i.id}/collaborators/${c.id}`);
        toast(`${c.name} removed as a collaborator.`);
        await refresh();
      } catch (err) { toast(err.message, 'error'); }
    } })));
  const available = state.staff.filter((s) => s.id !== (i.assignee && i.assignee.id) && !current.some((c) => c.id === s.id));
  const add = h('select', { 'aria-label': 'Add a collaborator', onchange: async (e) => {
    const value = e.currentTarget.value;
    if (!value) return;
    try {
      await api('POST', `/api/issues/${i.id}/collaborators`, { userId: Number(value) });
      toast('Collaborator added.');
      await refresh();
    } catch (err) { toast(err.message, 'error'); }
  } },
  h('option', { value: '', text: available.length ? 'Add a collaborator…' : 'No one else to add' }),
  available.map((s) => h('option', { value: String(s.id), text: s.fullName })));
  return h('div', { class: 'collab-box' },
    chips.length ? h('div', { class: 'collab-list' }, chips) : h('span', { class: 'small muted', text: 'No collaborators yet.' }),
    add);
}
