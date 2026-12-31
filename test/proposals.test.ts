import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp, EVIDENCE_LIMIT, sightingEvidence } from '../src/server.js';
import { pgliteDb } from '../src/db.js';
import { Store } from '../src/store.js';
import { readClientsFile } from '../src/follow.js';
import type { MatchTable } from '../src/rules/table.js';

const tablePath = fileURLToPath(new URL('../tables/match-table.json', import.meta.url));
const clientsFile = fileURLToPath(new URL('../data/clients.json', import.meta.url));
let store: Store; let app: Server; let base: string;
let fake: Server; let fakeBase: string;
const received: Record<string, unknown>[] = [];
let refuse: { status: number; body: object } | null = null;

before(async () => {
  // A reused connection that idled past the server's 5 seconds, as on a busy machine, fails the next request.
  fake = createServer(async (req, res) => {
    res.setHeader('connection', 'close');
    const url = new URL(req.url ?? '/', 'http://x');
    res.setHeader('content-type', 'application/json');
    if (url.pathname === '/api/state') {
      return res.end(JSON.stringify({ version: 1, log: 'l', terms: [
        { id: 't_cursor_provider', slug: 'cursor', depth: 0, scheme: 'generative-systems', status: 'active' },
        { id: 't_cursor_system', slug: 'cursor', depth: 1, scheme: 'generative-systems', status: 'active' },
        { id: 't_openai', slug: 'openai', depth: 0, scheme: 'generative-systems', status: 'active' },
      ] }));
    }
    if (url.pathname === '/api/proposals' && req.method === 'POST') {
      let raw = ''; for await (const c of req) raw += c;
      received.push(JSON.parse(raw));
      if (refuse) { res.statusCode = refuse.status; return res.end(JSON.stringify(refuse.body)); }
      res.statusCode = 201;
      return res.end(JSON.stringify({ id: 't_new', slug: 'nova-agent', status: 'provisional', change: 700,
        term: { id: 't_new', slug: 'nova-agent', label: 'Nova Agent', status: 'provisional' } }));
    }
    res.statusCode = 404; res.end('{}');
  });
  await new Promise<void>(r => fake.listen(0, '127.0.0.1', r));
  fakeBase = `http://127.0.0.1:${(fake.address() as AddressInfo).port}`;
  store = await Store.open(await pgliteDb());
  const rules = readClientsFile(clientsFile);
  const served = { ...(JSON.parse(readFileSync(tablePath, 'utf8')) as MatchTable), clients: rules.clients, infrastructure: rules.infrastructure, overlay: [] };
  const runtimeTablePath = join(mkdtempSync(join(tmpdir(), 'proposals-')), 'runtime.json');
  writeFileSync(runtimeTablePath, JSON.stringify(served));
  app = createApp({ store, access: { lanHosts: [] }, matchTablePath: runtimeTablePath, terminologyUrl: fakeBase, clientsFilePath: clientsFile });
  await new Promise<void>(r => app.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
});
after(async () => { app.close(); fake.close(); await store.close(); });

const json = { 'content-type': 'application/json' };
const post = (path: string, body: object) => fetch(`${base}${path}`, { method: 'POST', headers: json, body: JSON.stringify(body) });

test('only a newSystem sighting can be proposed, with a valid provider and slug', async () => {
  await post('/api/sightings', { name: 'nova-agent-cli', version: '0.3' });
  assert.equal((await post('/api/sightings/nova-agent-cli/propose', { label: 'Nova Agent', provider: 'cursor' })).status, 409);
  await post('/api/sightings/nova-agent-cli/review', { status: 'newSystem', note: 'Nova Agent, a Cursor product' });
  assert.equal((await post('/api/sightings/nova-agent-cli/propose', { provider: 'cursor' })).status, 400);
  assert.equal((await post('/api/sightings/nova-agent-cli/propose', { label: 'Nova Agent', provider: 'nobody' })).status, 400);
  assert.equal((await post('/api/sightings/nova-agent-cli/propose', { label: 'Nova Agent', provider: 'cursor', slug: 'Nova Agent' })).status, 400);
  assert.equal((await post('/api/sightings/missing/propose', { label: 'X', provider: 'cursor' })).status, 404);
});

test('a proposal goes under the provider by stable id, with the sighting as evidence', async () => {
  const res = await post('/api/sightings/nova-agent-cli/propose', { label: 'Nova Agent', provider: 'cursor', slug: 'nova-agent' });
  assert.equal(res.status, 200);
  const sent = received.at(-1)!;
  assert.equal(sent.scheme, 'generative-systems');
  assert.equal(sent.broader, 't_cursor_provider', 'the depth-0 cursor, not the system');
  assert.equal(sent.proposer, 'provenance-mcp');
  assert.equal(sent.requestId, 'sighting:nova-agent-cli');
  assert.equal(sent.slug, 'nova-agent');
  const evidence = sent.evidence as Record<string, unknown>;
  assert.deepEqual([evidence.sighting, evidence.names, evidence.versions, evidence.reviewNote],
    ['nova-agent-cli', ['nova-agent-cli'], ['0.3'], 'Nova Agent, a Cursor product']);
  const s = (await store.getSighting('nova-agent-cli'));
  assert.deepEqual([s?.proposal?.ok, s?.proposal?.term?.slug, s?.proposal?.change], [true, 'nova-agent', 700]);
});

test('a refusal is recorded with terminology-mcp\'s reason', async () => {
  refuse = { status: 422, body: { error: 'Pass source: search a reference vocabulary first' } };
  await post('/api/sightings', { name: 'Other Agent' });
  await post('/api/sightings/other%20agent/review', { status: 'newSystem' });
  const res = await post('/api/sightings/other%20agent/propose', { label: 'Other Agent', provider: 'openai' });
  assert.equal(res.status, 422);
  const s = (await store.getSighting('other agent'));
  assert.deepEqual([s?.proposal?.ok, s?.proposal?.status], [false, 422]);
  assert.match(String(s?.proposal?.error), /Pass source/);
  refuse = null;
});

test('terminology-mcp unreachable is a 502 and is recorded', async () => {
  const dead = await Store.open(await pgliteDb());
  const deadApp = createApp({ store: dead, access: { lanHosts: [] }, matchTablePath: tablePath, terminologyUrl: 'http://127.0.0.1:1' });
  await new Promise<void>(r => deadApp.listen(0, '127.0.0.1', r));
  const b = `http://127.0.0.1:${(deadApp.address() as AddressInfo).port}`;
  await fetch(`${b}/api/sightings`, { method: 'POST', headers: json, body: JSON.stringify({ name: 'x-agent' }) });
  await fetch(`${b}/api/sightings/x-agent/review`, { method: 'POST', headers: json, body: JSON.stringify({ status: 'newSystem' }) });
  const res = await fetch(`${b}/api/sightings/x-agent/propose`, { method: 'POST', headers: json, body: JSON.stringify({ label: 'X', provider: 'openai' }) });
  assert.equal(res.status, 502);
  assert.deepEqual([(await dead.getSighting('x-agent'))?.proposal?.ok, (await dead.getSighting('x-agent'))?.proposal?.status], [false, 0]);
  deadApp.close(); await dead.close();
});

test('an altLabel review makes that client name identify the system in stamps', async () => {
  const frame = { clientInfo: { name: 'cursor-agent-x9' } };
  await post('/api/sightings', { name: 'Zed Helper' });
  const before = await (await post('/api/stamp', { app: 't', creditWorthy: false, frame: { clientInfo: { name: 'Zed Helper' }, userAgent: 'Claude-User' } })).json() as { client: { system: string; via: string } };
  assert.deepEqual([before.client.system, before.client.via], ['claude', 'userAgent']);
  await post('/api/sightings/zed%20helper/review', { status: 'altLabel', system: 'copilot' });
  const after = await (await post('/api/stamp', { app: 't', creditWorthy: false, frame: { clientInfo: { name: 'zed  helper' }, userAgent: 'Claude-User' } })).json() as { client: { system: string; via: string } };
  assert.deepEqual([after.client.system, after.client.via], ['copilot', 'reviewedName'], 'a reviewed name outranks the user-agent fallback');
  const tableRule = await (await post('/api/stamp', { app: 't', creditWorthy: false, frame })).json() as { client: { via: string } };
  assert.equal(tableRule.client.via, 'clientInfo', 'table rules still come first');
});

test('identify with observe: false records no sighting and reports how a reviewer settled the name', async () => {
  const ask = async (name: string, extra: object = {}) =>
    await (await post('/api/identify', { frame: { clientInfo: { name } }, ...extra })).json() as
      { client: { system: string | null }; sighting?: { status: string } };

  const unseen = await ask('replayed-agent', { observe: false });
  assert.equal(unseen.client.system, null);
  assert.equal(unseen.sighting, undefined, 'a name never sighted has no status');
  assert.equal(await store.getSighting('replayed-agent'), null, 'observe: false is not a sighting');

  await ask('replayed-agent');
  const counted = (await store.getSighting('replayed-agent'))!.count;
  const settled = await ask('replayed-agent', { observe: false });
  assert.deepEqual(settled.sighting, { status: 'unreviewed' });
  assert.equal((await store.getSighting('replayed-agent'))!.count, counted, 'the count is unchanged');

  await post('/api/sightings/replayed-agent/review', { status: 'ignored' });
  assert.deepEqual((await ask('replayed-agent', { observe: false })).sighting, { status: 'ignored' });

  await post('/api/sightings/replayed-agent/review', { status: 'altLabel', system: 'copilot' });
  const known = await ask('replayed-agent', { observe: false });
  assert.equal(known.client.system, 'copilot');
  assert.equal(known.sighting, undefined, 'an identified client needs no status');

  const bad = await post('/api/identify', { frame: {}, observe: 'no' });
  assert.equal(bad.status, 400);
});

test('evidence stays under terminology-mcp\'s 4 KiB limit for a long-lived sighting', () => {
  const many = (prefix: string) => Array.from({ length: 20 }, (_, i) => `${prefix}-${i}-${'x'.repeat(180)}`);
  const s = { key: 'busy', names: many('name'), titles: many('title'), versions: many('v'), userAgents: many('ua'),
    sources: ['initialize', 'probe', 'stamp'] as never, firstSeen: 'a', lastSeen: 'b', count: 9999, status: 'newSystem' as const,
    system: null, note: 'n'.repeat(500), reviewedAt: null, automatic: false, proposal: null };
  const evidence = sightingEvidence(s);
  assert.ok(Buffer.byteLength(JSON.stringify(evidence)) <= EVIDENCE_LIMIT);
  assert.equal(evidence.versionsTotal, 20);
  assert.deepEqual(evidence.versions, s.versions.slice(-(evidence.versions as string[]).length), 'the latest versions are kept');
  const small = sightingEvidence({ ...s, names: ['a'], titles: [], versions: ['1'], userAgents: [], note: 'short' });
  assert.deepEqual([small.names, small.versions, small.reviewNote], [['a'], ['1'], 'short']);
});
