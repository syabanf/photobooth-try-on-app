// Business records kept by the booth server. The store loads every key once, so the app's reads
// stay synchronous, and sends each change to POST /api/records in order. A change counts only once
// the server answers: `saved()` waits for that, and a refused change (no permission, another
// device saved first, the server unreachable) puts the view back to what the server holds. Other
// devices' changes arrive over /api/events.

import type { BatchMeta, KeyValueStore, KeyWrite } from '../account/backend';
import type { Permission } from './access';
import type { Role } from './model';
import { uuid } from '../uuid';

export interface ServerStatus {
  connected: boolean;
  /** When the server last confirmed a change from this device. */
  savedAt: number | null;
  /** Changes sent and not yet confirmed. */
  waiting: number;
  version: string | null;
  error: string | null;
}

export interface ServerStoreOptions {
  /** A change the server refused, in words for the person at the screen. */
  onFailure(message: string): void;
  /** The server runs another version of the app: this tab should reload. */
  onVersion(version: string): void;
  onRoles(overrides: Partial<Record<Role, Permission[]>>): void;
  fetch?: typeof fetch;
  events?: (url: string) => EventSource;
  /** A screen that runs without sign-in: it reads records with secrets taken out, and only the kiosk writes. */
  display?: 'queue' | 'customer' | 'kiosk';
}

export type ServerStore = Required<KeyValueStore> & { status: ServerStatus; onStatus(listener: () => void): void };

type Job = { writes: readonly KeyWrite[]; meta?: BatchMeta };

export async function openServerRecords(appVersion: string, options: ServerStoreOptions): Promise<ServerStore> {
  const request = options.fetch ?? fetch.bind(globalThis);
  const query = options.display ? `?display=${options.display}` : '';
  const origin = uuid();
  const status: ServerStatus = { connected: true, savedAt: null, waiting: 0, version: null, error: null };
  const statusListeners = new Set<() => void>();
  const remoteListeners = new Set<(writes: readonly KeyWrite[]) => void>();
  const resetListeners = new Set<() => void>();
  const waiters: { resolve(): void; reject(error: Error): void }[] = [];
  const queue: Job[] = [];
  let sending = false;

  /** What the server holds; `cache` adds the changes still on their way. */
  let confirmed = new Map<string, string>();
  let cache = new Map<string, string>();
  let rev: string | null = null;

  const changed = () => {
    status.waiting = queue.length;
    for (const listener of statusListeners) listener();
  };
  const apply = (map: Map<string, string>, writes: readonly KeyWrite[]) => {
    for (const [key, value] of writes) {
      if (value === null) map.delete(key);
      else map.set(key, value);
    }
  };

  async function load(): Promise<void> {
    const response = await request(`/api/records${query}`, { credentials: 'same-origin' });
    if (!response.ok) throw new Error(((await response.json().catch(() => ({}))) as { error?: string }).error ?? 'Server tidak memberikan data.');
    const body = (await response.json()) as { rev: string | null; entries: [string, string][] };
    confirmed = new Map(body.entries);
    cache = new Map(confirmed);
    rev = body.rev;
  }

  /** Drops every change on its way and shows what the server holds. */
  function reset(message: string): void {
    queue.length = 0;
    cache = new Map(confirmed);
    status.error = message;
    for (const listener of resetListeners) listener();
    for (const waiter of waiters.splice(0)) waiter.reject(new Error(message));
    options.onFailure(message);
    changed();
  }

  async function send(): Promise<void> {
    if (sending) return;
    sending = true;
    try {
      while (queue.length) {
        const job = queue[0];
        let response: Response;
        try {
          response = await request(`/api/records${query}`, {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ base: rev, writes: job.writes, approval: job.meta?.approval, origin }),
          });
        } catch {
          status.connected = false;
          reset('Tidak tersambung ke server booth, jadi perubahan terakhir belum tersimpan. Periksa jaringan lalu ulangi.');
          return;
        }
        const body = (await response.json().catch(() => ({}))) as { rev?: string; error?: string };
        if (!response.ok) {
          // Another device saved first: catch up before showing the screen again.
          if (response.status === 409) await load().catch(() => {});
          reset(body.error ?? `Server menolak perubahan (${response.status}).`);
          return;
        }
        queue.shift();
        apply(confirmed, job.writes);
        rev = body.rev ?? rev;
        Object.assign(status, { connected: true, savedAt: Date.now(), error: null });
        changed();
      }
      for (const waiter of waiters.splice(0)) waiter.resolve();
    } finally {
      sending = false;
    }
  }

  function listen(): void {
    const source = (options.events ?? ((url) => new EventSource(url)))(`/api/events${query}`);
    source.addEventListener('hello', (event) => {
      const hello = JSON.parse((event as MessageEvent).data) as { version: string; rev: string | null };
      status.version = hello.version;
      status.connected = true;
      if (hello.version !== appVersion) options.onVersion(hello.version);
      // Back after a dropped connection with changes missed: read everything again.
      if (hello.rev !== rev && queue.length === 0 && !sending) {
        void load().then(() => {
          for (const listener of resetListeners) listener();
        });
      }
      changed();
    });
    source.addEventListener('change', (event) => {
      const change = JSON.parse((event as MessageEvent).data) as { rev: string | null; writes: KeyWrite[]; origin: string };
      if (change.origin === origin) return;
      apply(confirmed, change.writes);
      apply(cache, change.writes);
      rev = change.rev;
      for (const listener of remoteListeners) listener(change.writes);
    });
    source.addEventListener('roles', (event) => options.onRoles(JSON.parse((event as MessageEvent).data)));
    source.onerror = () => {
      status.connected = false;
      changed();
    };
  }

  function batch(writes: readonly KeyWrite[], meta?: BatchMeta): void {
    if (writes.length === 0) return;
    apply(cache, writes);
    queue.push({ writes, meta });
    changed();
    void send();
  }

  await load();
  listen();
  return {
    status,
    onStatus: (listener) => void statusListeners.add(listener),
    getItem: (key) => cache.get(key) ?? null,
    setItem: (key, value) => batch([[key, value]]),
    removeItem: (key) => batch([[key, null]]),
    batch,
    onRemote: (listener) => void remoteListeners.add(listener),
    onReset: (listener) => void resetListeners.add(listener),
    saved: () => (queue.length === 0 && !sending ? Promise.resolve() : new Promise((resolve, reject) => waiters.push({ resolve, reject }))),
  };
}
