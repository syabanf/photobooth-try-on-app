// Reports for running Dusun Bambu day to day: how a period did against the one before it, when the
// venue is busy, what each cashier rang up and gave back, what discounts cost, and the one-page
// close of a day. Pure, so the Reports page and the printed close read the same numbers.

import { paidAmount } from './cart';
import type { ActivityEntry, BoothHealth, Channel, DiscountPreset, Order, PaymentMethod, Printer, Refund, Rupiah, Voucher } from './model';
import { zonedTime } from './time';

const DAY_MS = 86_400_000;

export interface Totals {
  /** Paid orders. */
  orders: number;
  gross: Rupiah;
  refunds: Rupiah;
  net: Rupiah;
  /** Net per paid order, rounded to the rupiah. */
  average: Rupiah;
  discount: Rupiah;
  sessions: number;
  /** Extra prints and reprints, by the sheet. */
  prints: number;
}

/** Paid orders and the refunds on them. A refund counts in the period its order was sold in. */
export function totals(orders: readonly Order[], refunds: readonly Refund[]): Totals {
  const paid = orders.filter((order) => order.status === 'paid');
  const ids = new Set(paid.map((order) => order.id));
  const gross = paid.reduce((sum, order) => sum + paidAmount(order.payments), 0);
  const refunded = refunds.filter((refund) => ids.has(refund.orderId)).reduce((sum, refund) => sum + refund.amount, 0);
  const qty = (kinds: string[]) => paid.reduce((sum, order) => sum + order.lines.filter((line) => kinds.includes(line.kind)).reduce((lines, line) => lines + line.qty, 0), 0);
  return {
    orders: paid.length,
    gross,
    refunds: refunded,
    net: gross - refunded,
    average: paid.length ? Math.round((gross - refunded) / paid.length) : 0,
    discount: paid.reduce((sum, order) => sum + order.discount, 0),
    sessions: qty(['session']),
    prints: qty(['print', 'reprint']),
  };
}

/** Whole percent change, or null when the period before had nothing to compare with. */
export function change(now: number, before: number): number | null {
  return before ? Math.round(((now - before) / before) * 100) : null;
}

const toDay = (date: string) => Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10)));
const fromDay = (time: number) => new Date(time).toISOString().slice(0, 10);

/** The days ("YYYY-MM-DD") from one date to another, inclusive. */
export function daysBetween(from: string, to: string): string[] {
  const days: string[] = [];
  for (let day = toDay(from); day <= toDay(to); day += DAY_MS) days.push(fromDay(day));
  return days;
}

/** The period just as long that ends the day before `from`: seven days are compared with the seven before. */
export function previousRange(from: string, to: string): { from: string; to: string } {
  const length = toDay(to) - toDay(from) + DAY_MS;
  return { from: fromDay(toDay(from) - length), to: fromDay(toDay(from) - DAY_MS) };
}

export type Compare = 'previous' | 'year' | 'none';

/** The same dates a year earlier; 29 February falls back to the 28th. */
function yearEarlier(date: string): string {
  const year = Number(date.slice(0, 4)) - 1;
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  return date.endsWith('-02-29') && !leap ? `${year}-02-28` : `${year}${date.slice(4)}`;
}

/** The period a report is compared with, or null when it is compared with nothing. */
export function compareRange(from: string, to: string, compare: Compare): { from: string; to: string } | null {
  if (compare === 'none') return null;
  return compare === 'previous' ? previousRange(from, to) : { from: yearEarlier(from), to: yearEarlier(to) };
}

/** What a report looks at. An empty value means everything. */
export interface ReportFilter {
  branchId: string;
  /** A booth id, or 'cashier' for sales rung up at the till. */
  boothId: string;
  channel: Channel | '';
  staffId: string;
}

export const NO_FILTER: ReportFilter = { branchId: '', boothId: '', channel: '', staffId: '' };

export function matchesFilter(order: Order, filter: ReportFilter): boolean {
  return (
    (!filter.branchId || order.branchId === filter.branchId) &&
    (!filter.boothId || (order.boothId ?? 'cashier') === filter.boothId) &&
    (!filter.channel || order.channel === filter.channel) &&
    (!filter.staffId || order.staffId === filter.staffId)
  );
}

export type Metric = 'net' | 'orders' | 'sessions';

