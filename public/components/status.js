import { $, h } from './dom.js';
import { slug } from '../lib/format.js';

export const STATUS_TONE = {
  New: 'new', Acknowledged: 'active', 'Under Investigation': 'active', 'Awaiting Internal Team': 'waiting',
  'Awaiting Product Team': 'waiting', 'Awaiting Client': 'client', 'Solution Provided': 'done', Monitoring: 'done',
  Resolved: 'closed', Closed: 'closed',
};

export const statusPill = (s) => h('span', { class: `pill ${STATUS_TONE[s] || 'new'}`, text: s });

export const priorityChip = (p) => h('span', { class: `prio prio-${slug(p)}`, text: p });

export const overduePill = () => h('span', { class: 'pill overdue', text: 'Overdue' });

export const slaLabel = { on_track: 'On track', at_risk: 'Due within 24 h', breached: 'Breached', met: 'Met', missed: 'Missed' };

export const slaSpan = (state_) => h('span', { class: `sla ${state_}`, text: slaLabel[state_] || state_ });
