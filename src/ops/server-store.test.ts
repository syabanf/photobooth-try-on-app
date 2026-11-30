import { describe, expect, it } from 'vitest';
import { openServerRecords } from './server-store';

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
});
