import { existsSync } from 'node:fs';
import Database from 'better-sqlite3';
import type { Store } from './store.js';

/**
 * One-time copy of the SQLite database the service used before Postgres (until 2026-11-28): sightings,
 * stamps, probes, the model overlay and kv state. Runs only when the file exists and nothing has been
 * imported yet; the SQLite file is left in place.
 */
export async function importSqlite(store: Store, path: string): Promise<{ imported: boolean; counts?: Record<string, number> }> {
  if (!existsSync(path) || (await store.getValue<string>('sqlite.imported'))) return { imported: false };
  const lite = new Database(path, { readonly: true, fileMustExist: true });
  const has = (t: string) => !!lite.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);
  const all = (t: string) => (has(t) ? lite.prepare(`SELECT * FROM ${t}`).all() as Record<string, unknown>[] : []);
  const json = (v: unknown, fallback: unknown) => (typeof v === 'string' ? v : JSON.stringify(fallback));
  const counts: Record<string, number> = {};
  try {
    await store.db.transaction(async tx => {
      const sightings = all('sightings');
      for (const r of sightings) {
        await tx.query(`INSERT INTO sightings (key, names, titles, versions, user_agents, sources, first_seen, last_seen, count,
            status, system, note, reviewed_at, automatic, proposal)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) ON CONFLICT (key) DO NOTHING`,
          [r.key, json(r.names, []), json(r.titles, []), json(r.versions, []), json(r.user_agents, []), json(r.sources, []),
            r.first_seen, r.last_seen, r.count, r.status ?? 'unreviewed', r.system ?? null, r.note ?? null, r.reviewed_at ?? null,
            r.automatic === undefined ? true : r.automatic === 1, typeof r.proposal === 'string' ? r.proposal : null]);
      }
      counts.sightings = sightings.length;
      const stamps = all('stamps');
      for (const r of stamps) await tx.query('INSERT INTO stamps (captured_at, app, record) VALUES ($1, $2, $3)', [r.captured_at, r.app, r.record]);
      counts.stamps = stamps.length;
      const probes = all('probes');
      for (const r of probes) await tx.query('INSERT INTO probes (captured_at, record) VALUES ($1, $2)', [r.captured_at, r.record]);
      counts.probes = probes.length;
      const overlay = all('overlay');
      if (overlay.length) {
        await tx.query('DELETE FROM overlay');
        for (const r of overlay) {
          await tx.query(`INSERT INTO overlay (label, label_key, model, local, systems, note, position, updated_at)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [r.label, r.label_key, r.model ?? null, r.local === 1, r.systems ?? '[]', r.note ?? null, r.position, r.updated_at]);
        }
      }
      counts.overlay = overlay.length;
      const kv = all('kv');
      for (const r of kv) {
        await tx.query('INSERT INTO kv (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value', [r.key, r.value]);
      }
      counts.kv = kv.length;
      await tx.query('INSERT INTO kv (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value',
        ['sqlite.imported', JSON.stringify(new Date().toISOString())]);
    });
  } finally { lite.close(); }
  return { imported: true, counts };
}
