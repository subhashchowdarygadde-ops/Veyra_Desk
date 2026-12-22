import { api } from '../http/client.js';
import { $, h, setMain } from '../components/dom.js';
import { toast } from '../components/feedback.js';
import { overduePill, priorityChip, slaSpan, statusPill } from '../components/status.js';
import { collaboratorControl } from '../features/collaborators.js';
import { buildAppreciation, buildResolution, buildSummary } from '../features/ticket-sections.js';
import { ago, fmtDate, fmtDateTime } from '../lib/format.js';
import { progressTracker } from './client-home.js';
import { milestoneAddPanel } from './milestones.js';
import { SOLVED_STATUSES, nextResponsible } from './organisations.js';
import { isStaff, pollState, state } from '../state/store.js';

// Ticket page: header, timeline, composer and side panel.

// ---------- issue detail ----------
export async function viewIssue(main, token, ref) {
  const id = String(ref).replace(/^ISS-/i, '').replace(/^0+(?=\d)/, '');
  const data = await api('GET', `/api/issues/${encodeURIComponent(id)}`);
  if (token !== state.routeToken) return;
  renderIssue(main, token, data);
}

export function renderIssue(main, token, data) {
  const i = data.issue;
  const staff = isStaff();
  const ui = { dirty: false, mode: 'client', kind: 'message', replyTo: null, attachments: [], setMode: () => {}, refreshComposer: () => {}, refreshTimeline: null };
  const timelineBox = h('div', { class: 'timeline', id: 'timeline', 'aria-live': 'polite' });
  // Timeline-only refresh keeps any draft reply in the composer intact.
  ui.refreshTimeline = async () => {
    const fresh = await api('GET', `/api/issues/${i.id}`);
    renderTimeline(timelineBox, fresh, ui);
  };
  renderTimeline(timelineBox, data, ui);

  const composerBox = buildComposer(data, ui, token);
  const { side, files } = buildSide(data, token);

  // Header: identity, status and the actions this user may take.
  const canEscalate = staff && !['Awaiting Product Team', 'Closed'].includes(i.status);
  const escalate = canEscalate ? h('button', { class: 'btn btn-sm', text: 'Escalate to product', onclick: async () => {
    try {
      await api('POST', `/api/issues/${i.id}/status`, { status: 'Awaiting Product Team', reason: 'Escalated to the product team from the issue page.' });
      toast('Escalated to the product team.');
      renderIssue($('#main'), state.routeToken, await api('GET', `/api/issues/${i.id}`));
    } catch (err) { toast(err.message, 'error'); }
  } }) : null;
  const headEl = h('section', { class: 'card issue-head' },
    h('div', { class: 'id-line' }, h('span', { class: 'id', text: i.key }), statusPill(i.status), priorityChip(i.priority),
      i.overdue ? overduePill() : null, i.reopenCount ? h('span', { class: 'pill', text: `Reopened ${i.reopenCount}×` }) : null),
    h('h1', { text: i.title }),
    h('div', { class: 'issue-meta' },
      h('span', null, '🏢 ', i.orgName),
      i.clientRef ? h('span', null, 'Client ref ', h('span', { class: 'mono', text: i.clientRef })) : null,
      h('span', null, 'Category ', i.category),
      h('span', null, 'Created ', fmtDate(i.createdAt)),
      h('span', null, 'Updated ', ago(i.updatedAt)),
      h('span', null, 'Target ', h('span', { class: i.overdue ? 'overdue-text' : '', text: fmtDate(i.targetDate) }))),
    h('div', { class: 'issue-actions' },
      h('a', { class: 'btn btn-sm pdf-link', href: `/api/issues/${i.id}/pdf`, download: `${i.key}.pdf`, text: 'Download PDF' }),
      escalate));

  const main_ = h('div', { class: 'stack' },
    headEl,
    buildSummary(data),
    staff ? null : progressTracker(data),
    h('section', { class: 'card', id: 'communication' },
      h('div', { class: 'card-head' }, h('div', null, h('h2', { text: 'Communication' }),
        h('p', { text: staff ? 'Client replies and internal notes are kept apart. Internal notes never reach the client.' : 'Messages with our support team. Everything here is visible to you and your colleagues.' }))),
      timelineBox),
    h('section', { class: 'card', id: 'composer-card' }, h('div', { class: 'card-head' }, h('h2', { text: 'Write' })), composerBox),
    files,
    buildResolution(data),
    staff ? milestoneAddPanel(data) : null,
    buildAppreciation(data));

  const crumbs = h('div', { class: 'crumbs' }, h('a', { href: '#/issues', text: 'Issues' }), ' / ', h('span', { text: i.key }));
  setMain(main, token, crumbs, h('div', { class: 'issue-layout' }, main_, side));

  // Keep the open issue fresh, but never overwrite a reply someone is still writing.
  clearInterval(pollState.timer);
  pollState.timer = setInterval(async () => {
    if (ui.dirty || document.hidden || token !== state.routeToken) return;
    try {
      const fresh = await api('GET', `/api/issues/${i.id}`, undefined, { quiet: true });
      if (fresh.issue.updatedAt !== i.updatedAt && !ui.dirty && token === state.routeToken) {
        renderIssue(main, token, fresh);
      }
    } catch { /* transient; try again on the next tick */ }
  }, 45000);
}

