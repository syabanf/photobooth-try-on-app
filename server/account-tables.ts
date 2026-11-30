// The account layer's storage on the server. The account rules (src/account/backend.ts: sign-in
// locks, invites, idempotency, the sign-in log) run unchanged over a KeyValueStore; this class is
// that store. It keeps the values in memory for the synchronous reads those rules make, and writes
// each change through to its own table: users, auth_events, idempotency, workspace, locations and
// points. `flush()` resolves once Postgres has every write, so a request answers only after that.

import type { KeyValueStore } from '../src/account/backend';
import type { Db, Query } from './db';

type Users = Record<string, { userId: string; email: string; name: string; status: string } & Record<string, unknown>>;
type Sites = { locations: { id: string; name: string; city: string; address: string; createdAt: number }[]; points: { id: string; locationId: string; name: string; code: string; active: boolean; createdAt: number }[] };
type Event = { id: string; userId: string; name: string; kind: string; at: number; device: string; byName: string | null };

const SITES = /^vto:sites:(.+)$/;

export class AccountTables {
  private values = new Map<string, string>();
  private writing: Promise<void> = Promise.resolve();
  private failure: Error | null = null;
  /** Users as last written, so a save touches only the rows that changed. */
  private written = new Map<string, string>();

  private constructor(
    private readonly db: Db,
    /** The role each user has, read from the staff list of the business records. */
    private readonly roleOf: (userId: string) => string,
  ) {}

  static async load(db: Db, roleOf: (userId: string) => string): Promise<AccountTables> {
    const tables = new AccountTables(db, roleOf);
    const accounts = (await db.query('select id, business, created_at from workspace')).rows;
    if (accounts.length) tables.values.set('vto:accounts', JSON.stringify(Object.fromEntries(accounts.map((row) => [row.id, { account: { id: row.id, business: row.business, createdAt: Number(row.created_at) } }]))));
    const users: Users = {};
    for (const row of (await db.query('select id, data from users')).rows) {
      users[row.id] = row.data;
      tables.written.set(row.id, JSON.stringify(row.data));
    }
    tables.values.set('vto:users', JSON.stringify(users));
    const events = (await db.query('select * from auth_events order by at desc limit 1000')).rows.map((row): Event & { accountId: string } => ({ id: row.id, accountId: accounts[0]?.id ?? '', userId: row.user_id, name: row.name, kind: row.kind, at: Number(row.at), device: row.device, byName: row.by_name }));
    tables.values.set('vto:auth-log', JSON.stringify(events));
    const once = (await db.query('select key, value, at from idempotency')).rows;
    tables.values.set('vto:idempotency', JSON.stringify(Object.fromEntries(once.map((row) => [row.key, { at: Number(row.at), value: row.value }]))));
    if (accounts.length) {
      const locations = (await db.query('select * from locations order by created_at')).rows.map((row) => ({ id: row.id, name: row.name, city: row.city, address: row.address, createdAt: Number(row.created_at) }));
      const points = (await db.query('select * from points order by created_at')).rows.map((row) => ({ id: row.id, locationId: row.location_id, name: row.name, code: row.code, active: row.active, createdAt: Number(row.created_at) }));
      tables.values.set(`vto:sites:${accounts[0].id}`, JSON.stringify({ locations, points }));
    }
    return tables;
  }

  /** The store for one request; its `vto:session` is that request's cookie session. */
  store(session: { current: { accountId: string; userId: string } | null; opened?: { accountId: string; userId: string }; closed?: boolean }): KeyValueStore {
    return {
      getItem: (key) => (key === 'vto:session' ? (session.current ? JSON.stringify(session.current) : null) : (this.values.get(key) ?? null)),
      setItem: (key, value) => {
        if (key === 'vto:session') session.opened = JSON.parse(value);
        else this.set(key, value);
      },
      removeItem: (key) => {
        if (key === 'vto:session') session.closed = true;
        else this.set(key, null);
      },
    };
  }

  /** Resolves once every write so far is in Postgres; rejects if one failed. */
  async flush(): Promise<void> {
    await this.writing;
    if (this.failure) {
      const failure = this.failure;
      this.failure = null;
      throw failure;
    }
  }

  /** A user's role changed on the staff list: the users table follows. */
  syncRole(userId: string): void {
    this.queue((query) => query('update users set role = $2, updated_at = now() where id = $1', [userId, this.roleOf(userId)]));
  }

