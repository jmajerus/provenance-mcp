import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { createApp } from '../src/server.js';
import { pgliteDb } from '../src/db.js';
import { Store, type Sighting } from '../src/store.js';
import { Follower } from '../src/follow.js';
import type { ClientFingerprint } from '../src/rules/table.js';

const tablePath = fileURLToPath(new URL('../tables/match-table.json', import.meta.url));
const clientsFile = fileURLToPath(new URL('../data/clients.json', import.meta.url));
let store: Store; let server: Server; let base: string;

before(async () => {
  store = await Store.open(await pgliteDb());
  const seed = JSON.parse(readFileSync(clientsFile, 'utf8')) as { clients: ClientFingerprint[] };
  await store.seedClientRules(seed.clients);
  const runtimeTablePath = join(mkdtempSync(join(tmpdir(), 'sightings-')), 'runtime.json');
  const follower = new Follower({ store, baseUrl: 'http://127.0.0.1:1', baseTablePath: tablePath, runtimeTablePath });
  await follower.start(false);
  server = createApp({ store, access: { lanHosts: [] }, matchTablePath: runtimeTablePath, follower, clientsFilePath: clientsFile });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => { server.close(); await store.close(); });

const json = { 'content-type': 'application/json' };
const forward = (body: object) => fetch(`${base}/api/sightings`, { method: 'POST', headers: json, body: JSON.stringify(body) });
const review = (key: string, body: object) =>
  fetch(`${base}/api/sightings/${encodeURIComponent(key)}/review`, { method: 'POST', headers: json, body: JSON.stringify(body) });

test('recognised clients are classified known, by name only', async () => {
  await forward({ name: 'claude-code', version: '2.1' });
  await forward({ name: 'Anthropic/ClaudeAI' });
  await forward({ name: 'Some Unknown Agent', userAgent: 'Claude-User' });
  assert.deepEqual([(await store.getSighting('claude-code'))?.status, (await store.getSighting('claude-code'))?.system], ['known', 'claude-code']);
  assert.equal((await store.getSighting('anthropic/claudeai'))?.system, 'claude');
  assert.equal((await store.getSighting('some unknown agent'))?.status, 'unreviewed', 'a user agent alone does not make a name known');
});

test('the Cloudflare portal is infrastructure', async () => {
  await forward({ name: 'mcp-client', version: '1.1.0', userAgent: 'Cloudflare-MCP-Portal' });
  const s = (await store.getSighting('mcp-client'));
  assert.deepEqual([s?.status, s?.note, s?.automatic], ['infrastructure', 'Cloudflare MCP portal', true]);
  const listed = await (await fetch(`${base}/api/sightings?status=infrastructure`)).json() as { sightings: Sighting[] };
  assert.deepEqual(listed.sightings.map(x => x.key), ['mcp-client']);
});

test('a reviewer decision sticks through later sightings', async () => {
  await forward({ name: 'cursor-nightly-build' });
  assert.equal((await store.getSighting('cursor-nightly-build'))?.status, 'known', 'namePattern ^cursor matches');
  await forward({ name: 'Brand New Agent' });
  const res = await review('brand new agent', { status: 'altLabel', system: 'cursor', note: 'Cursor beta channel' });
  assert.equal(res.status, 200);
  await forward({ name: 'Brand New Agent', version: '2' });
  const s = (await store.getSighting('brand new agent'));
  assert.deepEqual([s?.status, s?.system, s?.note, s?.automatic], ['altLabel', 'cursor', 'Cursor beta channel', false]);
  assert.equal(s?.count, 2);
});

test('ignore and reset', async () => {
  await forward({ name: 'deploy-smoke' });
  assert.equal((await review('deploy-smoke', { status: 'ignored', note: 'test connection' })).status, 200);
  assert.equal((await store.getSighting('deploy-smoke'))?.status, 'ignored');
  assert.equal((await review('deploy-smoke', { status: 'unreviewed' })).status, 200);
  const s = (await store.getSighting('deploy-smoke'));
  assert.deepEqual([s?.status, s?.automatic, s?.note], ['unreviewed', true, null]);
});

test('a stale automatic review cannot overwrite a newer manual decision', async () => {
  const key = 'review-race';
  await forward({ name: key });
  assert.equal((await store.getSighting(key))?.automatic, true);
  await review(key, { status: 'ignored', note: 'Reviewed by hand' });
  const stale = await store.setReview(key, { status: 'known', system: 'cursor', automatic: true }, { onlyIfAutomatic: true });
  assert.equal(stale, null);
  const saved = await store.getSighting(key);
  assert.deepEqual([saved?.status, saved?.system, saved?.note], ['ignored', null, 'Reviewed by hand']);
});

test('review input is validated', async () => {
  await forward({ name: 'Another Agent' });
  assert.equal((await review('another agent', { status: 'known' })).status, 400, 'known is automatic only');
  assert.equal((await review('another agent', { status: 'altLabel' })).status, 400);
  assert.equal((await review('another agent', { status: 'altLabel', system: 'no-such-system' })).status, 400);
  assert.equal((await review('another agent', { status: 'altLabel', system: 'anthropic' })).status, 400, 'providers are not systems');
  assert.equal((await review('another agent', { status: 'newSystem', system: 'cursor' })).status, 400);
  assert.equal((await review('never seen', { status: 'ignored' })).status, 404);
  assert.equal((await fetch(`${base}/api/sightings?status=bogus`)).status, 400);
  assert.equal((await review('another agent', { status: 'newSystem', note: 'propose as Another Agent' })).status, 200);
});

test('the one-time SQLite import copies the old database', async () => {
  const { importSqlite } = await import('../src/import-sqlite.js');
  const dir = mkdtempSync(join(tmpdir(), 'provenance-'));
  const path = join(dir, 'old.sqlite');
  const old = new Database(path);
  old.exec(`CREATE TABLE sightings (key TEXT PRIMARY KEY, names TEXT NOT NULL, titles TEXT NOT NULL, versions TEXT NOT NULL,
    user_agents TEXT NOT NULL, sources TEXT NOT NULL, first_seen TEXT NOT NULL, last_seen TEXT NOT NULL, count INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'unreviewed', system TEXT, note TEXT, reviewed_at TEXT, automatic INTEGER NOT NULL DEFAULT 1, proposal TEXT);
    INSERT INTO sightings VALUES ('x', '["x"]', '[]', '["1"]', '[]', '["initialize"]', '2026-11-28T05:43:15.734Z', '2026-11-28T05:43:15.734Z', 3,
      'ignored', NULL, 'smoke', '2026-11-28T06:00:00.000Z', 0, NULL);
    CREATE TABLE stamps (id INTEGER PRIMARY KEY, captured_at TEXT NOT NULL, app TEXT NOT NULL, record TEXT NOT NULL);
    INSERT INTO stamps (captured_at, app, record) VALUES ('2026-11-28T07:00:00.000Z', 'cc', '{"app":"cc","tool":"t"}');
    CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    INSERT INTO kv VALUES ('follow.status', '{"through":726}');`);
  old.close();
  const fresh = await Store.open(await pgliteDb());
  const first = await importSqlite(fresh, path);
  assert.deepEqual(first.counts, { sightings: 1, stamps: 1, probes: 0, overlay: 0, kv: 1 });
  const s = await fresh.getSighting('x');
  assert.deepEqual([s?.status, s?.note, s?.count, s?.automatic, s?.versions, s?.firstSeen], ['ignored', 'smoke', 3, false, ['1'], '2026-11-28T05:43:15.734Z']);
  assert.equal((await fresh.listStamps(10))[0].app, 'cc');
  assert.deepEqual(await fresh.getValue('follow.status'), { through: 726 });
  assert.deepEqual(await importSqlite(fresh, path), { imported: false }, 'runs only once');
  await fresh.close();
});
