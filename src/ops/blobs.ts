// Pictures and clips the business uploads (frames, the logo, ads, face photos). With the booth
// server they live there, so the kiosk and the TV on other devices show them too; on its own a
// browser keeps them in IndexedDB. Server ids are 32 hex characters, so both kinds read back.

import { uuid } from '../uuid';

const DB_NAME = 'vto-ops';
const STORE = 'blobs';

let database: Promise<IDBDatabase | null> | null = null;
const memory = new Map<string, Blob>();
const urls = new Map<string, string>();

function open(): Promise<IDBDatabase | null> {
  database ??= new Promise((resolve) => {
    try {
      const request = indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(STORE);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return database;
}

function run<T>(db: IDBDatabase, mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const request = work(db.transaction(STORE, mode).objectStore(STORE));
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

let server = false;
const onServer = (id: string) => /^[a-f0-9]{32}$/.test(id);

/** From now on new media goes to the booth server. */
export function useBlobServer(): void {
  server = true;
}

export async function putBlob(blob: Blob): Promise<string> {
  if (server) {
    const response = await fetch('/api/blobs', { method: 'PUT', credentials: 'same-origin', headers: { 'Content-Type': blob.type || 'application/octet-stream' }, body: blob });
    const body = (await response.json().catch(() => ({}))) as { id?: string; error?: string };
    if (!response.ok || !body.id) throw new Error(body.error ?? 'Server booth gagal menyimpan berkas ini.');
    return body.id;
  }
  const id = uuid();
  const db = await open();
  if (db) await run(db, 'readwrite', (store) => store.put(blob, id));
  else memory.set(id, blob);
  return id;
}

async function getBlob(id: string): Promise<Blob | null> {
  if (!id) return null;
  const db = await open();
  return (db ? await run<Blob | undefined>(db, 'readonly', (store) => store.get(id)) : memory.get(id)) ?? null;
}

export async function deleteBlob(id: string): Promise<void> {
  if (!id) return;
  if (onServer(id)) {
    await fetch(`/api/blobs/${id}`, { method: 'DELETE', credentials: 'same-origin' });
    return;
  }
  const db = await open();
  if (db) await run(db, 'readwrite', (store) => store.delete(id));
  memory.delete(id);
  const url = urls.get(id);
  if (url) URL.revokeObjectURL(url);
  urls.delete(id);
}

/** An object URL for a stored blob, made once and reused by every page that shows it. */
export async function blobUrl(id: string): Promise<string> {
  if (!id) return '';
  if (onServer(id)) return `/api/blobs/${id}`;
  const cached = urls.get(id);
  if (cached) return cached;
  const blob = await getBlob(id);
  if (!blob) return '';
  const url = URL.createObjectURL(blob);
  urls.set(id, url);
  return url;
}
