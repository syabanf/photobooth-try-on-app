import { describe, expect, it } from 'vitest';
import { openServerRecords, SaveConflict } from './server-store';

type Handler = (body: { base: string | null; writes: [string, string | null][]; approval?: string }) => { status: number; body: unknown };

function fakeServer(answer: Handler) {
  const sent: Parameters<Handler>[0][] = [];
  const listeners = new Map<string, (event: { data: string }) => void>();
  const fetch = (async (_url: string, init?: RequestInit) => {
    if (!init?.method) return new Response(JSON.stringify({ rev: 'r0', entries: [['k', '"server"']] }));
    const body = JSON.parse(String(init.body));
    sent.push(body);
    const reply = answer(body);
    return new Response(JSON.stringify(reply.body), { status: reply.status });
  }) as typeof globalThis.fetch;
  const events = () => ({ addEventListener: (name: string, listener: (event: { data: string }) => void) => listeners.set(name, listener), onerror: null }) as unknown as EventSource;
  return { sent, fetch, events, emit: (name: string, data: unknown) => listeners.get(name)?.({ data: JSON.stringify(data) }) };
}

const quiet = { onVersion: () => {}, onRoles: () => {} };

describe('server records', () => {
  it('counts a change once the server holds it, and sends the next one on the new revision', async () => {
    const server = fakeServer((body) => ({ status: 200, body: { rev: body.writes.find(([key]) => key === 'rev')?.[1] } }));
    const store = await openServerRecords('1', { ...quiet, onFailure: () => {}, fetch: server.fetch, events: server.events });
    store.batch([['k', '"mine"'], ['rev', 'r1']], { approval: 'tok' });
    store.batch([['k', '"again"'], ['rev', 'r2']]);
    expect(store.getItem('k')).toBe('"again"');
    await store.saved();
    expect(server.sent.map((body) => [body.base, body.approval])).toEqual([['r0', 'tok'], ['r1', undefined]]);
    expect(store.status.savedAt).not.toBeNull();
  });

  it('puts the view back and says why when the server refuses', async () => {
    const failures: string[] = [];
    let resets = 0;
    const server = fakeServer(() => ({ status: 403, body: { error: 'Anda tidak punya izin untuk tindakan ini.' } }));
    const store = await openServerRecords('1', { ...quiet, onFailure: (message) => failures.push(message), fetch: server.fetch, events: server.events });
    store.onReset(() => (resets += 1));
    store.batch([['k', '"price cut"'], ['rev', 'r1']]);
    await expect(store.saved()).rejects.toThrow('tidak punya izin');
    expect(store.getItem('k')).toBe('"server"');
    expect([failures, resets]).toEqual([['Anda tidak punya izin untuk tindakan ini.'], 1]);
  });

  it('applies other devices’ changes and skips its own', async () => {
    const server = fakeServer(() => ({ status: 200, body: { rev: 'r1' } }));
    const store = await openServerRecords('1', { ...quiet, onFailure: () => {}, fetch: server.fetch, events: server.events });
    const heard: unknown[] = [];
    store.onRemote((writes) => heard.push(writes));
    server.emit('change', { rev: 'r9', writes: [['k', '"till 2"']], origin: 'another' });
    expect(store.getItem('k')).toBe('"till 2"');
    expect(heard).toHaveLength(1);
  });

  it('rejects a conflict as SaveConflict and leaves the screen to whoever waits on it', async () => {
    const failures: string[] = [];
    const server = fakeServer(() => ({ status: 409, body: { error: 'Data berubah di perangkat lain. Ulangi langkah ini.' } }));
    const store = await openServerRecords('1', { ...quiet, onFailure: (message) => failures.push(message), fetch: server.fetch, events: server.events });
    store.batch([['k', '"sale"'], ['rev', 'r1']]);
    await expect(store.saved()).rejects.toBeInstanceOf(SaveConflict);
    expect(failures).toEqual([]);
    // Nobody waits on a fire-and-forget change, so its conflict still reaches the screen.
    store.batch([['k', '"heartbeat"'], ['rev', 'r2']]);
    await new Promise((resolve) => setTimeout(resolve));
    expect(failures).toHaveLength(1);
  });

  it('keeps the base of a change made before another device’s change arrived, then follows on once idle', async () => {
    let release = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const server = fakeServer((body) => ({ status: 200, body: { rev: body.writes.find(([key]) => key === 'rev')?.[1] } }));
    const slow = (async (url: string, init?: RequestInit) => {
      if (init?.method) await gate;
      return server.fetch(url, init);
    }) as typeof globalThis.fetch;
    const store = await openServerRecords('1', { ...quiet, onFailure: () => {}, fetch: slow, events: server.events });
    store.batch([['k', '"mine"'], ['rev', 'r1']]);
    store.batch([['k', '"mine again"'], ['rev', 'r2']]);
    // Till 2 saves on top of r1 while this device's second change still waits to be sent.
    server.emit('change', { base: 'r1', rev: 'r9', writes: [['other', '"till 2"']], origin: 'till-2' });
    release();
    await store.saved();
    expect(server.sent.map((body) => body.base)).toEqual(['r0', 'r1']);
    expect(store.progress()).toEqual({ queued: 2, confirmed: 2 });
  });

  it('follows a change that built on its last save once nothing is waiting', async () => {
    let release = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const server = fakeServer((body) => ({ status: 200, body: { rev: body.writes.find(([key]) => key === 'rev')?.[1] } }));
    const slow = (async (url: string, init?: RequestInit) => {
      if (init?.method) await gate;
      return server.fetch(url, init);
    }) as typeof globalThis.fetch;
    const store = await openServerRecords('1', { ...quiet, onFailure: () => {}, fetch: slow, events: server.events });
    store.batch([['k', '"mine"'], ['rev', 'r1']]);
    server.emit('change', { base: 'r1', rev: 'r9', writes: [['other', '"till 2"']], origin: 'till-2' });
    release();
    await store.saved();
    store.batch([['k', '"next"'], ['rev', 'r10']]);
    await store.saved();
    expect(server.sent.map((body) => body.base)).toEqual(['r0', 'r9']);
  });
});
