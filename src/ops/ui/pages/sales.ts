// Transactions: every order with its payments and refunds, every booth session, and the activity
// log of every rupiah, refund, voucher and shift.

import { formDialog, openDialog } from '../../../dialogs';
import { getShots } from '../../../gallery';
import { seesBranch } from '../../access';
import { lineGross, lineNet, paidAmount } from '../../cart';
import { publishGallery } from '../../delivery';
import { jenisOf, matchesFilter, NO_FILTER, type Jenis, type ReportFilter } from '../../insights';
import { PAYMENT_LABELS, SESSION_MODES, type BoothSession, type LineKind, type Order, type PaymentMethod, type SessionMode } from '../../model';
import { localTimeZone, zonedTime } from '../../time';
import type { Ops } from '../../ops';
import { shiftSlip } from '../../shift';
import type { PageContext } from '../router';
import { act, actionButton, badge, dateRange, inRange, dateTime, el, exportButtons, filteredRows, money, page, pills, qrCanvas, table, type Column } from '../kit';
import { printReceipt, showSlip } from './pos';

type Tab = 'orders' | 'sessions' | 'refunds' | 'shifts' | 'activity';

/** The records behind a number on the dashboard or a report. Every field narrows; none means all. */
export interface Drill {
  /** What the chip says, such as "Booth Saung, 1–30 Nov". */
  label: string;
  tab?: Tab;
  /** Days in the venue's time zone, inclusive. */
  from?: string;
  to?: string;
  filter?: Partial<ReportFilter>;
  method?: PaymentMethod;
  shiftId?: string;
  kind?: LineKind;
  /** Orders without a line of this kind, such as sessions sold without a print. */
  withoutKind?: LineKind;
  mode?: SessionMode;
  frameId?: string;
  weekday?: number;
  hour?: number;
  status?: 'paid' | 'void' | 'refunded';
  voucherCode?: string;
  presetId?: string;
  /** Typed into the search box, such as an order number. */
  search?: string;
}

export const JENIS: Record<Jenis, string> = { biasa: 'Photobooth Biasa', ai: 'Photobooth AI', lain: 'Lainnya' };

const view = { tab: 'orders' as Tab, search: '', branchId: '', from: '', to: '', jenis: '' as Jenis | '', drill: null as Drill | null };

/** Opens Transactions on the records behind a number. */
export function showRecords(drill: Drill, nav: (view: 'sales') => void): void {
  Object.assign(view, { tab: drill.tab ?? 'orders', search: drill.search ?? '', branchId: '', from: drill.from ?? '', to: drill.to ?? '', drill });
  nav('sales');
}

const zone = localTimeZone();
const withinDays = (time: number) => inRange(view, time);

function keepsOrder(order: Order, drill: Drill | null): boolean {
  if (!drill) return true;
  const at = zonedTime(order.paidAt ?? order.createdAt, zone);
  return (
    matchesFilter(order, { ...NO_FILTER, ...drill.filter }) &&
    (!drill.method || order.payments.some((payment) => payment.status === 'paid' && payment.method === drill.method)) &&
    (!drill.shiftId || order.shiftId === drill.shiftId) &&
    (!drill.voucherCode || order.voucherCode === drill.voucherCode) &&
    (!drill.presetId || order.presetId === drill.presetId) &&
    (!drill.kind || order.lines.some((line) => line.kind === drill.kind)) &&
    (!drill.withoutKind || !order.lines.some((line) => line.kind === drill.withoutKind)) &&
    (!drill.mode || order.lines.some((line) => line.mode === drill.mode)) &&
    (drill.weekday === undefined || at.weekday === drill.weekday) &&
    (drill.hour === undefined || Math.floor(at.minutes / 60) === drill.hour) &&
    (!drill.status || (drill.status === 'refunded' ? order.lines.some((line) => line.refunded) : order.status === drill.status))
  );
}

function keepsSession(session: BoothSession, drill: Drill | null): boolean {
  if (!drill) return true;
  const filter = { ...NO_FILTER, ...drill.filter };
  return (!filter.branchId || session.branchId === filter.branchId) && (!filter.boothId || session.boothId === filter.boothId) && (!drill.mode || session.mode === drill.mode) && (!drill.frameId || (session.frameId ?? 'none') === drill.frameId);
}

