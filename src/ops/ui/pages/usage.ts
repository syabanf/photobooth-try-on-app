// Laporan: which layouts, backdrops and Edit AI places guests pick, as tabs over one period. A trend
// chart and a donut show the five most picked; every column, slice and row opens the gallery on its
// sheets. Counts come from the sheets saved on this device.

import { listShots } from '../../../gallery';
import { OPEN_SHOTS_EVENT, type GalleryFilter } from '../../../gallery-view';
import { dayStarts } from '../../../dashboard-stats';
import { choiceLabel } from '../../../usage-labels';
import { usage, usageTrend, type Usage, type UsageBucket, type UsageKind } from '../../../usage-stats';
import type { PageContext } from '../router';
import { el, pills } from '../kit';
import { LAYOUTS } from '../../../photobooth';

const DAY = 86_400_000;
const isoDay = (time: number) => new Date(time - new Date(time).getTimezoneOffset() * 60_000).toISOString().slice(0, 10);

/** What the page shows, kept across redraws: the tab, the period, and the filters. */
const view = {
  report: 'layout' as UsageKind,
  /** '7', '30', '90', or 'custom' for the two dates below. */
  period: '30',
  start: isoDay(Date.now() - 29 * DAY),
  end: isoDay(Date.now()),
  /** A booth id, or '' for every booth. */
  point: '',
  /** 'strip' or '4r' on the layout tab, or '' for both papers. */
  paper: '' as '' | 'strip' | '4r',
};

const TABS: { value: UsageKind; label: string; empty: string }[] = [
  { value: 'layout', label: 'Layout', empty: 'Belum ada lembar photobooth dalam periode ini.' },
  { value: 'background', label: 'Latar belakang', empty: 'Belum ada lembar photobooth yang mencatat latarnya dalam periode ini.' },
  { value: 'ai', label: 'Edit AI', empty: 'Belum ada lembar Edit AI dalam periode ini.' },
];

const PERIODS = [
  { value: '7', label: '7 hari' },
  { value: '30', label: '30 hari' },
  { value: '90', label: '90 hari' },
  { value: 'custom', label: 'Pilih tanggal' },
];

/** The days the report counts: whole local days, from the first start to `to` (exclusive). */
function period(now: number): { from: number; to: number; days: number[]; text: string } {
  if (view.period !== 'custom') {
    const count = Number(view.period);
    const days = dayStarts(count, now);
    return { from: days[0], to: now + 1, days, text: `${count} hari terakhir` };
  }
  const [first, last] = [view.start, view.end].sort();
  const from = new Date(`${first}T00:00`).getTime();
  const lastDay = new Date(`${last}T00:00`).getTime();
  const days = dayStarts(Math.round((lastDay - from) / DAY) + 1, lastDay);
  const end = new Date(lastDay);
  end.setDate(end.getDate() + 1);
  const short = (time: number) => new Date(time).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' });
  return { from, to: end.getTime(), days, text: first === last ? short(from) : `${short(from)} – ${short(lastDay)}` };
}

function select(label: string, options: [string, string][], value: string, onPick: (value: string) => void): HTMLSelectElement {
  const control = el('select', 'input select table-pick');
  control.setAttribute('aria-label', label);
  for (const [optionValue, text] of options) control.add(new Option(text, optionValue, false, optionValue === value));
  control.addEventListener('change', () => onPick(control.value));
  return control;
}

function dateInput(label: string, value: string, onPick: (value: string) => void): HTMLInputElement {
  const input = el('input', 'input usage-date');
  input.type = 'date';
  input.value = value;
  input.max = isoDay(Date.now());
  input.setAttribute('aria-label', label);
  input.addEventListener('change', () => input.value && onPick(input.value));
  return input;
}

/** Categorical colours for the five most picked, in fixed order, then grey for the rest. Checked
 *  with the dataviz palette validator against the card; the legend and rows carry names too. */
const SERIES = ['#2a78d6', '#eb6834', '#1baf7a', '#eda100', '#e87ba4'];
const OTHER = '#a3a3a0';
const colour = (slot: number) => SERIES[slot] ?? OTHER;
const count = (value: number) => value.toLocaleString('id-ID');
const svg = <K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>) => {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
  return node;
};

interface Series {
  name: string;
  colour: string;
  /** Opens the gallery on this series' sheets, optionally within one bucket. */
  open(from?: number, to?: number): void;
}