export function renderTimeline(box, data, ui) {
  const staff = isStaff();
  const byId = new Map(data.timeline.filter((t) => t.type === 'comment').map((t) => [t.comment.id, t.comment]));
  const items = [];
  for (const entry of data.timeline) {
    if (entry.type === 'status') {
      const s = entry.status;
      const solvedStep = SOLVED_STATUSES.includes(s.to);
      items.push(h('div', { class: solvedStep ? 'status-divider solved' : 'status-divider' }, h('span', null,
        s.from ? `Status changed from ${s.from} to ${s.to}` : `Issue registered as ${s.to}`,
        ` · ${s.by} · ${fmtDateTime(s.at)}`,
        staff && s.reason ? ` — ${s.reason}` : '')));
      continue;
    }
    const c = entry.comment;
    const fromClient = c.author.isClient;
    const internal = c.visibility === 'internal';
    const parent = c.parentId ? byId.get(c.parentId) : null;
    const meta = h('div', { class: 'msg-meta' },
      h('strong', { text: c.author.name }),
      h('span', { text: c.author.roleLabel }),
      internal ? h('span', { class: 'internal-tag', text: '🔒 Internal · not visible to client' }) : null,
      c.kind !== 'message' ? h('span', { class: 'kind-tag', text: c.kind === 'action' ? 'Action item' : c.kind }) : null,
      h('span', { text: fmtDateTime(c.createdAt) }));
    const attach = c.attachments.length ? h('div', { class: 'attach-list' }, c.attachments.map((a) => h('a', { class: 'attach', href: a.url, download: a.name, title: a.name }, h('span', { text: '📎 ' + a.name }), h('span', { class: 'small muted', text: `${Math.max(1, Math.round(a.size / 1024))} KB` })))) : null;
    const actions = c.kind === 'action' && staff ? h('label', { class: 'action-row' },
      h('input', { type: 'checkbox', checked: !!c.actionDone, onchange: async (e) => {
        try {
          await api('PATCH', `/api/comments/${c.id}`, { done: e.currentTarget.checked });
          toast('Action item updated.');
          await ui.refreshTimeline();
        } catch (err) { toast(err.message, 'error'); }
      } }),
      h('span', { class: c.actionDone ? 'action-done' : '', text: c.actionDone ? `Done by ${c.actionDone.by}` : 'Mark as done' })) : null;
    const reply = h('button', { class: 'btn btn-ghost btn-sm', text: 'Reply', onclick: () => {
      ui.replyTo = c;
      if (staff) ui.setMode(internal ? 'internal' : 'client');
      ui.refreshComposer();
      $('#composer-card textarea')?.focus();
    } });
    const bubble = h('div', { class: 'bubble', text: c.body });
    const body = [
      parent ? h('div', { class: 'quote', text: `↪ ${parent.author.name}: ${parent.body.slice(0, 140)}` }) : null,
      bubble, attach, actions,
    ];
    items.push(h('article', { class: `msg ${internal ? 'internal' : fromClient ? 'from-client' : 'from-staff'}`, 'aria-label': `${c.author.name}, ${internal ? 'internal note' : 'message'}` },
      meta, body, h('div', null, reply)));
  }
  if (!items.length) items.push(h('div', { class: 'empty', text: 'No messages yet. Start the conversation below.' }));
  box.replaceChildren(...items);
  box.dataset.count = String(data.timeline.length);
}

