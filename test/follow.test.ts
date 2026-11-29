import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdirSync, mkdtempSync, readFileSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Follower } from '../src/follow.js';
import { createApp } from '../src/server.js';
import { pgliteDb } from '../src/db.js';
import { Store } from '../src/store.js';

const baseTablePath = fileURLToPath(new URL('../tables/match-table.json', import.meta.url));

type Term = { id: string; slug: string; label: string; altLabels: string[]; status: string; depth: number; broader: string[]; scheme: string; links: never[] };
const term = (id: string, slug: string, label: string, depth: number, broader: string[] = []): Term =>
  ({ id, slug, label, altLabels: [], status: 'active', depth, broader, scheme: 'generative-systems', links: [] });

let state: { log: string; version: number; terms: Term[]; sets?: { scheme: string; slug: string; members: string[] }[] };
let changes: { n: number; kind: string; terms: string[] }[];
const reports: Record<string, unknown>[] = [];
let down = false;
let beforeSnapshot: ((at: string | null) => void) | undefined;
let fake: Server; let fakeBase: string;

beforeEach(() => {
  state = { log: 'log-1', version: 10, terms: [term('p-cursor', 'cursor', 'Cursor', 0), term('s-cursor', 'cursor', 'Cursor', 1, ['p-cursor'])],
    sets: [{ scheme: 'generative-systems', slug: 'agent-harnesses', members: ['s-cursor'] }] };
  changes = []; reports.length = 0; down = false; beforeSnapshot = undefined;
});

before(async () => {
  fake = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    res.setHeader('content-type', 'application/json');
    if (down) { res.statusCode = 503; return res.end('{}'); }
    if (url.pathname === '/api/state') {
      beforeSnapshot?.(url.searchParams.get('at'));
      return res.end(JSON.stringify(state));
    }
    if (url.pathname === '/api/changes') {
      const since = Number(url.searchParams.get('since'));
      return res.end(JSON.stringify({ log: state.log, version: state.version, changes: changes.filter(c => c.n > since) }));
    }
    if (url.pathname === '/api/subscribers/provenance-mcp/progress') {
      let raw = ''; for await (const c of req) raw += c;
      reports.push(JSON.parse(raw)); return res.end('{}');
    }
    if (url.pathname === '/api/proposals') {
      let raw = ''; for await (const c of req) raw += c;
      const body = JSON.parse(raw) as { label: string; slug: string; broader: string };
      state.version += 1;
      const added = { ...term('s-new', body.slug, body.label, 1, [body.broader]), status: 'provisional' };
      state.terms.push(added);
      changes.push({ n: state.version, kind: 'added', terms: ['s-new'] });
      res.statusCode = 201;
      return res.end(JSON.stringify({ id: 's-new', slug: body.slug, status: 'provisional', change: state.version, term: added }));
    }
    res.statusCode = 404; res.end('{}');
  });
  await new Promise<void>(r => fake.listen(0, '127.0.0.1', r));
  fakeBase = `http://127.0.0.1:${(fake.address() as AddressInfo).port}`;
});
after(() => fake.close());

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'follow-'));
  const store = await Store.open(await pgliteDb());
  const runtimeTablePath = join(dir, 'runtime.json');
  let changed = 0;
  const follower = new Follower({ store, baseUrl: fakeBase, baseTablePath, runtimeTablePath, onTableChanged: () => { changed += 1; } });
  const table = () => JSON.parse(readFileSync(runtimeTablePath, 'utf8'));
  return { store, follower, runtimeTablePath, table, changes: () => changed };
}

test('bootstrap snapshots the scheme, writes the runtime table and registers', async () => {
  const { follower, table } = await setup();
  await follower.tick();
  const t = table();
  assert.deepEqual(t.systems.map((s: { slug: string }) => s.slug), ['cursor']);
  assert.deepEqual(t.systems[0].sets, ['agent-harnesses'], 'explicit collections come along');
  assert.deepEqual(t.sources.generativeSystems, { version: 10, log: 'log-1', followed: true });
  assert.ok(t.models.length > 1000, 'models come from the committed table');
  assert.ok(t.clients.length > 0, 'client rules come from the committed table');
  assert.deepEqual(reports.at(-1), { log: 'log-1', through: 10, label: 'provenance-mcp', schemes: ['generative-systems'] });
  assert.equal((await follower.status()).through, 10);
});

test('a new system flows into the table; an idle tick is a heartbeat', async () => {
  const { follower, table, changes: tableChanges } = await setup();
  await follower.tick();
  state.version = 11; state.terms.push(term('s-nova', 'nova', 'Nova', 1, ['p-cursor']));
  changes.push({ n: 11, kind: 'added', terms: ['s-nova'] });
  await follower.tick();
  assert.deepEqual(table().systems.map((s: { slug: string }) => s.slug), ['cursor', 'nova']);
  assert.equal((await follower.status()).through, 11);
  const before = tableChanges();
  state.version = 12;
  await follower.tick();
  assert.equal((await follower.status()).through, 12);
  assert.equal(tableChanges(), before, 'no rewrite when nothing in the scheme changed');
  assert.equal(reports.at(-1)?.through, 12);
});