/** Stacked columns per day (per week over 90 days), the most picked at the bottom. */
function trendChart(buckets: UsageBucket[], series: Series[], weekly: boolean): HTMLElement {
  const chart = el('div', 'uchart');
  const totals = buckets.map((bucket) => bucket.counts.reduce((sum, value) => sum + value, 0));
  // An even top keeps the half-way gridline on a whole number.
  const top = Math.max(4, Math.ceil(Math.max(...totals) / 2) * 2);
  const plot = el('div', 'uchart-plot');
  for (const value of [top, top / 2]) {
    const grid = el('div', 'uchart-grid');
    grid.style.bottom = `${(value / top) * 100}%`;
    grid.append(el('span', 'uchart-grid-label', count(value)));
    plot.append(grid);
  }
  const tip = el('div', 'uchart-tip');
  tip.hidden = true;
  const columns = el('div', 'uchart-columns');
  const date = (time: number) => new Date(time).toLocaleDateString('id-ID', { day: 'numeric', month: 'short' });
  buckets.forEach((bucket, index) => {
    const column = el('div', 'uchart-col');
    const when = weekly ? `${date(bucket.start)} – ${date(bucket.end - 1)}` : new Date(bucket.start).toLocaleDateString('id-ID', { weekday: 'short', day: 'numeric', month: 'short' });
    const stack = el('div', 'uchart-stack');
    stack.style.height = `${(totals[index] / top) * 100}%`;
    bucket.counts.forEach((value, slot) => {
      if (!value) return;
      const segment = el('button', 'uchart-seg');
      segment.type = 'button';
      segment.style.flexGrow = String(value);
      segment.style.background = series[slot].colour;
      segment.setAttribute('aria-label', `${when} · ${series[slot].name}: ${count(value)} lembar`);
      segment.addEventListener('click', () => series[slot].open(bucket.start, bucket.end));
      stack.prepend(segment);
    });
    column.append(stack);
    const show = () => {
      tip.replaceChildren(el('strong', '', `${when} · ${count(totals[index])} lembar`));
      bucket.counts.forEach((value, slot) => {
        if (!value) return;
        const line = el('span', 'uchart-tip-line');
        const swatch = el('i', 'usage-swatch');
        swatch.style.background = series[slot].colour;
        line.append(swatch, el('span', '', series[slot].name), el('b', '', count(value)));
        tip.append(line);
      });
      tip.hidden = false;
      tip.style.left = `${Math.min(85, Math.max(15, ((index + 0.5) / buckets.length) * 100))}%`;
    };
    column.addEventListener('pointerenter', show);
    column.addEventListener('focusin', show);
    column.addEventListener('pointerleave', () => (tip.hidden = true));
    column.addEventListener('focusout', () => (tip.hidden = true));
    columns.append(column);
  });
  plot.append(columns, tip);

  const axis = el('div', 'uchart-axis');
  const now = Date.now();
  const step = buckets.length > 7 ? Math.ceil(buckets.length / 6) : 1;
  buckets.forEach((bucket, index) => {
    const today = !weekly && bucket.start <= now && now < bucket.end;
    const shown = (buckets.length - 1 - index) % step === 0;
    axis.append(el('span', 'uchart-tick', !shown ? '' : today ? 'Hari ini' : buckets.length > 7 ? date(bucket.start) : new Date(bucket.start).toLocaleDateString('id-ID', { weekday: 'short' })));
  });
  chart.append(plot, axis);
  return chart;
}