export function buildComposer(data, ui, token) {
  const i = data.issue;
  const staff = isStaff();
  const textarea = h('textarea', { 'aria-label': 'Message', placeholder: 'Write a message…', rows: 4 });
  const pending = h('div', { class: 'attach-list' });
  const replyHost = h('div', null);
  const mentionHost = h('div', { class: 'mention-list' });
  const note = h('p', { class: 'small muted', style: null });
  const kindSel = h('select', { 'aria-label': 'Entry type', onchange: (e) => { ui.kind = e.currentTarget.value; } },
    state.meta.commentKinds.map((k) => h('option', { value: k, text: { message: 'Message', finding: 'Investigation finding', decision: 'Decision', action: 'Action item' }[k] })));
  kindSel.value = 'message';
  const tplSel = h('select', { 'aria-label': 'Insert template', onchange: (e) => {
    const t = (state.templates || []).find((x) => String(x.id) === e.currentTarget.value);
    if (!t) return;
    const values = {
      client_name: data.issue.createdBy.name, issue_key: i.key, issue_title: i.title,
      client_ref: i.clientRef || 'N/A', sender_name: state.me.fullName,
      target_date: fmtDate(i.targetDate),
    };
    const fill = (s) => s.replace(/\{\{(\w+)\}\}/g, (_, k) => (k in values ? values[k] : `{{${k}}}`));
    textarea.value = fill(t.body);
    ui.dirty = true;
    e.currentTarget.value = '';
    textarea.focus();
  } });
  const sendBtn = h('button', { class: 'btn btn-primary', type: 'button', text: 'Send', onclick: send });
  const attachInput = h('input', { type: 'file', hidden: true, multiple: true, onchange: async (e) => {
    for (const file of e.currentTarget.files) {
      try {
        const vis = ui.mode === 'internal' ? 'internal' : 'client';
        const res = await api('POST', `/api/issues/${i.id}/attachments?name=${encodeURIComponent(file.name)}&visibility=${vis}`, undefined, { raw: file, contentType: file.type || 'application/octet-stream' });
        ui.attachments.push(res.attachment);
        renderPending();
      } catch (err) { toast(`${file.name}: ${err.message}`, 'error'); }
    }
    e.currentTarget.value = '';
  } });
  const modes = staff ? h('div', { class: 'segmented', role: 'group', 'aria-label': 'Who can see this' },
    h('button', { type: 'button', 'aria-pressed': 'true', text: 'Client reply', onclick: () => setMode('client') }),
    h('button', { type: 'button', class: 'internal-on', 'aria-pressed': 'false', text: '🔒 Internal note', onclick: () => setMode('internal') })) : null;

  // mode: 'client' | 'internal'. Updates the segmented control, styling and helper text.
  function setMode(mode) {
    ui.mode = mode;
    if (modes) {
      [...modes.querySelectorAll('button')].forEach((b, idx) => b.setAttribute('aria-pressed', String((idx === 1) === (mode === 'internal'))));
    }
    composer.classList.toggle('internal', mode === 'internal');
    kindSel.disabled = mode !== 'internal';
    if (mode === 'client') { ui.kind = 'message'; kindSel.value = 'message'; }
    note.textContent = mode === 'internal'
      ? 'Internal note: visible only to team members. Clients will never see it.'
      : 'Client reply: visible to the client and to your team.';
    renderPending();
  }

  function renderPending() {
    pending.replaceChildren(...ui.attachments.map((a) => h('span', { class: 'attach' }, h('span', { text: '📎 ' + a.name }),
      h('button', { class: 'btn btn-ghost btn-sm', type: 'button', 'aria-label': `Remove ${a.name}`, text: '✕', onclick: () => { ui.attachments = ui.attachments.filter((x) => x.id !== a.id); renderPending(); } }))));
    replyHost.replaceChildren(...(ui.replyTo ? [h('div', { class: 'reply-chip' },
      h('span', { text: `Replying to ${ui.replyTo.author.name}: ${ui.replyTo.body.slice(0, 80)}` }),
      h('button', { class: 'btn btn-ghost btn-sm', type: 'button', text: 'Cancel', onclick: () => { ui.replyTo = null; renderPending(); } }))] : []));
  }
  ui.setMode = setMode;
  ui.refreshComposer = renderPending;

  // @mention suggestions for staff.
  textarea.addEventListener('input', () => {
    ui.dirty = textarea.value.trim().length > 0;
    mentionHost.replaceChildren();
    if (!staff) return;
    const m = /(^|\s)@([\w.-]*)$/.exec(textarea.value.slice(0, textarea.selectionStart));
    if (!m) return;
    const prefix = m[2].toLowerCase();
    const matches = state.staff.filter((s) => s.username.toLowerCase().startsWith(prefix) || s.fullName.toLowerCase().includes(prefix)).slice(0, 6);
    if (!matches.length) return;
    mentionHost.append(h('div', { class: 'mention-pop', role: 'listbox', 'aria-label': 'Mention a colleague' },
      matches.map((s) => h('button', { type: 'button', role: 'option', onclick: () => {
        const before = textarea.value.slice(0, textarea.selectionStart).replace(/@[\w.-]*$/, `@${s.username} `);
        textarea.value = before + textarea.value.slice(textarea.selectionStart);
        textarea.focus();
        mentionHost.replaceChildren();
      } }, h('span', { text: s.fullName }), h('span', { class: 'small muted', text: '@' + s.username })))));
  });
  textarea.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); send(); } });

  async function send() {
    const body = textarea.value.trim();
    if (!body) return toast('Write a message before sending.', 'error');
    sendBtn.disabled = true;
    const internal = ui.mode === 'internal';
    try {
      await api('POST', `/api/issues/${i.id}/comments`, {
        body,
        visibility: internal ? 'internal' : 'client',
        kind: staff ? ui.kind : 'message',
        parentId: ui.replyTo ? ui.replyTo.id : null,
        attachmentIds: ui.attachments.map((a) => a.id),
      });
      toast(internal ? 'Internal note added.' : 'Message sent to the client.');
      // A reply can change status and timestamps, so re-render the whole issue.
      renderIssue($('#main'), state.routeToken, await api('GET', `/api/issues/${i.id}`));
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      sendBtn.disabled = false;
    }
  }

  // Templates are client-facing wording, so staff insert them into client replies.
  tplSel.append(h('option', { value: '', text: 'Insert template…' }), ...(state.templates || []).map((t) => h('option', { value: String(t.id), text: t.name })));

  const composer = h('div', { class: 'composer', id: 'composer' },
    staff ? h('div', { class: 'row' }, modes, h('span', { class: 'spacer' }), kindSel) : null,
    note,
    replyHost,
    textarea,
    mentionHost,
    pending,
    h('div', { class: 'composer-tools' },
      h('div', { class: 'left' },
        staff ? tplSel : null,
        h('button', { class: 'btn btn-sm', type: 'button', text: '📎 Attach file', onclick: () => attachInput.click() }),
        attachInput),
      h('div', { class: 'right' },
        h('span', { class: 'small muted', text: 'Ctrl+Enter to send' }), sendBtn)));
  if (!staff) note.textContent = 'Your message will be visible to the support team and to you. Please avoid including passwords or personal data.';
  else note.textContent = 'Client reply: visible to the client and to your team.';
  renderPending();
  void token;
  return composer;
}