export function renderSales(context: PageContext): HTMLElement {
  const { ops, redraw } = context;
  const { state } = ops;
  const actor = ops.actor();
  const inScope = (branchId: string | null) => seesBranch(actor, branchId) && (!view.branchId || branchId === view.branchId);
  const query = view.search.trim().toLowerCase();
  const matches = (...texts: string[]) => !query || texts.some((text) => text.toLowerCase().includes(query));

  const root = page('Transaksi', 'Penjualan, sesi, refund, shift dan log aktivitas. Ketuk pesanan untuk melihat detail, mencetak struk atau me-refund. Staf hanya melihat cabang tempat mereka bekerja.');
  const filters = el('div', 'ops-filters');
  const branch = el('select', 'input select');
  branch.add(new Option('Semua cabang', ''));
  for (const location of ops.visibleBranches()) branch.add(new Option(location.name, location.id, false, location.id === view.branchId));
  branch.addEventListener('change', () => {
    view.branchId = branch.value;
    redraw();
  });
  /** Photobooth Biasa, Photobooth AI or everything, for the orders tab. */
  const jenisSelect = () => {
    const select = el('select', 'input select');
    select.setAttribute('aria-label', 'Jenis');
    select.add(new Option('Semua jenis', ''));
    for (const [value, label] of Object.entries(JENIS)) select.add(new Option(label, value, false, value === view.jenis));
    select.hidden = view.tab !== 'orders';
    select.addEventListener('change', () => {
      view.jenis = select.value as Jenis | '';
      redraw();
    });
    return select;
  };
  const search = el('input', 'input');
  search.type = 'search';
  search.placeholder = 'Cari nomor, item, kode, alasan';
  search.value = view.search;
  search.addEventListener('change', () => {
    view.search = search.value;
    redraw();
  });
  filters.append(
    pills(
      [
        { value: 'orders', label: 'Pesanan' },
        { value: 'sessions', label: 'Sesi' },
        { value: 'refunds', label: 'Refund' },
        { value: 'shifts', label: 'Shift' },
        { value: 'activity', label: 'Log aktivitas' },
      ] as const,
      view.tab,
      (tab) => {
        view.tab = tab;
        redraw();
      },
    ),
    dateRange(view, redraw),
    branch,
    jenisSelect(),
    search,
  );
  root.body.append(filters);
  const { drill } = view;
  if (drill) {
    const chip = el('div', 'drill-chip');
    chip.append(el('span', '', `Dari laporan: ${drill.label}`), act('Hapus', 'btn btn-ghost btn-sm', () => {
      Object.assign(view, { drill: null, from: '', to: '' });
      redraw();
    }, 'close'));
    root.body.append(chip);
  }

  if (view.tab === 'orders') {
    const orders = state.orders.filter((order) => inScope(order.branchId) && withinDays(order.paidAt ?? order.createdAt) && (!view.jenis || jenisOf(order) === view.jenis) && keepsOrder(order, drill) && matches(order.number, ...order.lines.map((line) => line.label), ...order.sessionVouchers, order.voucherCode ?? ''));
    if (drill || view.from || view.to || view.jenis) {
      const paid = orders.filter((order) => order.status === 'paid');
      root.body.append(el('p', 'card-desc', `${orders.length.toLocaleString('id-ID')} pesanan, ${paid.length.toLocaleString('id-ID')} lunas senilai ${money(paid.reduce((total, order) => total + paidAmount(order.payments), 0))}.${orders.length > 300 ? ' Tabel menampilkan 300 terbaru.' : ''}`));
    }
    const columns: Column<Order>[] = [
      { label: 'Pesanan', className: 'nowrap', cell: (order) => order.number },
      { label: 'Waktu', cell: (order) => dateTime(order.paidAt ?? order.createdAt) },
      { label: 'Jenis', cell: (order) => badge(JENIS[jenisOf(order)], jenisOf(order) === 'ai' ? 'info' : 'muted') },
      { label: 'Tempat', cell: (order) => placeOf(ops, order) },
      { label: 'Item', cell: itemsOf },
      { label: 'Dibayar dengan', cell: (order) => methodsOf(order) || '—' },
      { label: 'Total', className: 'num', cell: (order) => money(order.total) },
      { label: 'Status', cell: (order) => badge(...statusOf(order)) },
    ];
    exportOrders(ops, root.actions, () => filteredRows(columns, orders));
    root.body.append(table(columns, orders.slice(0, 300), { empty: 'Belum ada pesanan.', onRow: (order) => orderDialog(ops, order.id) }));
  } else if (view.tab === 'sessions') {
    const sessions = state.sessions.filter((session) => inScope(session.branchId) && withinDays(session.startedAt) && keepsSession(session, drill) && matches(ops.boothName(session.boothId), session.voucherCode ?? '', session.mode));
    root.body.append(
      table(
        [
          { label: 'Mulai', cell: (session) => dateTime(session.startedAt) },
          { label: 'Booth', cell: (session) => ops.boothName(session.boothId) },
          { label: 'Mode', cell: (session) => SESSION_MODES[session.mode].label },
          { label: 'Bingkai', cell: (session) => state.frames.find((frame) => frame.id === session.frameId)?.name ?? '—' },
          { label: 'Dibayar dengan', cell: (session) => session.voucherCode ?? (session.orderId ? state.orders.find((o) => o.id === session.orderId)?.number ?? '—' : session.price === 0 ? 'Acara gratis' : '—') },
          { label: 'Harga', className: 'num', cell: (session) => money(session.price) },
          { label: 'File', className: 'num', cell: (session) => (session.purgedAt ? badge('Sudah dihapus', 'muted') : String(session.shotIds.length)) },
          { label: 'Tautan ponsel', cell: (session) => badge(session.deliveryUrl ? 'Siap' : session.endedAt && session.shotIds.length && !session.purgedAt ? 'Perlu dicoba lagi' : '—', session.deliveryUrl ? 'ok' : 'muted') },
          { label: 'Cetakan', className: 'num', cell: (session) => String(session.prints) },
          { label: 'Berbagi', cell: (session) => badge(session.consent ? 'Diizinkan' : 'Privat', session.consent ? 'ok' : 'muted') },
        ],
        sessions.slice(0, 300),
        { empty: 'Belum ada sesi booth.', onRow: (session) => sessionDialog(ops, session.id, redraw) },
      ),
    );
  } else if (view.tab === 'refunds') {
    const refunds = state.refunds.filter((refund) => {
      const order = state.orders.find((entry) => entry.id === refund.orderId);
      return inScope(order?.branchId ?? null) && withinDays(refund.at) && (!order || keepsOrder(order, drill && { ...drill, status: undefined })) && matches(order?.number ?? '', refund.reason);
    });
    root.body.append(
      table(
        [
          { label: 'Waktu', cell: (refund) => dateTime(refund.at) },
          { label: 'Pesanan', cell: (refund) => state.orders.find((order) => order.id === refund.orderId)?.number ?? '—' },
          { label: 'Item', cell: (refund) => state.orders.find((order) => order.id === refund.orderId)?.lines.find((line) => line.id === refund.lineId)?.label ?? '—' },
          { label: 'Alasan', cell: (refund) => refund.reason },
          { label: 'Oleh', cell: (refund) => state.staff.find((person) => person.id === refund.staffId)?.name ?? '—' },
          { label: 'Disetujui oleh', cell: (refund) => state.staff.find((person) => person.id === refund.supervisorId)?.name ?? '—' },
          { label: 'Dikembalikan lewat', cell: (refund) => PAYMENT_LABELS[refund.method] },
          { label: 'Jumlah', className: 'num', cell: (refund) => `−${money(refund.amount)}` },
        ],
        refunds,
        { empty: 'Belum ada refund.' },
      ),
    );
  } else if (view.tab === 'shifts') {
    const shifts = state.shifts.filter((shift) => inScope(shift.branchId) && withinDays(shift.openedAt) && (!drill?.filter?.staffId || shift.staffId === drill.filter.staffId));
    root.body.append(
      table(
        [
          { label: 'Cabang', cell: (shift) => ops.branchName(shift.branchId) },
          { label: 'Dibuka', cell: (shift) => dateTime(shift.openedAt) },
          { label: 'Ditutup', cell: (shift) => (shift.closedAt ? dateTime(shift.closedAt) : badge('Buka', 'ok')) },
          { label: 'Oleh', cell: (shift) => state.staff.find((person) => person.id === shift.staffId)?.name ?? '—' },
          { label: 'Bersih', className: 'num', cell: (shift) => money(shiftSlip(shift, state.orders, state.refunds).net) },
          {
            label: 'Laci',
            className: 'num',
            cell: (shift) => {
              const variance = shiftSlip(shift, state.orders, state.refunds).variance;
              return variance === null ? '—' : badge(variance === 0 ? 'Cocok' : `${variance > 0 ? '+' : ''}${money(variance)}`, variance === 0 ? 'ok' : 'warn');
            },
          },
        ],
        shifts,
        { empty: 'Belum ada shift.', onRow: (shift) => showSlip(ops, shiftSlip(shift, state.orders, state.refunds), shift.id) },
      ),
    );
  } else {
    const entries = state.activity.filter((entry) => (!entry.branchId || inScope(entry.branchId)) && withinDays(entry.at) && matches(entry.message, entry.kind));
    root.body.append(
      table(
        [
          { label: 'Waktu', cell: (entry) => dateTime(entry.at) },
          { label: 'Siapa', cell: (entry) => state.staff.find((person) => person.id === entry.staffId)?.name ?? 'Sistem' },
          { label: 'Apa', cell: (entry) => entry.message },
          { label: 'Jumlah', className: 'num', cell: (entry) => (entry.amount === undefined ? '' : money(entry.amount)) },
        ],
        entries.slice(0, 500),
        { empty: 'Belum ada catatan.' },
      ),
    );
  }
  return root.root;
}