/** Share of the period as a ring with a 2px gap between slices, total in the middle. */
function donut(values: number[], series: Series[], total: number): HTMLElement {
  const wrap = el('div', 'udonut');
  const size = 160;
  const radius = 62;
  const circumference = 2 * Math.PI * radius;
  const ring = svg('svg', { viewBox: `0 0 ${size} ${size}`, class: 'udonut-ring', role: 'img', 'aria-label': 'Porsi tiap pilihan' });
  ring.append(svg('circle', { cx: size / 2, cy: size / 2, r: radius, fill: 'none', stroke: 'var(--surface)', 'stroke-width': 22 }));
  const gap = values.filter(Boolean).length > 1 ? 2 : 0;
  let offset = 0;
  values.forEach((value, slot) => {
    if (!value) return;
    const length = (value / total) * circumference;
    const arc = svg('circle', {
      cx: size / 2, cy: size / 2, r: radius, fill: 'none', stroke: series[slot].colour, 'stroke-width': 22,
      'stroke-dasharray': `${Math.max(0.5, length - gap)} ${circumference}`, 'stroke-dashoffset': -offset,
      transform: `rotate(-90 ${size / 2} ${size / 2})`, class: 'udonut-arc', tabindex: 0,
    });
    const title = svg('title', {});
    title.textContent = `${series[slot].name}: ${count(value)} lembar (${Math.round((value / total) * 100)}%)`;
    arc.append(title);
    arc.addEventListener('click', () => series[slot].open());
    arc.addEventListener('keydown', (event) => (event as KeyboardEvent).key === 'Enter' && series[slot].open());
    ring.append(arc);
    offset += length;
  });
  const centre = el('div', 'udonut-centre');
  centre.append(el('strong', '', count(total)), el('span', '', 'lembar'));
  const figure = el('div', 'udonut-figure');
  figure.append(ring, centre);

  const legend = el('ul', 'udonut-legend');
  values.forEach((value, slot) => {
    if (!value) return;
    const item = el('li');
    const button = el('button', 'udonut-key');
    button.type = 'button';
    const swatch = el('i', 'usage-swatch');
    swatch.style.background = series[slot].colour;
    button.append(swatch, el('span', 'udonut-name', series[slot].name), el('span', 'udonut-value', `${Math.round((value / total) * 100)}%`));
    button.addEventListener('click', () => series[slot].open());
    item.append(button);
    legend.append(item);
  });
  wrap.append(figure, legend);
  return wrap;
}

function rows(result: Usage, report: UsageKind, ops: PageContext['ops'], filter: (id: string) => GalleryFilter): HTMLElement {
  const list = el('div', 'usage-list');
  const top = result.rows[0]?.count ?? 1;
  result.rows.forEach((row, index) => {
    const [name, meta] = choiceLabel(report, row.id, ops.state.boothContent.aiPlaces);
    const button = el('button', 'usage-row');
    button.type = 'button';
    const bar = el('span', 'usage-bar');
    bar.style.width = `${Math.max(4, (row.count / top) * 100)}%`;
    bar.style.background = colour(index);
    const text = el('span', 'usage-text');
    text.append(el('span', 'rank-name', name), el('span', 'rank-meta', meta));
    button.append(text, el('span', 'usage-track'), el('span', 'usage-count', `${row.count.toLocaleString('id-ID')} · ${row.share}%`));
    button.querySelector('.usage-track')!.append(bar);
    button.title = `Buka ${name} di galeri`;
    button.addEventListener('click', () => window.dispatchEvent(new CustomEvent(OPEN_SHOTS_EVENT, { detail: filter(row.id) })));
    list.append(button);
  });
  return list;
}