export function buildSide(data, token) {
  const i = data.issue;
  const staff = isStaff();
  const save = async (changes, message = 'Saved.') => {
    try {
      await api('PATCH', `/api/issues/${i.id}`, changes);
      toast(message);
      renderIssue($('#main'), state.routeToken, await api('GET', `/api/issues/${i.id}`));
    } catch (err) { toast(err.message, 'error'); }
  };
  const field = (label, control) => h('div', null, h('dt', { text: label }), h('dd', null, control));
  const details = staff
    ? h('dl', { class: 'kv' },
      field('Assignee', h('select', { 'aria-label': 'Assignee', value: i.assignee ? String(i.assignee.id) : '', onchange: (e) => save({ assigneeId: e.currentTarget.value ? Number(e.currentTarget.value) : null }, 'Assignee updated.') },
        h('option', { value: '', text: 'Unassigned' }), state.staff.map((s) => h('option', { value: String(s.id), text: s.fullName })))),
      field('Collaborators', collaboratorControl(i)),
      field('Priority', h('select', { 'aria-label': 'Priority', value: i.priority, onchange: (e) => save({ priority: e.currentTarget.value }, 'Priority updated.') }, state.meta.priorities.map((p) => h('option', { value: p, text: p })))),
      field('Team', h('select', { 'aria-label': 'Responsible team', value: i.responsibleTeam || '', onchange: (e) => save({ responsibleTeam: e.currentTarget.value }, 'Team updated.') }, [h('option', { value: '', text: 'Unassigned', disabled: true }), ...state.meta.teams.map((t) => h('option', { value: t, text: t }))])),
      field('Target date', h('input', { type: 'date', 'aria-label': 'Target date', value: i.targetDate || '', onchange: (e) => save({ targetDate: e.currentTarget.value || null }, 'Target date updated.') })),
      field('Client ref', h('input', { type: 'text', 'aria-label': 'Client reference', value: i.clientRef, onchange: (e) => save({ clientRef: e.currentTarget.value.trim() }, 'Client reference saved.') })))
    : h('dl', { class: 'kv' },
      field('Assignee', i.assignee ? i.assignee.name : 'Being allocated'),
      field('Priority', priorityChip(i.priority)),
      field('Team', i.responsibleTeam || 'Unassigned'),
      field('Target date', fmtDate(i.targetDate)),
      field('Client ref', i.clientRef || '—'));
  const common = h('dl', { class: 'kv' },
    field('Product', i.product), field('Category', i.category), field('Reported', fmtDate(i.reportedAt)),
    field('Raised by', i.createdBy.name), field('Last updated', ago(i.updatedAt)), field('Next responsible', nextResponsible(i)));
  const sla = staff && i.sla ? h('dl', { class: 'kv' },
    field('Respond by', fmtDateTime(i.responseDue)), field('First response', i.firstResponseAt ? fmtDateTime(i.firstResponseAt) : h('span', { class: 'muted', text: 'Not yet' })),
    field('Resolve by', fmtDateTime(i.resolveDue)), field('SLA state', slaSpan(i.sla.resolveState)),
    i.sla.responseBreached ? field('Response', h('span', { class: 'sla breached', text: 'First response was late' })) : null) : null;

  // Status
  let statusCard;
  if (staff) {
    const statusSel = h('select', { 'aria-label': 'New status', value: i.status }, state.meta.statuses.map((s) => h('option', { value: s, text: s })));
    statusSel.value = i.status;
    const reason = h('textarea', { 'aria-label': 'Reason for status change (internal)', rows: 2, placeholder: 'Reason (internal, optional)' });
    const summary = h('textarea', { 'aria-label': 'Resolution summary', rows: 3, placeholder: 'Resolution summary (required to resolve or close)' });
    summary.value = i.resolutionSummary || '';
    statusCard = h('section', { class: 'card' },
      h('div', { class: 'card-head' }, h('h2', { text: 'Status' })),
      h('div', { class: 'field' }, h('label', { text: 'Change status' }), statusSel),
      h('div', { class: 'field' }, reason),
      h('div', { class: 'field' }, h('label', { text: 'Resolution summary' }), summary),
      h('button', { class: 'btn btn-primary block', text: 'Update status', onclick: async () => {
        const to = statusSel.value;
        if (to === i.status) return toast('Choose a different status first.', 'error');
        if (['Resolved', 'Closed'].includes(to) && !summary.value.trim()) return toast('Add a resolution summary before resolving or closing.', 'error');
        try {
          await api('POST', `/api/issues/${i.id}/status`, { status: to, reason: reason.value.trim(), resolutionSummary: summary.value.trim() });
          toast(`Status set to ${to}.`);
          renderIssue($('#main'), state.routeToken, await api('GET', `/api/issues/${i.id}`));
        } catch (err) { toast(err.message, 'error'); }
      } }));
  } else {
    const reopen = h('textarea', { 'aria-label': 'Why are you reopening this?', rows: 2, placeholder: 'Tell us what is still wrong (optional)' });
    statusCard = h('section', { class: 'card' },
      h('div', { class: 'card-head' }, h('h2', { text: 'Status' })),
      h('p', null, statusPill(i.status)),
      i.statusChangedAt ? h('p', { class: 'small muted', text: `Since ${fmtDateTime(i.statusChangedAt)}` }) : null,
      state.meta.reopenable.includes(i.status) ? h('div', null, reopen, h('button', { class: 'btn block', text: 'Reopen issue', onclick: async () => {
        try {
          await api('POST', `/api/issues/${i.id}/reopen`, { reason: reopen.value.trim() });
          toast('Issue reopened. Our team has been notified.');
          renderIssue($('#main'), state.routeToken, await api('GET', `/api/issues/${i.id}`));
        } catch (err) { toast(err.message, 'error'); }
      } })) : null);
  }

  // Attachments
  const allFiles = [...data.issueAttachments, ...data.timeline.filter((t) => t.type === 'comment').flatMap((t) => t.comment.attachments || [])];
  const attList = allFiles.length ? h('div', { class: 'attach-list' }, allFiles.map((a) => h('a', { class: 'attach', href: a.url, download: a.name },
    h('span', { text: '📎 ' + a.name }), h('small', { class: 'muted', text: ` ${a.uploadedBy} · ${fmtDate(a.createdAt)}` }), staff && a.visibility === 'internal' ? h('span', { class: 'internal-tag', text: 'Internal' }) : null))) : h('p', { class: 'small muted', text: 'No files attached to this issue yet.' });
  const uploadVis = h('select', { 'aria-label': 'File visibility', hidden: !staff }, h('option', { value: 'client', text: 'Visible to client' }), h('option', { value: 'internal', text: 'Internal only' }));
  const upload = h('input', { type: 'file', multiple: true, 'aria-label': 'Upload files', onchange: async (e) => {
    for (const file of e.currentTarget.files) {
      try {
        const vis = staff ? uploadVis.value : 'client';
        await api('POST', `/api/issues/${i.id}/attachments?name=${encodeURIComponent(file.name)}&visibility=${vis}`, undefined, { raw: file, contentType: file.type || 'application/octet-stream' });
        toast(`Uploaded ${file.name}`);
      } catch (err) { toast(`${file.name}: ${err.message}`, 'error'); }
    }
    renderIssue($('#main'), state.routeToken, await api('GET', `/api/issues/${i.id}`));
  } });
  const attachCard = h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', { text: 'Attachments' })),
    attList,
    h('div', { class: 'field', style: null }, h('label', { text: 'Upload (PDF, Excel, Word, CSV, text, images, ZIP · max 10 MB)' }), upload, uploadVis));

  // Links (staff manage; everyone sees)
  const linkList = data.links.length ? h('div', { class: 'links-list' }, data.links.map((l) => h('div', { class: 'link-line' },
    h('div', null, h('a', { href: '#/issues/' + l.key, text: `${l.key} · ${l.title}` }), h('small', { text: `${l.type} · ${l.status}` })),
    staff ? h('button', { class: 'btn btn-ghost btn-sm', text: 'Remove', onclick: async () => {
      try { await api('DELETE', `/api/issues/${i.id}/links/${l.id}`); toast('Link removed.'); renderIssue($('#main'), state.routeToken, await api('GET', `/api/issues/${i.id}`)); } catch (err) { toast(err.message, 'error'); }
    } }) : null))) : h('p', { class: 'small muted', text: 'No related or duplicate issues linked.' });
  const linkTarget = h('input', { type: 'text', 'aria-label': 'Issue to link (ID)', placeholder: 'ISS-0012' });
  const linkType = h('select', { 'aria-label': 'Link type' }, h('option', { value: 'related', text: 'Related' }), h('option', { value: 'duplicate', text: 'Duplicate of' }));
  const linkCard = h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', { text: 'Related issues' })), linkList,
    staff ? h('div', { class: 'row', style: null }, linkTarget, linkType, h('button', { class: 'btn btn-sm', text: 'Link', onclick: async () => {
      try {
        await api('POST', `/api/issues/${i.id}/links`, { target: linkTarget.value.trim(), type: linkType.value });
        toast('Issue linked.');
        renderIssue($('#main'), state.routeToken, await api('GET', `/api/issues/${i.id}`));
      } catch (err) { toast(err.message, 'error'); }
    } })) : null);

  // History & activity
  const history = h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', { text: 'Status history' })),
    data.statusHistory.slice().reverse().map((x) => h('div', { class: 'hist-item' },
      h('span', { text: `${x.from ? x.from + ' → ' : ''}${x.to}` }),
      h('span', { class: 'small muted', text: `${x.by} · ${fmtDateTime(x.at)}` }),
      x.reason ? h('span', { class: 'hist-reason', text: x.reason }) : null)));
  const activity = staff && data.activity ? h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('div', null, h('h2', { text: 'Audit trail' }), h('p', { text: 'Who changed what, and when' }))),
    data.activity.length ? h('div', { class: 'list-plain' }, data.activity.slice(0, 40).map((a) => h('div', null,
      h('span', null, h('strong', { text: a.actor }), ' ', h('span', { class: 'muted', text: describe(a) })),
      h('span', { class: 'small muted', text: fmtDateTime(a.at) })))) : h('p', { class: 'small muted', text: 'No activity recorded.' })) : null;
  void token;
  return { side: h('aside', { class: 'issue-side', 'aria-label': 'Issue details' },
    h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', { text: 'Details' })), details, h('div', { class: 'card-head', style: null }), common, sla),
    statusCard, linkCard, history, activity),
    files: attachCard };
}

export function describe(a) {
  const d = a.detail || {};
  switch (a.action) {
    case 'issue.status': return `changed status from ${d.from} to ${d.to}`;
    case 'issue.update': return `updated ${Object.keys(d).join(', ')}`;
    case 'issue.create': return 'registered the issue';
    case 'comment.create': return `posted a ${d.visibility === 'internal' ? 'internal' : 'client-visible'} ${d.kind}`;
    case 'attachment.upload': return `uploaded ${d.name}`;
    case 'attachment.download': return `downloaded ${d.name}`;
    case 'issue.link': return `linked ${d.linked} (${d.type})`;
    case 'issue.bulk': return `bulk ${d.action}`;
    case 'action.complete': return 'completed an action item';
    default: return a.action.replace(/\./g, ' ');
  }
}
