import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { requestAccessConfig } from './access.js';
import { publicPort } from './public-port.js';
import { createApp, createPublicApp } from './server.js';
import { Store, type ModelRetirement } from './store.js';
import { pgDb } from './db.js';
import { Follower } from './follow.js';
import { ModelSync } from './models.js';
import { importSqlite } from './import-sqlite.js';
import type { ClientFingerprint } from './rules/table.js';

const env = process.env;
const port = Number(env.PORT ?? 8010);
const host = env.HOST ?? '127.0.0.1';
const visitors = publicPort(env.PROVENANCE_PUBLIC_PORT, port);
const lanHosts = (env.PROVENANCE_LAN_HOSTS ?? 'provenance-mcp.localdomain').split(',').map(s => s.trim()).filter(Boolean);
// Local files only: the served-table cache, and the SQLite database used before Postgres (PROVENANCE_DB).
const stateDir = env.PROVENANCE_STATE_DIR ?? (env.PROVENANCE_DB ? dirname(env.PROVENANCE_DB) : '.');
const log = (message: string, extra: Record<string, unknown> = {}) => console.log(JSON.stringify({ message, ...extra }));

async function main() {
  // Storage is the cluster's Postgres: the provenance database and role. POSTGRES_ADMIN_URL is never used at runtime.
  const url = env.PROVENANCE_DATABASE_URL;
  if (!url) throw new Error('PROVENANCE_DATABASE_URL is required (postgres://provenance:…@postgresql.localdomain/provenance).');
  const store = await Store.open(pgDb(url));

  const sqlitePath = env.PROVENANCE_DB ?? join(stateDir, 'provenance.sqlite');
  const imported = await importSqlite(store, sqlitePath);
  if (imported.imported) log('imported SQLite data', { path: sqlitePath, counts: imported.counts });

  // The model overlay lives in the database. First start copies data/overlay.json. After that the admin
  // page owns every saved field. One catalog backfill may add labels that are absent and fill systems
  // only where a saved entry still has none. It never deletes a row or replaces a note or a system list.
  const seedPath = env.PROVENANCE_OVERLAY_SEED ?? fileURLToPath(new URL('../data/overlay.json', import.meta.url));
  const seed = JSON.parse(readFileSync(seedPath, 'utf8')) as { revision: number; entries: { label: string; model: string | null;
    local?: boolean; localModel?: string; systems?: string[]; note?: string }[]; curated?: Record<string, string[]>; retirements?: ModelRetirement[] };
  const overlaySeed = seed.entries.map(e => ({ label: e.label, model: e.model, local: !!e.local, localModel: e.localModel,
    systems: e.systems ?? [], note: e.note ?? null }));
  const catalogBackfill = '2026-11-29-microsoft-mai';
  if (!(await store.overlaySeeded())) {
    await store.seedOverlay(overlaySeed, seed.revision, seed.curated ?? {}, seed.retirements ?? []);
    await store.setValue('overlay.catalogBackfill', catalogBackfill);
    log('seeded overlay', { revision: seed.revision, entries: overlaySeed.length });
  } else if ((await store.getValue<string>('overlay.catalogBackfill')) !== catalogBackfill) {
    const added = await store.addMissingCatalog(overlaySeed);
    await store.setValue('overlay.catalogBackfill', catalogBackfill);
    log('added missing overlay catalog', added);
  }

  // Client identification rules likewise: seeded once from data/clients.json, then owned by the admin page.
  const clientsFilePath = env.PROVENANCE_CLIENTS_SEED ?? fileURLToPath(new URL('../data/clients.json', import.meta.url));
  if (!(await store.clientRulesSeeded())) {
    const seed = JSON.parse(readFileSync(clientsFilePath, 'utf8')) as { clients: ClientFingerprint[] };
    await store.seedClientRules(seed.clients);
    log('seeded client rules', { count: seed.clients.length });
  }

  const baseTablePath = env.PROVENANCE_MATCH_TABLE ?? fileURLToPath(new URL('../tables/match-table.json', import.meta.url));
  const terminologyUrl = env.TERMINOLOGY_URL ?? 'http://terminology-mcp.localdomain:8000';
  // The served table is a local cache: the committed table with live systems and the database's overlay.
  const runtimeTablePath = env.PROVENANCE_RUNTIME_TABLE ?? join(stateDir, 'match-table.runtime.json');
  const follower = new Follower({ store, baseUrl: terminologyUrl, baseTablePath, runtimeTablePath });
  await follower.rebuildTable();

  const modelSync = new ModelSync({ store, follower, downloads: env.PROVENANCE_MODELS_SYNC !== 'off' });
  const server = createApp({ modelSync, store, access: requestAccessConfig(env, lanHosts), matchTablePath: runtimeTablePath, terminologyUrl, follower, clientsFilePath });
  await follower.start(env.PROVENANCE_FOLLOW !== 'off');
  if (env.PROVENANCE_MODELS_SYNC !== 'off') modelSync.start();
  // Visitors' own port, so a firewall can let the public tunnel reach this and nothing that can edit.
  const publicServer = visitors === null ? null : createPublicApp({ matchTablePath: runtimeTablePath });
  // The service keeps running without it: a busy public port shouldn't stop the owner from working.
  publicServer?.on('error', error => console.error(JSON.stringify({ message: 'the public port is unavailable', error: String(error) })));
  server.listen(port, host, () => {
    log('provenance-mcp listening', { host, port });
    publicServer?.listen(visitors!, host, () => log('public catalog listening', { host, port: visitors }));
  });

  const close = (listener: typeof server | null) => new Promise<void>(done => listener?.listening ? listener.close(() => done()) : done());
  const shutdown = () => { follower.stop(); modelSync.stop(); void Promise.all([close(server), close(publicServer)]).then(() => store.close()).finally(() => process.exit(0)); };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

main().catch(error => { console.error(JSON.stringify({ message: 'startup failed', error: String(error) })); process.exit(1); });
