import { $, h, svg } from './dom.js';

// Inline SVG charts (bar and trend), validated palette.

// ---------- charts (inline SVG, validated palette: series-1 blue, series-2 orange) ----------
// Rounds a maximum up to a readable axis limit (1, 2, 5 or 10 times a power of ten).
export function niceMax(v) {
  if (v <= 4) return 4;
  const mag = Math.pow(10, Math.floor(Math.log10(v)));
  const n = v / mag;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * mag;
}

export function barChart(items, { value = 'count', label = 'label', cls = () => 'bar-s1', format = (v) => String(v), name = '' } = {}) {
  if (!items.length || items.every((i) => !i[value])) return h('div', { class: 'empty', text: 'No data yet.' });
  const W = 560;
  const labelW = 178;
  const valW = 74;
  const rowH = 30;
  const max = Math.max(1, ...items.map((i) => i[value] || 0));
  const H = items.length * rowH + 6;
  const root = svg('svg', { class: 'chart', viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': name });
  items.forEach((it, i) => {
    const y = i * rowH + 4;
    const v = it[value] || 0;
    const bw = Math.max(v ? 3 : 0, (W - labelW - valW) * (v / max));
    root.append(
      svg('text', { x: 0, y: y + 19, class: 'chart-label' }, it[label]),
      svg('rect', { x: labelW, y: y + 5, width: bw, height: rowH - 12, rx: 4, class: cls(it) },
        svg('title', {}, `${it[label]}: ${format(v)}`)),
      svg('text', { x: labelW + bw + 8, y: y + 19, class: 'chart-value' }, format(v)));
  });
  return root;
}

export function trendChart(monthly) {
  const W = 640;
  const H = 270;
  const pl = 40;
  const pr = 96;
  const pt = 16;
  const pb = 30;
  const max = niceMax(Math.max(1, ...monthly.flatMap((m) => [m.created, m.resolved])));
  const x = (i) => pl + (i / (monthly.length - 1)) * (W - pl - pr);
  const y = (v) => pt + (1 - v / max) * (H - pt - pb);
  const monthName = (ym) => new Date(ym + '-01T00:00:00').toLocaleString(undefined, { month: 'short' });
  const root = svg('svg', { class: 'chart', viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': 'Monthly issues created and resolved, last 12 months' });
  for (let t = 0; t <= 4; t++) {
    const v = (max * t) / 4;
    root.append(svg('line', { x1: pl, x2: W - pr, y1: y(v), y2: y(v), class: 'grid' }),
      svg('text', { x: pl - 8, y: y(v) + 4, 'text-anchor': 'end', class: 'axis-label' }, Math.round(v)));
  }
  monthly.forEach((m, i) => root.append(svg('text', { x: x(i), y: H - 8, 'text-anchor': 'middle', class: 'axis-label' }, monthName(m.month))));
  for (const [key, cls] of [['created', 'series-1'], ['resolved', 'series-2']]) {
    root.append(svg('polyline', { points: monthly.map((m, i) => `${x(i)},${y(m[key])}`).join(' '), class: `line ${cls}`, fill: 'none' }));
    monthly.forEach((m, i) => root.append(svg('circle', { cx: x(i), cy: y(m[key]), r: 4, class: `dot ${cls}` },
      svg('title', {}, `${monthName(m.month)} ${key}: ${m[key]}`))));
  }
  const last = monthly[monthly.length - 1];
  let ly = y(last.created);
  let ry = y(last.resolved);
  if (Math.abs(ly - ry) < 18) { ly -= 9; ry += 9; }
  root.append(svg('text', { x: x(monthly.length - 1) + 10, y: ly + 4, class: 'end-label' }, `Created ${last.created}`));
  root.append(svg('text', { x: x(monthly.length - 1) + 10, y: ry + 4, class: 'end-label' }, `Resolved ${last.resolved}`));
  return root;
}

export function trendTable(monthly) {
  return h('details', { class: 'data-table' },
    h('summary', { text: 'View as table' }),
    h('div', { class: 'table-wrap', style: null },
      h('table', null,
        h('thead', null, h('tr', null, h('th', { text: 'Month' }), h('th', { class: 'num', text: 'Created' }), h('th', { class: 'num', text: 'Resolved' }))),
        h('tbody', null, monthly.map((m) => h('tr', null,
          h('td', { text: new Date(m.month + '-01T00:00:00').toLocaleString(undefined, { month: 'long', year: 'numeric' }) }),
          h('td', { class: 'num', text: m.created }), h('td', { class: 'num', text: m.resolved })))))));
}