test('a replaced database resnapshots and reports reset', async () => {
  const { follower } = await setup();
  await follower.tick();
  state.log = 'log-2'; state.version = 3;
  await follower.tick();
  assert.deepEqual([(await follower.status()).log, (await follower.status()).through], ['log-2', 3]);
  assert.equal(reports.at(-1)?.reset, true);
});

test('a system slug change is held, then resolved by the owner', async () => {
  const { follower, table } = await setup();
  await follower.tick();
  state.version = 11; state.terms[1] = { ...state.terms[1], slug: 'cursor-ide' };
  changes.push({ n: 11, kind: 'slugged', terms: ['s-cursor'] });
  await follower.tick();
  const held = (await follower.status());
  assert.deepEqual([held.through, held.blocked?.code, held.blocked?.at], [10, 'slug-change', 11]);
  assert.equal((reports.at(-1)?.blocked as { code: string }).code, 'slug-change');
  assert.equal(table().systems[0].slug, 'cursor', 'held changes are not applied');
  await follower.resolveHold();
  assert.deepEqual([(await follower.status()).through, (await follower.status()).blocked], [11, null]);
  assert.equal(table().systems[0].slug, 'cursor-ide');
  assert.equal(reports.at(-1)?.blocked, undefined);
});

test('terminology-mcp down: the error is kept, nothing throws', async () => {
  const { follower } = await setup();
  down = true;
  await follower.tick();
  assert.match(String((await follower.status()).lastError), /503/);
});

test('a snapshot ahead of the checked changes cannot publish a slug rename', async () => {
  const { follower, table } = await setup();
  await follower.tick();
  state.version = 11;
  changes.push({ n: 11, kind: 'edited', terms: ['s-cursor'] });
  let requestedAt: string | null = null;
  beforeSnapshot = at => {
    requestedAt = at;
    state.version = 12;
    state.terms[1] = { ...state.terms[1], slug: 'cursor-ide' };
    changes.push({ n: 12, kind: 'slugged', terms: ['s-cursor'] });
  };
  await follower.tick();
  assert.equal(requestedAt, '11');
  assert.equal((await follower.status()).through, 10);
  assert.match((await follower.status()).lastError ?? '', /changed while reading/);
  assert.equal(table().systems[0].slug, 'cursor');
  assert.equal(reports.at(-1)?.through, 10);
  await follower.tick();
  assert.equal((await follower.status()).blocked?.at, 12);
  assert.equal(reports.at(-1)?.through, 10, 'earlier unpublished changes are not acknowledged');
});

test('the next tick retries a failed publication before advancing progress', async () => {
  const { follower, store, runtimeTablePath, table } = await setup();
  await follower.tick();
  state.version = 11;
  state.terms.push(term('s-nova', 'nova', 'Nova', 1, ['p-cursor']));
  changes.push({ n: 11, kind: 'added', terms: ['s-nova'] });
  const blockedPath = runtimeTablePath + '.next';
  mkdirSync(blockedPath);
  try {
    await follower.tick();
    assert.ok((await follower.status()).lastError);
    assert.equal((await follower.status()).through, 10);
    assert.equal((await store.getValue<{ version: number }>('follow.snapshot'))?.version, 10);
    assert.equal(reports.at(-1)?.through, 10);
    assert.deepEqual(table().systems.map((x: { slug: string }) => x.slug), ['cursor']);
  } finally { rmdirSync(blockedPath); }
  await follower.tick();
  assert.deepEqual(table().systems.map((x: { slug: string }) => x.slug), ['cursor', 'nova']);
  assert.equal(reports.at(-1)?.through, 11);
  assert.equal((await follower.status()).lastError, null);
});

test('following holds a change that would orphan picker models until the offers are repaired', async () => {
  const { follower, store, table } = await setup();
  state.terms.push(term('s-nova', 'nova', 'Nova', 1, ['p-cursor']));
  const entry = { label: 'Composer', model: null, local: true, systems: ['cursor'], note: null };
  await store.seedOverlay([entry], 1);
  await follower.tick();
  assert.deepEqual(table().overlay[0].systems, ['cursor']);
  state.version = 11;
  state.terms = state.terms.filter(t => t.id !== 's-cursor');
  changes.push({ n: 11, kind: 'removed', terms: ['s-cursor'] });
  await follower.tick();
  assert.equal((await follower.status()).blocked?.code, 'unoffered-models');
  assert.match((await follower.status()).blocked?.reason ?? '', /Composer/);
  assert.equal(reports.at(-1)?.through, 10);
  assert.deepEqual(table().overlay[0].systems, ['cursor']);
  await assert.rejects(follower.resolveHold(), /Composer/);

  const [saved] = await store.listOverlay();
  await store.saveOverlay({ ...entry, systems: ['nova'] }, saved.id);
  await follower.tick();
  assert.equal((await follower.status()).blocked, null);
  assert.equal(reports.at(-1)?.through, 11);
  assert.deepEqual(table().overlay[0].systems, ['nova']);
});

