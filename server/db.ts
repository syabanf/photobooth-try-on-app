// The connection to Dusun Bambu's Postgres, and the schema migrations it runs at start-up.

import pg from 'pg';
import { MIGRATIONS } from './migrations';

export type Query = (sql: string, params?: unknown[]) => Promise<pg.QueryResult>;

export interface Db {
  query: Query;
  /** Runs `work` in one transaction: everything it writes lands together, or nothing does. */
  tx<T>(work: (query: Query) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export function connect(url: string): Db {
  const pool = new pg.Pool({ connectionString: url, max: 10 });
  return {
    query: (sql, params) => pool.query(sql, params),
    async tx(work) {
      const client = await pool.connect();
      try {
        await client.query('begin');
        const result = await work((sql, params) => client.query(sql, params));
        await client.query('commit');
        return result;
      } catch (error) {
        await client.query('rollback');
        throw error;
      } finally {
        client.release();
      }
    },
    close: () => pool.end(),
  };
}

/** Applies every migration not yet applied, each in its own transaction. */
export async function migrate(db: Db): Promise<string[]> {
  await db.query('create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())');
  const done = new Set((await db.query('select name from schema_migrations')).rows.map((row) => row.name as string));
  const applied: string[] = [];
  for (const migration of MIGRATIONS) {
    if (done.has(migration.name)) continue;
    await db.tx(async (query) => {
      await query(migration.sql);
      await query('insert into schema_migrations (name) values ($1)', [migration.name]);
    });
    applied.push(migration.name);
  }
  return applied;
}