export function renderUsage({ ops, redraw }: PageContext): HTMLElement {
  const root = el('div', 'card page-card ops-page');
  root.setAttribute('aria-label', 'Laporan');
  const head = el('header', 'page-head usage-head');
  head.append(
    pills(TABS, view.report, (value) => {
      view.report = value;
      redraw();
    }),
    pills(PERIODS, view.period, (value) => {
      view.period = value;
      redraw();
    }),
  );
  const change = (apply: () => void) => {
    apply();
    redraw();
  };
  const tools = el('div', 'table-tools usage-tools');
  if (view.period === 'custom')
    tools.append(
      dateInput('Dari tanggal', view.start, (value) => change(() => (view.start = value))),
      el('span', 'usage-to', 'sampai'),
      dateInput('Sampai tanggal', view.end, (value) => change(() => (view.end = value))),
    );
  const booths = ops.sites.points;
  if (!booths.some((point) => point.id === view.point)) view.point = '';
  if (booths.length > 1) tools.append(select('Booth', [['', 'Semua booth'], ...booths.map((point): [string, string] => [point.id, point.name])], view.point, (value) => change(() => (view.point = value))));
  if (view.report === 'layout')
    tools.append(select('Kertas', [['', 'Semua kertas'], ['strip', 'Strip 6×2'], ['4r', '4R']], view.paper, (value) => change(() => (view.paper = value as typeof view.paper))));
  const narrowed = !!view.point || (view.report === 'layout' && !!view.paper);
  if (narrowed) {
    const clear = el('button', 'btn btn-ghost btn-sm', 'Hapus saringan');
    clear.type = 'button';
    clear.addEventListener('click', () => change(() => ((view.point = ''), (view.paper = ''))));
    tools.append(clear);
  }
  const body = el('div', 'ops-body');
  body.append(el('p', 'card-desc', 'Menghitung…'));
  root.append(head);
  if (tools.childElementCount) root.append(tools);
  root.append(body);

  const tab = TABS.find((entry) => entry.value === view.report)!;
  const now = Date.now();
  const { from, to, days, text } = period(now);
  // Past a month, a column per week reads better than dozens of thin ones.
  const weekly = days.length > 31;
  const starts = weekly ? [from, ...days.filter((_, index) => index > 0 && (days.length - index) % 7 === 0)] : days;
  const paperOf = new Map<string, string>(LAYOUTS.map((def) => [def.id, def.paper]));
  const booth = booths.find((point) => point.id === view.point);
  const scope = [booth?.name, view.report === 'layout' && view.paper ? (view.paper === 'strip' ? 'Strip' : '4R') : '', text].filter(Boolean).join(', ');
  void listShots().then((all) => {
    const shots = all.filter((shot) => (!view.point || shot.pointId === view.point) && (view.report !== 'layout' || !view.paper || paperOf.get(shot.layout ?? '') === view.paper));
    const result = usage(shots, view.report, from, to);
    const kinds = view.report === 'background' ? ['photobooth' as const] : view.report === 'ai' ? ['ai' as const] : ['photobooth' as const, 'ai' as const];
    const filter = (id: string): GalleryFilter => ({
      label: `${choiceLabel(view.report, id, ops.state.boothContent.aiPlaces)[0]}, ${scope}`,
      from,
      to,
      kinds,
      ...(view.point ? { pointIds: [view.point] } : {}),
      ...(view.report === 'layout' ? { layouts: [id] } : view.report === 'background' ? { backgrounds: [id] } : { aiPlaces: [id] }),
    });
    const open = (detail: GalleryFilter) => window.dispatchEvent(new CustomEvent(OPEN_SHOTS_EVENT, { detail }));
    const charted = result.rows.slice(0, SERIES.length);
    const rest = result.rows.slice(SERIES.length);
    const short = (time: number) => new Date(time).toLocaleDateString('id-ID', { day: 'numeric', month: 'short' });
    const range = (start?: number, end?: number) => (start === undefined || end === undefined ? '' : `, ${short(start)}${end - start > 86_400_000 ? ` – ${short(Math.min(end, now) - 1)}` : ''}`);
    const series: Series[] = [
      ...charted.map((row, slot) => ({
        name: choiceLabel(view.report, row.id, ops.state.boothContent.aiPlaces)[0],
        colour: colour(slot),
        open: (start?: number, end?: number) => open({ ...filter(row.id), ...(start === undefined ? {} : { from: start, to: end, label: `${choiceLabel(view.report, row.id, ops.state.boothContent.aiPlaces)[0]}${range(start, end)}` }) }),
      })),
      {
        name: `Lainnya (${rest.length})`,
        colour: OTHER,
        open: (start?: number, end?: number) => {
          const ids = rest.map((row) => row.id);
          const base = filter(ids[0] ?? '');
          const key = view.report === 'layout' ? 'layouts' : view.report === 'background' ? 'backgrounds' : 'aiPlaces';
          open({ ...base, [key]: ids, label: `Pilihan lainnya${range(start, end) || `, ${scope}`}`, ...(start === undefined ? {} : { from: start, to: end }) });
        },
      },
    ];
    const summary = el('p', 'card-desc', `${result.total.toLocaleString('id-ID')} lembar · ${scope}, dari foto yang tersimpan di perangkat ini. Ketuk baris untuk membuka lembarnya di galeri.`);
    const parts: HTMLElement[] = [summary];
    if (result.rows.length) {
      const buckets = usageTrend(shots, view.report, starts, to, charted.map((row) => row.id));
      const shares = [...charted.map((row) => row.count), rest.reduce((sum, row) => sum + row.count, 0)];
      const charts = el('div', 'usage-charts');
      const trend = el('section', 'usage-chart-card');
      trend.append(el('p', 'kicker', weekly ? 'Lembar per minggu' : 'Lembar per hari'), trendChart(buckets, series, weekly));
      const share = el('section', 'usage-chart-card');
      share.append(el('p', 'kicker', 'Porsi'), donut(shares, series, result.total));
      charts.append(trend, share);
      parts.push(charts, rows(result, view.report, ops, filter));
    } else parts.push(el('p', 'tip', tab.empty));
    if (result.untracked) parts.push(el('p', 'field-hint', `${result.untracked} lembar lama tidak ikut dihitung karena tersimpan sebelum laporan ini mencatat pilihannya.`));
    body.replaceChildren(...parts);
  });
  return root;
}