test('an operator can recover a model whose replacement system exists only in the held snapshot', async () => {
  const { follower, store, runtimeTablePath, table } = await setup();
  const entry = { label: 'Replacement model', model: null, local: true, systems: ['cursor'], note: 'Keep this note' };
  await store.seedOverlay([entry], 1);
  const [saved] = await store.listOverlay();
  await follower.tick();
  state.terms[1] = term('s-next', 'next', 'Next', 1, ['p-cursor']);
  state.version = 12;
  changes.push({ n: 11, kind: 'removed', terms: ['s-cursor'] }, { n: 12, kind: 'added', terms: ['s-next'] });
  await follower.tick();
  assert.equal((await follower.status()).blocked?.code, 'unoffered-models');
  assert.equal((await follower.status()).through, 10);

  const app = createApp({ store, access: { lanHosts: [] }, matchTablePath: runtimeTablePath, follower });
  await new Promise<void>(r => app.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  const write = (path: string, body: unknown, method = 'POST') => fetch(base + path, {
    method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  const save = () => write(`/api/overlay/${saved.id}`, { ...entry, systems: ['next'] }, 'PUT');
  try {
    assert.equal((await save()).status, 400, 'the old table does not expose the replacement');
    const preview = await write('/api/follow/resolve', {});
    assert.equal(preview.status, 409);
    const { offerRecovery } = await preview.json();
    assert.deepEqual(offerRecovery, { log: 'log-1', version: 12, labels: [entry.label] });
    assert.equal(table().overlay[0].label, entry.label);

    const stale = await write('/api/follow/resolve', { offerRecovery: { ...offerRecovery, version: 11 } });
    assert.equal(stale.status, 409);
    const partial = await write('/api/follow/resolve', { offerRecovery: { ...offerRecovery, labels: [] } });
    assert.equal(partial.status, 409, 'each hidden model needs approval');
    assert.equal((await follower.status()).through, 10);

    const accept = await write('/api/follow/resolve', { offerRecovery });
    assert.equal(accept.status, 200);
    assert.equal((await accept.json()).through, 12);
    assert.deepEqual(table().systems.map((s: { slug: string }) => s.slug), ['next']);
    assert.deepEqual(table().overlay, [], 'the orphan is never made a general picker offer');
    const { entries } = await (await fetch(base + '/api/overlay')).json();
    assert.deepEqual(entries.map((e: { id: number; offeredTo: string[]; note: string }) => [e.id, e.offeredTo, e.note]),
      [[saved.id, [], entry.note]]);

    assert.equal((await save()).status, 200);
    assert.deepEqual(table().overlay, [{ label: entry.label, model: null, local: true, systems: ['next'] }]);
    assert.equal((await store.getOverlay(saved.id))?.note, entry.note);
  } finally {
    await new Promise<void>(r => app.close(() => r()));
  }
});

test('proposal fast path: the new system is in the table and the sighting identifies it at once', async () => {
  const { store, follower, runtimeTablePath } = await setup();
  await follower.tick();
  const app = createApp({ store, access: { lanHosts: [] }, matchTablePath: runtimeTablePath, terminologyUrl: fakeBase, follower });
  await new Promise<void>(r => app.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  const post = (path: string, body: object) => fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  await post('/api/sightings', { name: 'nova-agent-cli' });
  await post('/api/sightings/nova-agent-cli/review', { status: 'newSystem' });
  const res = await post('/api/sightings/nova-agent-cli/propose', { label: 'Nova Agent', provider: 'cursor', slug: 'nova-agent' });
  assert.equal(res.status, 200);
  const s = (await store.getSighting('nova-agent-cli'));
  assert.deepEqual([s?.status, s?.system], ['altLabel', 'nova-agent']);
  const stamped = await (await post('/api/stamp', { app: 't', creditWorthy: true, frame: { clientInfo: { name: 'nova-agent-cli' } } })).json() as
    { client: { system: string; via: string }; provenance: { contributors: unknown[] } };
  assert.deepEqual([stamped.client.system, stamped.client.via], ['nova-agent', 'reviewedName']);
  assert.deepEqual(stamped.provenance.contributors, ['Nova Agent']);
  app.close();
});

test('a snapshot stored without sets is replaced on the next tick', async () => {
  const { store, follower, table } = await setup();
  await follower.tick();
  const snap = (await store.getValue<Record<string, unknown>>('follow.snapshot'))!;
  delete snap.sets;
  await store.setValue('follow.snapshot', snap);
  await follower.rebuildTable();
  assert.deepEqual(table().systems[0].sets, []);
  await follower.tick();
  assert.deepEqual(table().systems[0].sets, ['agent-harnesses']);
});
