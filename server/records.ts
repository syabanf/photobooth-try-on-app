// Dusun Bambu's business records on the server. Every key the app writes (src/ops/store.ts) maps
// onto a table: the small document and the revision onto `documents`, each list's chunks onto
// `record_lists`, each order, ticket or refund onto `records`, and every new activity entry also
// onto `activity_log`, which nothing ever trims. The keys stay in memory too, so a device loads
// them in one request and a save is checked without a round trip to Postgres.

import type { KeyWrite } from '../src/account/backend';
import type { Voucher } from '../src/ops/model';
import { parseKey } from './authorize';
import type { Db, Query } from './db';

export interface Change {
  /** The revision the change was made on, so a device can tell it follows straight on from what it holds. */
  base: string | null;
  rev: string | null;
  writes: readonly KeyWrite[];
  /** The device that made the change, so it does not hear its own change back. */
  origin: string;
}

export class RecordStore {
  readonly keys = new Map<string, string>();
  private listeners = new Set<(change: Change) => void>();

  private constructor(
    private readonly db: Db,
    readonly prefix: string,
  ) {}

  static async load(db: Db, accountId: string): Promise<RecordStore> {
    const store = new RecordStore(db, `vto:ops:${accountId}`);
    const { prefix, keys } = store;
    for (const row of (await db.query('select name, data from documents')).rows) {
      const name = row.name as string;
      // The revision is a bare id in the app and a JSON string in the table.
      keys.set(name === 'doc' ? prefix : `${prefix}:${name}`, name === 'rev' ? (row.data as string) : JSON.stringify(row.data));
    }
    for (const row of (await db.query('select collection, chunk, ids from record_lists')).rows) keys.set(`${prefix}:list:${row.collection}:${row.chunk}`, JSON.stringify(row.ids));
    for (const row of (await db.query('select collection, id, data from records')).rows) keys.set(`${prefix}:rec:${row.collection}:${row.id}`, JSON.stringify(row.data));
    return store;
  }

  get rev(): string | null {
    return this.keys.get(`${this.prefix}:rev`) ?? null;
  }

  /** The small document's staff list: who works here, with role and PIN. */
  staff(): { id: string; name: string; role: string; active: boolean; pinHash: string; pinSalt: string }[] {
    return (this.document().staff as []) ?? [];
  }

  /** Every saved record of one list, in no particular order. */
  list<T>(field: string): T[] {
    const start = `${this.prefix}:rec:${field}:`;
    return [...this.keys].filter(([key]) => key.startsWith(start)).map(([, value]) => JSON.parse(value) as T);
  }

  /** A voucher by its code. Codes are unique per workspace. */
  voucher(code: string): Voucher | null {
    return this.list<Voucher>('vouchers').find((voucher) => voucher.code === code) ?? null;
  }

  /** The small document: settings, catalog, staff and branding. */
  document(): Record<string, unknown> {
    const raw = this.keys.get(this.prefix);
    return raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
  }

  onChange(listener: (change: Change) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Saves a change in one transaction, then tells every other device. */
  async apply(writes: readonly KeyWrite[], by: string, origin: string): Promise<void> {
    await this.db.tx((query) => this.persist(query, writes, by));
    const base = this.rev;
    for (const [key, value] of writes) {
      if (value === null) this.keys.delete(key);
      else this.keys.set(key, value);
    }
    const change = { base, rev: this.rev, writes, origin };
    for (const listener of this.listeners) listener(change);
  }

  private async persist(query: Query, writes: readonly KeyWrite[], by: string): Promise<void> {
    for (const [key, value] of writes) {
      const parsed = parseKey(this.prefix, key);
      if (!parsed) throw new Error(`Unknown key ${key}`);
      if (parsed.type === 'doc' || parsed.type === 'rev' || parsed.type === 'count') {
        const name = parsed.type === 'doc' ? 'doc' : parsed.type === 'rev' ? 'rev' : `list:${parsed.field}`;
        if (value === null) await query('delete from documents where name = $1', [name]);
        else await query('insert into documents (name, data, updated_by) values ($1, $2, $3) on conflict (name) do update set data = excluded.data, updated_at = now(), updated_by = excluded.updated_by', [name, parsed.type === 'rev' ? JSON.stringify(value) : value, by]);
      } else if (parsed.type === 'chunk') {
        if (value === null) await query('delete from record_lists where collection = $1 and chunk = $2', [parsed.field, parsed.chunk]);
        else await query('insert into record_lists (collection, chunk, ids) values ($1, $2, $3) on conflict (collection, chunk) do update set ids = excluded.ids', [parsed.field, parsed.chunk, value]);
      } else if (value === null) {
        await query('delete from records where collection = $1 and id = $2', [parsed.field, parsed.id]);
      } else {
        await query('insert into records (collection, id, data, updated_by) values ($1, $2, $3, $4) on conflict (collection, id) do update set data = excluded.data, updated_at = now(), updated_by = excluded.updated_by', [parsed.field, parsed.id, value, by]);
        if (parsed.field === 'activity' && !this.keys.has(key)) {
          const entry = JSON.parse(value) as { id: string; at: number; kind: string; message: string; staffId: string | null; branchId: string | null; amount?: number };
          await query('insert into activity_log (id, at, kind, message, staff_id, branch_id, amount) values ($1, $2, $3, $4, $5, $6, $7) on conflict do nothing', [entry.id, entry.at, entry.kind, entry.message, entry.staffId, entry.branchId, entry.amount ?? null]);
        }
      }
    }
  }
}
