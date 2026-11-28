import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { createApp } from '../src/server.js';
import { Store, type Sighting } from '../src/store.js';

const tablePath = fileURLToPath(new URL('../tables/match-table.json', import.meta.url));
let store: Store; let server: Server; let base: string;

before(async () => {
  store = new Store(':memory:');
  server = createApp({ store, access: { lanHosts: [] }, matchTablePath: tablePath });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => { server.close(); store.close(); });

const json = { 'content-type': 'application/json' };
const forward = (body: object) => fetch(`${base}/api/sightings`, { method: 'POST', headers: json, body: JSON.stringify(body) });
const review = (key: string, body: object) =>
  fetch(`${base}/api/sightings/${encodeURIComponent(key)}/review`, { method: 'POST', headers: json, body: JSON.stringify(body) });

test('recognised clients are classified known, by name only', async () => {
  await forward({ name: 'claude-code', version: '2.1' });
  await forward({ name: 'Anthropic/ClaudeAI' });
  await forward({ name: 'Some Unknown Agent', userAgent: 'Claude-User' });
  assert.deepEqual([store.getSighting('claude-code')?.status, store.getSighting('claude-code')?.system], ['known', 'claude-code']);
  assert.equal(store.getSighting('anthropic/claudeai')?.system, 'claude');
  assert.equal(store.getSighting('some unknown agent')?.status, 'unreviewed', 'a user agent alone does not make a name known');
});

test('the Cloudflare portal is infrastructure', async () => {
  await forward({ name: 'mcp-client', version: '1.1.0', userAgent: 'Cloudflare-MCP-Portal' });
  const s = store.getSighting('mcp-client');
  assert.deepEqual([s?.status, s?.note, s?.automatic], ['infrastructure', 'Cloudflare MCP portal', true]);
  const listed = await (await fetch(`${base}/api/sightings?status=infrastructure`)).json() as { sightings: Sighting[] };
  assert.deepEqual(listed.sightings.map(x => x.key), ['mcp-client']);
});

test('a reviewer decision sticks through later sightings', async () => {
  await forward({ name: 'cursor-nightly-build' });
  assert.equal(store.getSighting('cursor-nightly-build')?.status, 'known', 'namePattern ^cursor matches');
  await forward({ name: 'Brand New Agent' });
  const res = await review('brand new agent', { status: 'altLabel', system: 'cursor', note: 'Cursor beta channel' });
  assert.equal(res.status, 200);
  await forward({ name: 'Brand New Agent', version: '2' });
  const s = store.getSighting('brand new agent');
  assert.deepEqual([s?.status, s?.system, s?.note, s?.automatic], ['altLabel', 'cursor', 'Cursor beta channel', false]);
  assert.equal(s?.count, 2);
});

test('ignore and reset', async () => {
  await forward({ name: 'deploy-smoke' });
  assert.equal((await review('deploy-smoke', { status: 'ignored', note: 'test connection' })).status, 200);
  assert.equal(store.getSighting('deploy-smoke')?.status, 'ignored');
  assert.equal((await review('deploy-smoke', { status: 'unreviewed' })).status, 200);
  const s = store.getSighting('deploy-smoke');
  assert.deepEqual([s?.status, s?.automatic, s?.note], ['unreviewed', true, null]);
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

test('an existing database gains the review columns', () => {
  const dir = mkdtempSync(join(tmpdir(), 'provenance-'));
  const path = join(dir, 'old.sqlite');
  const old = new Database(path);
  old.exec(`CREATE TABLE sightings (key TEXT PRIMARY KEY, names TEXT NOT NULL, titles TEXT NOT NULL, versions TEXT NOT NULL,
    user_agents TEXT NOT NULL, sources TEXT NOT NULL, first_seen TEXT NOT NULL, last_seen TEXT NOT NULL, count INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'unreviewed') STRICT;
    INSERT INTO sightings VALUES ('x', '["x"]', '[]', '[]', '[]', '["initialize"]', 't', 't', 1, 'unreviewed');`);
  old.close();
  const migrated = new Store(path);
  const s = migrated.getSighting('x');
  assert.deepEqual([s?.status, s?.system, s?.automatic], ['unreviewed', null, true]);
  migrated.close();
});

test('an altLabel review makes that client name identify the system in stamps', async () => {
  const stampVia = async (frame: object) =>
    (await (await fetch(`${base}/api/stamp`, { method: 'POST', headers: json,
      body: JSON.stringify({ app: 't', creditWorthy: false, frame }) })).json() as { client: { system: string; via: string } }).client;
  await forward({ name: 'Zed Helper' });
  const before = await stampVia({ clientInfo: { name: 'Zed Helper' }, userAgent: 'Claude-User' });
  assert.deepEqual([before.system, before.via], ['claude', 'userAgent']);
  await review('zed helper', { status: 'altLabel', system: 'copilot' });
  const after = await stampVia({ clientInfo: { name: 'zed  helper' }, userAgent: 'Claude-User' });
  assert.deepEqual([after.system, after.via], ['copilot', 'reviewedName'], 'a reviewed name outranks the user-agent fallback');
  const tableRule = await stampVia({ clientInfo: { name: 'cursor-agent-x9' } });
  assert.equal(tableRule.via, 'clientInfo', 'table rules still come first');
});