/** One value per day for a chart: net revenue, paid orders or sessions sold, by the day of the sale. */
export function dailySeries(orders: readonly Order[], refunds: readonly Refund[], days: readonly string[], timeZone: string, metric: Metric): number[] {
  const index = new Map(days.map((day, at) => [day, at]));
  const values = days.map(() => 0);
  const dayOf = new Map<string, number>();
  for (const order of orders) {
    if (order.status !== 'paid') continue;
    const at = index.get(zonedTime(order.paidAt ?? order.createdAt, timeZone).date);
    if (at === undefined) continue;
    dayOf.set(order.id, at);
    if (metric === 'orders') values[at] += 1;
    else if (metric === 'sessions') values[at] += order.lines.filter((line) => line.kind === 'session').reduce((sum, line) => sum + line.qty, 0);
    else values[at] += paidAmount(order.payments);
  }
  if (metric === 'net') {
    for (const refund of refunds) {
      const at = dayOf.get(refund.orderId);
      if (at !== undefined) values[at] -= refund.amount;
    }
  }
  return values;
}

export interface BusyHours {
  /** [weekday 0 = Sunday][hour 0–23]. */
  orders: number[][];
  revenue: Rupiah[][];
  /** The busiest hour of the week, by paid orders. */
  peak: { weekday: number; hour: number; orders: number } | null;
}

/** Paid orders by weekday and hour, in the venue's time zone: when to roster crew and hold a happy hour. */
export function busyHours(orders: readonly Order[], timeZone: string): BusyHours {
  const grid = () => Array.from({ length: 7 }, () => Array<number>(24).fill(0));
  const result: BusyHours = { orders: grid(), revenue: grid(), peak: null };
  for (const order of orders) {
    if (order.status !== 'paid') continue;
    const { weekday, minutes } = zonedTime(order.paidAt ?? order.createdAt, timeZone);
    const hour = Math.floor(minutes / 60);
    result.orders[weekday][hour] += 1;
    result.revenue[weekday][hour] += paidAmount(order.payments);
    const count = result.orders[weekday][hour];
    if (!result.peak || count > result.peak.orders) result.peak = { weekday, hour, orders: count };
  }
  return result;
}

export interface StaffRow {
  /** Null for sales nobody rang up: the kiosk and the booths selling on their own. */
  staffId: string | null;
  orders: number;
  gross: Rupiah;
  refunds: number;
  refunded: Rupiah;
  /** Refunds this person approved with their PIN, for anyone. */
  approved: number;
  voids: number;
}

/**
 * What each person sold, gave back and cancelled. Refunds count for the cashier who asked for them,
 * approvals for the supervisor whose PIN cleared them, and cancellations for whoever voided the order.
 */
export function staffReport(orders: readonly Order[], refunds: readonly Refund[], voids: readonly ActivityEntry[]): StaffRow[] {
  const rows = new Map<string | null, StaffRow>();
  const row = (staffId: string | null) => {
    let entry = rows.get(staffId);
    if (!entry) rows.set(staffId, (entry = { staffId, orders: 0, gross: 0, refunds: 0, refunded: 0, approved: 0, voids: 0 }));
    return entry;
  };
  for (const order of orders) {
    if (order.status !== 'paid') continue;
    const entry = row(order.staffId);
    entry.orders += 1;
    entry.gross += paidAmount(order.payments);
  }
  for (const refund of refunds) {
    const entry = row(refund.staffId);
    entry.refunds += 1;
    entry.refunded += refund.amount;
    row(refund.supervisorId).approved += 1;
  }
  for (const entry of voids) row(entry.staffId).voids += 1;
  return [...rows.values()].sort((a, b) => b.gross - a.gross);
}

export interface DiscountRow {
  key: string;
  kind: 'voucher' | 'preset' | 'receipt';
  /** The voucher code, the preset's name, or null for receipt codes, which all share one row. */
  name: string | null;
  orders: number;
  discount: Rupiah;
  /** What those orders brought in after the discount. */
  revenue: Rupiah;
}

/**
 * Paid orders that used a voucher or a discount preset, one row per voucher code or preset. An order
 * with both counts under its voucher. Codes printed on cashier receipts share one row: they unlock a
 * session already paid for, so their discount is the session price, not money given away.
 */
export function discountReport(orders: readonly Order[], vouchers: readonly Voucher[], presets: readonly DiscountPreset[]): DiscountRow[] {
  const receiptCodes = new Set(vouchers.filter((voucher) => voucher.orderId).map((voucher) => voucher.code));
  const rows = new Map<string, DiscountRow>();
  for (const order of orders) {
    if (order.status !== 'paid' || (!order.voucherCode && !order.presetId)) continue;
    const receipt = !!order.voucherCode && receiptCodes.has(order.voucherCode);
    const key = receipt ? 'receipt' : order.voucherCode ? `voucher:${order.voucherCode}` : `preset:${order.presetId}`;
    let entry = rows.get(key);
    if (!entry) {
      const name = receipt ? null : order.voucherCode ?? presets.find((preset) => preset.id === order.presetId)?.name ?? 'Preset terhapus';
      rows.set(key, (entry = { key, kind: receipt ? 'receipt' : order.voucherCode ? 'voucher' : 'preset', name, orders: 0, discount: 0, revenue: 0 }));
    }
    entry.orders += 1;
    entry.discount += order.discount;
    entry.revenue += paidAmount(order.payments);
  }
  return [...rows.values()].sort((a, b) => b.discount - a.discount);
}

