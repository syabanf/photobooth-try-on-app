import { describe, expect, it } from 'vitest';
import type { KeyWrite } from '../src/account/backend';
import { permissionsOf, type Permission } from '../src/ops/access';
import type { Role } from '../src/ops/model';
import { authorize, parseKey, type Check } from './authorize';

const P = 'vto:ops:acc';
const actor = (role: Role, id = role) => ({ id, permissions: new Set<Permission>(permissionsOf(role)) });
const activity = (kind: string, staffId: string | null, id = 'a1'): KeyWrite => [`${P}:rec:activity:${id}`, JSON.stringify({ id, at: 1, kind, message: kind, staffId, branchId: null })];
const doc = (fields: Record<string, unknown>) => JSON.stringify({ format: 2, counters: { order: 0 }, settings: { queuePrefix: 'A' }, staff: [{ id: 'cashier', name: 'Budi' }], products: [{ id: 'mug', stock: 3, price: 10 }], ...fields });

/** A till order for one mug at the catalog price of 10. */
const order = (over: Record<string, unknown> = {}, line: Record<string, unknown> = {}) => ({
  id: 'o1', number: 'INV-1', channel: 'cashier', branchId: 'b', boothId: null, staffId: 'cashier', shiftId: null, presetId: null, voucherCode: null,
  lines: [{ id: 'l1', kind: 'merch', refId: 'mug', label: 'Mug', unitPrice: 10, qty: 1, discount: 0, refunded: false, ...line }],
  subtotal: 10, discount: 0, total: 10, payments: [], status: 'open', sessionVouchers: [], ticketNumbers: [], customerEmail: '', createdAt: 1, ...over,
});
const paid = (over: Record<string, unknown> = {}, line: Record<string, unknown> = {}) => order({ status: 'paid', payments: [{ id: 'p1', method: 'cash', amount: 10, status: 'paid' }], ...over }, line);
const save = (value: unknown): KeyWrite => [`${P}:rec:orders:o1`, JSON.stringify(value)];

function check(writes: KeyWrite[], role: Role, extra: Partial<Check> = {}, before: Record<string, string> = {}): string | null {
  return authorize({ prefix: P, writes, before: (key) => before[key] ?? (key === P ? doc({}) : null), actor: actor(role), approval: null, ...extra });
}

describe('parseKey', () => {
  it('reads every key the app writes, and nothing else', () => {
    expect(parseKey(P, P)).toEqual({ type: 'doc' });
    expect(parseKey(P, `${P}:rev`)).toEqual({ type: 'rev' });
    expect(parseKey(P, `${P}:list:orders`)).toEqual({ type: 'count', field: 'orders' });
    expect(parseKey(P, `${P}:list:orders:3`)).toEqual({ type: 'chunk', field: 'orders', chunk: 3 });
    expect(parseKey(P, `${P}:rec:orders:o:1`)).toEqual({ type: 'record', field: 'orders', id: 'o:1' });
    expect(parseKey(P, `${P}:outbox`)).toBeNull();
    expect(parseKey(P, 'vto:ops:other')).toBeNull();
    expect(parseKey(P, `${P}:rec:secrets:x`)).toBeNull();
  });
});

