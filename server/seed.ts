// Sample data for Dusun Bambu: one account per role and 30 days of business, made by running the
// app's own rules (src/ops/ops.ts) on a simulated clock with a seeded random generator, so every
// order, shift and refund adds up the way a real day would.
//
//   pnpm build:server && DATABASE_URL=postgres://... pnpm db:seed
//   pnpm db:reset    empties the database first; refused when NODE_ENV=production
//
// The passwords and PINs below are for testing only and are listed in server/seed/accounts.md.

import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createLocalBackend, type AccountBackend, type KeyValueStore } from '../src/account/backend';
import type { Point } from '../src/account/model';
import { findApprover, ROLES } from '../src/ops/access';
import type { SimulatedGateway } from '../src/ops/adapters';
import type { CartLine } from '../src/ops/ops';
import { Ops } from '../src/ops/ops';
import type { Role, SessionMode } from '../src/ops/model';
import { shiftSlip } from '../src/ops/shift';
import { OpsStore } from '../src/ops/store';
import { AccountTables } from './account-tables';
import { parseKey } from './authorize';
import { connect, migrate, type Db } from './db';
import { RecordStore } from './records';

export const PEOPLE: { role: Role; name: string; email: string; password: string; pin: string }[] = [
  { role: 'owner', name: 'Rizky Pratama', email: 'rizky@dusunbambu.test', password: 'Pemilik-uji-2026', pin: '1111' },
  { role: 'admin', name: 'Nadia Admin', email: 'nadia@dusunbambu.test', password: 'Admin-uji-2026', pin: '2222' },
  { role: 'supervisor', name: 'Sari Supervisor', email: 'sari@dusunbambu.test', password: 'Supervisor-uji-2026', pin: '3333' },
  { role: 'cashier', name: 'Budi Kasir', email: 'budi@dusunbambu.test', password: 'Kasir-uji-2026', pin: '4444' },
  { role: 'cashier', name: 'Wulan Kasir', email: 'wulan@dusunbambu.test', password: 'Kasir-uji-2026', pin: '5555' },
  { role: 'operator', name: 'Dimas Operator', email: 'dimas@dusunbambu.test', password: 'Operator-uji-2026', pin: '6666' },
  { role: 'operator', name: 'Ayu Operator', email: 'ayu@dusunbambu.test', password: 'Operator-uji-2026', pin: '7777' },
];

/** Illustrated dummy faces, drawn for the seed: no real person's photo. */
const FACES_DIR = 'server/seed/wajah';
const TABLES = ['workspace', 'users', 'sessions', 'auth_events', 'idempotency', 'roles', 'role_permissions', 'pin_attempts', 'locations', 'points', 'documents', 'records', 'record_lists', 'activity_log', 'blobs'];
const DAY = 86_400_000;
const HOUR = 3_600_000;
/** Western Indonesia Time, UTC+7, with no daylight saving. */
const WIB = 7 * HOUR;
const MODES: SessionMode[] = ['strip', 'gif', 'video', 'live', 'vintage'];

/** mulberry32: the same seed gives the same days. */
function random(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function memory(): KeyValueStore & { entries(): [string, string][] } {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => void map.set(key, value),
    removeItem: (key) => void map.delete(key),
    entries: () => [...map],
  };
}

/** Ops keeps a few device settings in localStorage; Node has none, so they live in memory. */
function shimLocalStorage(): void {
  const map = new Map<string, string>();
  // Node 22+ has a localStorage getter that warns without --localstorage-file; this replaces it.
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: (key: string) => map.get(key) ?? null, setItem: (key: string, value: string) => void map.set(key, String(value)), removeItem: (key: string) => void map.delete(key) },
  });
}