const placeOf = (ops: Ops, order: Order) => (order.channel === 'booth' ? ops.boothName(order.boothId) : `Kasir · ${ops.branchName(order.branchId)}`);
const itemsOf = (order: Order) => order.lines.map((line) => `${line.qty}× ${line.label}`).join(', ');
const paidOf = (order: Order) => order.payments.filter((payment) => payment.status === 'paid');
const methodsOf = (order: Order) => paidOf(order).map((payment) => PAYMENT_LABELS[payment.method]).join(' + ');

/** Every order the filters keep, one row each, past the 300 the table shows. */
function exportOrders(ops: Ops, actions: HTMLElement, orders: () => readonly Order[]): void {
  const refunded = new Map<string, number>();
  for (const refund of ops.state.refunds) refunded.set(refund.orderId, (refunded.get(refund.orderId) ?? 0) + refund.amount);
  const headers = ['Pesanan', 'Tanggal', 'Jam', 'Jenis', 'Tempat', 'Item', 'Subtotal', 'Diskon', 'Voucher', 'Total', 'Dibayar', 'Refund', 'Dibayar dengan', 'Referensi', 'Kasir', 'Status'];
  const rows = () => orders().map((order) => {
    const at = order.paidAt ?? order.createdAt;
    return [
      order.number,
      zonedTime(at, zone).date,
      new Date(at).toLocaleTimeString('en-GB', { timeZone: zone }),
      JENIS[jenisOf(order)],
      placeOf(ops, order),
      itemsOf(order),
      order.subtotal,
      order.discount,
      order.voucherCode ?? '',
      order.total,
      paidAmount(order.payments),
      refunded.get(order.id) ?? 0,
      methodsOf(order),
      paidOf(order).map((payment) => payment.reference).filter(Boolean).join(', '),
      ops.state.staff.find((person) => person.id === order.staffId)?.name ?? '',
      statusOf(order)[0],
    ];
  });
  exportButtons(actions, `transaksi-${view.from || 'awal'}-sampai-${view.to || zonedTime(Date.now(), zone).date}`, headers, rows, 'Transaksi');
}