/** Money taken per payment method on paid orders. */
export function takenByMethod(orders: readonly Order[]): Record<PaymentMethod, Rupiah> {
  const taken: Record<PaymentMethod, Rupiah> = { cash: 0, qris: 0, card: 0, ewallet: 0 };
  for (const order of orders) {
    if (order.status !== 'paid') continue;
    for (const payment of order.payments) if (payment.status === 'paid') taken[payment.method] += payment.amount;
  }
  return taken;
}

// ---------- marketing: who buys what, through which door, and what brings them ----------

export interface MarketingSlice {
  key: string;
  orders: number;
  net: Rupiah;
  /** Whole percent of the period's paid orders. */
  share: number;
}

export interface Marketing {
  orders: number;
  net: Rupiah;
  average: Rupiah;
  /** Session orders that also took a print (Cetak), as a whole percent of session orders. */
  printRate: number;
  /** 'print' (Cetak) and 'digital' (Digital saja) among orders with a session. */
  mix: MarketingSlice[];
  /** 'booth' (guests paying at a booth or kiosk) and 'cashier'. */
  channels: MarketingSlice[];
  /** 'promo' (a voucher or a discount preset) and 'full' (full price). */
  promo: MarketingSlice[];
  /** Paid orders that left an email for their photos. */
  emails: number;
}

/** The marketing view of paid orders: product mix, channel, promotions, and contacts gathered. */
export function marketingReport(orders: readonly Order[], refunds: readonly Refund[]): Marketing {
  const paid = orders.filter((order) => order.status === 'paid');
  const refunded = new Map<string, number>();
  for (const refund of refunds) refunded.set(refund.orderId, (refunded.get(refund.orderId) ?? 0) + refund.amount);
  const netOf = (order: Order) => paidAmount(order.payments) - (refunded.get(order.id) ?? 0);
  const net = paid.reduce((sum, order) => sum + netOf(order), 0);
  const percent = (part: number, whole: number) => (whole ? Math.round((part / whole) * 100) : 0);
  const slices = (keyOf: (order: Order) => string | null, keys: string[]): MarketingSlice[] =>
    keys.map((key) => {
      const group = paid.filter((order) => keyOf(order) === key);
      return { key, orders: group.length, net: group.reduce((sum, order) => sum + netOf(order), 0), share: percent(group.length, paid.length) };
    });
  const has = (order: Order, kind: string) => order.lines.some((line) => line.kind === kind);
  const mix = slices((order) => (has(order, 'session') ? (has(order, 'print') ? 'print' : 'digital') : null), ['print', 'digital']);
  const sessionOrders = mix[0].orders + mix[1].orders;
  return {
    orders: paid.length,
    net,
    average: paid.length ? Math.round(net / paid.length) : 0,
    printRate: percent(mix[0].orders, sessionOrders),
    mix,
    channels: slices((order) => order.channel, ['booth', 'cashier']),
    promo: slices((order) => (order.voucherCode || order.presetId ? 'promo' : 'full'), ['promo', 'full']),
    emails: paid.filter((order) => order.customerEmail.trim()).length,
  };
}

// ---------- digital photos: what guests do with their QR page ----------

/** One published gallery, as /api/reports/galleries reports it. */
export interface GalleryRow {
  at: number;
  boothId: string;
  aiPlace: string;
  kinds: string[];
  opens: number;
  downloads: number;
  shares: number;
  contacts: number;
}

export interface DigitalGroup {
  key: string;
  published: number;
  /** Galleries a guest opened at least once. */
  opened: number;
  downloads: number;
  shares: number;
  contacts: number;
}

export interface Digital extends Omit<DigitalGroup, 'key'> {
  /** Whole percent of galleries opened. */
  openRate: number;
  /** Edit AI sheets among the galleries. */
  ai: number;
  byBooth: DigitalGroup[];
  byDay: DigitalGroup[];
  /** Edit AI galleries by place id, most picked first. */
  byAiPlace: DigitalGroup[];
}