export async function seed(db: Db, { reset = false, days = 30, dataDir = process.env.PHOTO_DATA_DIR || '.photo-delivery' } = {}): Promise<{ orders: number; refunds: number; shifts: number; faces: number }> {
  shimLocalStorage();
  if (reset) await db.query(`truncate ${TABLES.join(', ')} cascade`);
  if ((await db.query('select 1 from workspace')).rowCount) throw new Error('Database sudah berisi data Dusun Bambu. Pakai pnpm db:reset untuk mengosongkannya dulu.');

  for (const [role, entry] of Object.entries(ROLES)) {
    await db.query('insert into roles (id, label, detail) values ($1, $2, $3) on conflict (id) do nothing', [role, entry.label, entry.detail]);
    for (const permission of entry.can) await db.query('insert into role_permissions (role_id, permission) values ($1, $2) on conflict do nothing', [role, permission]);
  }

  // ---------- accounts, through the same rules as sign-up and invites ----------
  const roles = new Map<string, Role>();
  const tables = await AccountTables.load(db, (userId) => roles.get(userId) ?? 'operator');
  const box: { current: { accountId: string; userId: string } | null; opened?: { accountId: string; userId: string } } = { current: null };
  const backend: AccountBackend = createLocalBackend(tables.store(box), Date.now, 'seed');
  const [ownerInput, ...team] = PEOPLE;
  const session = await backend.setupOwner(ownerInput, randomUUID());
  box.current = box.opened!;
  const { account } = session;
  roles.set(session.member.userId, 'owner');

  const location = await backend.saveLocation({ name: 'Dusun Bambu Lembang', city: 'Bandung Barat', address: 'Jl. Kolonel Masturi No.KM. 11, Lembang' });
  // One booth for now; add more on Lokasi dan booth when the venue grows.
  await backend.savePoint({ locationId: location.id, name: 'Booth Saung', code: 'SAUNG', active: true });
  // A fixed booth id, so kiosk and photobooth links keep working after every reseed.
  const sitesKey = `vto:sites:${account.id}`;
  const accountStore = tables.store(box);
  const stored = JSON.parse(accountStore.getItem(sitesKey)!) as { points: Point[] };
  for (const point of stored.points) point.id = `booth-${point.code.toLowerCase()}`;
  accountStore.setItem(sitesKey, JSON.stringify(stored));
  const booths: Point[] = (await backend.sites()).points;

  // ---------- the business, run by Ops on a simulated clock ----------
  const today = Math.floor((Date.now() + WIB) / DAY) * DAY - WIB;
  let clock = today - days * DAY + 8 * HOUR;
  const kv = memory();
  const store = new OpsStore(kv, account.id, account.business, () => clock);
  const ops = new Ops(store, account, { toast: () => {}, devicePointId: () => null });
  ops.sites = await backend.sites();
  // The server checks supervisor PINs; here the same check runs in process.
  ops.accounts = { approve: async (pin: string) => ({ approverId: (await findApprover(ops.state.staff, pin))!.id, name: '', token: 'seed' }) } as unknown as AccountBackend;
  const actAs = (id: string) => ops.useServer({ actorId: id, overrides: {} });
  actAs(session.member.userId);
  ops.adoptSession(session.member);

  const ids = new Map<string, string>();
  for (const person of team) {
    const id = await ops.saveStaff({ name: person.name, role: person.role, branchIds: [], email: person.email, phone: '', onDuty: true, active: true }, person.pin);
    roles.set(id, person.role);
    ids.set(person.email, id);
    const invite = await backend.invite({ userId: id, name: person.name, email: person.email }, randomUUID());
    await backend.acceptInvite(invite.code, person.password, randomUUID());
  }
  // The owner approves too, so they get a PIN like everyone else.
  const owner = ops.state.staff.find((person) => person.id === session.member.userId)!;
  await ops.saveStaff({ ...owner, email: ownerInput.email, name: ownerInput.name }, ownerInput.pin);

  for (const booth of booths) ops.saveProfile({ pointId: booth.id, categoryId: 'photobox', timeZone: 'Asia/Jakarta', modes: MODES });
  // A DNP printer at every booth, loaded with paper, so prints go through from the first run.
  ops.edit('devices.manage', 'printer.save', 'Menambah printer DNP di setiap booth.', (draft) => {
    for (const booth of booths) {
      draft.printers.push({ id: `dnp-${booth.code.toLowerCase()}`, name: `DNP DS-RX1HS · ${booth.name}`, brand: 'dnp', boothIds: [booth.id], sizes: ['2R', '4R', '6R'], paperLeft: 700, lowThreshold: 50, status: 'ok', error: '' });
    }
  });
  ops.edit('settings.manage', 'product.save', 'Menambah suvenir.', (draft) => {
    draft.products.push(
      { id: 'gantungan-bambu', name: 'Gantungan kunci bambu', sku: 'SVR-01', price: 15_000, stock: 400 },
      { id: 'bingkai-kayu', name: 'Bingkai foto kayu 4R', sku: 'SVR-02', price: 35_000, stock: 250 },
      { id: 'kaos-dusun', name: 'Kaos Dusun Bambu', sku: 'SVR-03', price: 85_000, stock: 120 },
    );
  });
  ops.edit('settings.manage', 'preset.save', 'Menambah diskon Rombongan.', (draft) => {
    draft.presets.push({ id: 'rombongan', name: 'Rombongan 10%', kind: 'percent', value: 10 });
  });
  ops.saveVoucher({ code: 'PELAJAR', kind: 'percent', value: 15, scope: 'multi', boothIds: [], maxUses: 5000, validFrom: '', validTo: '', happyHour: null, frameIds: [], eventMode: false, active: true });

  const rand = random(2026);
  const pick = <T>(list: readonly T[]): T => list[Math.floor(rand() * list.length)];
  const id = (email: string) => ids.get(email)!;
  const cashiers = [id('budi@dusunbambu.test'), id('wulan@dusunbambu.test')];
  const operators = [id('dimas@dusunbambu.test'), id('ayu@dusunbambu.test')];
  const supervisor = PEOPLE.find((person) => person.role === 'supervisor')!;
  const prices = ops.state.categories[0].prices as Record<SessionMode, number>;
  let refunds = 0;

  /** What one visitor buys: a session, maybe prints, now and then a souvenir. */
  const basket = (): CartLine[] => {
    const mode = pick(MODES);
    const lines: CartLine[] = [{ kind: 'session', refId: 'photobox', label: `Sesi ${mode}`, unitPrice: prices[mode], qty: 1, mode }];
    if (rand() < 0.45) lines.push({ kind: 'print', refId: '4R', label: 'Cetak 4R', unitPrice: ops.state.printPrices.find((entry) => entry.size === '4R')!.price, qty: 1 + Math.floor(rand() * 3), size: '4R' });
    if (rand() < 0.2) {
      const product = pick(ops.state.products);
      lines.push({ kind: 'merch', refId: product.id, label: product.name, unitPrice: product.price, qty: 1 });
    }
    return lines;
  };

  // The past days run whole; today runs up to the last half hour, with its shift still open.
  const now = Date.now();
  for (let day = 0; day <= days; day += 1) {
    const start = today - (days - day) * DAY;
    const ongoing = day === days;
    if (ongoing && now < start + 9.5 * HOUR) break;
    const weekend = [0, 6].includes(new Date(start + WIB).getUTCDay());
    const cashier = cashiers[day % 2];
    const operator = operators[day % 2];
    clock = start + 9 * HOUR;
    actAs(cashier);
    ops.openShift(location.id, 300_000);

    // Busier on weekends and between 13.00 and 16.00.
    const visits = Math.round((weekend ? 48 : 26) * (0.85 + rand() * 0.3));
    const times = Array.from({ length: visits }, () => {
      const hour = rand() < 0.45 ? 13 + rand() * 3 : 9.25 + rand() * 11.5;
      return Math.round(start + hour * HOUR);
    }).filter((at) => !ongoing || at < now - 30 * 60_000).sort((a, b) => a - b);

    for (const at of times) {
      clock = at;
      if (rand() < 0.62) {
        // At the till.
        const group = rand() < 0.06;
        actAs(group ? id(supervisor.email) : cashier);
        const order = ops.createOrder({ lines: basket(), presetId: group ? 'rombongan' : null, voucherCode: !group && rand() < 0.07 ? 'PELAJAR' : '', channel: 'cashier', branchId: location.id, boothId: null });
        actAs(cashier);
        if (rand() < 0.025) {
          ops.cancelOrder(order.id);
          continue;
        }
        const method = rand();
        if (method < 0.5) ops.pay(order.id, 'cash', Math.ceil(order.total / 50_000) * 50_000);
        else if (method < 0.75) ops.pay(order.id, 'ewallet', order.total, `EW${Math.floor(rand() * 1e8)}`, { wallet: pick(ops.payments.wallets) });
        else ops.pay(order.id, 'card', order.total, `APR${Math.floor(rand() * 1e6)}`, { terminalId: 'EDC-1' });
        if (rand() < 0.03) {
          clock += 10 * 60_000;
          const line = ops.order(order.id).lines[0];
          await ops.refund(order.id, line.id, pick(['Cetakan terlalu gelap', 'Salah pilih mode', 'Pelanggan batal']), supervisor.pin);
          refunds += 1;
        }
      } else {
        // At a booth: queue ticket, QRIS, session.
        const booth = pick(booths);
        actAs(operator);
        ops.issueTicket({ boothIds: [booth.id], name: '', phone: '', email: '', checkedIn: true });
        const mode = pick(MODES);
        const order = ops.createOrder({ lines: [{ kind: 'session', refId: 'photobox', label: `Sesi ${mode}`, unitPrice: prices[mode], qty: 1, mode }], presetId: null, voucherCode: '', channel: 'booth', branchId: location.id, boothId: booth.id });
        const payment = await ops.chargeQris(order.id);
        clock += 60_000;
        (ops.gateway as SimulatedGateway).simulatePaid(payment.reference);
        // The booth calls whoever has waited longest, a guest from the till or this one.
        const called = ops.callNext(booth.id);
        if (called) ops.completeTicket(called.id);
        const started = ops.startSession({ boothId: booth.id, mode, price: prices[mode], orderId: order.id, voucherCode: null, frameId: null });
        clock += 6 * 60_000;
        ops.endSession(started.id, rand() < 0.6, '');
      }
    }

    if (ongoing) break;

    // The queue empties by closing: guests with a session code from the till are called in turn.
    clock = start + 20.75 * HOUR;
    actAs(operator);
    for (const booth of booths) {
      for (let called = ops.callNext(booth.id); called; called = ops.callNext(booth.id)) ops.completeTicket(called.id);
    }

    // Close at 21.00 with a blind count: usually exact, now and then a little off.
    clock = start + 21 * HOUR;
    actAs(cashier);
    const shift = ops.openShiftFor(location.id)!;
    const expected = shiftSlip(shift, ops.state.orders, ops.state.refunds).expectedCash;
    const off = rand() < 0.75 ? 0 : pick([-10_000, -5_000, -2_000, 2_000, 5_000]);
    ops.closeShift(shift.id, expected + off);
  }

  // ---------- printer and booth history for Laporan ----------
  // Sheets and failed jobs per printer, and heartbeats per booth hour, for the days above.
  actAs(session.member.userId);
  ops.edit('devices.manage', 'seed.history', 'Mengisi riwayat printer dan sinyal booth contoh.', (draft) => {
    for (let day = 0; day < days; day += 1) {
      const date = new Date(today - (days - day) * DAY + WIB).toISOString().slice(0, 10);
      for (const printer of draft.printers) {
        printer.printed = { ...printer.printed, [date]: 20 + Math.floor(rand() * 40) };
        if (rand() < 0.2) printer.failed = { ...printer.failed, [date]: 1 + Math.floor(rand() * 2) };
        printer.sheetCost = 2_800;
      }
      for (const booth of booths) {
        let entry = draft.health.find((item) => item.boothId === booth.id);
        if (!entry) draft.health.push((entry = { boothId: booth.id, lastHeartbeat: clock, version: '', cameraConnected: true, cameraBattery: null, online: false }));
        // Open 09.00 to 21.00; now and then a dropped hour.
        for (let hour = 9; hour < 21; hour += 1) {
          entry.seen = { ...entry.seen, [`${date}T${String(hour).padStart(2, '0')}`]: rand() < 0.05 ? Math.floor(rand() * 20) : 110 + Math.floor(rand() * 11) };
        }
      }
    }
  });

  // ---------- try every flow today without paying ----------
  // AI presets print for free, and an event voucher makes every booth session free, from now on.
  actAs(session.member.userId);
  ops.savePresetPrice(0);
  ops.saveVoucher({ code: 'UJICOBA', kind: 'free', value: 0, scope: 'multi', boothIds: [], maxUses: 100_000, validFrom: '', validTo: '', happyHour: null, frameIds: [], eventMode: true, active: true });

  // ---------- the gate's photos of each party still in line ----------
  // Illustrated faces (server/seed/wajah), so presets and the kiosk run end to end without a camera.
  const faceFiles = readdirSync(FACES_DIR).filter((name) => name.endsWith('.jpg')).sort();
  mkdirSync(join(dataDir, 'blobs'), { recursive: true });
  const blobIds: string[] = [];
  for (const name of faceFiles) {
    const bytes = readFileSync(join(FACES_DIR, name));
    const blobId = randomBytes(16).toString('hex');
    writeFileSync(join(dataDir, 'blobs', blobId), bytes);
    await db.query('insert into blobs (id, type, size, created_by) values ($1, $2, $3, $4)', [blobId, 'image/jpeg', bytes.length, 'seed']);
    blobIds.push(blobId);
  }
  const NAMES = ['Rina', 'Dimas', 'Ayu', 'Bayu', 'Sinta', 'Raka', 'Nadia', 'Fajar', 'Laras', 'Yoga', 'Putri', 'Arif'];
  const parties = [...ops.state.tickets].sort((a, b) => b.createdAt - a.createdAt).filter((ticket) => ticket.status === 'waiting').slice(0, 8);
  const gate = booths[0];
  let faces = 0;
  actAs(operators[0]);
  for (const [party, ticket] of parties.entries()) {
    const size = 2 + (party % 3);
    ops.store.update(
      (draft) => {
        for (let k = 0; k < size; k += 1) {
          const at = (party * 3 + k) % blobIds.length;
          draft.faces.unshift({ id: randomUUID(), image: blobIds[at], boothId: gate.id, ticketId: ticket.id, name: k === 0 ? NAMES[at] : '', createdAt: ticket.createdAt + 60_000 });
        }
      },
      { kind: 'face.capture', message: `${gate.name} memotret ${size} wajah untuk tiket ${ticket.number}.`, staffId: operators[0], branchId: location.id },
    );
    faces += size;
  }

  // ---------- into Postgres, in one transaction ----------
  const records = await RecordStore.load(db, account.id);
  const writes = kv.entries().filter(([key]) => parseKey(records.prefix, key));
  await records.apply(writes, session.member.userId, 'seed');
  for (const userId of roles.keys()) tables.syncRole(userId);
  await tables.flush();
  return { orders: ops.state.orders.length, refunds, shifts: ops.state.shifts.length, faces };
}

// Run from the command line: node dist-server/seed.js [--reset]
if (process.argv[1]?.endsWith('seed.js')) {
  const url = process.env.DATABASE_URL;
  const reset = process.argv.includes('--reset');
  if (!url) {
    console.error('Set DATABASE_URL, for example postgres://booth:dev@127.0.0.1:5432/dusunbambu');
    process.exit(1);
  }
  if (process.env.NODE_ENV === 'production') {
    console.error('Seed data has known passwords, so it never runs with NODE_ENV=production.');
    process.exit(1);
  }
  const db = connect(url);
  migrate(db)
    .then(() => seed(db, { reset }))
    .then((done) => {
      console.log(`Seeded Dusun Bambu: ${done.orders} orders, ${done.refunds} refunds, ${done.shifts} shifts, ${done.faces} faces. Accounts: server/seed/accounts.md`);
      process.exit(0);
    })
    .catch((error) => {
      console.error(error instanceof Error ? error.message : error);
      process.exit(1);
    });
}
