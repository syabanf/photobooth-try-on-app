// Reports over one date range: guests' taps on a service against their payments, the softcopy
// pages, sales (by day, branch, booth, shift, frame or mode) and busy hours. Every table
// exports to CSV, most also to XLSX, and the close of a day prints on one page.

import { seesBranch } from '../../access';
import { printDocument } from '../../adapters';
import { busyHours, change, compareRange, dailySeries, daysBetween, digitalReport, matchesFilter, NO_FILTER, takenByMethod, tapFunnel, totals, type Compare, type GalleryRow, type FunnelGroup, type Jenis, type ReportFilter, type Tap } from '../../insights';
import { PAYMENT_LABELS, PAYMENT_METHODS, SESSION_MODES, type SessionMode } from '../../model';
import { shiftSlip } from '../../shift';
import { revenueReport, toCsv, type GroupBy, type ReportRow } from '../../reports';
import { localTimeZone, zonedTime } from '../../time';
import { choiceLabel } from '../../../usage-labels';
import type { PageContext } from '../router';
import { act, dateTime, downloadText, drillable, el, exportButtons, money, page, pills, section, statRow, table } from '../kit';
import { JENIS, showRecords, type Drill } from './sales';

type Tab = 'funnel' | 'digital' | 'sales' | 'hours';
type Range = 'today' | '7' | '30' | 'month' | 'custom';

const view = { tab: 'funnel' as Tab, heat: 'orders' as 'orders' | 'revenue', filter: { ...NO_FILTER }, compare: 'previous' as Compare, range: '30' as Range, groupBy: 'day' as GroupBy, from: '', to: '' };

const TABS: { value: Tab; label: string }[] = [
  { value: 'funnel', label: 'Klik dan bayar' },
  { value: 'digital', label: 'Foto digital' },
  { value: 'sales', label: 'Penjualan' },
  { value: 'hours', label: 'Jam ramai' },
];

/**
 * A report the booth server counts between two local dates. The server gets a day either side
 * and the caller cuts to the venue's own dates.
 */
async function fetchReport<T>(name: string, from: string, to: string): Promise<T> {
  const day = 86_400_000;
  const query = new URLSearchParams({ from: String(Date.parse(from) - day), to: String(Date.parse(to) + 2 * day) });
  const response = await fetch(`/api/reports/${name}?${query}`, { credentials: 'same-origin' });
  if (!response.ok) throw new Error(((await response.json().catch(() => ({}))) as { error?: string }).error ?? `Server menjawab ${response.status}`);
  return (await response.json()) as T;
}

interface Answers {
  galleries: { galleries: GalleryRow[] };
  taps: { since: number | null; taps: Tap[] };
}
interface Answer<T> {
  key: string;
  data: T | null;
  error: string;
}
/** The last answer per report, fetched once per date range. */
const answers: { [K in keyof Answers]?: Answer<Answers[K]> } = {};

const count = (n: number) => n.toLocaleString('id-ID');

const RANGES: { value: Range; label: string }[] = [
  { value: 'today', label: 'Hari ini' },
  { value: '7', label: '7 hari' },
  { value: '30', label: '30 hari' },
  { value: 'month', label: 'Bulan ini' },
  { value: 'custom', label: 'Pilih tanggal' },
];

