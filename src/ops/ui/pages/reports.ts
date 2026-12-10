// Reports over one date range: a summary against the period before, sales (by day, branch, booth,
// shift, frame or mode), products, payments by method with fees, cash per shift, busy hours, each
// cashier's sales, refunds and cancellations, vouchers and discounts, the floor (queue, gate and AI
// prints), and the settlement check of a gateway export. Every table exports to CSV, sales and
// payments also to XLSX, and the close of a day prints on one page.

import { seesBranch } from '../../access';
import { printDocument } from '../../adapters';
import { busyHours, change, compareRange, dailySeries, daysBetween, digitalReport, discountReport, printerDays, printerReport, uptimeDays, uptimeReport, marketingReport, matchesFilter, NO_FILTER, staffReport, takenByMethod, totals, type Compare, type Metric, type GalleryRow, type ReportFilter, type Totals } from '../../insights';
import { xlsx } from '../../encoders';
import { PAYMENT_LABELS, PAYMENT_METHODS, SESSION_MODES, type LineKind, type PaymentMethod, type SessionMode } from '../../model';
import { paymentReport, type PaymentGroup } from '../../payments';
import { shiftSlip } from '../../shift';
import { bestSellers, floorReport, parseGatewayCsv, PRODUCT_LABELS, reconcileSettlement, revenueReport, toCsv, type GroupBy, type ReportRow, type Settlement } from '../../reports';
import { localTimeZone, zonedTime } from '../../time';
import { choiceLabel } from '../../../usage-labels';
import { digestText, weeklyDigest, type WeeklyInput } from '../../weekly';
import type { PageContext } from '../router';
import { act, badge, dateTime, downloadBytes, downloadText, drillable, el, fileInput, money, notice, page, pills, section, statRow, table } from '../kit';
import { showRecords, type Drill } from './sales';

type Tab = 'summary' | 'marketing' | 'digital' | 'printers' | 'uptime' | 'sales' | 'products' | 'payments' | 'cash' | 'hours' | 'staff' | 'discounts' | 'floor' | 'settlement';
type Range = 'today' | '7' | '30' | 'month' | 'custom';

const view = { tab: 'summary' as Tab, heat: 'orders' as 'orders' | 'revenue', filter: { ...NO_FILTER }, compare: 'previous' as Compare, metric: 'net' as Metric, range: '30' as Range, groupBy: 'day' as GroupBy, payGroup: 'method' as PaymentGroup, from: '', to: '', settlement: null as Settlement | null, fileName: '' };

const TABS: { value: Tab; label: string }[] = [
  { value: 'summary', label: 'Ringkasan' },
  { value: 'marketing', label: 'Marketing' },
  { value: 'digital', label: 'Foto digital' },
  { value: 'printers', label: 'Printer' },
  { value: 'uptime', label: 'Booth online' },
  { value: 'sales', label: 'Penjualan' },
  { value: 'products', label: 'Produk' },
  { value: 'payments', label: 'Pembayaran' },
  { value: 'cash', label: 'Tunai' },
  { value: 'hours', label: 'Jam ramai' },
  { value: 'staff', label: 'Kasir' },
  { value: 'discounts', label: 'Voucher dan diskon' },
  { value: 'floor', label: 'Lantai' },
  { value: 'settlement', label: 'Rekonsiliasi' },
];

/**
 * The QR pages the booth published between two local dates. The server gets a day either side
 * and the caller cuts to the venue's own dates.
 */
async function fetchGalleries(from: string, to: string): Promise<GalleryRow[]> {
  const day = 86_400_000;
  const query = new URLSearchParams({ from: String(Date.parse(from) - day), to: String(Date.parse(to) + 2 * day) });
  const response = await fetch(`/api/reports/galleries?${query}`, { credentials: 'same-origin' });
  if (!response.ok) throw new Error(((await response.json().catch(() => ({}))) as { error?: string }).error ?? `Server menjawab ${response.status}`);
  return ((await response.json()) as { galleries: GalleryRow[] }).galleries;
}

const count = (n: number) => n.toLocaleString('id-ID');

/** The booth server's QR page counts for one date range, fetched once per range. */
let galleries: { key: string; rows: GalleryRow[] | null; error: string } = { key: '', rows: null, error: '' };

const RANGES: { value: Range; label: string }[] = [
  { value: 'today', label: 'Hari ini' },
  { value: '7', label: '7 hari' },
  { value: '30', label: '30 hari' },
  { value: 'month', label: 'Bulan ini' },
  { value: 'custom', label: 'Pilih tanggal' },
];

