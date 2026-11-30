// The server's own sums for the money trail. The till prices an order with the catalog; this module
// prices it again from the catalog the server holds, with the same engine (src/ops/cart.ts), so a
// page that edits a price, a discount or a refund before saving is refused.

import { lineNet, paidAmount, priceLines } from '../src/ops/cart';
import type { DiscountPreset, Order, OrderLine, Refund, Voucher } from '../src/ops/model';

/** The catalog fields of the small document that set prices. */
export interface Catalog {
  categories?: { id: string; prices: Record<string, number> }[];
  printPrices?: { size: string; price: number }[];
  products?: { id: string; price: number }[];
  presets?: DiscountPreset[];
  settings?: { presetPrice?: number };
}

function catalogPrice(line: OrderLine, catalog: Catalog, channel: Order['channel']): number[] {
  if (line.kind === 'session') {
    const price = catalog.categories?.find((category) => category.id === line.refId)?.prices[line.mode ?? ''];
    // A booth runs sessions free while an event voucher is on.
    return channel === 'booth' ? [price ?? -1, 0] : [price ?? -1];
  }
  if (line.kind === 'print' || line.kind === 'reprint') return [catalog.printPrices?.find((entry) => entry.size === (line.size ?? line.refId))?.price ?? -1];
  if (line.kind === 'merch') return [catalog.products?.find((product) => product.id === line.refId)?.price ?? -1];
  return [catalog.settings?.presetPrice ?? -1];
}

/** A line as it was sold, without the refund mark a refund sets later. */
const fixed = (lines: readonly OrderLine[]) => lines.map(({ refunded: _refunded, ...line }) => line);
/** Equal values, whatever order their keys come in: Postgres jsonb sorts keys its own way. */
export function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null || Array.isArray(a) !== Array.isArray(b)) return false;
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length && keys.every((key) => key in right && same(left[key], right[key]));
}

/**
 * Null when the order adds up; otherwise why not. A new order is priced again from the catalog and
 * its preset and voucher. A saved order keeps its lines and sums; only payments and refund marks
 * change, and it never takes more than its total.
 */
export function orderProblem(order: Order, old: Order | null, catalog: Catalog, voucher: (code: string) => Voucher | null): string | null {
  if (order.payments.some((payment) => !(payment.amount > 0))) return 'Pembayaran harus lebih dari nol.';
  if (paidAmount(order.payments) > order.total) return `Pembayaran ${order.number} melebihi totalnya.`;
  if (old) {
    const kept = old.subtotal === order.subtotal && old.discount === order.discount && old.total === order.total && same(fixed(old.lines), fixed(order.lines));
    if (!kept) return `Isi dan harga ${order.number} tidak bisa diubah setelah dibuat.`;
    if (old.lines.some((line, at) => line.refunded && !order.lines[at].refunded)) return 'Refund yang tercatat tidak bisa dibatalkan.';
    return null;
  }
  for (const line of order.lines) {
    if (!(line.qty > 0) || !Number.isInteger(line.qty)) return `Jumlah ${line.label} tidak valid.`;
    if (!catalogPrice(line, catalog, order.channel).includes(line.unitPrice)) return `Harga ${line.label} tidak sesuai daftar harga.`;
  }
  const preset = order.presetId ? (catalog.presets?.find((entry) => entry.id === order.presetId) ?? null) : null;
  if (order.presetId && !preset) return 'Preset diskon itu tidak ada.';
  const code = order.voucherCode ? voucher(order.voucherCode) : null;
  if (order.voucherCode && !code) return `Voucher ${order.voucherCode} tidak ada.`;
  const priced = priceLines(order.lines, preset, code);
  if (priced.subtotal !== order.subtotal || priced.discount !== order.discount || priced.total !== order.total) return `Total ${order.number} tidak sesuai harga dan diskonnya.`;
  if (order.lines.some((line, at) => line.discount !== priced.lines[at].discount || line.refunded)) return `Diskon per item ${order.number} tidak sesuai.`;
  return null;
}

/** A refund gives back exactly what its line took, once, from a paid order. */
export function refundProblem(refund: Refund, order: Order | null, old: Order | null): string | null {
  const line = order?.lines.find((entry) => entry.id === refund.lineId);
  if (!order || !line) return 'Refund untuk pesanan yang tidak ada.';
  if (order.status !== 'paid') return 'Hanya pesanan lunas yang bisa di-refund.';
  if (!line.refunded || old?.lines.find((entry) => entry.id === refund.lineId)?.refunded) return 'Item itu sudah di-refund.';
  if (refund.amount !== lineNet(line)) return `Nilai refund harus ${lineNet(line)}, sebesar yang dibayar untuk item itu.`;
  return null;
}
