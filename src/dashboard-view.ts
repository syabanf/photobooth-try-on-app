// Dashboard (once Beranda): the printers and the USB DSLR as the booth computer reads them, photos
// over time, one card per sidebar menu, the busiest booths and layouts, and what needs attention
// before the booths run well.

import type { AccountBackend } from './account/backend';
import type { Point, Sites } from './account/model';
import { renderAiServer, renderDeviceStatus } from './device-status';
import { dayStarts, percentChange, summarize, type DayCount, type Ranked, type Summary } from './dashboard-stats';
import { actionButton, el, stat } from './dom';
import { SHOT_LABELS, listShots, type Shot } from './gallery';
import { shotMedia, type GalleryFilter } from './gallery-view';
import { drillable } from './ops/ui/kit';
import { icon } from './icons';
import { formatRupiah } from './ops/cart';
import type { Order, Printer } from './ops/model';
import type { Attention } from './ops/ui/overview';
import { LAYOUTS } from './photobooth';
import { readStored, segmented, writeStored, type View } from './ui';

export interface DashboardHandlers {
  pointLabel(id: string | null | undefined): string | null;
  onNavigate(view: View): void;
  /** Opens the gallery on the shots behind a number. */
  onShots(filter: GalleryFilter): void;
  /** One card per sidebar menu this person may open. */
  menu(): HTMLElement;
  /** Warnings from the menus: Edit AI without a key, booths offline. */
  attention(): Promise<Attention[]>;
  /** The printers in the records, for today's prints beside what the booth computer reads. */
  printers(): readonly Printer[];
  /** Every order, for the transactions in the chosen period. */
  orders(): readonly Order[];
}

export interface DashboardView {
  refresh(): Promise<void>;
}

const PERIOD_KEY = 'vto:dashboard-days';
const RECENT = 6;

const amount = (count: number, noun: string) => `${count.toLocaleString('id-ID')} ${noun}`;
const dayLabel = (day: number, style: Intl.DateTimeFormatOptions) => new Date(day).toLocaleDateString('id-ID', style);

/** Rounds a chart's top up to 1, 2 or 5 times a power of ten, so gridline labels read cleanly. */
function niceMax(value: number): number {
  if (value <= 4) return 4;
  const power = 10 ** Math.floor(Math.log10(value));
  return [1, 2, 5, 10].map((step) => step * power).find((candidate) => candidate >= value)!;
}

/** Captures per day as columns. Today takes the accent; every column shows its value on hover or focus. */
function dayChart(days: DayCount[], onDay: (day: DayCount) => void): HTMLElement {
  const top = niceMax(Math.max(...days.map((day) => day.count)));
  const chart = el('div', 'day-chart');
  const plot = el('div', 'chart-plot');
  for (const value of [top, top / 2]) {
    const grid = el('div', 'chart-grid');
    grid.style.bottom = `${(value / top) * 100}%`;
    grid.append(el('span', 'chart-grid-label', value.toLocaleString('id-ID')));
    plot.append(grid);
  }

  const tip = el('div', 'chart-tip');
  tip.hidden = true;
  const columns = el('div', 'chart-columns');
  days.forEach((day, index) => {
    const column = el('div', 'chart-col');
    column.tabIndex = 0;
    const label = `${dayLabel(day.day, { weekday: 'short', day: 'numeric', month: 'short' })} · ${amount(day.count, 'hasil foto')}`;
    column.setAttribute('aria-label', label);
    const bar = el('span', 'chart-bar');
    bar.classList.toggle('is-today', index === days.length - 1);
    bar.style.height = `${(day.count / top) * 100}%`;
    column.append(bar);
    const show = () => {
      tip.textContent = label;
      tip.hidden = false;
      tip.style.left = `${((index + 0.5) / days.length) * 100}%`;
    };
    column.addEventListener('pointerenter', show);
    column.addEventListener('focus', show);
    column.addEventListener('pointerleave', () => (tip.hidden = true));
    column.addEventListener('blur', () => (tip.hidden = true));
    if (day.count) drillable(column, () => onDay(day), label);
    columns.append(column);
  });
  plot.append(columns, tip);

  // Axis: first day, the week marks in a month view, and today.
  const axis = el('div', 'chart-axis');
  const step = days.length > 7 ? 7 : 1;
  days.forEach((day, index) => {
    const last = index === days.length - 1;
    const shown = last || (days.length - 1 - index) % step === 0;
    const text = last ? 'Hari ini' : dayLabel(day.day, days.length > 7 ? { day: 'numeric', month: 'short' } : { weekday: 'short' });
    axis.append(el('span', 'chart-tick', shown ? text : ''));
  });

  // The same numbers as a table, for screen readers.
  const table = el('table', 'sr-only');
  table.createCaption().textContent = 'Hasil foto per hari';
  for (const day of days) {
    const row = table.insertRow();
    row.insertCell().textContent = dayLabel(day.day, { dateStyle: 'medium' });
    row.insertCell().textContent = String(day.count);
  }

  chart.append(plot, axis, table);
  return chart;
}