const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/** Monday first, as the crew reads a week; `zonedTime` counts from Sunday. */
const WEEK = [1, 2, 3, 4, 5, 6, 0];
const DAY_NAMES = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
const hourLabel = (hour: number) => `${String(hour).padStart(2, '0')}.00`;
const shortDate = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString('id-ID', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
const dayMonth = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', timeZone: 'UTC' });

/** "Naik 12% dari 1–7 Nov", or a plain note when the period before had nothing. */
function versus(now: number, before: number, period: string): string {
  const percent = change(now, before);
  if (percent === null) return now ? `Tidak ada data ${period} untuk dibandingkan` : '';
  return percent === 0 ? `Sama dengan ${period}` : `${percent > 0 ? 'Naik' : 'Turun'} ${Math.abs(percent)}% dari ${period}`;
}

const COMPARES: { value: Compare; label: string }[] = [
  { value: 'previous', label: 'Periode sebelumnya' },
  { value: 'year', label: 'Tahun lalu' },
  { value: 'none', label: 'Tanpa pembanding' },
];

const METRICS: { value: Metric; label: string }[] = [
  { value: 'net', label: 'Pendapatan bersih' },
  { value: 'orders', label: 'Transaksi' },
  { value: 'sessions', label: 'Sesi foto' },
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
function groupDrill(group: GroupBy | PaymentGroup, key: string): Omit<Drill, 'label'> {
  if (group === 'day') return { from: key, to: key };
  if (group === 'branch') return { filter: { branchId: key } };
  if (group === 'booth') return { filter: { boothId: key } };
  if (group === 'shift') return { shiftId: key };
  if (group === 'method') return { method: key as PaymentMethod, status: 'paid' };
  if (group === 'product') return { kind: key as LineKind };
  if (group === 'frame') return { tab: 'sessions', frameId: key };
  return { tab: 'sessions', mode: key as SessionMode };
}

export function renderReports({ ops, redraw, nav }: PageContext): HTMLElement {
  const { state } = ops;
  const zone = localTimeZone();
  const today = zonedTime(Date.now(), zone).date;
  if (!view.from || view.range !== 'custom') Object.assign(view, rangeDates(view.range, zone));
  const inRange = (time: number) => {
    const date = zonedTime(time, zone).date;
    return date >= view.from && date <= view.to;
  };
  const actor = ops.actor();
  const { filter } = view;
  /** Orders, booth sessions and refunds between two days that the filter keeps. */
  const scope = (from: string, to: string) => {
    const within = (time: number) => {
      const date = zonedTime(time, zone).date;
      return date >= from && date <= to;
    };
    const orders = state.orders.filter((order) => seesBranch(actor, order.branchId) && matchesFilter(order, filter) && within(order.paidAt ?? order.createdAt));
    const ids = new Set(orders.map((order) => order.id));
    // Sessions happen at a booth, so a till, cashier or channel filter other than booth leaves none.
    const tillOnly = filter.boothId === 'cashier' || filter.channel === 'cashier' || !!filter.staffId;
    const sessions = tillOnly ? [] : state.sessions.filter((session) => seesBranch(actor, session.branchId) && (!filter.branchId || session.branchId === filter.branchId) && (!filter.boothId || session.boothId === filter.boothId) && within(session.startedAt));
    return { orders, sessions, refunds: state.refunds.filter((refund) => within(refund.at) && ids.has(refund.orderId)) };
  };
  const { orders, sessions, refunds } = scope(view.from, view.to);
  const compared = compareRange(view.from, view.to, view.compare);
  const earlier = compared ? scope(compared.from, compared.to) : null;
  const span = (from: string, to: string) => (from === to ? dayMonth(from) : `${dayMonth(from)}–${dayMonth(to)}`);
  const period = compared ? span(compared.from, compared.to) : '';
  const legend = () => chartLegend(span(view.from, view.to), period);
  const range = span(view.from, view.to);
  /** Opens Transactions on this range and these filters, narrowed by `extra`. */
  const drill = (label: string, extra: Omit<Drill, 'label' | 'filter'> & { filter?: Partial<ReportFilter> } = {}) =>
    showRecords({ from: view.from, to: view.to, ...extra, label, filter: { ...filter, ...extra.filter } }, nav);
  const byGroup = (group: GroupBy | PaymentGroup, key: string, name: string) => drill(group === 'day' ? shortDate(key) : `${name}, ${range}`, groupDrill(group, key));
  const label = (groupBy: GroupBy, key: string): string => {
    if (groupBy === 'branch') return ops.branchName(key);
    if (groupBy === 'booth') return key === 'cashier' ? 'Kasir' : ops.boothName(key);
    if (groupBy === 'product') return PRODUCT_LABELS[key as LineKind] ?? key;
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
    actions.append(act('CSV', 'btn btn-outline btn-sm', () => downloadText(toCsv(headers, rows), `${name}-${view.from}-to-${view.to}.csv`), 'download'));
    if (sheet) actions.append(act('XLSX', 'btn btn-outline btn-sm', () => downloadBytes(xlsx(sheet, headers, rows), `${name}-${view.from}-to-${view.to}.xlsx`, XLSX_TYPE), 'download'));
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

  const tabs: Record<Tab, () => HTMLElement[]> = { summary: summaryTab, marketing: marketingTab, digital: digitalTab, printers: printersTab, uptime: uptimeTab, sales: salesTab, products: productsTab, payments: paymentsTab, cash: cashTab, hours: hoursTab, staff: staffTab, discounts: discountsTab, floor: floorTab, settlement: settlementTab };
  root.body.append(...tabs[view.tab]());
  return root.root;

  // ---------- sales ----------
  function salesTab(): HTMLElement[] {
    const rows = revenue(view.groupBy);
    const totals = sum(rows);
    const headers = ['Kelompok', 'Pesanan', 'Sesi terjual', 'Kotor', 'Refund', 'Bersih'];
    const sales = section('Penjualan', 'Pendapatan dikelompokkan sesuai kebutuhan. Bingkai dan mode menghitung sesi booth sesuai harganya.');
    const salesChart = view.groupBy === 'day' ? dayTrend('net') : netBars(rows, view.groupBy);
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

  // ---------- products ----------
  function productsTab(): HTMLElement[] {
    const rows = revenue('product');
    const totals = sum(rows);
    const products = section('Yang terjual', 'Setiap jenis barang yang terjual, dari baris pesanan: sesi foto, preset AI (booth dan kiosk), cetakan tambahan, cetak ulang dan merchandise. Refund dihitung pada baris yang dikembalikan.');
    exports(products.actions, 'products', ['Produk', 'Pesanan', 'Kotor', 'Refund', 'Bersih', 'Porsi dari bersih'], rows.map((row) => [row.label, row.orders, row.gross, row.refunds, row.net, totals.net ? Math.round((row.net / totals.net) * 100) : 0]), 'Produk');
    products.body.append(
      netBars(rows, 'product'),
      statRow(rows.slice(0, 4).map((row) => ({ label: row.label, value: money(row.net), hint: `${totals.net ? Math.round((row.net / totals.net) * 100) : 0}% dari bersih · ${row.orders} pesanan`, onClick: () => byGroup('product', row.key, row.label) }))),
      table(
        [
          { label: 'Produk', cell: (row) => row.label },
          { label: 'Pesanan', className: 'num', cell: (row) => String(row.orders) },
          { label: 'Kotor', className: 'num', cell: (row) => money(row.gross) },
          { label: 'Refund', className: 'num', cell: (row) => (row.refunds ? `−${money(row.refunds)}` : '—') },
          { label: 'Bersih', className: 'num', cell: (row) => money(row.net) },
          { label: 'Porsi', className: 'num', cell: (row) => `${totals.net ? Math.round((row.net / totals.net) * 100) : 0}%` },
        ],
        rows,
        { empty: 'Tidak ada penjualan di tanggal ini.', onRow: (row) => byGroup('product', row.key, row.label) },
      ),
    );
    const top = bestSellers(orders).slice(0, 10);
    const best = section('Terlaris', 'Sepuluh item yang paling banyak terjual menurut jumlah, tanpa baris yang di-refund. Peringkat bingkai menurut sesi ada di Penjualan → Bingkai.');
    exports(best.actions, 'best-sellers', ['Item', 'Terjual', 'Pendapatan'], top.map((row) => [row.label, row.qty, row.revenue]));
    best.body.append(table([{ label: 'Item', cell: (row) => row.label }, { label: 'Terjual', className: 'num', cell: (row) => String(row.qty) }, { label: 'Pendapatan', className: 'num', cell: (row) => money(row.revenue) }], top, { empty: 'Belum ada yang terjual.' }));
    return [products.root, best.root];
  }

  // ---------- payments ----------
  function paymentsTab(): HTMLElement[] {
    const payRows = paymentReport(
      { orders, refunds, dayOf: (time) => zonedTime(time, zone).date, label: (group, key) => (group === 'method' ? PAYMENT_LABELS[key as PaymentMethod] : label(group, key)) },
      view.payGroup,
    );
    const payTotals = payRows.reduce((sum, row) => ({ count: sum.count + row.count, gross: sum.gross + row.gross, fees: sum.fees + row.fees, refunds: sum.refunds + row.refunds, net: sum.net + row.net }), { count: 0, gross: 0, fees: 0, refunds: 0, net: 0 });
    const PAY_GROUPS: { value: PaymentGroup; label: string }[] = [
      { value: 'method', label: 'Metode' },
      { value: 'day', label: 'Hari' },
      { value: 'branch', label: 'Cabang' },
      { value: 'booth', label: 'Booth' },
      { value: 'shift', label: 'Shift' },
    ];
    const pays = section('Pembayaran', 'Uang masuk per metode, biaya prosesnya, dan yang sampai ke bank atau laci setelah refund. Tanggalnya sama dengan di atas.');
    const payHeaders = ['Kelompok', 'Pembayaran', 'Kotor', 'Biaya', 'Refund', 'Bersih'];
    const payCells = (row: (typeof payRows)[number]) => [row.label, row.count, row.gross, row.fees, row.refunds, row.net];
    const payFile = `payments-${view.payGroup}-${view.from}-to-${view.to}`;
    pays.actions.append(
      act('CSV', 'btn btn-outline btn-sm', () => downloadText(toCsv(payHeaders, payRows.map(payCells)), `${payFile}.csv`), 'download'),
      act('XLSX', 'btn btn-outline btn-sm', () => downloadBytes(xlsx('Pembayaran', payHeaders, payRows.map(payCells)), `${payFile}.xlsx`, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'), 'download'),
    );
    const earlierPays = earlier && view.payGroup !== 'day' ? new Map(paymentReport({ orders: earlier.orders, refunds: earlier.refunds, dayOf: (time) => zonedTime(time, zone).date, label: () => '' }, view.payGroup).map((row) => [row.key, row.net])) : null;
    pays.body.append(
      pills(PAY_GROUPS, view.payGroup, (group) => {
        view.payGroup = group;
        redraw();
      }),
      view.payGroup === 'day' ? dayTrend('net') : compareBars(payRows.map((row) => ({ label: row.label, now: row.net, before: earlierPays ? (earlierPays.get(row.key) ?? 0) : null, open: () => byGroup(view.payGroup, row.key, row.label) })), money, legend()),
      statRow([
        ...PAYMENT_METHODS.map((method) => {
          const row = paymentReport({ orders, refunds, dayOf: () => '', label: () => '' }, 'method').find((entry) => entry.key === method);
          return { label: PAYMENT_LABELS[method], value: money(row?.gross ?? 0), hint: row ? `${row.count} pembayaran · biaya ${money(row.fees)}` : 'Tidak ada', onClick: row ? () => byGroup('method', method, PAYMENT_LABELS[method]) : undefined };
        }),
      ]),
      table(
        [
          { label: PAY_GROUPS.find((group) => group.value === view.payGroup)!.label, cell: (row) => row.label },
          { label: 'Pembayaran', className: 'num', cell: (row) => String(row.count) },
          { label: 'Kotor', className: 'num', cell: (row) => money(row.gross) },
          { label: 'Biaya', className: 'num', cell: (row) => (row.fees ? `−${money(row.fees)}` : '—') },
          { label: 'Refund', className: 'num', cell: (row) => (row.refunds ? `−${money(row.refunds)}` : '—') },
          { label: 'Bersih', className: 'num', cell: (row) => money(row.net) },
        ],
        payRows,
        { empty: 'Tidak ada pembayaran di tanggal ini.', onRow: (row) => byGroup(view.payGroup, row.key, row.label) },
      ),
      el('p', 'field-hint', `${payTotals.count} pembayaran · kotor ${money(payTotals.gross)} · biaya ${money(payTotals.fees)} · refund ${money(payTotals.refunds)} · bersih ${money(payTotals.net)}`),
    );
    return [pays.root];
  }

  // ---------- cash ----------
  function cashTab(): HTMLElement[] {
    const shifts = state.shifts.filter((shift) => seesBranch(actor, shift.branchId) && inRange(shift.openedAt)).sort((a, b) => b.openedAt - a.openedAt);
    const deposits = section('Tunai per shift', 'Laci di akhir setiap shift: berapa yang seharusnya ada, berapa yang dihitung, dan selisihnya. Shift yang masih buka menampilkan jumlah seharusnya sejauh ini.');
    const slips = shifts.map((shift) => ({ shift, slip: shiftSlip(shift, state.orders, state.refunds) }));
    const depositHeaders = ['Cabang', 'Dibuka', 'Ditutup', 'Modal awal', 'Tunai masuk', 'Refund tunai', 'Seharusnya', 'Dihitung', 'Selisih'];
    const depositCells = ({ shift, slip }: (typeof slips)[number]) => [ops.branchName(shift.branchId), new Date(shift.openedAt).toISOString(), shift.closedAt ? new Date(shift.closedAt).toISOString() : '', slip.openingCash, slip.byMethod.cash, slip.refundsByMethod.cash, slip.expectedCash, slip.countedCash ?? '', slip.variance ?? ''];
    deposits.actions.append(act('CSV', 'btn btn-outline btn-sm', () => downloadText(toCsv(depositHeaders, slips.map(depositCells)), `cash-shifts-${view.from}-to-${view.to}.csv`), 'download'));
    deposits.body.append(
      table(
        [
          { label: 'Cabang', cell: ({ shift }: (typeof slips)[number]) => ops.branchName(shift.branchId) },
          { label: 'Dibuka', cell: ({ shift }) => new Date(shift.openedAt).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' }) },
          { label: 'Ditutup', cell: ({ shift }) => (shift.closedAt ? new Date(shift.closedAt).toLocaleTimeString('id-ID', { timeStyle: 'short' }) : badge('Buka', 'ok')) },
          { label: 'Modal awal', className: 'num', cell: ({ slip }) => money(slip.openingCash) },
          { label: 'Tunai masuk', className: 'num', cell: ({ slip }) => money(slip.byMethod.cash) },
          { label: 'Refund tunai', className: 'num', cell: ({ slip }) => (slip.refundsByMethod.cash ? `−${money(slip.refundsByMethod.cash)}` : '—') },
          { label: 'Seharusnya', className: 'num', cell: ({ slip }) => money(slip.expectedCash) },
          { label: 'Dihitung', className: 'num', cell: ({ slip }) => (slip.countedCash === null ? '—' : money(slip.countedCash)) },
          { label: 'Selisih', className: 'num', cell: ({ slip }) => (slip.variance === null ? '—' : badge(slip.variance === 0 ? 'Cocok' : `${slip.variance > 0 ? '+' : ''}${money(slip.variance)}`, slip.variance === 0 ? 'ok' : 'warn')) },
        ],
        slips,
        { empty: 'Tidak ada shift di tanggal ini.', onRow: ({ shift }) => drill(`Shift ${label('shift', shift.id)}`, { shiftId: shift.id, from: '', to: '' }) },
      ),
    );
    return [deposits.root];
  }

  // ---------- floor ----------
  function floorTab(): HTMLElement[] {
    const tickets = state.tickets.filter((ticket) => inRange(ticket.createdAt) && ticket.boothIds.some((boothId) => seesBranch(actor, ops.branchOf(boothId))));
    const faces = state.faces.filter((face) => inRange(face.createdAt) && seesBranch(actor, ops.branchOf(face.boothId)));
    const floor = floorReport({ tickets, faces, orders, timeZone: zone });
    const report = section('Lantai', 'Jalannya hari di lantai: antrean, kamera gerbang, dan cetakan AI yang dibeli rombongan di booth atau kiosk.');
    exports(report.actions, 'floor-by-hour', ['Jam', 'Tiket'], floor.byHour.map((count, hour) => [`${String(hour).padStart(2, '0')}:00`, count]));
    const busiest = Math.max(...floor.byHour);
    const chart = el('div', 'hour-bars');
    chart.setAttribute('role', 'img');
    chart.setAttribute('aria-label', `Tiket per jam; jam tersibuk punya ${busiest} tiket.`);
    for (const [hour, count] of floor.byHour.entries()) {
      if (hour < 7 || hour > 22) continue;
      const bar = el('div', 'hour-bar');
      const fill = el('span', `hour-bar-fill${count === busiest && busiest > 0 ? ' is-peak' : ''}`);
      fill.style.height = `${busiest ? (count / busiest) * 100 : 0}%`;
      bar.title = `${String(hour).padStart(2, '0')}:00 · ${count} tiket`;
      bar.append(el('span', 'hour-bar-count', count ? String(count) : ''), fill, el('span', 'hour-bar-label', String(hour).padStart(2, '0')));
      chart.append(bar);
    }
    report.body.append(
      statRow([
        { label: 'Tiket', value: String(floor.tickets), hint: `${floor.served} dilayani · ${floor.skipped} dilewati` },
        { label: 'Rata-rata tunggu', value: floor.averageWait === null ? '—' : `${Math.round(floor.averageWait)} menit`, hint: 'Dari tiket sampai dipanggil' },
        { label: 'Rombongan difoto', value: String(floor.partiesPhotographed), hint: `${floor.faces} wajah di gerbang` },
        { label: 'Cetakan AI', onClick: () => drill(`Cetakan AI, ${range}`, { kind: 'preset' }), value: String(floor.presetPrints), hint: floor.partiesPhotographed ? `${(floor.presetPrints / floor.partiesPhotographed).toLocaleString('id-ID', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} per rombongan · ${money(floor.presetRevenue)}` : money(floor.presetRevenue) },
      ]),
      el('p', 'kicker', 'Tiket per jam, 07.00 sampai 22.00'),
      chart,
    );
    return [report.root];
  }

  // ---------- settlement ----------
  function settlementTab(): HTMLElement[] {
    const settle = section('Rekonsiliasi', 'Unggah ekspor settlement QRIS dari gateway untuk dicocokkan dengan pembayaran yang tercatat di sini.');
    const upload = fileInput('.csv,text/csv', async (file) => {
      try {
        const rowsIn = parseGatewayCsv(await file.text());
        const payments = state.orders.flatMap((order) => order.payments);
        view.settlement = reconcileSettlement(payments, rowsIn);
        view.fileName = file.name;
        redraw();
      } catch (error) {
        notice((error as Error).message, 'error');
      }
    });
    settle.actions.append(upload, act('Unggah ekspor', 'btn btn-outline btn-sm', () => upload.click(), 'upload'));
    const result = view.settlement;
    if (!result) {
      settle.body.append(el('p', 'card-desc', 'File perlu kolom referensi (order_id) dan nominal (gross_amount); kolom status dan fee dibaca bila ada.'));
    } else {
      settle.body.append(
        el('p', 'card-desc', view.fileName),
        statRow([
          { label: 'Cocok', value: String(result.matched.length) },
          { label: 'Nominal berbeda', value: String(result.mismatched.length) },
          { label: 'Hanya di gateway', value: String(result.missingInLedger.length) },
          { label: 'Hanya di pembukuan', value: String(result.missingInGateway.length) },
        ]),
        el('p', 'card-desc', `Pembukuan ${money(result.ledgerTotal)} · gateway ${money(result.gatewayTotal)} · biaya ${money(result.fees)} · selisih ${money(result.gatewayTotal - result.ledgerTotal)}`),
        table(
          [
            { label: 'Referensi', cell: (row: { reference: string; problem: string; ledger: string; gateway: string }) => row.reference },
            { label: 'Masalah', cell: (row) => badge(row.problem, 'warn') },
            { label: 'Pembukuan', className: 'num', cell: (row) => row.ledger },
            { label: 'Gateway', className: 'num', cell: (row) => row.gateway },
          ],
          [
            ...result.mismatched.map((row) => ({ reference: row.reference, problem: 'Nominal berbeda', ledger: money(row.ledger), gateway: money(row.gateway) })),
            ...result.missingInLedger.map((row) => ({ reference: row.reference, problem: 'Tidak ada di pembukuan', ledger: '—', gateway: money(row.amount) })),
            ...result.missingInGateway.map((payment) => ({ reference: payment.reference, problem: 'Belum diselesaikan', ledger: money(payment.amount), gateway: '—' })),
          ],
          { empty: 'Semua cocok.' },
        ),
      );
      settle.actions.append(
        act('Ekspor hasil', 'btn btn-ghost btn-sm', () =>
          downloadText(
            toCsv(['Referensi', 'Masalah', 'Pembukuan', 'Gateway'], [
              ...result.matched.map((row) => [row.reference, 'Cocok', row.amount, row.amount]),
              ...result.mismatched.map((row) => [row.reference, 'Nominal berbeda', row.ledger, row.gateway]),
              ...result.missingInLedger.map((row) => [row.reference, 'Tidak ada di pembukuan', '', row.amount]),
              ...result.missingInGateway.map((payment) => [payment.reference, 'Belum diselesaikan', payment.amount, '']),
            ]),
            `settlement-${today}.csv`,
          ),
        'download'),
      );
    }
    return [settle.root];
  }

  // ---------- summary ----------
  function summaryTab(): HTMLElement[] {
    const now = totals(orders, state.refunds);
    const was = earlier ? totals(earlier.orders, state.refunds) : null;
    const summary = section('Ringkasan', compared ? `Angka utama rentang ini, dibanding ${COMPARES.find((entry) => entry.value === view.compare)!.label.toLowerCase()} (${period}). Refund dihitung pada tanggal pesanannya.` : 'Angka utama rentang ini. Refund dihitung pada tanggal pesanannya.');
    const tile = (label: string, pick: (t: Totals) => number, format: (n: number) => string = (n) => n.toLocaleString('id-ID')) => ({ label, value: format(pick(now)), hint: was ? versus(pick(now), pick(was), period) : '' });
    summary.body.append(
      statRow([
        { ...tile('Pendapatan bersih', (t) => t.net, money), onClick: () => drill(`Penjualan, ${range}`, { status: 'paid' }) },
        { ...tile('Transaksi', (t) => t.orders), onClick: () => drill(`Transaksi lunas, ${range}`, { status: 'paid' }) },
        { ...tile('Rata-rata per transaksi', (t) => t.average, money), onClick: () => drill(`Transaksi lunas, ${range}`, { status: 'paid' }) },
      ]),
      statRow([
        { ...tile('Sesi foto', (t) => t.sessions), onClick: () => drill(`Pesanan dengan sesi foto, ${range}`, { kind: 'session', status: 'paid' }) },
        { ...tile('Cetakan tambahan', (t) => t.prints), onClick: () => drill(`Pesanan dengan cetakan, ${range}`, { kind: 'print', status: 'paid' }) },
        { label: 'Diskon dan refund', value: money(now.discount + now.refunds), hint: `Diskon ${money(now.discount)} · refund ${money(now.refunds)}`, onClick: () => drill(`Refund, ${range}`, { tab: 'refunds' }) },
      ]),
    );

    summary.actions.append(
      act('Cetak ringkasan mingguan', 'btn btn-outline btn-sm', async () => {
        const input = await weeklyInput();
        await printWeekly(input);
      }, 'printer'),
      act('Salin ringkasan mingguan', 'btn btn-outline btn-sm', async () => {
        const input = await weeklyInput();
        await navigator.clipboard.writeText(digestText(input, weeklyDigest(input)));
        notice('Ringkasan mingguan tersalin. Tempel di chat atau email ke pemilik.', 'ok');
      }, 'copy'),
    );

    const daily = section('Per hari', compared ? `Batang untuk rentang ini; garis untuk ${period}, hari ke hari.` : 'Setiap hari dalam rentang ini.');
    daily.body.append(
      pills(METRICS, view.metric, (metric) => {
        view.metric = metric;
        redraw();
      }),
      dayTrend(view.metric),
    );
    return [summary.root, daily.root];
  }

  /** A day-by-day chart of one measure, with the compared period's matching days as marks. */
  function dayTrend(metric: Metric): HTMLElement {
    const all = daysBetween(view.from, view.to);
    const days = all.slice(-62);
    const now = dailySeries(orders, state.refunds, days, zone, metric);
    const was = compared && earlier ? dailySeries(earlier.orders, state.refunds, daysBetween(compared.from, compared.to).slice(-62), zone, metric) : null;
    const format = metric === 'net' ? compact : (value: number) => value.toLocaleString('id-ID');
    const chart = trendChart(days, now, was, format, (day) => drill(shortDate(day), { from: day, to: day, status: 'paid' }));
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

  // ---------- cashiers, refunds and cancellations ----------
  function staffTab(): HTMLElement[] {
    // Orders are cancelled at the till, so a booth or kiosk filter leaves no cancellations.
    const boothOnly = filter.channel === 'booth' || (!!filter.boothId && filter.boothId !== 'cashier');
    const voids = boothOnly ? [] : state.activity.filter((entry) => entry.kind === 'order.void' && inRange(entry.at) && seesBranch(actor, entry.branchId) && (!filter.branchId || entry.branchId === filter.branchId) && (!filter.staffId || entry.staffId === filter.staffId));
    const rows = staffReport(orders, refunds, voids);
    const earlierSales = earlier ? new Map(staffReport(earlier.orders, [], []).map((row) => [row.staffId, row.gross])) : null;
    // Sales nobody rang up came from the kiosk and the booths.
    const byStaff = (staffId: string | null) => drill(`${staffName(staffId)}, ${range}`, staffId ? { filter: { staffId } } : { filter: { channel: 'booth' } });
    const people = section('Per kasir', 'Penjualan lunas yang dibuat tiap orang, refund yang mereka minta, refund yang mereka setujui dengan PIN, dan pesanan yang mereka batalkan.');
    const headers = ['Nama', 'Transaksi', 'Penjualan', 'Refund diminta', 'Nilai refund', 'Refund disetujui', 'Dibatalkan'];
    exports(people.actions, 'cashiers', headers, rows.map((row) => [staffName(row.staffId), row.orders, row.gross, row.refunds, row.refunded, row.approved, row.voids]));
    people.body.append(
      compareBars(rows.map((row) => ({ label: staffName(row.staffId), now: row.gross, before: earlierSales ? (earlierSales.get(row.staffId) ?? 0) : null, open: () => byStaff(row.staffId) })), money, legend()),
      table(
        [
          { label: 'Nama', cell: (row) => staffName(row.staffId) },
          { label: 'Transaksi', className: 'num', cell: (row) => String(row.orders) },
          { label: 'Penjualan', className: 'num', cell: (row) => money(row.gross) },
          { label: 'Refund diminta', className: 'num', cell: (row) => (row.refunds ? `${row.refunds} · ${money(row.refunded)}` : '—') },
          { label: 'Refund disetujui', className: 'num', cell: (row) => (row.approved ? String(row.approved) : '—') },
          { label: 'Dibatalkan', className: 'num', cell: (row) => (row.voids ? String(row.voids) : '—') },
        ],
        rows,
        { empty: 'Belum ada transaksi di rentang ini.', onRow: (row) => byStaff(row.staffId) },
      ),
    );

    const numbers = new Map(state.orders.map((order) => [order.id, order.number]));
    const given = section('Refund', 'Setiap refund dengan alasannya, siapa yang meminta, dan supervisor yang menyetujui.');
    const givenRows = [...refunds].sort((a, b) => b.at - a.at);
    exports(given.actions, 'refunds', ['Waktu', 'Pesanan', 'Nilai', 'Alasan', 'Diminta', 'Disetujui'], givenRows.map((entry) => [dateTime(entry.at), numbers.get(entry.orderId) ?? '', entry.amount, entry.reason, staffName(entry.staffId), staffName(entry.supervisorId)]));
    given.body.append(
      table(
        [
          { label: 'Waktu', cell: (entry) => dateTime(entry.at) },
          { label: 'Pesanan', cell: (entry) => numbers.get(entry.orderId) ?? '—' },
          { label: 'Nilai', className: 'num', cell: (entry) => money(entry.amount) },
          { label: 'Alasan', cell: (entry) => entry.reason },
          { label: 'Diminta', cell: (entry) => staffName(entry.staffId) },
          { label: 'Disetujui', cell: (entry) => staffName(entry.supervisorId) },
        ],
        givenRows,
        { empty: 'Tidak ada refund di rentang ini.', onRow: (entry) => drill(numbers.get(entry.orderId) ?? 'Refund', { search: numbers.get(entry.orderId) ?? '', from: '', to: '', filter: { ...NO_FILTER } }) },
      ),
    );

    const cancelled = section('Pesanan dibatalkan', 'Pesanan yang dibatalkan sebelum lunas. Pesanan yang sudah dibayar hanya bisa di-refund.');
    cancelled.body.append(
      table(
        [
          { label: 'Waktu', cell: (entry) => dateTime(entry.at) },
          { label: 'Oleh', cell: (entry) => staffName(entry.staffId) },
          { label: 'Keterangan', cell: (entry) => entry.message },
        ],
        voids,
        { empty: 'Tidak ada pesanan dibatalkan di rentang ini.' },
      ),
    );
    return [people.root, given.root, cancelled.root];
  }

  // ---------- vouchers and discounts ----------
  function discountsTab(): HTMLElement[] {
    const rows = discountReport(orders, state.vouchers, state.presets);
    const given = rows.filter((row) => row.kind !== 'receipt');
    const label = (row: (typeof rows)[number]) => (row.kind === 'receipt' ? 'Kode struk (sesi yang sudah dibayar di kasir)' : row.kind === 'voucher' ? `Voucher ${row.name}` : `Preset ${row.name}`);
    const discounts = section('Voucher dan diskon', 'Pemakaian tiap voucher dan preset diskon: berapa potongan yang diberikan, dan berapa pendapatan yang tetap masuk dari pesanan itu.');
    discounts.body.append(
      statRow([
        { label: 'Potongan diberikan', value: money(given.reduce((sum, row) => sum + row.discount, 0)), hint: 'Voucher dan preset, tanpa kode struk' },
        { label: 'Pesanan berdiskon', value: String(given.reduce((sum, row) => sum + row.orders, 0)), hint: `dari ${totals(orders, []).orders} transaksi` },
        { label: 'Pendapatan dari pesanan berdiskon', value: money(given.reduce((sum, row) => sum + row.revenue, 0)) },
      ]),
    );
    // A campaign's reach: its quota used, what each order spent, and the hour guests redeem it most.
    const voucherOf = (row: (typeof rows)[number]) => (row.kind === 'voucher' ? state.vouchers.find((voucher) => voucher.code === row.name) : undefined);
    const quota = (row: (typeof rows)[number]) => {
      const voucher = voucherOf(row);
      return voucher ? `${voucher.uses.toLocaleString('id-ID')} / ${voucher.maxUses.toLocaleString('id-ID')}` : '';
    };
    const average = (row: (typeof rows)[number]) => (row.orders ? Math.round(row.revenue / row.orders) : 0);
    const peak = (row: (typeof rows)[number]) => {
      if (row.kind === 'receipt') return '';
      const hours = new Map<number, number>();
      for (const order of orders) {
        if (order.status !== 'paid' || (row.kind === 'voucher' ? order.voucherCode !== row.name : `preset:${order.presetId}` !== row.key)) continue;
        const hour = Math.floor(zonedTime(order.paidAt ?? order.createdAt, zone).minutes / 60);
        hours.set(hour, (hours.get(hour) ?? 0) + 1);
      }
      const [hour] = [...hours].sort((a, b) => b[1] - a[1])[0] ?? [];
      return hour === undefined ? '' : `${hourLabel(hour)}–${hourLabel(hour + 1)}`;
    };
    exports(discounts.actions, 'discounts', ['Voucher atau preset', 'Pesanan', 'Kuota terpakai', 'Potongan', 'Pendapatan', 'Rata-rata per pesanan', 'Jam terbanyak'], rows.map((row) => [label(row), row.orders, quota(row), row.discount, row.revenue, average(row), peak(row)]));
    discounts.body.append(
      table(
        [
          { label: 'Voucher atau preset', cell: label },
          { label: 'Pesanan', className: 'num', cell: (row) => String(row.orders) },
          { label: 'Kuota terpakai', className: 'num', cell: quota },
          { label: 'Potongan', className: 'num', cell: (row) => money(row.discount) },
          { label: 'Pendapatan', className: 'num', cell: (row) => money(row.revenue) },
          { label: 'Rata-rata', className: 'num', cell: (row) => money(average(row)) },
          { label: 'Jam terbanyak', cell: peak },
        ],
        rows,
        {
          empty: 'Tidak ada voucher atau diskon dipakai di rentang ini.',
          // Receipt codes are many single codes, so only vouchers and presets open a list.
          onRow: (row) => row.kind !== 'receipt' && drill(`${label(row)}, ${range}`, row.kind === 'voucher' ? { voucherCode: row.name ?? '', status: 'paid' } : { presetId: row.key.slice('preset:'.length), status: 'paid' }),
        },
      ),
    );
    return [discounts.root];
  }

  // ---------- marketing ----------
  /** What guests choose and what brings them in, for campaign planning. Every number opens its orders. */
  function marketingTab(): HTMLElement[] {
    const now = marketingReport(orders, state.refunds);
    const was = earlier ? marketingReport(earlier.orders, state.refunds) : null;
    const hint = (pick: (m: typeof now) => number) => (was ? versus(pick(now), pick(was), period) : '');
    const paid = { status: 'paid' as const };

    const overview = section('Marketing', 'Apa yang dipilih tamu, lewat pintu mana mereka membayar, dan seberapa besar peran promo. Refund dihitung pada pesanannya.');
    overview.body.append(
      statRow([
        { label: 'Transaksi lunas', value: count(now.orders), hint: hint((m) => m.orders), onClick: () => drill(`Transaksi lunas, ${range}`, paid) },
        { label: 'Pendapatan bersih', value: money(now.net), hint: hint((m) => m.net), onClick: () => drill(`Penjualan, ${range}`, paid) },
        { label: 'Rata-rata per transaksi', value: money(now.average), hint: hint((m) => m.average), onClick: () => drill(`Transaksi lunas, ${range}`, paid) },
      ]),
      statRow([
        { label: 'Tamu memilih Cetak', value: `${now.printRate}%`, hint: `${count(now.mix[0].orders)} dari ${count(now.mix[0].orders + now.mix[1].orders)} pesanan sesi foto`, onClick: () => drill(`Pesanan dengan cetak, ${range}`, { kind: 'print', ...paid }) },
        { label: 'Pakai voucher atau promo', value: `${now.promo[0].share}%`, hint: `${count(now.promo[0].orders)} transaksi`, onClick: () => { view.tab = 'discounts'; redraw(); } },
        { label: 'Email tamu terkumpul', value: count(now.emails), hint: `${now.orders ? Math.round((now.emails / now.orders) * 100) : 0}% transaksi meninggalkan email` },
      ]),
    );

    const SLICES: Record<string, string> = { print: 'Cetak + softcopy', digital: 'Digital saja', booth: 'Booth dan kiosk', cashier: 'Kasir', promo: 'Pakai voucher atau promo', full: 'Harga penuh' };
    const DRILLS: Record<string, Omit<Drill, 'label' | 'filter'> & { filter?: Partial<ReportFilter> }> = {
      print: { kind: 'print', ...paid },
      digital: { kind: 'session', withoutKind: 'print', ...paid },
      booth: { ...paid, filter: { channel: 'booth' } },
      cashier: { ...paid, filter: { channel: 'cashier' } },
    };
    const breakdown = (title: string, description: string, rows: typeof now.mix) => {
      const part = section(title, description);
      part.body.append(
        table(
          [
            { label: 'Pilihan', cell: (row) => SLICES[row.key] },
            { label: 'Transaksi', className: 'num', cell: (row) => count(row.orders) },
            { label: 'Porsi', className: 'num', cell: (row) => `${row.share}%` },
            { label: 'Pendapatan bersih', className: 'num', cell: (row) => money(row.net) },
            { label: 'Rata-rata', className: 'num', cell: (row) => money(row.orders ? Math.round(row.net / row.orders) : 0) },
          ],
          rows,
          { onRow: (row) => (DRILLS[row.key] ? drill(`${SLICES[row.key]}, ${range}`, DRILLS[row.key]) : ((view.tab = 'discounts'), redraw())) },
        ),
      );
      return part.root;
    };

    // One row per day, for a spreadsheet or an ads dashboard.
    const days = daysBetween(view.from, view.to).map((date) => {
      const day = marketingReport(orders.filter((order) => zonedTime(order.paidAt ?? order.createdAt, zone).date === date), state.refunds);
      return [date, day.orders, day.mix[0].orders, day.mix[1].orders, day.channels[0].orders, day.channels[1].orders, day.promo[0].orders, day.emails, day.net, day.average];
    });
    const daily = section('Per hari', 'Angka marketing setiap hari dalam rentang ini. Unduh untuk Google Sheets atau laporan iklan.');
    const headers = ['Tanggal', 'Transaksi', 'Cetak', 'Digital saja', 'Booth dan kiosk', 'Kasir', 'Pakai promo', 'Email', 'Pendapatan bersih', 'Rata-rata'];
    exports(daily.actions, 'marketing', headers, days, 'Marketing');
    daily.body.append(
      table(
        headers.map((label, index) => ({ label, className: index ? 'num' : '', cell: (row: (string | number)[]) => (index === 0 ? shortDate(String(row[0])) : index >= 8 ? money(Number(row[index])) : count(Number(row[index]))) })),
        days.filter((row) => Number(row[1]) > 0),
        { empty: 'Belum ada transaksi lunas di rentang ini.', onRow: (row) => drill(shortDate(String(row[0])), { from: String(row[0]), to: String(row[0]), ...paid }) },
      ),
    );

    return [
      overview.root,
      breakdown('Cetak atau digital', 'Pilihan tamu di layar Bayar. Naikkan porsi Cetak dengan promo cetak atau bundel keluarga.', now.mix),
      breakdown('Saluran', 'Di mana tamu membayar: langsung di booth atau kiosk, atau di meja kasir.', now.channels),
      breakdown('Promo', 'Transaksi yang memakai voucher atau preset diskon dibanding harga penuh. Rincian per kode ada di tab Voucher dan diskon.', now.promo),
      daily.root,
    ];
  }

  // ---------- digital photos ----------
  /** QR pages: how many guests open them, download, share, leave an email, and which Edit AI places sell. */
  function digitalTab(): HTMLElement[] {
    const key = `${view.from}|${view.to}`;
    if (galleries.key !== key) {
      galleries = { key, rows: null, error: '' };
      void fetchGalleries(view.from, view.to)
        .then((rows) => (galleries = { key, rows, error: '' }), (error: Error) => (galleries = { key, rows: [], error: error.message }))
        .then(() => view.tab === 'digital' && redraw());
    }
    const part = section('Foto digital', 'Halaman QR yang dibuka tamu, foto yang diunduh dan dibagikan, email yang ditinggalkan, dan tempat Edit AI yang dipilih. Dihitung oleh server booth.');
    if (!galleries.rows) {
      part.body.append(el('p', 'card-desc', 'Memuat angka dari server booth…'));
      return [part.root];
    }
    if (galleries.error) part.body.append(el('p', 'callout', `Angka foto digital belum bisa dimuat: ${galleries.error}.`));
    const rows = galleries.rows.filter((row) => {
      const date = zonedTime(row.at, zone).date;
      return date >= view.from && date <= view.to && (!filter.boothId || row.boothId === filter.boothId);
    });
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
    const ai = section('Edit AI per tempat', 'Tempat atau template Edit AI yang dipilih tamu, termasuk Foto di Makkah. Pendapatan preset AI ada di tab Produk.');
    ai.body.append(table(columns('Tempat', (id) => (id === 'unknown' ? 'Tidak tercatat' : choiceLabel('ai', id, places)[0])), report.byAiPlace, { empty: 'Belum ada hasil Edit AI di rentang ini.' }));

    const daily = section('Per hari', 'Unduh untuk laporan kampanye.');
    const headers = ['Tanggal', 'Halaman QR', 'Dibuka', 'Unduhan', 'Dibagikan', 'Email'];
    exports(daily.actions, 'foto-digital', headers, report.byDay.map((group) => [group.key, group.published, group.opened, group.downloads, group.shares, group.contacts]), 'Foto digital');
    daily.body.append(table(columns('Tanggal', shortDate), report.byDay, { empty: 'Belum ada halaman QR di rentang ini.' }));
    return [part.root, booths.root, ai.root, daily.root];
  }

  // ---------- printers ----------
  /** Sheets printed, failed jobs, cost, and how many days the paper and ribbon last at last week's pace. */
  function printersTab(): HTMLElement[] {
    const today = zonedTime(Date.now(), zone).date;
    const printers = state.printers.filter((printer) => !filter.boothId || printer.boothIds.includes(filter.boothId));
    const rows = printerReport(printers, view.from, view.to, today);
    const sheets = rows.reduce((sum, row) => sum + row.sheets, 0);
    const failed = rows.reduce((sum, row) => sum + row.failed, 0);
    const cost = rows.reduce((sum, row) => sum + row.cost, 0);
    const soonest = rows.filter((row) => row.daysLeft !== null).sort((a, b) => a.daysLeft! - b.daysLeft!)[0];
    const part = section('Printer', 'Lembar yang dicetak, cetakan yang gagal, dan perkiraan kapan kertas dan ribbon habis menurut laju 7 hari terakhir.');
    part.body.append(
      statRow([
        { label: 'Lembar dicetak', value: count(sheets), hint: `${count(failed)} cetakan gagal` },
        { label: 'Biaya cetak', value: money(cost), hint: sheets ? `${money(Math.round(cost / sheets))} per lembar` : 'Isi biaya per lembar di Printer dan peringatan' },
        { label: 'Kertas habis paling cepat', value: soonest ? `${count(soonest.daysLeft!)} hari` : '–', hint: soonest ? soonest.name : 'Belum ada cetakan dalam 7 hari terakhir' },
      ]),
    );
    const headers = ['Printer', 'Lembar', 'Gagal', 'Per hari (7 hari)', 'Sisa kertas', 'Habis dalam (hari)', 'Biaya'];
    exports(part.actions, 'printer', headers, rows.map((row) => [row.name, row.sheets, row.failed, row.perDay, row.paperLeft, row.daysLeft ?? '', row.cost]));
    part.body.append(
      table(
        [
          { label: 'Printer', cell: (row) => row.name },
          { label: 'Lembar', className: 'num', cell: (row) => count(row.sheets) },
          { label: 'Gagal', className: 'num', cell: (row) => count(row.failed) },
          { label: 'Per hari', className: 'num', cell: (row) => row.perDay.toLocaleString('id-ID') },
          { label: 'Sisa kertas', className: 'num', cell: (row) => count(row.paperLeft) },
          { label: 'Habis dalam', className: 'num', cell: (row) => (row.daysLeft === null ? '–' : `${count(row.daysLeft)} hari`) },
          { label: 'Biaya', className: 'num', cell: (row) => money(row.cost) },
        ],
        rows,
        { empty: 'Belum ada printer.', onRow: () => nav('devices') },
      ),
    );
    const days = printerDays(printers, view.from, view.to);
    const history = section('Riwayat per hari', 'Lembar dan cetakan gagal setiap printer, hari demi hari.');
    exports(history.actions, 'printer-harian', ['Tanggal', 'Printer', 'Lembar', 'Gagal', 'Biaya'], days.map((day) => [day.date, day.name, day.sheets, day.failed, day.cost]));
    history.body.append(
      table(
        [
          { label: 'Tanggal', cell: (day) => shortDate(day.date) },
          { label: 'Printer', cell: (day) => day.name },
          { label: 'Lembar', className: 'num', cell: (day) => count(day.sheets) },
          { label: 'Gagal', className: 'num', cell: (day) => count(day.failed) },
          { label: 'Biaya', className: 'num', cell: (day) => money(day.cost) },
        ],
        days,
        { empty: 'Belum ada cetakan di rentang ini.' },
      ),
    );
    return [part.root, history.root];
  }

  // ---------- booth uptime ----------
  /** Hours each booth was online, and the hours it dropped out between opening and closing. */
  function uptimeTab(): HTMLElement[] {
    const health = state.health.filter((entry) => !filter.boothId || entry.boothId === filter.boothId);
    const rows = uptimeReport(health, view.from, view.to)
      .sort((a, b) => a.uptime - b.uptime);
    const worst = rows.find((row) => row.days > 0);
    const part = section('Booth online', 'Dihitung dari sinyal booth tiap 30 detik, antara sinyal pertama dan terakhir setiap hari. Jam putus adalah jam dengan kurang dari 15 menit online.');
    part.body.append(
      statRow([
        { label: 'Jam online', value: count(rows.reduce((sum, row) => sum + row.hours, 0)), hint: `${rows.filter((row) => row.days > 0).length} booth tercatat` },
        { label: 'Jam putus saat buka', value: count(rows.reduce((sum, row) => sum + row.gaps, 0)), hint: 'Cek internet, listrik, dan kamera' },
        { label: 'Online terendah', value: worst ? `${worst.uptime}%` : '–', hint: worst ? ops.boothName(worst.boothId) : 'Belum ada catatan' },
      ]),
    );
    const headers = ['Booth', 'Hari aktif', 'Jam online', 'Jam putus', 'Online (%)'];
    exports(part.actions, 'booth-online', headers, rows.map((row) => [ops.boothName(row.boothId), row.days, row.hours, row.gaps, row.uptime]));
    part.body.append(
      table(
        [
          { label: 'Booth', cell: (row) => ops.boothName(row.boothId) },
          { label: 'Hari aktif', className: 'num', cell: (row) => count(row.days) },
          { label: 'Jam online', className: 'num', cell: (row) => row.hours.toLocaleString('id-ID') },
          { label: 'Jam putus', className: 'num', cell: (row) => count(row.gaps) },
          { label: 'Online', className: 'num', cell: (row) => `${row.uptime}%` },
        ],
        rows,
        { empty: 'Belum ada catatan sinyal booth. Angka mulai terkumpul sejak pembaruan ini.' },
      ),
    );
    const days = uptimeDays(health, view.from, view.to);
    const history = section('Riwayat per hari', 'Jam buka dihitung dari sinyal pertama sampai terakhir hari itu.');
    exports(history.actions, 'booth-online-harian', ['Tanggal', 'Booth', 'Jam buka', 'Jam online', 'Jam putus', 'Online (%)'], days.map((day) => [day.date, ops.boothName(day.boothId), day.open, Math.round(day.hours * 10) / 10, day.gaps, day.uptime]));
    history.body.append(
      table(
        [
          { label: 'Tanggal', cell: (day) => shortDate(day.date) },
          { label: 'Booth', cell: (day) => ops.boothName(day.boothId) },
          { label: 'Jam buka', className: 'num', cell: (day) => count(day.open) },
          { label: 'Jam online', className: 'num', cell: (day) => day.hours.toLocaleString('id-ID', { maximumFractionDigits: 1 }) },
          { label: 'Jam putus', className: 'num', cell: (day) => count(day.gaps) },
          { label: 'Online', className: 'num', cell: (day) => `${day.uptime}%` },
        ],
        days,
        { empty: 'Belum ada catatan sinyal booth di rentang ini.' },
      ),
    );
    return [part.root, history.root];
  }

  // ---------- the owner's weekly summary ----------
  /** The last seven days up to today, against the seven before, with the filter applied. */
  async function weeklyInput(): Promise<WeeklyInput> {
    const day = 86_400_000;
    const shift = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * day).toISOString().slice(0, 10);
    const from = shift(today, -6);
    const week = scope(from, today);
    const before = scope(shift(from, -7), shift(today, -7));
    const rows = await fetchGalleries(from, today)
      .then((all) => all.filter((row) => zonedTime(row.at, zone).date >= from && (!filter.boothId || row.boothId === filter.boothId)))
      .catch(() => null);
    return {
      business: state.branding.brandName || ops.account.business,
      from,
      to: today,
      now: totals(week.orders, state.refunds),
      was: totals(before.orders, state.refunds),
      marketing: marketingReport(week.orders, state.refunds),
      printers: printerReport(state.printers, from, today, today),
      uptime: uptimeReport(state.health, from, today).map((row) => ({ ...row, name: ops.boothName(row.boothId) })),
      digital: rows ? digitalReport(rows, zone) : null,
    };
  }

  function printWeekly(input: WeeklyInput): Promise<void> {
    const css = '@page { size: A4; margin: 16mm } body { font: 12px/1.5 system-ui, sans-serif; color: #111; margin: 0 } h1 { font-size: 20px; margin: 0 0 2px } h2 { font-size: 14px; margin: 18px 0 6px } p { margin: 0 0 4px } table { width: 100%; border-collapse: collapse } td { padding: 4px 6px; border-bottom: 1px solid #ddd } td + td { text-align: right; font-variant-numeric: tabular-nums } .muted { color: #666 }';
    return printDocument(css, (doc) => {
      const node = (tag: string, text = '', className = '') => {
        const element = doc.createElement(tag);
        element.textContent = text;
        if (className) element.className = className;
        return element;
      };
      doc.body.append(node('h1', `Ringkasan mingguan ${input.business}`), node('p', `${shortDate(input.from)} s.d. ${shortDate(input.to)}, dibanding 7 hari sebelumnya`, 'muted'));
      for (const part of weeklyDigest(input)) {
        const body = doc.createElement('table');
        for (const [label, value] of part.rows) {
          const row = doc.createElement('tr');
          row.append(node('td', label), node('td', value));
          body.append(row);
        }
        doc.body.append(node('h2', part.title), body);
      }
    });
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