  private set(key: string, value: string | null): void {
    const before = this.values.get(key) ?? null;
    if (value === null) this.values.delete(key);
    else this.values.set(key, value);
    if (before === value) return;
    if (key === 'vto:accounts') this.queue((query) => this.writeAccounts(query, value));
    else if (key === 'vto:users') this.queue((query) => this.writeUsers(query, value));
    else if (key === 'vto:auth-log') this.queue((query) => this.writeEvents(query, before, value));
    else if (key === 'vto:idempotency') this.queue((query) => this.writeOnce(query, value));
    else if (SITES.test(key)) this.queue((query) => this.writeSites(query, value));
  }

  private queue(write: (query: Query) => Promise<unknown>): void {
    this.writing = this.writing.then(() => this.db.tx(write)).then(
      () => undefined,
      (error) => {
        this.failure = error;
      },
    );
  }

  private async writeAccounts(query: Query, value: string | null): Promise<void> {
    const accounts = Object.values(JSON.parse(value ?? '{}') as Record<string, { account: { id: string; business: string; createdAt: number } }>);
    for (const { account } of accounts) {
      await query('insert into workspace (id, business, created_at) values ($1, $2, $3) on conflict (id) do update set business = excluded.business', [account.id, account.business, account.createdAt]);
    }
  }

  private async writeUsers(query: Query, value: string | null): Promise<void> {
    const users = JSON.parse(value ?? '{}') as Users;
    for (const [id, user] of Object.entries(users)) {
      const json = JSON.stringify(user);
      if (this.written.get(id) === json) continue;
      await query(
        `insert into users (id, email, name, role, status, data) values ($1, $2, $3, $4, $5, $6)
         on conflict (id) do update set email = excluded.email, name = excluded.name, role = excluded.role, status = excluded.status, data = excluded.data, updated_at = now()`,
        [id, user.email, user.name, this.roleOf(id), user.status, json],
      );
      this.written.set(id, json);
    }
    for (const id of [...this.written.keys()]) {
      if (users[id]) continue;
      await query('delete from users where id = $1', [id]);
      this.written.delete(id);
    }
  }

  /** The log in memory keeps the newest 1000; the table keeps every line. */
  private async writeEvents(query: Query, before: string | null, value: string | null): Promise<void> {
    const known = new Set((JSON.parse(before ?? '[]') as Event[]).map((event) => event.id));
    for (const event of JSON.parse(value ?? '[]') as Event[]) {
      if (known.has(event.id)) continue;
      await query('insert into auth_events (id, user_id, name, kind, at, device, by_name) values ($1, $2, $3, $4, $5, $6, $7) on conflict do nothing', [event.id, event.userId, event.name, event.kind, event.at, event.device, event.byName]);
    }
  }

  private async writeOnce(query: Query, value: string | null): Promise<void> {
    const entries = JSON.parse(value ?? '{}') as Record<string, { at: number; value: unknown }>;
    await query('delete from idempotency where not (key = any($1))', [Object.keys(entries)]);
    for (const [key, entry] of Object.entries(entries)) {
      await query('insert into idempotency (key, value, at) values ($1, $2, $3) on conflict (key) do nothing', [key, JSON.stringify(entry.value ?? null), entry.at]);
    }
  }

  private async writeSites(query: Query, value: string | null): Promise<void> {
    const sites = JSON.parse(value ?? '{"locations":[],"points":[]}') as Sites;
    await query('delete from points where not (id = any($1))', [sites.points.map((point) => point.id)]);
    await query('delete from locations where not (id = any($1))', [sites.locations.map((location) => location.id)]);
    for (const location of sites.locations) {
      await query(
        `insert into locations (id, name, city, address, created_at) values ($1, $2, $3, $4, $5)
         on conflict (id) do update set name = excluded.name, city = excluded.city, address = excluded.address`,
        [location.id, location.name, location.city, location.address, location.createdAt],
      );
    }
    for (const point of sites.points) {
      await query(
        `insert into points (id, location_id, name, code, active, created_at) values ($1, $2, $3, $4, $5, $6)
         on conflict (id) do update set location_id = excluded.location_id, name = excluded.name, code = excluded.code, active = excluded.active`,
        [point.id, point.locationId, point.name, point.code, point.active, point.createdAt],
      );
    }
  }
}