function statusOf(order: Order): Parameters<typeof badge> {
  if (order.status === 'void') return ['Batal', 'muted'];
  if (order.status === 'open') return ['Menunggu pembayaran', 'warn'];
  const refunded = order.lines.filter((line) => line.refunded).length;
  if (refunded === order.lines.length) return ['Sudah refund', 'error'];
  if (refunded) return ['Refund sebagian', 'warn'];
  return ['Lunas', 'ok'];
}

/** One order: lines with per-item refund, payments, codes, receipt. */
function orderDialog(ops: Ops, orderId: string): void {
  const order = ops.order(orderId);
  const lines = el('div', 'cart-lines');
  for (const line of order.lines) {
    const row = el('div', 'cart-line');
    const text = el('div', 'cart-text');
    text.append(el('span', 'rank-name', `${line.qty}× ${line.label}`), el('span', 'rank-meta', line.discount ? `${money(lineGross(line))} − diskon ${money(line.discount)}` : money(lineGross(line))));
    row.append(text);
    if (line.refunded) row.append(badge('Sudah refund', 'error'));
    else if (order.status === 'paid' && ops.can('pos.sell')) {
      const refund = actionButton(`Refund ${money(lineNet(line))}`, 'btn btn-ghost btn-sm btn-danger');
      refund.addEventListener('click', () => {
        dialog.close();
        formDialog({
          title: `Refund ${line.label}`,
          description: `${money(lineNet(line))} dikembalikan ke pelanggan. Supervisor mengetik PIN untuk menyetujui.`,
          submitLabel: 'Refund',
          fields: [
            { name: 'reason', label: 'Alasan', value: '', placeholder: 'Contoh: Cetakan terlalu gelap' },
            { name: 'pin', label: 'PIN supervisor', value: '', type: 'password' },
          ],
          async submit(values) {
            await ops.refund(orderId, line.id, String(values.reason), String(values.pin));
          },
        });
      });
      row.append(refund);
    }
    lines.append(row);
  }
  const facts = el('dl', 'facts');
  const rows: [string, string][] = [
    ['Waktu', dateTime(order.paidAt ?? order.createdAt)],
    ['Tempat', placeOf(ops, order)],
    ['Kasir', ops.state.staff.find((person) => person.id === order.staffId)?.name ?? '—'],
    ['Subtotal', money(order.subtotal)],
    ['Diskon', order.discount ? `−${money(order.discount)}${order.voucherCode ? ` (${order.voucherCode})` : ''}` : '—'],
    ['Total', money(order.total)],
    ['Lunas', `${money(paidAmount(order.payments))} dengan ${paidOf(order).map((p) => `${PAYMENT_LABELS[p.method]}${p.reference ? ` ${p.reference}` : ''}`).join(', ') || '—'}`],
    ['Antrean', order.ticketNumbers.join(', ') || '—'],
    ['Kode sesi', order.sessionVouchers.join(', ') || '—'],
  ];
  for (const [label, value] of rows) facts.append(el('dt', '', label), el('dd', '', value));
  const print = act('Cetak struk', 'btn btn-outline', () => printReceipt(ops, order), 'printer');
  const close = actionButton('Selesai', 'btn btn-primary');
  close.dataset.close = '';
  const dialog = openDialog({ title: order.number, body: [lines, facts], footer: [print, close] });
}

