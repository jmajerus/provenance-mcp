import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/server.js';
import { pgliteDb } from '../src/db.js';
import { Store } from '../src/store.js';
import { Follower } from '../src/follow.js';
import { Table, type MatchTable } from '../src/rules/table.js';
import { servedSystems, suggestOffers, unoffered, type OfferEntry } from '../src/offers.js';

const baseTablePath = fileURLToPath(new URL('../tables/match-table.json', import.meta.url));
type SeedEntry = { label: string; model: string | null; local?: boolean; systems?: string[]; note?: string };
const seed = JSON.parse(readFileSync(fileURLToPath(new URL('../data/overlay.json', import.meta.url)), 'utf8')) as { revision: number; entries: SeedEntry[] };
const toInput = (e: SeedEntry) => ({ label: e.label, model: e.model, local: !!e.local, systems: e.systems ?? [], note: e.note ?? null });
const table = new Table(JSON.parse(readFileSync(baseTablePath, 'utf8')) as MatchTable);
const slugs = table.t.systems.map(s => s.slug);
let store: Store; let server: Server; let base: string; let runtimeTablePath: string;

before(async () => {
  store = await Store.open(await pgliteDb());
  await store.seedOverlay(seed.entries.map(toInput), seed.revision);
  runtimeTablePath = join(mkdtempSync(join(tmpdir(), 'offers-')), 'runtime.json');
  const follower = new Follower({ store, baseUrl: 'http://127.0.0.1:1', baseTablePath, runtimeTablePath });
  await follower.start(false);
  server = createApp({ store, access: { lanHosts: [] }, matchTablePath: runtimeTablePath, follower });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => { server.close(); await store.close(); });

const call = (method: string, path: string, body?: unknown) =>
  fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
const served = () => new Map((JSON.parse(readFileSync(runtimeTablePath, 'utf8')) as MatchTable).overlay.map(o => [o.label, o.systems ?? []]));
const ids = async () => new Map((await store.listOverlay()).map(e => [e.label, e.id]));
type Offers = { mode: string; offered: number[]; suggested: number[] | null; system: { makerLabel: string | null } };
const offers = async (slug: string) => await (await call('GET', `/api/offers/${slug}`)).json() as Offers;

test('derivation: open systems, curated systems, and the served form', () => {
  const general: OfferEntry = { id: 1, label: 'G', model: null, systems: [] };
  const only: OfferEntry = { id: 2, label: 'C', model: null, systems: ['cursor'] };
  assert.deepEqual(servedSystems(general, new Map(), slugs), [], 'offered everywhere: empty, so later systems get it too');
  assert.deepEqual(servedSystems(only, new Map(), slugs), ['cursor']);
  const curated = new Map([['claude', new Set([2])]]);
  assert.deepEqual(servedSystems(general, curated, slugs), slugs.filter(s => s !== 'claude'));
  assert.deepEqual(servedSystems(only, curated, slugs), ['claude', 'cursor'], 'a curated list overrides the entry\'s own scope');
  assert.deepEqual(unoffered([only], new Map([['cursor', new Set<number>()]]), slugs).map(e => e.id), [2]);
});

test('suggestions take the provider\'s models, matching local entries, and entries naming the system', async () => {
  const entries = await store.listOverlay();
  const label = (list: number[] | null) => entries.filter(e => list?.includes(e.id)).map(e => e.label);
  const claude = label(suggestOffers(table, 'claude', entries));
  assert.ok(claude.includes('Claude Opus 5') && claude.includes('Claude Sonnet 4'), 'models.dev rows and the local "Claude Sonnet 4"');
  assert.ok(!claude.some(l => l.startsWith('GPT')));
  assert.ok(label(suggestOffers(table, 'codex', entries)).includes('Codex 5.3'));
  assert.equal(suggestOffers(table, 'cursor', entries), null, 'Cursor is not a models.dev maker');
});

test('nothing changes until a system is curated: the served table matches the seed', async () => {
  const s = served();
  for (const e of seed.entries) assert.deepEqual(s.get(e.label), e.systems ?? [], e.label);
  const info = await offers('claude');
  assert.equal(info.mode, 'open');
  assert.equal(info.system.makerLabel, 'Anthropic');
});

test('curating a system scopes the other entries away from it', async () => {
  const before = await store.overlayRevision();
  const info = await offers('claude');
  const res = await call('PUT', '/api/offers/claude', { mode: 'curated', entries: info.suggested });
  assert.equal(res.status, 200);
  const after = await res.json() as Offers & { revision: number };
  assert.equal(after.mode, 'curated');
  assert.equal(after.revision, before + 1);
  const s = served();
  assert.deepEqual(s.get('Claude Opus 5'), [], 'still offered by every system');
  assert.ok(!s.get('GPT-5.5')!.includes('claude') && s.get('GPT-5.5')!.includes('codex'));
  const listed = await (await call('GET', '/api/overlay')).json() as { curated: Record<string, number[]>; entries: { label: string; offeredTo: string[] | null }[] };
  assert.deepEqual(listed.curated.claude.sort(), [...info.suggested!].sort());
  assert.equal(listed.entries.find(e => e.label === 'Claude Opus 5')!.offeredTo, null);
  // A new general entry isn't offered to a curated system until ticked.
  assert.equal((await call('POST', '/api/overlay', { label: 'Test Model X', model: 'openai/gpt-5.5' })).status, 201);
  assert.ok(!served().get('Test Model X')!.includes('claude'));
});

test('an open system ticks system-specific entries in and out', async () => {
  const id = await ids();
  const before = (await offers('codex')).offered;
  const res = await call('PUT', '/api/offers/codex', { mode: 'open', entries: [...before, id.get('Composer 2.5')] });
  assert.equal(res.status, 200);
  assert.deepEqual((await store.listOverlay()).find(e => e.label === 'Composer 2.5')!.systems, ['cursor', 'codex']);
  assert.deepEqual(served().get('Composer 2.5'), ['codex', 'cursor']);
  assert.equal((await call('PUT', '/api/offers/codex', { mode: 'open', entries: before })).status, 200);
  assert.deepEqual(served().get('Composer 2.5'), ['cursor']);
});

test('a change that would leave an entry offered nowhere is refused', async () => {
  const id = await ids();
  const res = await call('PUT', '/api/offers/cursor', { mode: 'open', entries: [] });
  assert.equal(res.status, 409, 'Composer is only for Cursor');
  assert.match((await res.json() as { error: string }).error, /Composer 2\.5/);
  assert.equal((await call('PUT', '/api/offers/codex', { mode: 'curated', entries: [] })).status, 409, 'Codex 5.3 is only for Codex');
  assert.deepEqual((await store.listOverlay()).find(e => e.label === 'Composer 2.5')!.systems, ['cursor'], 'nothing was written');
  // An entry saved as only for a curated system that doesn't tick it is refused too.
  const opus = id.get('Claude Opus 5')!;
  const res2 = await call('PUT', `/api/overlay/${opus}`, { label: 'Claude Opus 5', model: 'anthropic/claude-opus-5', systems: ['claude'] });
  assert.equal(res2.status, 200, 'claude ticks it');
  const res3 = await call('POST', '/api/overlay', { label: 'Only Claude Y', model: 'openai/gpt-5.5', systems: ['claude'] });
  assert.equal(res3.status, 201, 'naming a curated system adds the entry to its list');
  const y = (await res3.json() as { entry: { id: number } }).entry.id;
  assert.ok((await store.listCurated()).get('claude')!.has(y));
  assert.deepEqual(served().get('Only Claude Y'), ['claude']);
  assert.equal((await call('DELETE', `/api/overlay/${y}`)).status, 200);
  await call('PUT', `/api/overlay/${opus}`, { label: 'Claude Opus 5', model: 'anthropic/claude-opus-5' });
});

test('when every system is curated, a general entry is refused and a named one is offered', async () => {
  const before = new Map<string, Offers>();
  for (const slug of slugs) before.set(slug, await offers(slug));
  for (const slug of slugs) assert.equal((await call('PUT', `/api/offers/${slug}`, { mode: 'curated', entries: before.get(slug)!.offered })).status, 200, slug);
  const general = await call('POST', '/api/overlay', { label: 'Everywhere Z', model: 'openai/gpt-5.5' });
  assert.equal(general.status, 409, 'no system would offer it, and it would be served as offered everywhere');
  assert.match((await general.json() as { error: string }).error, /every system is curated/);
  assert.ok(!(await store.listOverlay()).some(e => e.label === 'Everywhere Z'), 'nothing was written');
  const named = await call('POST', '/api/overlay', { label: 'Named Z', model: 'openai/gpt-5.5', systems: ['codex'] });
  assert.equal(named.status, 201);
  assert.deepEqual(served().get('Named Z'), ['codex']);
  await call('DELETE', `/api/overlay/${(await named.json() as { entry: { id: number } }).entry.id}`);
  for (const [slug, o] of before) await call('PUT', `/api/offers/${slug}`, { mode: o.mode, entries: o.offered });
  assert.equal((await store.listCurated()).size, 1, 'back to only claude curated');
});

test('offers input is validated', async () => {
  assert.equal((await call('GET', '/api/offers/no-such-system')).status, 404);
  assert.equal((await call('PUT', '/api/offers/claude', { mode: 'closed', entries: [] })).status, 400);
  assert.equal((await call('PUT', '/api/offers/claude', { mode: 'curated', entries: 'all' })).status, 400);
  assert.equal((await call('PUT', '/api/offers/claude', { mode: 'curated', entries: [999999] })).status, 400);
});

test('deleting an entry drops it from curated lists; export round-trips the curated lists', async () => {
  const id = await ids();
  const x = id.get('Test Model X')!;
  await call('PUT', '/api/offers/claude', { mode: 'curated', entries: [...(await offers('claude')).offered, x] });
  assert.equal((await call('DELETE', `/api/overlay/${x}`)).status, 200);
  assert.ok(!(await store.listCurated()).get('claude')!.has(x));

  const exported = await (await call('GET', '/api/overlay/export')).json() as { revision: number; entries: SeedEntry[]; curated: Record<string, string[]> };
  assert.ok(exported.curated.claude.includes('Claude Opus 5') && !exported.curated.claude.includes('GPT-5.5'));
  const copy = await Store.open(await pgliteDb());
  await copy.seedOverlay(exported.entries.map(toInput), exported.revision, exported.curated);
  const [a, b] = [await store.listOverlay(), await copy.listOverlay()];
  const derive = async (st: Store, list: OfferEntry[]) => { const c = await st.listCurated(); return list.map(e => [e.label, servedSystems(e, c, slugs)]); };
  assert.deepEqual(await derive(copy, b), await derive(store, a));
  await copy.close();

  // Back to open: the system offers every general entry again.
  assert.equal((await call('PUT', '/api/offers/claude', { mode: 'open', entries: [] })).status, 200);
  assert.deepEqual(served().get('GPT-5.5'), []);
});
