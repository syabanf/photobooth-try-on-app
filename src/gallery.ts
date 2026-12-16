// Saved captures, kept in IndexedDB so they survive a reload. Falls back to memory when the
// browser refuses storage, as private windows can.

import type { BoothLayout } from './photobooth';
import { uuid } from './uuid';

export type ShotKind = 'photobooth' | 'ai' | 'snapshot' | 'gif' | 'video' | 'live' | 'bts' | 'preset';

export const SHOT_LABELS: Record<ShotKind, string> = {
  photobooth: 'Photobooth',
  ai: 'Edit AI',
  snapshot: 'Foto',
  gif: 'GIF',
  video: 'Video',
  live: 'Foto live',
  bts: 'Di balik layar',
  preset: 'Preset AI',
};

/** Kinds stored as video; the rest are images. */
export const isMotion = (shot: Pick<Shot, 'blob'>) => shot.blob.type.startsWith('video/');

export interface Shot {
  id: string;
  kind: ShotKind;
  layout: BoothLayout | null;
  createdAt: number;
  blob: Blob;
  /** The point the device ran as. Missing on shots saved before points existed. */
  pointId?: string | null;
  /** The paid booth session the shot belongs to, for its soft-file page. */
  sessionId?: string | null;
  /** The backdrop behind the guests: a backdrop id, 'upload' for a guest's own photo. */
  background?: string | null;
  /** For Edit AI sheets: the place id, 'custom' for a typed place, 'retouch' for a retouch alone, 'makkah' for ihram in Makkah. */
  aiPlace?: string | null;
}

const DB_NAME = 'virtual-try-on';
const STORE = 'shots';

let database: Promise<IDBDatabase | null> | null = null;
const memory = new Map<string, Shot>();

function openDatabase(): Promise<IDBDatabase | null> {
  database ??= new Promise((resolve) => {
    try {
      const request = indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: 'id' });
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

export async function saveShot(
  blob: Blob,
  kind: ShotKind,
  pointId: string | null,
  layout: BoothLayout | null = null,
  sessionId: string | null = null,
  usage: Pick<Shot, 'background' | 'aiPlace'> = {},
): Promise<Shot> {
  const shot: Shot = { id: uuid(), kind, layout, createdAt: Date.now(), blob, pointId, sessionId, ...usage };
  const db = await openDatabase();
  if (db) await run(db, 'readwrite', (store) => store.put(shot));
  else memory.set(shot.id, shot);
  return shot;
}

/** Newest first. */
export async function listShots(): Promise<Shot[]> {
  const db = await openDatabase();
  const shots = db ? await run<Shot[]>(db, 'readonly', (store) => store.getAll()) : [...memory.values()];
  return shots.sort((a, b) => b.createdAt - a.createdAt);
}

export async function getShots(ids: readonly string[]): Promise<Shot[]> {
  const wanted = new Set(ids);
  return (await listShots()).filter((shot) => wanted.has(shot.id)).reverse();
}

export async function deleteShot(id: string): Promise<void> {
  const db = await openDatabase();
  if (db) await run(db, 'readwrite', (store) => store.delete(id));
  else memory.delete(id);
}

/** Deletes the shots saved before `cutoff` (every shot by default) and says how many went. */
export async function deleteShotsBefore(cutoff = Infinity): Promise<number> {
  const old = (await listShots()).filter((shot) => shot.createdAt < cutoff);
  for (const shot of old) await deleteShot(shot.id);
  return old.length;
}

export async function countByPoint(): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  for (const shot of await listShots()) {
    if (shot.pointId) counts.set(shot.pointId, (counts.get(shot.pointId) ?? 0) + 1);
  }
  return counts;
}
