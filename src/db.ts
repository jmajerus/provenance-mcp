import pg from 'pg';

/**
 * The little of a SQL database the store needs. Production runs on Postgres (pg, on the cluster's
 * postgresql.localdomain); tests run the same SQL on PGlite (Postgres compiled to WebAssembly, in-process).
 */
export interface Db {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: T[]; rowCount: number }>;
  /** Run fn in one transaction; it commits when fn resolves and rolls back when it throws. */
  transaction<T>(fn: (db: Db) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export function pgDb(connectionString: string): Db {
  const pool = new pg.Pool({ connectionString, max: 5, idleTimeoutMillis: 30_000, connectionTimeoutMillis: 5_000 });
  pool.on('error', error => console.error(JSON.stringify({ message: 'postgres pool error', error: String(error) })));
  const wrap = (q: pg.Pool | pg.PoolClient, inTx: boolean): Db => ({
    async query(sql, params) {
      const r = await q.query(sql, params as unknown[]);
      return { rows: r.rows, rowCount: r.rowCount ?? 0 };
    },
    async transaction(fn) {
      if (inTx) return fn(wrap(q, true));
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await fn(wrap(client, true));
        await client.query('COMMIT');
        return result;
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
      } finally { client.release(); }
    },
    async close() { if (!inTx) await pool.end(); },
  });
  return wrap(pool, false);
}

/** In-process Postgres for tests. */
export async function pgliteDb(): Promise<Db> {
  const { PGlite } = await import('@electric-sql/pglite');
  const lite = new PGlite();
  type Q = { query: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[]; affectedRows?: number }> };
  const wrap = (q: Q, inTx: boolean): Db => ({
    async query<T>(sql: string, params?: unknown[]) {
      const r = await q.query(sql, params);
      return { rows: r.rows as T[], rowCount: r.affectedRows ?? r.rows.length };
    },
    async transaction(fn) {
      if (inTx) return fn(wrap(q, true));
      return lite.transaction(tx => fn(wrap(tx as unknown as Q, true)));
    },
    async close() { if (!inTx) await lite.close(); },
  });
  return wrap(lite as unknown as Q, false);
}
