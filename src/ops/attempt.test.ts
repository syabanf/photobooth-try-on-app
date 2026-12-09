import { beforeEach, describe, expect, it } from 'vitest';
import { memoryStore, type KeyWrite } from '../account/backend';
import type { Account } from '../account/model';
import { Ops } from './ops';
import { openServerRecords } from './server-store';
import { OpsStore } from './store';

const account: Account = { id: 'acc', business: 'Dusun Bambu', createdAt: 0 };
const REV = `vto:ops:${account.id}:rev`;

/** A booth server in memory: one revision for everything, and a 409 for a change made on an older one. */
function fakeServer() {
  const keys = new Map<string, string>();
  const conflicts: number[] = [];
  const fetch = (async (_url: string, init?: RequestInit) => {
    if (!init?.method) return new Response(JSON.stringify({ rev: keys.get(REV) ?? null, entries: [...keys] }));
    const body = JSON.parse(String(init.body)) as { base: string | null; writes: KeyWrite[] };
    if ((keys.get(REV) ?? null) !== body.base) {
      conflicts.push(1);
      return new Response(JSON.stringify({ error: 'Data berubah di perangkat lain. Ulangi langkah ini.' }), { status: 409 });
    }
    for (const [key, value] of body.writes) {
      if (value === null) keys.delete(key);
      else keys.set(key, value);
    }
    return new Response(JSON.stringify({ rev: keys.get(REV) }));
  }) as typeof globalThis.fetch;
  // No event stream: each device only learns of the other's sales from a 409.
  const events = () => ({ addEventListener: () => {}, onerror: null }) as unknown as EventSource;
  const orders = () => [...keys].filter(([key]) => key.includes(':rec:orders:')).map(([, value]) => JSON.parse(value) as { number: string; status: string });
  return { fetch, events, orders, conflicts };
}

async function device(server: ReturnType<typeof fakeServer>, failures: string[] = []) {
  const records = await openServerRecords('1', { onFailure: (message) => failures.push(message), onVersion: () => {}, onRoles: () => {}, fetch: server.fetch, events: server.events });
  const ops = new Ops(new OpsStore(records, account.id, account.business), account, { toast: () => {}, devicePointId: () => 'k1' });
  ops.sites = { locations: [{ id: 'lembang', name: 'Lembang', city: '', address: '', createdAt: 0 }], points: [{ id: 'k1', locationId: 'lembang', name: 'Booth Saung', code: 'SAUNG', active: true, createdAt: 0 }] };
  return ops;
}

const sale = (ops: Ops) => () => ops.createOrder({ lines: [{ kind: 'session', refId: 'photobox', label: 'Sesi', unitPrice: 35_000, qty: 1 }], presetId: null, voucherCode: '', channel: 'booth', branchId: 'lembang', boothId: 'k1' });

beforeEach(() => {
  (globalThis as { localStorage?: unknown }).localStorage = memoryStore();
});

describe('a step another device beat to the server', () => {
  it('runs again on the fresh data, so both sales keep their own number and nobody sees an error', async () => {
    const server = fakeServer();
    const first = await device(server);
    await first.attempt(() => first.saveVoucher({ code: 'PELAJAR', kind: 'percent', value: 15, scope: 'multi', boothIds: [], maxUses: 10, validFrom: '', validTo: '', happyHour: null, frameIds: [], eventMode: false, active: true }));
    const failures: string[] = [];
    const second = await device(server, failures);

    await first.attempt(sale(first));
    const order = await second.attempt(sale(second));

    expect(server.conflicts).toHaveLength(1);
    expect(failures).toEqual([]);
    expect(server.orders().map((entry) => entry.number).sort()).toHaveLength(2);
    expect(new Set(server.orders().map((entry) => entry.number)).size).toBe(2);
    expect(second.order(order.id).number).toBe(order.number);
  });

  it('passes a refusal that is not a conflict straight on, without running the step again', async () => {
    const server = fakeServer();
    const ops = await device(server);
    let runs = 0;
    await expect(
      ops.attempt(() => {
        runs += 1;
        throw new Error('Isi kode approval atau nomor referensi.');
      }),
    ).rejects.toThrow('kode approval');
    expect(runs).toBe(1);
  });
});