describe('authorize', () => {
  it('lets only the owner write the first document of a fresh workspace', () => {
    const fresh = () => null;
    const first: KeyWrite[] = [[P, doc({})], activity('settings.save', 'owner')];
    expect(authorize({ prefix: P, writes: first, before: fresh, actor: actor('owner'), approval: null })).toBeNull();
    expect(authorize({ prefix: P, writes: [[P, doc({})], activity('order.paid', 'cashier')], before: fresh, actor: actor('cashier'), approval: null })).toMatch('Pemilik');
  });

  it('lets a cashier sell and stops them changing prices or staff', () => {
    const sale: KeyWrite[] = [save(order()), [P, doc({ counters: { order: 1 } })]];
    expect(check(sale, 'cashier')).toBeNull();
    expect(check(sale, 'operator')).toMatch('izin berjualan');
    expect(check([[P, doc({ settings: { queuePrefix: 'B' } })], activity('settings.save', 'cashier')], 'cashier')).toMatch('tidak punya izin');
    expect(check([[P, doc({ settings: { queuePrefix: 'B' } })], activity('settings.save', 'admin')], 'admin')).toBeNull();
    expect(check([[P, doc({ staff: [{ id: 'cashier', name: 'Budi', role: 'owner' }] })]], 'cashier')).toMatch('pengelola tim');
  });

  it('lets a booth with no one signed in log a print or a failed print on its printer, nothing more', () => {
    const kiosk = { actor: { id: null as unknown as string, permissions: new Set<Permission>() } };
    const printers = (status: string) => [P, doc({ printers: [{ id: 'p1', status }] })] as KeyWrite;
    const before = { [P]: doc({ printers: [{ id: 'p1', status: 'ok' }] }) };
    expect(check([printers('ok'), activity('print', null)], 'operator', kiosk, before)).toBeNull();
    expect(check([printers('error'), activity('print.failed', null)], 'operator', kiosk, before)).toBeNull();
    expect(check([printers('error'), activity('printer.status', null)], 'operator', kiosk, before)).toMatch('tidak punya izin');
  });

  it('lets a kiosk ask for help and only booth staff take or close the request', () => {
    const kiosk = { actor: { id: null as unknown as string, permissions: new Set<Permission>() } };
    const help = (over: Record<string, unknown> = {}) => ({ id: 'h1', at: 1, boothId: 'b1', branchId: null, category: 'print', screen: 'Selesai', orderId: null, detail: '', status: 'waiting', staffId: null, history: [], ...over });
    const write = (value: unknown): KeyWrite => [`${P}:rec:helps:h1`, value === null ? null : JSON.stringify(value)] as KeyWrite;
    const waiting = { [`${P}:rec:helps:h1`]: JSON.stringify(help()) };
    expect(check([write(help()), activity('help.request', null)], 'operator', kiosk)).toBeNull();
    expect(check([write(help({ status: 'done' })), activity('help.request', null)], 'operator', kiosk)).toMatch('menunggu petugas');
    expect(check([write(help({ status: 'handling' })), activity('help.accept', null)], 'operator', kiosk, waiting)).toMatch('tidak punya izin');
    expect(check([write(help({ status: 'handling', staffId: 'operator' })), activity('help.accept', 'operator')], 'operator', {}, waiting)).toBeNull();
    expect(check([write(help({ status: 'handling' })), activity('help.accept', 'cashier')], 'cashier', {}, waiting)).toMatch('tidak punya izin');
    expect(check([write(null)], 'owner', {}, waiting)).toMatch('tidak bisa dihapus');
  });

  it('lets only content managers change what the photobooth offers', () => {
    const hide = (by: Role): KeyWrite[] => [[P, doc({ boothContent: { hiddenLayouts: ['A'], hiddenBackgrounds: [], aiEnabled: true, aiPlaces: [] } })], activity('booth.content', by)];
    expect(check(hide('admin'), 'admin')).toBeNull();
    expect(check(hide('supervisor'), 'supervisor')).toMatch('tidak punya izin');
    expect(check([[P, doc({ boothContent: { hiddenLayouts: ['A'] } })]], 'operator')).not.toBeNull();
  });

  it('treats a document saved back with its keys in another order as unchanged', () => {
    const reordered = JSON.stringify({ settings: { queuePrefix: 'A' }, products: [{ price: 10, stock: 3, id: 'mug' }], staff: [{ name: 'Budi', id: 'cashier' }], counters: { order: 1 }, format: 2 });
    expect(check([save(order()), [P, reordered]], 'cashier')).toBeNull();
  });

  it('lets anyone fill in their own name at sign-in, nobody else’s', () => {
    expect(check([[P, doc({ staff: [{ id: 'cashier', name: 'Budi Santoso' }] })], activity('auth.signin', 'cashier')], 'cashier')).toBeNull();
    expect(check([[P, doc({ staff: [{ id: 'cashier', name: 'Budi' }, { id: 'x', name: 'Siapa' }] })]], 'cashier')).toMatch('pengelola tim');
  });

  it('refuses entries logged in someone else’s name and kinds it does not know', () => {
    expect(check([activity('order.void', 'owner')], 'cashier')).toMatch('atas nama orang lain');
    expect(check([activity('stock.teleport', 'cashier')], 'cashier')).toMatch('tidak dikenal');
    expect(check([[`${P}:outbox:item:1`, '{}']], 'owner')).toMatch('tidak bisa disimpan');
  });

  it('takes a refund only with the PIN approval of the supervisor it names', () => {
    const sold = { [`${P}:rec:orders:o1`]: JSON.stringify(paid()) };
    const refund: KeyWrite[] = [[`${P}:rec:refunds:r1`, JSON.stringify({ id: 'r1', orderId: 'o1', lineId: 'l1', supervisorId: 'sari', amount: 10 })], save(paid({}, { refunded: true })), activity('order.refund', 'cashier')];
    expect(check(refund, 'cashier', {}, sold)).toMatch('PIN supervisor');
    expect(check(refund, 'cashier', { approval: { approverId: 'dimas' } }, sold)).toMatch('PIN supervisor');
    expect(check(refund, 'cashier', { approval: { approverId: 'sari' } }, sold)).toBeNull();
    expect(check([[`${P}:rec:refunds:r1`, JSON.stringify({ id: 'r1', supervisorId: 'sari' })]], 'owner', { approval: { approverId: 'sari' } })).toMatch('dicatat sebagai refund');
  });

  it('prices a new order again from the catalog, its preset and its voucher', () => {
    expect(check([save(order({}, { unitPrice: 1 }))], 'cashier')).toMatch('tidak sesuai daftar harga');
    expect(check([save(order({ total: 5 }))], 'cashier')).toMatch('tidak sesuai harga');
    expect(check([save(order({ staffId: 'wulan' }))], 'cashier')).toMatch('atas nama orang yang berjualan');
    expect(check([save(order({ voucherCode: 'NGARANG' }))], 'cashier')).toMatch('Voucher NGARANG tidak ada');
    const pelajar = { id: 'v1', code: 'PELAJAR', kind: 'percent', value: 15 } as never;
    expect(check([save(order({ voucherCode: 'PELAJAR' }))], 'cashier', { voucher: (code) => (code === 'PELAJAR' ? pelajar : null) })).toBeNull();
    // A preset the catalog does not hold, and one it does.
    expect(check([save(order({ presetId: 'free', discount: 10, total: 0, staffId: 'supervisor' }, { discount: 10 }))], 'supervisor')).toMatch('Preset diskon itu tidak ada');
    const withPreset = { [P]: doc({ presets: [{ id: 'half', name: 'Setengah', kind: 'percent', value: 50 }] }) };
    expect(check([save(order({ presetId: 'half', discount: 5, total: 5, staffId: 'supervisor' }, { discount: 5 }))], 'supervisor', {}, withPreset)).toBeNull();
    expect(check([save(order({ presetId: 'half', discount: 9, total: 1, staffId: 'supervisor' }, { discount: 9 }))], 'supervisor', {}, withPreset)).toMatch('tidak sesuai harga');
  });

  it('keeps a saved order as it was sold, and never takes more than its total', () => {
    const before = { [`${P}:rec:orders:o1`]: JSON.stringify(order()) };
    expect(check([save(paid())], 'cashier', {}, before)).toBeNull();
    expect(check([save(order({ total: 1, subtotal: 1 }, { unitPrice: 1 }))], 'cashier', {}, before)).toMatch('tidak bisa diubah');
    expect(check([save(order({ payments: [{ id: 'p1', method: 'cash', amount: 50, status: 'paid' }] }))], 'cashier', {}, before)).toMatch('melebihi');
  });

  it('refunds exactly what a line took, once', () => {
    const sold = { [`${P}:rec:orders:o1`]: JSON.stringify(paid()) };
    const refund = (amount: number): KeyWrite => [`${P}:rec:refunds:r1`, JSON.stringify({ id: 'r1', orderId: 'o1', lineId: 'l1', supervisorId: 'sari', amount })];
    const approved = { approval: { approverId: 'sari' } };
    expect(check([refund(500), save(paid({}, { refunded: true })), activity('order.refund', 'cashier')], 'cashier', approved, sold)).toMatch('Nilai refund harus 10');
    const already = { [`${P}:rec:orders:o1`]: JSON.stringify(paid({}, { refunded: true })) };
    expect(check([refund(10), activity('order.refund', 'cashier')], 'cashier', approved, already)).toMatch('sudah di-refund');
  });

  it('keeps the money trail: no deleting orders, refunds or shifts, no rewriting history', () => {
    expect(check([[`${P}:rec:orders:o1`, null]], 'owner')).toMatch('tidak bisa dihapus');
    expect(check([[`${P}:rec:shifts:s1`, null]], 'owner')).toMatch('tidak bisa dihapus');
    const old = { [`${P}:rec:activity:a1`]: JSON.stringify({ id: 'a1', kind: 'order.paid', staffId: 'cashier' }) };
    expect(check([[`${P}:rec:activity:a1`, JSON.stringify({ id: 'a1', kind: 'order.paid', staffId: 'cashier', message: 'diubah' })]], 'owner', {}, old)).toMatch('tidak bisa diubah');
    // Trimming the newest-2000 list in the app is fine: the database keeps every entry.
    expect(check([[`${P}:rec:activity:a1`, null]], 'cashier', {}, old)).toBeNull();
  });

  it('lets a sale take stock and use a voucher, and only a manager edit vouchers', () => {
    const before = { [`${P}:rec:vouchers:v1`]: JSON.stringify({ id: 'v1', code: 'PELAJAR', uses: 1, value: 10 }) };
    expect(check([[`${P}:rec:vouchers:v1`, JSON.stringify({ id: 'v1', code: 'PELAJAR', uses: 2, value: 10 })]], 'operator', {}, before)).toBeNull();
    expect(check([[`${P}:rec:vouchers:v1`, JSON.stringify({ id: 'v1', code: 'PELAJAR', uses: 1, value: 100 })]], 'cashier', {}, before)).toMatch('pengelola voucher');
    expect(check([[P, doc({ products: [{ id: 'mug', stock: 2, price: 10 }] })], activity('order.paid', 'cashier')], 'cashier')).toBeNull();
    expect(check([[P, doc({ products: [{ id: 'mug', stock: 3, price: 1 }] })]], 'cashier')).toMatch('tidak punya izin');
  });

  it('tells discount presets from AI templates by the field they change', () => {
    expect(check([[P, doc({ presets: [{ id: 'p1' }] })], activity('preset.save', 'admin')], 'admin')).toBeNull();
    const designer = { id: 'designer', permissions: new Set<Permission>(['frames.manage']) };
    expect(authorize({ prefix: P, writes: [[P, doc({ aiPresets: [{ id: 'cover' }] })], activity('preset.save', 'designer')], before: (key) => (key === P ? doc({}) : null), actor: designer, approval: null })).toBeNull();
    expect(authorize({ prefix: P, writes: [[P, doc({ presets: [{ id: 'p1' }] })], activity('preset.save', 'designer')], before: (key) => (key === P ? doc({}) : null), actor: designer, approval: null })).toMatch('tidak punya izin');
  });

  it('lets alerts log in nobody’s name', () => {
    expect(check([activity('alert.offline', null, 'x1'), activity('alert.paper', null, 'x2'), [`${P}:rec:alerts:al1`, '{"id":"al1"}']], 'operator')).toBeNull();
    expect(check([activity('alert.offline', 'operator')], 'operator')).toMatch('tanpa nama');
  });
});
