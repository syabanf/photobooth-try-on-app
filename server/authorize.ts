// What a signed-in person may save. The app sends each change as the records it touched (see
// src/ops/store.ts), with at most one activity entry naming what was done. This module decides,
// from the person's role and those records alone, whether the change may land. Pure, so every
// rule has a test, and the server cannot be talked past by a page that skips its own checks.

import type { KeyWrite } from '../src/account/backend';
import type { Permission } from '../src/ops/access';
import type { Order, Refund, Voucher } from '../src/ops/model';
import { orderProblem, refundProblem, same, type Catalog } from './pricing';

/** How a key from the app maps onto the database. */
export type ParsedKey =
  | { type: 'doc' }
  | { type: 'rev' }
  | { type: 'count'; field: string }
  | { type: 'chunk'; field: string; chunk: number }
  | { type: 'record'; field: string; id: string };

export const RECORD_FIELDS = new Set(['orders', 'tickets', 'vouchers', 'sessions', 'refunds', 'shifts', 'alerts', 'notifications', 'helps', 'faces', 'activity']);

export function parseKey(prefix: string, key: string): ParsedKey | null {
  if (key === prefix) return { type: 'doc' };
  if (!key.startsWith(`${prefix}:`)) return null;
  const rest = key.slice(prefix.length + 1);
  if (rest === 'rev') return { type: 'rev' };
  const list = /^list:([a-z]+)(?::(\d+))?$/.exec(rest);
  if (list && RECORD_FIELDS.has(list[1])) return list[2] === undefined ? { type: 'count', field: list[1] } : { type: 'chunk', field: list[1], chunk: Number(list[2]) };
  const record = /^rec:([a-z]+):(.+)$/.exec(rest);
  if (record && RECORD_FIELDS.has(record[1])) return { type: 'record', field: record[1], id: record[2] };
  return null;
}

export interface Actor {
  /** Null for the kiosk, which acts for nobody. */
  id: string | null;
  permissions: ReadonlySet<Permission>;
}

export interface Check {
  prefix: string;
  writes: readonly KeyWrite[];
  /** The value a key holds now, before this change. */
  before(key: string): string | null;
  actor: Actor;
  /** A supervisor's PIN check from /api/approvals that came with this change. */
  approval: { approverId: string } | null;
  /** A voucher by its code, as saved before this change. */
  voucher?(code: string): Voucher | null;
}

/** Each kind of change the app logs, and who may make it. "free": anyone signed in. */
const KINDS: Record<string, Permission | Permission[] | 'free' | 'approval'> = {
  'staff.save': 'staff.manage',
  'staff.duty': 'staff.manage',
  'role.save': 'staff.manage',
  'role.reset': 'staff.manage',
  'auth.invite': 'staff.manage',
  'auth.reset': 'staff.manage',
  'auth.access': 'staff.manage',
  'booth.profile': 'settings.manage',
  'payments.settings': 'settings.manage',
  'preset.price': 'settings.manage',
  'category.save': 'settings.manage',
  'category.delete': 'settings.manage',
  'print.save': 'settings.manage',
  'print.delete': 'settings.manage',
  product: 'settings.manage',
  'product.save': 'settings.manage',
  'product.delete': 'settings.manage',
  'settings.save': 'settings.manage',
  'event.save': 'settings.manage',
  'event.delete': 'settings.manage',
  'payment.qris-ignore': 'settings.manage',
  'payment.qris-match': 'settings.manage',
  'payment.qris-release': 'settings.manage',
  'payment.qris-token': 'settings.manage',
  // Discount presets and AI templates share the kind; the field they touch decides below.
  'booth.content': 'frames.manage',
  'preset.save': ['settings.manage', 'frames.manage'],
  'preset.delete': ['settings.manage', 'frames.manage'],
  'voucher.save': 'vouchers.manage',
  'voucher.delete': 'vouchers.manage',
  'voucher.batch': 'vouchers.manage',
  'shift.open': 'shift.run',
  'shift.close': 'shift.run',
  'order.refund': 'pos.sell',
  'receipt.email': 'pos.sell',
  'queue.issue': 'queue.run',
  'queue.call': 'queue.run',
  'queue.recall': 'queue.run',
  'queue.done': 'queue.run',
  'queue.skip': 'queue.run',
  'queue.reregister': 'queue.run',
  'queue.move': 'queue.run',
  'display.kiosk': 'queue.run',
  'camera.profile': 'devices.manage',
  printer: 'devices.manage',
  'printer.save': 'devices.manage',
  'printer.delete': 'devices.manage',
  'printer.paper': 'devices.manage',
  'printer.status': 'devices.manage',
  'rule.save': 'devices.manage',
  'cctv.save': 'devices.manage',
  'cctv.delete': 'devices.manage',
  'rule.delete': 'devices.manage',
  'frame.add': 'frames.manage',
  'frame.save': 'frames.manage',
  'frame.delete': 'frames.manage',
  'branding.save': 'branding.manage',
  'ad.add': 'branding.manage',
  'ad.delete': 'branding.manage',
  'ad.toggle': 'branding.manage',
  'ads.idle': 'branding.manage',
  'ads.toggle': 'branding.manage',
  'payment.confirm': 'approval',
  'auth.signin': 'free',
  'staff.switch': 'free',
  'order.paid': 'free',
  'order.void': 'free',
  'payment.cancel': 'free',
  'queue.checkin': 'free',
  'session.start': 'free',
  'session.end': 'free',
  'session.delivery': 'free',
  print: 'free',
  'print.failed': 'free',
  'face.capture': 'free',
  'face.tag': 'free',
  'face.delete': 'free',
  'retention.purge': 'free',
  'retention.faces': 'free',
  'help.request': 'free',
  'help.accept': 'booth.run',
  'help.finish': 'booth.run',
};