/** QR pages published, opened, downloaded, shared and the emails left, overall and grouped. */
export function digitalReport(rows: readonly GalleryRow[], timeZone: string): Digital {
  const group = (keyOf: (row: GalleryRow) => string | null): DigitalGroup[] => {
    const groups = new Map<string, DigitalGroup>();
    for (const row of rows) {
      const key = keyOf(row);
      if (key === null) continue;
      const entry = groups.get(key) ?? { key, published: 0, opened: 0, downloads: 0, shares: 0, contacts: 0 };
      entry.published += 1;
      entry.opened += row.opens > 0 ? 1 : 0;
      entry.downloads += row.downloads;
      entry.shares += row.shares;
      entry.contacts += row.contacts;
      groups.set(key, entry);
    }
    return [...groups.values()];
  };
  const [all = { key: '', published: 0, opened: 0, downloads: 0, shares: 0, contacts: 0 }] = group(() => '');
  const { key: _key, ...totals } = all;
  return {
    ...totals,
    openRate: totals.published ? Math.round((totals.opened / totals.published) * 100) : 0,
    ai: rows.filter((row) => row.kinds.includes('ai')).length,
    byBooth: group((row) => row.boothId || 'unknown').sort((a, b) => b.published - a.published),
    byDay: group((row) => zonedTime(row.at, timeZone).date).sort((a, b) => a.key.localeCompare(b.key)),
    byAiPlace: group((row) => (row.kinds.includes('ai') ? row.aiPlace || 'unknown' : null)).sort((a, b) => b.published - a.published),
  };
}

// ---------- printers: sheets, failures, and how long the paper lasts ----------

export interface PrinterRow {
  id: string;
  name: string;
  sheets: number;
  failed: number;
  /** Sheets a day over the seven days up to `today`. */
  perDay: number;
  paperLeft: number;
  /** Days until the paper runs out at that pace; null with no prints in that week. */
  daysLeft: number | null;
  cost: Rupiah;
}

/** Each printer's sheets and failed jobs between two dates, and how long its paper lasts at last week's pace. */
export function printerReport(printers: readonly Printer[], from: string, to: string, today: string): PrinterRow[] {
  const between = (days: Record<string, number> | undefined, start: string, end: string) =>
    Object.entries(days ?? {}).reduce((sum, [date, count]) => (date >= start && date <= end ? sum + count : sum), 0);
  const weekStart = fromDay(toDay(today) - 6 * DAY_MS);
  return printers.map((printer) => {
    const sheets = between(printer.printed, from, to);
    const perDay = between(printer.printed, weekStart, today) / 7;
    return {
      id: printer.id,
      name: printer.name,
      sheets,
      failed: between(printer.failed, from, to),
      perDay: Math.round(perDay * 10) / 10,
      paperLeft: printer.paperLeft,
      daysLeft: perDay > 0 ? Math.floor(printer.paperLeft / perDay) : null,
      cost: sheets * (printer.sheetCost ?? 0),
    };
  });
}

// ---------- booth uptime ----------

export interface UptimeRow {
  boothId: string;
  /** Hours online, from heartbeats. */
  hours: number;
  /** Days the booth came online at all. */
  days: number;
  /** Hours between a day's first and last heartbeat with under a quarter hour online: drops while open. */
  gaps: number;
  /** Whole percent of those open hours the booth was online. */
  uptime: number;
}

export interface UptimeDay {
  date: string;
  boothId: string;
  hours: number;
  /** Hours from the day's first heartbeat to its last. */
  open: number;
  gaps: number;
  uptime: number;
}

const FULL_HOUR = 120;

/** Each booth's day by day, between its first and last heartbeat of the day. */
export function uptimeDays(health: readonly BoothHealth[], from: string, to: string): UptimeDay[] {
  const days: UptimeDay[] = [];
  for (const entry of health) {
    const byDay = new Map<string, Map<number, number>>();
    for (const [key, beats] of Object.entries(entry.seen ?? {})) {
      const date = key.slice(0, 10);
      if (date < from || date > to) continue;
      const hours = byDay.get(date) ?? new Map<number, number>();
      hours.set(Number(key.slice(11, 13)), Math.min(FULL_HOUR, beats));
      byDay.set(date, hours);
    }
    for (const [date, hours] of byDay) {
      const first = Math.min(...hours.keys());
      const last = Math.max(...hours.keys());
      let online = 0;
      let gaps = 0;
      for (let hour = first; hour <= last; hour += 1) {
        const beats = hours.get(hour) ?? 0;
        online += beats;
        if (beats < FULL_HOUR / 4) gaps += 1;
      }
      days.push({ date, boothId: entry.boothId, hours: online / FULL_HOUR, open: last - first + 1, gaps, uptime: Math.round((online / ((last - first + 1) * FULL_HOUR)) * 100) });
    }
  }
  return days.sort((a, b) => a.date.localeCompare(b.date) || a.boothId.localeCompare(b.boothId));
}