/** Monday first, as the crew reads a week; `zonedTime` counts from Sunday. */
const WEEK = [1, 2, 3, 4, 5, 6, 0];
const DAY_NAMES = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
const hourLabel = (hour: number) => `${String(hour).padStart(2, '0')}.00`;
const shortDate = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString('id-ID', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
const dayMonth = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', timeZone: 'UTC' });

const COMPARES: { value: Compare; label: string }[] = [
  { value: 'previous', label: 'Periode sebelumnya' },
  { value: 'year', label: 'Tahun lalu' },
  { value: 'none', label: 'Tanpa pembanding' },
];

/** Short amounts for chart labels: 1,2 jt, 350 rb. */
function compact(amount: number): string {
  if (Math.abs(amount) >= 1_000_000) return `${(amount / 1_000_000).toLocaleString('id-ID', { maximumFractionDigits: 1 })} jt`;
  if (Math.abs(amount) >= 1_000) return `${Math.round(amount / 1_000)} rb`;
  return String(amount);
}

/**
 * Columns per day for this range, each with a mark where the compared period stood on its matching
 * day (day 1 against day 1), so a better or worse day shows without reading numbers.
 */
function trendChart(days: readonly string[], now: readonly number[], was: readonly number[] | null, format: (value: number) => string, onDay?: (day: string) => void): HTMLElement {
  const top = Math.max(1, ...now, ...(was ?? []));
  const chart = el('div', 'trend');
  const plot = el('div', 'trend-plot');
  plot.append(el('span', 'trend-max', format(top)));
  days.forEach((day, at) => {
    const column = el('div', 'trend-col');
    column.title = `${shortDate(day)}: ${format(now[at])}${was ? ` · pembanding ${format(was[at] ?? 0)}` : ''}`;
    if (onDay && now[at]) drillable(column, () => onDay(day), column.title);
    const bar = el('span', 'trend-bar');
    bar.style.height = `${(now[at] / top) * 100}%`;
    column.append(bar);
    // A mark on an empty compared day would only underline the axis.
    if (was?.[at]) {
      const mark = el('span', 'trend-mark');
      mark.style.bottom = `${(was[at] / top) * 100}%`;
      column.append(mark);
    }
    plot.append(column);
  });
  const axis = el('div', 'trend-axis');
  // First, middle and last day, so a month of columns stays readable on a phone.
  for (const at of [...new Set([0, Math.floor((days.length - 1) / 2), days.length - 1])]) axis.append(el('span', '', shortDate(days[at])));
  chart.append(plot, axis);
  return chart;
}

/** Coloured key for a chart: this range, and the compared period when there is one. */
function chartLegend(now: string, before: string): HTMLElement {
  const legend = el('p', 'trend-legend');
  legend.append(el('span', 'trend-key trend-key--now'), now);
  if (before) legend.append(el('span', 'trend-key trend-key--before'), before);
  return legend;
}

/** One row per group: this period's bar, and a thin bar under it for the compared period. */
function compareBars(rows: readonly { label: string; now: number; before: number | null; open?: () => void }[], format: (value: number) => string, legend: HTMLElement): HTMLElement {
  const top = Math.max(1, ...rows.flatMap((row) => [row.now, row.before ?? 0]));
  const list = el('div', 'compare-bars');
  list.append(legend);
  for (const row of rows.slice(0, 12)) {
    const item = el('div', 'compare-row');
    const tracks = el('div', 'compare-tracks');
    const now = el('span', 'compare-now');
    now.style.width = `${(Math.max(0, row.now) / top) * 100}%`;
    tracks.append(now);
    if (row.before !== null) {
      const before = el('span', 'compare-before');
      before.style.width = `${(Math.max(0, row.before) / top) * 100}%`;
      tracks.append(before);
    }
    const percent = row.before === null ? null : change(row.now, row.before);
    const value = el('span', 'compare-value', format(row.now));
    if (percent !== null && percent !== 0) value.append(el('small', percent > 0 ? 'is-up' : 'is-down', ` ${percent > 0 ? '+' : ''}${percent}%`));
    item.append(el('span', 'compare-label', row.label), tracks, value);
    if (row.open) drillable(item, row.open, `${row.label} ${format(row.now)}`);
    list.append(item);
  }
  return list;
}

const GROUPS: { value: GroupBy; label: string }[] = [
  { value: 'day', label: 'Hari' },
  { value: 'branch', label: 'Cabang' },
  { value: 'booth', label: 'Booth' },
  { value: 'shift', label: 'Shift' },
  { value: 'frame', label: 'Bingkai' },
  { value: 'mode', label: 'Mode' },
];

/** The first and last day a quick range covers, in this device's time zone. */
function rangeDates(range: Range, zone: string): { from: string; to: string } {
  const day = (offset: number) => zonedTime(Date.now() - offset * 86_400_000, zone).date;
  const today = day(0);
  if (range === 'today') return { from: today, to: today };
  if (range === '7') return { from: day(6), to: today };
  if (range === 'month') return { from: `${today.slice(0, 8)}01`, to: today };
  return { from: day(29), to: today };
}

/** The records behind one group of a report. */
function groupDrill(group: GroupBy, key: string): Omit<Drill, 'label'> {
  if (group === 'day') return { from: key, to: key };
  if (group === 'branch') return { filter: { branchId: key } };
  if (group === 'booth') return { filter: { boothId: key } };
  if (group === 'shift') return { shiftId: key };
  if (group === 'frame') return { tab: 'sessions', frameId: key };
  return { tab: 'sessions', mode: key as SessionMode };
}

export function renderReports({ ops, redraw, nav }: PageContext): HTMLElement {
  const { state } = ops;
  const zone = localTimeZone();
  if (!view.from || view.range !== 'custom') Object.assign(view, rangeDates(view.range, zone));
  const inRange = (time: number) => {
    const date = zonedTime(time, zone).date;
    return date >= view.from && date <= view.to;
  };
  const actor = ops.actor();
  const { filter } = view;
  /** Orders and booth sessions between two days that the filter keeps. */
  const scope = (from: string, to: string) => {
    const within = (time: number) => {
      const date = zonedTime(time, zone).date;
      return date >= from && date <= to;
    };
    const orders = state.orders.filter((order) => seesBranch(actor, order.branchId) && matchesFilter(order, filter) && within(order.paidAt ?? order.createdAt));
    // Sessions happen at a booth, so a till, cashier or channel filter other than booth leaves none.
    const tillOnly = filter.boothId === 'cashier' || filter.channel === 'cashier' || !!filter.staffId;
    const sessions = tillOnly ? [] : state.sessions.filter((session) => seesBranch(actor, session.branchId) && (!filter.branchId || session.branchId === filter.branchId) && (!filter.boothId || session.boothId === filter.boothId) && within(session.startedAt));
    return { orders, sessions };
  };
  const { orders, sessions } = scope(view.from, view.to);
  const compared = compareRange(view.from, view.to, view.compare);
  const earlier = compared ? scope(compared.from, compared.to) : null;
  const span = (from: string, to: string) => (from === to ? dayMonth(from) : `${dayMonth(from)}–${dayMonth(to)}`);
  const period = compared ? span(compared.from, compared.to) : '';
  const legend = () => chartLegend(span(view.from, view.to), period);
  const range = span(view.from, view.to);
  /** Opens Transactions on this range and these filters, narrowed by `extra`. */
  const drill = (label: string, extra: Omit<Drill, 'label' | 'filter'> & { filter?: Partial<ReportFilter> } = {}) =>
    showRecords({ from: view.from, to: view.to, ...extra, label, filter: { ...filter, ...extra.filter } }, nav);
  const byGroup = (group: GroupBy, key: string, name: string) => drill(group === 'day' ? shortDate(key) : `${name}, ${range}`, groupDrill(group, key));
  const label = (groupBy: GroupBy, key: string): string => {
    if (groupBy === 'branch') return ops.branchName(key);
    if (groupBy === 'booth') return key === 'cashier' ? 'Kasir' : ops.boothName(key);
    if (groupBy === 'frame') return key === 'none' ? 'Tanpa bingkai' : (state.frames.find((frame) => frame.id === key)?.name ?? 'Bingkai terhapus');
    if (groupBy === 'mode') return SESSION_MODES[key as SessionMode]?.label ?? key;
    if (groupBy === 'shift') {
      const shift = state.shifts.find((entry) => entry.id === key);
      return shift ? `${ops.branchName(shift.branchId)} · ${new Date(shift.openedAt).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' })}` : 'Tanpa shift';
    }
    return key;
  };
  const revenue = (groupBy: GroupBy, data: { orders: typeof orders; sessions: typeof sessions } = { orders, sessions }) => revenueReport({ orders: data.orders, refunds: state.refunds, sessions: data.sessions, timeZone: zone, label }, groupBy);
  /** Each group's net now, beside its net in the compared period. */
  const netBars = (rows: ReportRow[], groupBy: GroupBy) => {
    const before = earlier ? new Map(revenue(groupBy, earlier).map((row) => [row.key, row.net])) : null;
    return compareBars(rows.map((row) => ({ label: row.label, now: row.net, before: before ? (before.get(row.key) ?? 0) : null, open: () => byGroup(groupBy, row.key, row.label) })), money, legend());
  };
  const sum = (rows: ReportRow[]) => rows.reduce((total, row) => ({ gross: total.gross + row.gross, refunds: total.refunds + row.refunds, net: total.net + row.net }), { gross: 0, refunds: 0, net: 0 });
  const exports = (actions: HTMLElement, name: string, headers: string[], rows: (string | number)[][], sheet?: string) => {
    exportButtons(actions, `${name}-${view.from}-to-${view.to}`, headers, () => rows, sheet);
  };

  const root = page('Laporan', 'Pilih tanggal sekali; semua tab memakai rentang yang sama. Hasil ekspor bisa dibuka di Excel atau Google Sheets.');
  root.actions.append(act(`Cetak tutup hari ${shortDate(view.to)}`, 'btn btn-outline btn-sm', () => printDayClose(view.to), 'printer'));
  const staffName = (id: string | null) => (id === null ? 'Kiosk dan booth' : (state.staff.find((person) => person.id === id)?.name ?? 'Staf terhapus'));
  const ordersOn = (match: (date: string) => boolean) => state.orders.filter((order) => seesBranch(actor, order.branchId) && match(zonedTime(order.paidAt ?? order.createdAt, zone).date));

  // ---------- the range, the filters and the tabs ----------
  const controls = el('div', 'ops-filters');
  const from = el('input', 'input');
  from.type = 'date';
  from.value = view.from;
  from.setAttribute('aria-label', 'Dari');
  const to = el('input', 'input');
  to.type = 'date';
  to.value = view.to;
  to.setAttribute('aria-label', 'Sampai');
  for (const input of [from, to]) {
    input.addEventListener('change', () => {
      view.range = 'custom';
      view.from = from.value || view.from;
      view.to = to.value || view.to;
      redraw();
    });
  }
  const dates = el('div', 'date-range');
  dates.append(from, to);
  controls.append(pills(RANGES, view.range, (range) => {
    view.range = range;
    redraw();
  }), dates);

  const choose = (name: string, value: string, options: [string, string][], onPick: (value: string) => void) => {
    const select = el('select', 'input select report-filter');
    select.setAttribute('aria-label', name);
    for (const [key, text] of options) select.add(new Option(text, key, false, key === value));
    select.addEventListener('change', () => {
      onPick(select.value);
      redraw();
    });
    return select;
  };
  const branches = ops.visibleBranches();
  const booths = ops.visibleBooths().filter((point) => !filter.branchId || point.locationId === filter.branchId);
  const filters = el('div', 'report-filters');
  filters.append(
    choose('Lokasi', filter.branchId, [['', 'Semua lokasi'], ...branches.map((branch): [string, string] => [branch.id, branch.name])], (value) => {
      filter.branchId = value;
      filter.boothId = '';
    }),
    choose('Booth', filter.boothId, [['', 'Semua booth'], ['cashier', 'Kasir (meja kasir)'], ...booths.map((point): [string, string] => [point.id, point.name])], (value) => (filter.boothId = value)),
    choose('Saluran', filter.channel, [['', 'Semua saluran'], ['cashier', 'Kasir'], ['booth', 'Booth dan kiosk']], (value) => (filter.channel = value as typeof filter.channel)),
    choose('Kasir', filter.staffId, [['', 'Semua orang'], ...state.staff.map((person): [string, string] => [person.id, person.name])], (value) => (filter.staffId = value)),
    choose('Bandingkan dengan', view.compare, COMPARES.map((entry): [string, string] => [entry.value, `Bandingkan: ${entry.label.toLowerCase()}`]), (value) => (view.compare = value as Compare)),
  );
  if (Object.values(filter).some(Boolean)) {
    filters.append(act('Hapus filter', 'btn btn-ghost btn-sm', () => {
      Object.assign(filter, NO_FILTER);
      redraw();
    }, 'close'));
  }
  root.body.append(
    pills(TABS, view.tab, (tab) => {
      view.tab = tab;
      redraw();
    }),
    controls,
    filters,
  );

  const tabs: Record<Tab, () => HTMLElement[]> = { funnel: funnelTab, digital: digitalTab, sales: salesTab, hours: hoursTab };
  root.body.append(...tabs[view.tab]());
  return root.root;

  // ---------- sales ----------
  function salesTab(): HTMLElement[] {
    const rows = revenue(view.groupBy);
    const totals = sum(rows);
    const headers = ['Kelompok', 'Pesanan', 'Sesi terjual', 'Kotor', 'Refund', 'Bersih'];
    const sales = section('Penjualan', 'Pendapatan dikelompokkan sesuai kebutuhan. Bingkai dan mode menghitung sesi booth sesuai harganya.');
    const salesChart = view.groupBy === 'day' ? dayTrend() : netBars(rows, view.groupBy);
    exports(sales.actions, `sales-${view.groupBy}`, headers, rows.map((row) => [row.label, row.orders, row.sessions, row.gross, row.refunds, row.net]), 'Penjualan');
    sales.body.append(salesChart);
    sales.body.append(
      pills(GROUPS, view.groupBy, (groupBy) => {
        view.groupBy = groupBy;
        redraw();
      }),
      statRow([
        { label: 'Kotor', value: money(totals.gross), onClick: () => drill(`Penjualan, ${range}`, { status: 'paid' }) },
        { label: 'Refund', value: money(totals.refunds), onClick: () => drill(`Refund, ${range}`, { tab: 'refunds' }) },
        { label: 'Bersih', value: money(totals.net), onClick: () => drill(`Penjualan, ${range}`, { status: 'paid' }) },
        { label: 'Sesi booth', value: String(sessions.length), hint: `${orders.filter((o) => o.status === 'paid').length} pesanan lunas`, onClick: () => drill(`Sesi booth, ${range}`, { tab: 'sessions' }) },
      ]),
      table(
        [
          { label: GROUPS.find((group) => group.value === view.groupBy)!.label, cell: (row) => row.label },
          { label: 'Pesanan', className: 'num', cell: (row) => String(row.orders) },
          { label: 'Sesi terjual', className: 'num', cell: (row) => String(row.sessions) },
          { label: 'Kotor', className: 'num', cell: (row) => money(row.gross) },
          { label: 'Refund', className: 'num', cell: (row) => (row.refunds ? `−${money(row.refunds)}` : '—') },
          { label: 'Bersih', className: 'num', cell: (row) => money(row.net) },
        ],
        rows,
        { empty: 'Tidak ada penjualan di tanggal ini.', onRow: (row) => byGroup(view.groupBy, row.key, row.label) },
      ),
    );
    return [sales.root];
  }

  /** Net revenue day by day, with the compared period's matching days as marks. */
  function dayTrend(): HTMLElement {
    const all = daysBetween(view.from, view.to);
    const days = all.slice(-62);
    const now = dailySeries(orders, state.refunds, days, zone, 'net');
    const was = compared && earlier ? dailySeries(earlier.orders, state.refunds, daysBetween(compared.from, compared.to).slice(-62), zone, 'net') : null;
    const chart = trendChart(days, now, was, compact, (day) => drill(shortDate(day), { from: day, to: day, status: 'paid' }));
    const key = chartLegend(span(days[0], days.at(-1)!), was ? period : '');
    if (days.length < all.length) key.append(' · 62 hari terakhir');
    chart.prepend(key);
    return chart;
  }

  // ---------- busy hours ----------
  function hoursTab(): HTMLElement[] {
    const grid = busyHours(orders, zone);
    const values = view.heat === 'orders' ? grid.orders : grid.revenue;
    // At least 09.00 to 21.00, the venue's usual day, widened to any hour that saw a sale.
    const used = [...Array(24).keys()].filter((hour) => WEEK.some((day) => grid.orders[day][hour] > 0));
    const first = Math.min(9, ...used);
    const hours = [...Array(Math.max(21, ...used) - first + 1).keys()].map((offset) => first + offset);
    const top = Math.max(1, ...WEEK.flatMap((day) => hours.map((hour) => values[day][hour])));
    const busy = section('Jam ramai', grid.peak ? `Paling ramai: ${DAY_NAMES[grid.peak.weekday]} ${hourLabel(grid.peak.hour)}–${hourLabel(grid.peak.hour + 1)}, ${grid.peak.orders} transaksi dalam rentang ini. Pakai untuk menyusun jadwal kru dan happy hour.` : 'Belum ada transaksi lunas di rentang ini.');
    exports(busy.actions, `busy-hours-${view.heat}`, ['Hari', ...hours.map(hourLabel)], WEEK.map((day) => [DAY_NAMES[day], ...hours.map((hour) => values[day][hour])]));
    const heat = el('table', 'heat-table');
    const head = el('tr');
    head.append(el('th', '', ''), ...hours.map((hour) => el('th', '', hourLabel(hour).slice(0, 2))));
    heat.append(head);
    for (const day of WEEK) {
      const row = el('tr');
      row.append(el('th', '', DAY_NAMES[day].slice(0, 3)));
      for (const hour of hours) {
        const value = values[day][hour];
        const cell = el('td', 'heat-cell', value ? (view.heat === 'orders' ? String(value) : `${Math.round(value / 1000)}k`) : '');
        cell.style.setProperty('--heat', String(value / top));
        cell.title = `${DAY_NAMES[day]} ${hourLabel(hour)}: ${grid.orders[day][hour]} transaksi, ${money(grid.revenue[day][hour])}`;
        if (value) drillable(cell, () => drill(`${DAY_NAMES[day]} ${hourLabel(hour)}–${hourLabel(hour + 1)}, ${range}`, { weekday: day, hour, status: 'paid' }), cell.title);
        row.append(cell);
      }
      heat.append(row);
    }
    const scroll = el('div', 'heat-scroll');
    scroll.append(heat);
    busy.body.append(
      pills([{ value: 'orders', label: 'Transaksi' }, { value: 'revenue', label: 'Pendapatan' }] as const, view.heat, (metric) => {
        view.heat = metric;
        redraw();
      }),
      scroll,
    );
    return [busy.root];
  }

  // ---------- reports the booth server counts ----------
  /** The server's answer for a date range. Asks on the first draw and redraws when it arrives. */
  function ask<K extends keyof Answers>(name: K, from: string, to: string): Answer<Answers[K]> {
    const key = `${from}|${to}`;
    const known = answers[name] as Answer<Answers[K]> | undefined;
    if (known?.key === key) return known;
    const answer: Answer<Answers[K]> = { key, data: null, error: '' };
    Object.assign(answers, { [name]: answer });
    void fetchReport<Answers[K]>(name, from, to)
      .then((data) => (answer.data = data), (error: Error) => (answer.error = error.message))
      .then(() => answers[name] === answer && redraw());
    return answer;
  }
  function waiting(error: string): HTMLElement {
    return error ? el('p', 'callout', `Angka belum bisa dimuat: ${error}`) : el('p', 'card-desc', 'Memuat angka dari server booth…');
  }
  function reload(name: keyof Answers): HTMLElement {
    return act('Muat ulang', 'btn btn-outline btn-sm', () => {
      delete answers[name];
      redraw();
    }, 'refresh');
  }

  // ---------- taps against payments ----------
  /** How often guests tap a service on the first screen, and how many of those taps end in a payment. */
  function funnelTab(): HTMLElement[] {
    const part = section('Klik dan bayar', 'Klik adalah ketukan tamu pada Photobooth Biasa atau Photobooth AI di layar awal. Satu tamu yang mengetuk dua kali dihitung dua klik.');
    part.actions.append(reload('taps'));
    const { data, error } = ask('taps', view.from, view.to);
    if (!data) {
      part.body.append(waiting(error));
      return [part.root];
    }
    if (data.since === null) {
      part.body.append(el('p', 'card-desc', 'Belum ada klik yang tercatat. Hitungan mulai saat tamu pertama mengetuk layanan di booth.'));
      return [part.root];
    }
    const taps = data.taps.filter((tap) => inRange(tap.at) && (!filter.boothId || tap.boothId === filter.boothId));
    const report = tapFunnel(taps, orders, state.refunds, data.since, zone);
    const { all } = report;
    part.body.append(
      statRow([
        { label: 'Klik layanan', value: count(all.taps), hint: `Dicatat sejak ${dateTime(data.since)}` },
        { label: 'Membuka QRIS', value: count(all.opened), hint: 'Pesanan yang sampai ke layar bayar' },
        { label: 'Bayar', value: count(all.paid), hint: money(all.net) },
        { label: 'Klik jadi bayar', value: `${all.rate}%`, hint: `${count(Math.max(0, all.taps - all.paid))} klik tanpa pembayaran` },
      ]),
    );
    const headers = ['Klik', 'Buka QRIS', 'Bayar', 'Klik jadi bayar (%)', 'Pendapatan bersih'];
    const breakdown = (title: string, first: string, file: string, rows: FunnelGroup[], name: (key: string) => string) => {
      const list = section(title, '');
      exports(list.actions, file, [first, ...headers], rows.map((row) => [name(row.key), row.taps, row.opened, row.paid, row.rate, row.net]), title);
      list.body.append(
        table(
          [
            { label: first, cell: (row) => name(row.key) },
            { label: 'Klik', className: 'num', cell: (row) => count(row.taps) },
            { label: 'Buka QRIS', className: 'num', cell: (row) => count(row.opened) },
            { label: 'Bayar', className: 'num', cell: (row) => count(row.paid) },
            { label: 'Klik jadi bayar', className: 'num', cell: (row) => `${row.rate}%` },
            { label: 'Pendapatan bersih', className: 'num', cell: (row) => money(row.net) },
          ],
          rows,
          { empty: 'Belum ada klik di rentang ini.' },
        ),
      );
      return list.root;
    };
    return [
      part.root,
      breakdown('Per layanan', 'Layanan', 'klik-layanan', report.byService, (key) => JENIS[key as Jenis]),
      breakdown('Per booth', 'Booth', 'klik-booth', report.byBooth, (id) => ops.boothName(id)),
      breakdown('Per hari', 'Tanggal', 'klik-harian', report.byDay, (date) => date),
    ];
  }

  // ---------- digital photos ----------
  /** QR pages: how many guests open them, download, share, leave an email, and which Edit AI places sell. */
  function digitalTab(): HTMLElement[] {
    const { data, error } = ask('galleries', view.from, view.to);
    const part = section('Foto digital', 'Halaman QR yang dibuka tamu, foto yang diunduh dan dibagikan, email yang ditinggalkan, dan tempat Edit AI yang dipilih. Dihitung oleh server booth.');
    if (!data) {
      part.body.append(waiting(error));
      return [part.root];
    }
    const rows = data.galleries.filter((row) => inRange(row.at) && (!filter.boothId || row.boothId === filter.boothId));
    const report = digitalReport(rows, zone);
    const percent = (part: number, whole: number) => `${whole ? Math.round((part / whole) * 100) : 0}%`;
    part.body.append(
      statRow([
        { label: 'Halaman QR dibuat', value: count(report.published), hint: `${count(report.ai)} hasil Edit AI` },
        { label: 'Dibuka tamu', value: `${report.openRate}%`, hint: `${count(report.opened)} dari ${count(report.published)} halaman` },
        { label: 'Foto diunduh', value: count(report.downloads), hint: `${count(report.shares)} kali dibagikan langsung` },
      ]),
      statRow([
        { label: 'Email tamu (setuju promo)', value: count(report.contacts), hint: `${percent(report.contacts, report.opened)} dari halaman yang dibuka` },
        { label: 'Rata-rata unduhan', value: report.opened ? (report.downloads / report.opened).toLocaleString('id-ID', { maximumFractionDigits: 1 }) : '0', hint: 'per halaman yang dibuka' },
        { label: 'Hasil Edit AI', value: percent(report.ai, report.published), hint: 'dari semua halaman QR' },
      ]),
    );
    if (ops.can('settings.manage')) {
      part.actions.append(act('Unduh email tamu', 'btn btn-outline btn-sm', async () => {
        const response = await fetch('/api/reports/contacts', { credentials: 'same-origin' });
        if (!response.ok) return;
        const { contacts } = (await response.json()) as { contacts: { at: number; email: string; boothId: string }[] };
        downloadText(toCsv(['Waktu', 'Email', 'Booth'], contacts.map((entry) => [new Date(entry.at).toISOString(), entry.email, entry.boothId ? ops.boothName(entry.boothId) : ''])), `email-tamu-${view.to}.csv`);
      }, 'download'));
    }

    const columns = (first: string, name: (key: string) => string) => [
      { label: first, cell: (group: (typeof report.byBooth)[number]) => name(group.key) },
      { label: 'Halaman QR', className: 'num', cell: (group: (typeof report.byBooth)[number]) => count(group.published) },
      { label: 'Dibuka', className: 'num', cell: (group: (typeof report.byBooth)[number]) => percent(group.opened, group.published) },
      { label: 'Unduhan', className: 'num', cell: (group: (typeof report.byBooth)[number]) => count(group.downloads) },
      { label: 'Dibagikan', className: 'num', cell: (group: (typeof report.byBooth)[number]) => count(group.shares) },
      { label: 'Email', className: 'num', cell: (group: (typeof report.byBooth)[number]) => count(group.contacts) },
    ];
    const booths = section('Per booth', 'Booth dengan tingkat buka rendah mungkin butuh petunjuk scan QR yang lebih jelas.');
    booths.body.append(table(columns('Booth', (id) => (id === 'unknown' ? 'Tidak tercatat' : ops.boothName(id))), report.byBooth, { empty: 'Belum ada halaman QR di rentang ini.' }));

    const places = state.boothContent.aiPlaces;
    const ai = section('Edit AI per tempat', 'Tempat atau template Edit AI yang dipilih tamu, termasuk Foto di Makkah.');
    ai.body.append(table(columns('Tempat', (id) => (id === 'unknown' ? 'Tidak tercatat' : choiceLabel('ai', id, places)[0])), report.byAiPlace, { empty: 'Belum ada hasil Edit AI di rentang ini.' }));

    const daily = section('Per hari', 'Unduh untuk laporan kampanye.');
    const headers = ['Tanggal', 'Halaman QR', 'Dibuka', 'Unduhan', 'Dibagikan', 'Email'];
    exports(daily.actions, 'foto-digital', headers, report.byDay.map((group) => [group.key, group.published, group.opened, group.downloads, group.shares, group.contacts]), 'Foto digital');
    daily.body.append(table(columns('Tanggal', shortDate), report.byDay, { empty: 'Belum ada halaman QR di rentang ini.' }));
    return [part.root, booths.root, ai.root, daily.root];
  }

  // ---------- the close of a day ----------
  /** One printed page for the owner: what came in, how, what went back, and every drawer. */
  function printDayClose(date: string): Promise<void> {
    const sameDay = (time: number) => zonedTime(time, zone).date === date;
    const day = ordersOn((on) => on === date);
    const sums = totals(day, state.refunds);
    const taken = takenByMethod(day);
    const given = state.refunds.filter((entry) => sameDay(entry.at) && day.some((order) => order.id === entry.orderId));
    const shifts = state.shifts.filter((shift) => seesBranch(actor, shift.branchId) && sameDay(shift.openedAt));
    const voids = state.activity.filter((entry) => entry.kind === 'order.void' && sameDay(entry.at) && seesBranch(actor, entry.branchId)).length;
    const css = '@page { size: A4; margin: 16mm } body { font: 12px/1.5 system-ui, sans-serif; color: #111; margin: 0 } h1 { font-size: 20px; margin: 0 0 2px } h2 { font-size: 14px; margin: 18px 0 6px } p { margin: 0 0 4px } table { width: 100%; border-collapse: collapse } td, th { text-align: left; padding: 4px 6px; border-bottom: 1px solid #ddd } .num { text-align: right; font-variant-numeric: tabular-nums } .muted { color: #666 }';
    return printDocument(css, (doc) => {
      const node = (tag: string, text = '', className = '') => {
        const element = doc.createElement(tag);
        element.textContent = text;
        if (className) element.className = className;
        return element;
      };
      const grid = (rows: [string, string][]) => {
        const body = doc.createElement('table');
        for (const [left, right] of rows) {
          const row = doc.createElement('tr');
          row.append(node('td', left), node('td', right, 'num'));
          body.append(row);
        }
        return body;
      };
      doc.body.append(
        node('h1', `Tutup hari ${ops.account.business}`),
        node('p', new Date(`${date}T00:00:00Z`).toLocaleDateString('id-ID', { dateStyle: 'full', timeZone: 'UTC' }), 'muted'),
        node('p', `Dicetak ${new Date().toLocaleString('id-ID')} oleh ${actor?.name ?? 'staf'}`, 'muted'),
        node('h2', 'Penjualan'),
        grid([
          ['Transaksi lunas', String(sums.orders)],
          ['Pendapatan kotor', money(sums.gross)],
          ['Refund', `−${money(sums.refunds)}`],
          ['Pendapatan bersih', money(sums.net)],
          ['Diskon diberikan', money(sums.discount)],
          ['Sesi foto terjual', String(sums.sessions)],
          ['Cetakan tambahan', String(sums.prints)],
          ['Pesanan dibatalkan', String(voids)],
        ]),
        node('h2', 'Uang masuk per metode'),
        grid(PAYMENT_METHODS.map((method) => [PAYMENT_LABELS[method], money(taken[method])])),
        node('h2', 'Tunai per shift'),
        shifts.length
          ? grid(
              shifts.map((shift) => {
                const slip = shiftSlip(shift, state.orders, state.refunds);
                const counted = slip.countedCash === null ? 'belum ditutup' : `dihitung ${money(slip.countedCash)}, selisih ${money(slip.variance ?? 0)}`;
                return [`${ops.branchName(shift.branchId)} · ${staffName(shift.staffId)}`, `seharusnya ${money(slip.expectedCash)} · ${counted}`];
              }),
            )
          : node('p', 'Tidak ada shift hari ini.', 'muted'),
        node('h2', 'Refund'),
        given.length ? grid(given.map((entry) => [`${new Date(entry.at).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })} · ${entry.reason} · disetujui ${staffName(entry.supervisorId)}`, money(entry.amount)])) : node('p', 'Tidak ada refund.', 'muted'),
      );
    });
  }
}