/** Fields of the small document, and who may change them. Others need settings.manage. */
const FIELDS: Record<string, Permission | 'free'> = {
  counters: 'free',
  health: 'free',
  staff: 'staff.manage',
  aiPresets: 'frames.manage',
  boothContent: 'frames.manage',
  frames: 'frames.manage',
  branding: 'branding.manage',
  ads: 'branding.manage',
  printers: 'devices.manage',
  cameras: 'devices.manage',
  cctv: 'devices.manage',
  rules: 'devices.manage',
};

/** Lists whose records may never be deleted: the money trail. */
const KEPT = new Set(['orders', 'refunds', 'shifts']);

const parse = (value: string | null): Record<string, unknown> | null => (value === null ? null : (JSON.parse(value) as Record<string, unknown>));

/** Null when the change may land; otherwise why not, in words for the person at the screen. */
export function authorize({ prefix, writes, before, actor, approval, voucher = () => null }: Check): string | null {
  const may = (permission: Permission) => actor.permissions.has(permission);
  const records: { field: string; id: string; old: Record<string, unknown> | null; now: Record<string, unknown> | null }[] = [];
  let doc: { old: Record<string, unknown>; now: Record<string, unknown> } | null = null;
  for (const [key, value] of writes) {
    const parsed = parseKey(prefix, key);
    if (!parsed) return 'Perubahan ini tidak bisa disimpan di server.';
    if (parsed.type === 'record') records.push({ field: parsed.field, id: parsed.id, old: parse(before(key)), now: parse(value) });
    if (parsed.type === 'doc') doc = { old: parse(before(key)) ?? {}, now: parse(value) ?? {} };
  }

  // What was done: the new activity entries. Alerts log several at once, in nobody's name.
  const logged = records.filter((entry) => entry.field === 'activity' && !entry.old && entry.now).map((entry) => entry.now as { kind: string; staffId: string | null });
  const kinds = new Set(logged.map((entry) => entry.kind));
  for (const entry of logged) {
    if (entry.kind.startsWith('alert.')) {
      if (entry.staffId !== null) return 'Peringatan dicatat tanpa nama orang.';
      continue;
    }
    if (entry.staffId !== actor.id) return 'Catatan atas nama orang lain tidak bisa disimpan.';
    const rule = KINDS[entry.kind];
    if (!rule) return `Tindakan "${entry.kind}" tidak dikenal server.`;
    if (rule === 'approval') {
      if (!approval) return 'Tindakan ini butuh PIN supervisor.';
    } else if (rule !== 'free' && !(Array.isArray(rule) ? rule : [rule]).some(may)) return 'Anda tidak punya izin untuk tindakan ini.';
  }
  const kindIs = (...names: string[]) => names.some((name) => kinds.has(name));

  // The first save of a fresh workspace writes the whole document: only its owner may.
  if (doc && Object.keys(doc.old).length === 0) {
    if (!may('settings.manage') || !may('staff.manage')) return 'Pemilik harus membuka aplikasi dulu.';
    doc = null;
  }
  if (doc) {
    for (const field of new Set([...Object.keys(doc.old), ...Object.keys(doc.now)])) {
      if (same(doc.old[field], doc.now[field])) continue;
      if (field === 'version' || field === 'format') return 'Versi data tidak bisa diubah.';
      if (field === 'staff' && !may('staff.manage')) {
        // Signing in fills in one's own name and email, nothing else: never a role or a PIN.
        const old = new Map(((doc.old.staff ?? []) as Record<string, unknown>[]).map((person) => [person.id, person]));
        const own = (person: Record<string, unknown> | undefined) => person && { ...person, name: '', email: '' };
        const changed = ((doc.now.staff ?? []) as Record<string, unknown>[]).filter((person) => !same(old.get(person.id as string), person));
        const selfOnly = changed.every((person) => person.id === actor.id && old.has(actor.id) && same(own(old.get(actor.id)), own(person)));
        if (!selfOnly || ((doc.now.staff ?? []) as unknown[]).length < old.size) return 'Hanya pengelola tim yang bisa mengubah data staf.';
        continue;
      }
      if (field === 'settings' && kindIs('role.save', 'role.reset') && may('staff.manage')) continue;
      if (field === 'products' && kindIs('order.paid', 'order.refund')) continue;
      if (field === 'printers' && kindIs('print', 'print.failed')) continue;
      const rule = FIELDS[field] ?? 'settings.manage';
      if (rule !== 'free' && !may(rule)) return 'Anda tidak punya izin untuk mengubah pengaturan ini.';
    }
  }

  for (const { field, old, now } of records) {
    if (!now) {
      if (field === 'helps') return 'Permintaan bantuan tidak bisa dihapus.';
      if (KEPT.has(field)) return 'Pesanan, refund dan shift tidak bisa dihapus.';
      if (field === 'vouchers' && !may('vouchers.manage')) return 'Hanya pengelola voucher yang bisa menghapus voucher.';
      continue;
    }
    if (field === 'activity' && old) return 'Riwayat aktivitas tidak bisa diubah.';
    if (field === 'helps') {
      // A booth only opens a waiting request; staff on duty take it and close it.
      if (!old && (now.status !== 'waiting' || !kindIs('help.request'))) return 'Permintaan bantuan baru harus menunggu petugas.';
      if (old && (!may('booth.run') || !kindIs('help.accept', 'help.finish'))) return 'Hanya petugas booth yang bisa menangani permintaan bantuan.';
    }
    if (field === 'orders' && !old && now.channel === 'cashier' && !may('pos.sell')) return 'Anda tidak punya izin berjualan di kasir.';
    if (field === 'refunds') {
      if (old) return 'Refund yang tercatat tidak bisa diubah.';
      if (!kindIs('order.refund')) return 'Refund harus dicatat sebagai refund.';
      if (!approval || approval.approverId !== now.supervisorId) return 'Refund butuh PIN supervisor yang menyetujuinya.';
    }
    if (field === 'shifts' && !may('shift.run')) return 'Anda tidak punya izin membuka atau menutup shift.';
    if (field === 'vouchers' && !may('vouchers.manage') && !kindIs('order.paid', 'order.refund')) {
      // A booth or kiosk redeeming a code only counts it as used.
      const rest = (value: Record<string, unknown>) => ({ ...value, uses: 0 });
      if (!old || !same(rest(old), rest(now))) return 'Hanya pengelola voucher yang bisa mengubah voucher.';
    }
  }
  // The money must add up from the catalog the server holds, as this change leaves it.
  const catalog = (doc?.now ?? parse(before(prefix)) ?? {}) as Catalog;
  const ordersNow = new Map(records.filter((entry) => entry.field === 'orders').map((entry) => [entry.id, entry]));
  const orderOf = (id: string) => ordersNow.get(id) ?? { now: parse(before(`${prefix}:rec:orders:${id}`)), old: parse(before(`${prefix}:rec:orders:${id}`)) };
  const vouchersNow = records.filter((entry) => entry.field === 'vouchers' && entry.now).map((entry) => entry.now as unknown as Voucher);
  const voucherNamed = (code: string) => vouchersNow.find((entry) => entry.code === code) ?? voucher(code);

  for (const { field, old, now } of records) {
    if (field === 'orders' && now) {
      const order = now as unknown as Order;
      if (!old && order.channel === 'cashier' && order.staffId !== actor.id) return 'Pesanan kasir harus atas nama orang yang berjualan.';
      const problem = orderProblem(order, old as unknown as Order | null, catalog, voucherNamed);
      if (problem) return problem;
    }
    if (field === 'refunds' && now && !old) {
      const refund = now as unknown as Refund;
      const target = orderOf(refund.orderId);
      const problem = refundProblem(refund, target.now as unknown as Order | null, target.old as unknown as Order | null);
      if (problem) return problem;
    }
  }
  return null;
}