function sessionDialog(ops: Ops, sessionId: string, redraw: () => void): void {
  const session: BoothSession | undefined = ops.state.sessions.find((entry) => entry.id === sessionId);
  if (!session) return;
  const details = el('div', 'panel-stack');
  details.append(el('p', 'card-desc', `${SESSION_MODES[session.mode].label} · ${dateTime(session.startedAt)} · ${ops.boothName(session.boothId)}`));
  const status = el('p', 'field-hint');
  status.setAttribute('role', 'status');
  details.append(status);
  const close = actionButton('Selesai', 'btn btn-primary');
  close.dataset.close = '';
  let retry: HTMLButtonElement | null = null;
  if (session.deliveryUrl) {
    status.textContent = 'Hubungkan ponsel pelanggan ke Wi-Fi lokasi sebelum memindai.';
    details.append(qrCanvas(session.deliveryUrl, 200));
  } else if (session.endedAt && session.shotIds.length && !session.purgedAt && !session.failureReason) {
    status.textContent = 'File masih ada di booth ini. Coba unggah lagi untuk memulihkan QR ponsel.';
    retry = act('Pulihkan tautan ponsel', 'btn btn-outline', async () => {
      retry!.disabled = true;
      status.textContent = 'Memeriksa file tersimpan dan mengunggah…';
      try {
        const shots = await getShots(session.shotIds);
        if (shots.length !== session.shotIds.length) throw new Error('Sebagian file tersimpan tidak ada di perangkat ini.');
        const files = shots.filter((shot) => shot.kind !== 'bts').map(({ id, kind, blob }) => ({ id, kind, blob }));
        if (!files.length) throw new Error('Tidak ada file pelanggan yang tersedia.');
        const url = await publishGallery(session.token, ops.state.branding.brandName || ops.account.business, files, ops.state.settings.retentionDays);
        if (!url) throw new Error('Server foto tidak tersedia. Periksa jaringan booth lalu coba lagi.');
        ops.setSessionDelivery(session.id, url);
        status.textContent = 'Tautan ponsel dipulihkan. Pindai QR dengan ponsel yang terhubung ke Wi-Fi lokasi.';
        details.append(qrCanvas(url, 200));
        retry!.remove();
        redraw();
      } catch (error) {
        status.textContent = error instanceof Error ? error.message : 'Tautan ponsel gagal dipulihkan.';
        retry!.disabled = false;
      }
    });
  } else status.textContent = session.purgedAt ? 'File tersimpan sudah kedaluwarsa.' : session.failureReason ? 'Pengambilan foto gagal di sesi ini.' : 'Tidak ada file selesai yang tersedia.';
  openDialog({ title: 'Sesi booth', body: [details], footer: retry ? [retry, close] : [close] });
}