/** Each booth's online hours between two dates, from the heartbeats counted per hour. */
export function uptimeReport(health: readonly BoothHealth[], from: string, to: string): UptimeRow[] {
  const days = uptimeDays(health, from, to);
  return health.map(({ boothId }) => {
    const mine = days.filter((day) => day.boothId === boothId);
    const hours = mine.reduce((sum, day) => sum + day.hours, 0);
    const open = mine.reduce((sum, day) => sum + day.open, 0);
    return { boothId, hours: Math.round(hours * 10) / 10, days: mine.length, gaps: mine.reduce((sum, day) => sum + day.gaps, 0), uptime: open ? Math.round((hours / open) * 100) : 0 };
  });
}

export interface PrinterDay {
  date: string;
  printerId: string;
  name: string;
  sheets: number;
  failed: number;
  cost: Rupiah;
}

/** Each printer's sheets and failed jobs day by day between two dates. */
export function printerDays(printers: readonly Printer[], from: string, to: string): PrinterDay[] {
  const days: PrinterDay[] = [];
  for (const printer of printers) {
    const dates = new Set([...Object.keys(printer.printed ?? {}), ...Object.keys(printer.failed ?? {})]);
    for (const date of dates) {
      if (date < from || date > to) continue;
      const sheets = printer.printed?.[date] ?? 0;
      days.push({ date, printerId: printer.id, name: printer.name, sheets, failed: printer.failed?.[date] ?? 0, cost: sheets * (printer.sheetCost ?? 0) });
    }
  }
  return days.sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name));
}

// ---------- taps against payments ----------

function groupBy<T>(items: readonly T[], keyOf: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return groups;
}

export type Jenis = 'biasa' | 'ai' | 'lain';

/** Which photobooth an order paid for: an AI line makes it Photobooth AI, any other booth order Photobooth Biasa. */
export function jenisOf(order: Order): Jenis {
  if (order.lines.some((line) => line.kind === 'preset')) return 'ai';
  return order.channel === 'booth' || order.lines.some((line) => line.kind === 'session') ? 'biasa' : 'lain';
}

/** One tap on a service on a booth's first screen (GET /api/reports/taps). */
export interface Tap {
  at: number;
  boothId: string;
  service: string;
}

export interface FunnelGroup {
  key: string;
  taps: number;
  /** Orders whose QRIS the guest opened, paid or not. */
  opened: number;
  paid: number;
  net: Rupiah;
  /** Whole percent of taps that ended in a payment. */
  rate: number;
}

/**
 * Taps on a service beside the QRIS codes opened and the orders paid, in all and by service, booth
 * and day. Only the guest screen's orders count: the kiosk sells sessions and has no tap to match.
 * Orders made before `since`, the first tap ever counted, stay out.
 */
export function tapFunnel(taps: readonly Tap[], orders: readonly Order[], refunds: readonly Refund[], since: number, timeZone: string) {
  const sold = orders.filter((order) => order.channel === 'booth' && order.createdAt >= since && !order.lines.some((line) => line.kind === 'session'));
  const day = (time: number) => zonedTime(time, timeZone).date;
  const group = (tapKey: (tap: Tap) => string, orderKey: (order: Order) => string): FunnelGroup[] => {
    const tapped = groupBy(taps, tapKey);
    const bought = groupBy(sold, orderKey);
    return [...new Set([...tapped.keys(), ...bought.keys()])].map((key) => {
      const own = bought.get(key) ?? [];
      const clicks = tapped.get(key)?.length ?? 0;
      const { orders: paid, net } = totals(own, refunds);
      return { key, taps: clicks, opened: own.length, paid, net, rate: clicks ? Math.round((paid / clicks) * 100) : 0 };
    });
  };
  const byTaps = (a: FunnelGroup, b: FunnelGroup) => b.taps - a.taps;
  return {
    all: group(() => '', () => '')[0] ?? { key: '', taps: 0, opened: 0, paid: 0, net: 0, rate: 0 },
    byService: group((tap) => tap.service, jenisOf).sort(byTaps),
    byBooth: group((tap) => tap.boothId, (order) => order.boothId ?? '').sort(byTaps),
    byDay: group((tap) => day(tap.at), (order) => day(order.createdAt)).sort((a, b) => b.key.localeCompare(a.key)),
  };
}
