import { api } from '../http/client.js';
import { $, h, setMain } from '../components/dom.js';
import { toast } from '../components/feedback.js';
import { fmtDateTime } from '../lib/format.js';

// Reports and analytics.

// ---------- reports ----------
export async function viewReports(main, token) {
  const s = await api('GET', '/api/reports/summary');
  const k = s.kpi;
  const download = (type) => async () => {
    try {
      const res = await fetch(`/api/reports/export?type=${type}`, { credentials: 'same-origin' });
      if (!res.ok) throw new Error('Export failed.');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = h('a', { href: url, download: `${type}.csv` });
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      toast('Export ready. Open it in Excel.');
    } catch (err) { toast(err.message, 'error'); }
  };
  const table = (headers, rows) => h('div', { class: 'table-wrap', style: null }, h('table', null,
    h('thead', null, h('tr', null, headers.map((x, i) => h('th', { class: i ? 'num' : '', text: x })))),
    h('tbody', null, rows.length ? rows.map((r) => h('tr', null, r.map((c, i) => h('td', { class: i ? 'num' : '', text: c === null || c === undefined ? '—' : String(c) })))) : h('tr', null, h('td', { colspan: headers.length }, h('div', { class: 'empty', text: 'No data.' }))))));
  setMain(main, token,
    h('div', { class: 'page-head' }, h('div', null, h('h1', { text: 'Reports & analytics' }),
      h('p', { text: `Generated ${fmtDateTime(s.generatedAt)}. Exports open directly in Excel (UTF-8 with BOM).` })),
    h('div', { class: 'row' },
      h('button', { class: 'btn', text: 'Export issues (CSV)', onclick: download('issues') }),
      h('button', { class: 'btn', text: 'Export workload', onclick: download('workload') }),
      h('button', { class: 'btn', text: 'Export client volumes', onclick: download('clients') }),
      h('button', { class: 'btn', text: 'Export SLA compliance', onclick: download('sla') }))),
    h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', { text: 'Headline numbers' })),
      h('div', { class: 'stat-row', style: null },
        stat('Open issues', k.open), stat('Overdue', k.overdue), stat('SLA breached', k.breachedSla), stat('Reopened issues', k.reopened),
        stat('Escalated to product / technical', k.escalated), stat('Average first response (h)', s.averages.responseHours ?? '—'),
        stat('Average resolution (days)', s.averages.resolutionDays ?? '—'), stat('SLA compliance (resolved)', s.averages.slaCompliancePct === null ? '—' : s.averages.slaCompliancePct + '%'))),
    h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('div', null, h('h2', { text: 'Individual workload' }), h('p', { text: 'Open items per team member' }))),
      table(['Person', 'Open', 'Overdue', 'Awaiting client', 'SLA breached'], s.workload.map((w) => [w.name, w.open, w.overdue, w.awaitingClient, w.breached]))),
    h('div', { class: 'grid-2', style: null },
      h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', { text: 'Team workload' })),
        table(['Responsible team', 'Open'], s.teams.map((t) => [t.name, t.open]))),
      h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', { text: 'Issues by priority' })),
        table(['Priority', 'Issues'], s.byPriority.map((p) => [p.label, p.count])))),
    h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('div', null, h('h2', { text: 'Client-wise issue volumes' }), h('p', { text: 'Average resolution is measured from report date to resolution' }))),
      table(['Client', 'Total', 'Open', 'Resolved', 'Avg resolution (days)'], s.byClient.map((c) => [c.name, c.total, c.open, c.resolved, c.avgResolutionDays]))),
    h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', { text: 'Monthly trend (last 12 months)' })),
      table(['Month', 'Created', 'Resolved'], s.monthly.map((m) => [m.month, m.created, m.resolved]))));
}

export function stat(label, value) {
  return h('div', { class: 'stat' }, h('div', { class: 'value', text: String(value) }), h('div', { class: 'label', text: label }));
}
