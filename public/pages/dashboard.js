import { api } from '../http/client.js';
import { barChart, trendChart, trendTable } from '../components/charts.js';
import { $, h, setMain } from '../components/dom.js';
import { slug } from '../lib/format.js';
import { viewClientHome } from './client-home.js';
import { stat } from './reports.js';
import { isStaff, state } from '../state/store.js';

// Staff dashboard (and the client home entry point).

// ---------- dashboard ----------
export async function viewDashboard(main, token) {
  if (!isStaff()) return viewClientHome(main, token);
  const s = await api('GET', '/api/reports/summary');
  const k = s.kpi;
  const tile = (label, value, href, tone = '') => h('a', { class: `tile ${tone}`, href }, h('span', { class: 'value', text: value }), h('span', { class: 'label', text: label }));
  const avg = (v, unit) => (v === null || v === undefined ? '—' : `${v}${unit}`);
  const staff = s.scope === 'all';
  const content = [
    h('div', { class: 'page-head' }, h('div', null, h('h1', { text: 'Dashboard' }),
      h('p', { text: staff ? 'Live view of every client issue across the team.' : `Issues for ${state.orgs[0] ? state.orgs[0].name : 'your organisation'}.` }))),
    h('div', { class: 'tiles' },
      tile('Total issues', k.total, '#/issues'),
      tile('Open', k.open, '#/issues?status=open'),
      tile('New', k.new, '#/issues?status=New'),
      tile('Under investigation', k.underInvestigation, '#/issues?status=Under%20Investigation'),
      tile('Awaiting client', k.awaitingClient, '#/issues?status=Awaiting%20Client'),
      tile('Awaiting internal team', k.awaitingInternal, '#/issues?status=Awaiting%20Internal%20Team'),
      tile('Awaiting product team', k.awaitingProduct, '#/issues?status=Awaiting%20Product%20Team'),
      tile('Resolved or closed', k.resolved, '#/issues?status=closed'),
      tile('Overdue', k.overdue, '#/issues?overdue=1', k.overdue ? 'alert' : ''),
      tile('SLA due within 24 h', k.nearSla, '#/issues?status=open', k.nearSla ? 'warn' : ''),
      tile('SLA breached', k.breachedSla, '#/issues?status=open', k.breachedSla ? 'alert' : '')),
    h('div', { class: 'stat-row' },
      h('div', { class: 'stat' }, h('div', { class: 'value', text: avg(s.averages.responseHours, ' h') }), h('div', { class: 'label', text: 'Average time to first response' })),
      h('div', { class: 'stat' }, h('div', { class: 'value', text: avg(s.averages.resolutionDays, ' days') }), h('div', { class: 'label', text: 'Average time to resolution' })),
      h('div', { class: 'stat' }, h('div', { class: 'value', text: s.averages.slaCompliancePct === null ? '—' : s.averages.slaCompliancePct + '%' }), h('div', { class: 'label', text: 'Resolved within SLA' })),
      staff ? h('div', { class: 'stat' }, h('div', { class: 'value', text: String(k.escalated) }), h('div', { class: 'label', text: 'Escalated to product or technical' })) : null,
      staff ? h('div', { class: 'stat' }, h('div', { class: 'value', text: String(k.reopened) }), h('div', { class: 'label', text: 'Issues reopened at least once' })) : null),
    h('div', { class: 'charts' },
      h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('div', null, h('h2', { text: 'Issues by status' }))),
        barChart(s.byStatus, { label: 'label', name: 'Issues by status', cls: () => 'bar-s1' })),
      h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('div', null, h('h2', { text: 'Issues by priority' }))),
        barChart(s.byPriority, { label: 'label', name: 'Issues by priority', cls: (i) => `bar-${slug(i.label)}` })),
      staff ? h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('div', null, h('h2', { text: 'Issues by client' }), h('p', { text: 'Total issues per client organisation' }))),
        barChart(s.byClient.map((c) => ({ ...c, label: c.name })), { value: 'total', name: 'Issues by client', cls: () => 'bar-s1' })) : null,
      staff ? h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('div', null, h('h2', { text: 'Open issues by team member' }))),
        barChart(s.workload.map((w) => ({ ...w, label: w.name, count: w.open })), { name: 'Open issues by team member', cls: (i) => (i.label === 'Unassigned' ? 'bar-muted' : 'bar-s1') })) : null,
      staff ? h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('div', null, h('h2', { text: 'Average resolution time by client' }), h('p', { text: 'Days from report to resolution' }))),
        barChart(s.byClient.filter((c) => c.avgResolutionDays !== null).map((c) => ({ label: c.name, count: Math.round(c.avgResolutionDays * 10) / 10 })),
          { name: 'Average resolution time by client, in days', cls: () => 'bar-s2', format: (v) => `${v} d` })) : null,
      h('section', { class: 'card', style: null },
        h('div', { class: 'card-head' }, h('div', null, h('h2', { text: 'Monthly trend' }), h('p', { text: 'Issues reported and resolved per month' }))),
        h('div', { class: 'legend' }, h('span', null, h('i', { class: 'swatch series-1' }), 'Created'), h('span', null, h('i', { class: 'swatch series-2' }), 'Resolved')),
        trendChart(s.monthly), trendTable(s.monthly)))];
  setMain(main, token, content);
}