/** A ranked list with a bar per row: the busiest first, the value at the bar's tip. */
function rankList<T>(entries: Ranked<T>[], name: (item: T) => string, meta: (item: T) => string, open: (item: T) => void): HTMLElement[] {
  const top = Math.max(1, ...entries.map((entry) => entry.count));
  return entries.map(({ item, count }) => {
    const row = el('div', 'rank-row');
    row.title = `${name(item)} · ${amount(count, 'hasil foto')}`;
    const text = el('div', 'rank-text');
    text.append(el('span', 'rank-name', name(item)), el('span', 'rank-meta', meta(item)));
    const track = el('div', 'rank-track');
    const bar = el('span', 'rank-bar');
    bar.style.width = `${(count / top) * 100}%`;
    track.append(bar);
    row.append(text, el('span', 'rank-value', count.toLocaleString('id-ID')), track);
    return count ? drillable(row, () => open(item), row.title) : row;
  });
}

function emptyNote(text: string): HTMLElement {
  return el('p', 'rank-empty', text);
}

/**
 * With one booth there is nothing to compare, so the booth cards (Booth aktif, Booth teratas) and the
 * booth warnings (offline, not shooting) stay hidden. Turn on once the venue runs more booths.
 */
const SHOW_BOOTHS = false;

export function mountDashboard(backend: AccountBackend, handlers: DashboardHandlers): DashboardView {
  const $ = <T extends Element>(selector: string) => document.querySelector<T>(selector)!;
  let days = readStored(PERIOD_KEY) === '30' ? 30 : 7;
  let urls: string[] = [];

  for (const button of $('#dashPeriod').querySelectorAll<HTMLElement>('button')) {
    button.classList.toggle('is-active', Number(button.dataset.days) === days);
  }
  segmented($('#dashPeriod'), (button) => {
    days = Number(button.dataset.days);
    writeStored(PERIOD_KEY, String(days));
    void view.refresh();
  });
  $('#dashOpenGallery').addEventListener('click', () => handlers.onNavigate('gallery'));

  /**
   * Ke atas / Ke bawah: the Dashboard is long, so two floating buttons jump the page (the .main
   * panel scrolls, not the window). Each shows only when there is somewhere to go.
   */
  const scroller = $('#dashboardView').closest<HTMLElement>('.main') ?? document.scrollingElement as HTMLElement;
  const jumps = el('div', 'dash-jumps');
  const jump = (label: string, iconName: 'arrowUp' | 'arrowDown', to: () => number) => {
    const button = el('button', 'dash-jump');
    button.type = 'button';
    button.title = label;
    button.setAttribute('aria-label', label);
    button.append(icon(iconName));
    button.addEventListener('click', () => scroller.scrollTo({ top: to(), behavior: 'smooth' }));
    return button;
  };
  const up = jump('Ke atas', 'arrowUp', () => 0);
  const down = jump('Ke bawah', 'arrowDown', () => scroller.scrollHeight);
  jumps.append(up, down);
  $('#dashboardView').append(jumps);
  const placeJumps = () => {
    const bottom = scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop;
    up.hidden = scroller.scrollTop < 200;
    down.hidden = bottom < 200;
  };
  scroller.addEventListener('scroll', placeJumps, { passive: true });
  new ResizeObserver(placeJumps).observe($('#dashboardView'));

  /** Printer, kamera & server AI reads everything again every 30 seconds while the Dashboard is open. */
  const devices = $<HTMLElement>('#dashDevices');
  const deviceButton = $<HTMLButtonElement>('#dashDevicesRefresh');
  let readingDevices = false;
  async function refreshDevices(): Promise<void> {
    if (readingDevices) return;
    readingDevices = true;
    deviceButton.disabled = true;
    if (!devices.childElementCount) devices.replaceChildren(emptyNote('Membaca printer dan kamera…'));
    try {
      await renderDeviceStatus(devices, handlers.printers());
    } finally {
      readingDevices = false;
      deviceButton.disabled = false;
    }
  }
  const aiServer = $<HTMLElement>('#dashAi');
  let readingAi = false;
  async function refreshAi(): Promise<void> {
    if (readingAi) return;
    readingAi = true;
    await renderAiServer(aiServer).finally(() => (readingAi = false));
  }
  const refreshStatus = () => {
    void refreshDevices();
    void refreshAi();
  };
  deviceButton.addEventListener('click', refreshStatus);
  setInterval(() => {
    if (!$<HTMLElement>('#dashboardView').hidden && !document.hidden) refreshStatus();
  }, 30_000);
  /** The shots of the chosen period behind a number, narrowed by `extra`. */
  const period = () => ({ from: dayStarts(days, Date.now())[0] });
  const open = (label: string, extra: Omit<GalleryFilter, 'label'> = {}) => handlers.onShots({ ...period(), ...extra, label: `${label}, ${days} hari terakhir` });
  drillable($<HTMLElement>('#dashTotal'), () => open('Semua hasil foto'), 'Semua hasil foto');

  function renderHero(summary: Summary): void {
    $('#dashPeriodLabel').textContent = `Hasil foto · ${days} hari terakhir`;
    $('#dashTotal').textContent = summary.total.toLocaleString('id-ID');
    const change = percentChange(summary.total, summary.previous);
    const delta = $<HTMLElement>('#dashDelta');
    delta.replaceChildren();
    if (change === null) {
      delta.dataset.direction = 'flat';
      delta.append(summary.total ? `Kosong di ${days} hari sebelumnya` : `Belum ada dalam ${days} hari terakhir`);
    } else {
      delta.dataset.direction = change > 0 ? 'up' : change < 0 ? 'down' : 'flat';
      if (change !== 0) delta.append(icon(change > 0 ? 'up' : 'down'));
      delta.append(`${change > 0 ? '+' : ''}${change}% dibanding ${days} hari sebelumnya`);
    }
    $('#dashChart').replaceChildren(
      dayChart(summary.days, (day) => handlers.onShots({ label: dayLabel(day.day, { weekday: 'long', day: 'numeric', month: 'long' }), from: day.day, to: day.day + 86_400_000 })),
    );
  }

  function renderAttention(summary: Summary, menuItems: Attention[]): void {
    const card = $<HTMLElement>('#dashAttention');
    const items: Attention[] = SHOW_BOOTHS ? [...menuItems] : menuItems.filter((item) => item.icon !== 'offline');
    if (SHOW_BOOTHS && summary.idlePoints.length) {
      const names = summary.idlePoints.slice(0, 3).map((point) => point.name).join(', ');
      const more = summary.idlePoints.length > 3 ? ` dan ${summary.idlePoints.length - 3} lainnya` : '';
      items.push({
        icon: 'alert',
        text: `${amount(summary.idlePoints.length, 'booth aktif')} tidak memotret apa pun dalam ${days} hari: ${names}${more}.`,
        action: ['Cek kamera', () => handlers.onNavigate('cameras')],
      });
    }

    card.dataset.state = items.length ? 'alert' : 'clear';
    const head = el('div', 'attention-head');
    head.append(el('p', 'kicker', 'Perlu perhatian'), el('span', 'attention-count', String(items.length)));
    if (items.length === 0) {
      const clear = el('div', 'attention-clear');
      clear.append(icon('ok'), el('span', '', SHOW_BOOTHS ? 'Semua aman. Booth memotret dan Edit AI siap.' : 'Semua aman. Edit AI siap.'));
      card.replaceChildren(head, clear);
      return;
    }
    const list = el('ul', 'attention-list');
    for (const item of items) {
      const row = el('li', 'attention-item');
      row.append(icon(item.icon), el('span', 'attention-text', item.text));
      if (item.action) {
        const [label, run] = item.action;
        const button = actionButton(label, 'btn btn-sm attention-action');
        button.addEventListener('click', run);
        row.append(button);
      }
      list.append(row);
    }
    card.replaceChildren(head, list);
  }

  /** Transaksi: the orders of the period, how many are paid, how many still wait for payment. */
  function renderSales(): void {
    const from = dayStarts(days, Date.now())[0];
    const startOfToday = dayStarts(1, Date.now())[0];
    const orders = handlers.orders().filter((order) => order.createdAt >= from);
    const sum = (list: readonly Order[]) => formatRupiah(list.reduce((total, order) => total + order.total, 0));
    const paid = orders.filter((order) => order.status === 'paid');
    const open = orders.filter((order) => order.status === 'open');
    const voided = orders.filter((order) => order.status === 'void');
    const now = Date.now();
    // An open order whose every QR has run out is no longer waiting on the guest.
    const expired = open.filter((order) => order.payments.length > 0 && order.payments.every((payment) => payment.status !== 'pending' || (payment.expiresAt ?? Infinity) < now));
    const today = orders.filter((order) => order.createdAt >= startOfToday).length;
    const toSales = (card: HTMLElement, label: string) => drillable(card, () => handlers.onNavigate('sales'), label);
    $('#dashSales').replaceChildren(
      toSales(stat('Transaksi', orders.length.toLocaleString('id-ID'), `dalam ${days} hari · ${today.toLocaleString('id-ID')} hari ini`, 'receipt', 'soft'), 'Transaksi'),
      toSales(stat('Lunas', paid.length.toLocaleString('id-ID'), sum(paid), 'check', 'soft'), 'Transaksi lunas'),
      toSales(stat('Pending', open.length.toLocaleString('id-ID'), `${sum(open)}${expired.length ? ` · ${expired.length} QR kedaluwarsa` : ''}`, 'clock', 'soft'), 'Transaksi pending'),
      toSales(stat('Dibatalkan', voided.length.toLocaleString('id-ID'), sum(voided), 'close', 'soft'), 'Transaksi dibatalkan'),
    );
  }

  function renderStats(summary: Summary, sites: Sites): void {
    const active = sites.points.filter((point) => point.active).length;
    const perDay = Math.round((summary.total / days) * 10) / 10;
    $('#dashStats').replaceChildren(
      drillable(stat('Lembar photobooth', summary.sheets.toLocaleString('id-ID'), `dalam ${days} hari`, 'aperture', 'soft'), () => open('Lembar photobooth', { kinds: ['photobooth'] }), 'Lembar photobooth'),
      drillable(stat('Hasil Edit AI', summary.aiEdits.toLocaleString('id-ID'), `lembar dalam ${days} hari`, 'sparkles', 'soft'), () => open('Hasil Edit AI', { kinds: ['ai'] }), 'Hasil Edit AI'),
      drillable(stat('Rata-rata per hari', perDay.toLocaleString('id-ID'), 'hasil foto', 'chart', 'soft'), () => open('Semua hasil foto'), 'Rata-rata per hari'),
      ...(SHOW_BOOTHS ? [drillable(stat('Booth aktif', String(active), `dari ${sites.points.length} booth`, 'point', 'soft'), () => handlers.onNavigate('cameras'), 'Booth aktif')] : []),
    );
  }

  function renderRanks(summary: Summary, sites: Sites): void {
    const locationName = (point: Point) => sites.locations.find((location) => location.id === point.locationId)?.name ?? '';
    const points = $('#dashPoints');
    points.closest<HTMLElement>('.card')!.hidden = !SHOW_BOOTHS;
    points.replaceChildren(
      ...(summary.points.length
        ? rankList(
            summary.points.slice(0, 6),
            (point) => point.name,
            (point) => `${locationName(point)} · ${point.code}${point.active ? '' : ' · dijeda'}`,
            (point) => open(point.name, { pointIds: [point.id] }),
          )
        : [emptyNote('Tambahkan booth di halaman Lokasi dan booth untuk melihat peringkatnya di sini.')]),
    );
    const paper = (id: string) => (LAYOUTS.find((def) => def.id === id)?.paper === 'strip' ? 'Strip 6x2' : '4R 6x4');
    $('#dashLayouts').replaceChildren(
      ...(summary.layouts.length
        ? rankList(
            summary.layouts.slice(0, 6),
            (layout) => `Layout ${layout.id}`,
            (layout) => paper(layout.id),
            (layout) => open(`Layout ${layout.id}`, { layouts: [layout.id] }),
          )
        : [emptyNote('Layout yang dipakai tamu muncul di sini setelah ada lembar foto.')]),
    );
  }

  function renderRecent(shots: Shot[]): void {
    for (const url of urls) URL.revokeObjectURL(url);
    urls = [];
    const recent = shots.slice(0, RECENT);
    $('#dashRecent').replaceChildren(
      ...(recent.length
        ? recent.map((shot) => {
            const url = URL.createObjectURL(shot.blob);
            urls.push(url);
            const card = el('button', 'recent-shot');
            card.type = 'button';
            const media = shotMedia(shot, url);
            const meta = el('span', 'recent-meta');
            meta.append(
              el('span', 'rank-name', SHOT_LABELS[shot.kind]),
              el('span', 'rank-meta', handlers.pointLabel(shot.pointId) ?? 'Tanpa booth'),
            );
            card.append(media, meta);
            card.addEventListener('click', () => handlers.onNavigate('gallery'));
            return card;
          })
        : [emptyNote('Lembar photobooth dan hasil Edit AI muncul di sini.')]),
    );
  }

  const view: DashboardView = {
    async refresh() {
      const [sites, shots] = await Promise.all([backend.sites(), listShots()]);
      const summary = summarize(shots, sites, days, Date.now());
      $('#dashMenu').replaceChildren(handlers.menu());
      renderSales();
      renderHero(summary);
      renderAttention(summary, await handlers.attention());
      renderStats(summary, sites);
      renderRanks(summary, sites);
      renderRecent(shots);
      void refreshStatus();
    },
  };
  return view;
}
