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
import { matchOfferImport, servedSystems, suggestOffers, type OfferEntry } from '../src/offers.js';

const baseTablePath = fileURLToPath(new URL('../tables/match-table.json', import.meta.url));
type SeedEntry = { label: string; model: string | null; local?: boolean; localModel?: string; systems?: string[]; note?: string };
const seed = JSON.parse(readFileSync(fileURLToPath(new URL('../data/overlay.json', import.meta.url)), 'utf8')) as { revision: number; entries: SeedEntry[] };
const toInput = (e: SeedEntry) => ({ label: e.label, model: e.model, local: !!e.local, localModel: e.localModel,
  systems: e.systems ?? [], note: e.note ?? null });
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
const served = () => new Map(((JSON.parse(readFileSync(runtimeTablePath, 'utf8')) as MatchTable).overlay ?? []).map(o => [o.label, o.systems ?? []]));
const ids = async () => new Map((await store.listOverlay()).map(e => [e.label, e.id]));
type Offers = { mode: string; offered: number[]; suggested: number[] | null; system: { makerLabel: string | null } };
const offers = async (slug: string) => await (await call('GET', `/api/offers/${slug}`)).json() as Offers;

test('MAI models keep Microsoft as their maker and a Copilot copy of another company does not', () => {
  const mai = table.t.models.find(m => m.id === 'github-copilot/mai-code-2');
  assert.equal(table.makerOf(mai), 'microsoft');
  assert.equal(table.makerOf(table.t.models.find(m => m.id === 'github-copilot/claude-sonnet-5')), null);
  assert.equal(table.makers.get('microsoft'), 'Microsoft');
});

test('a copied model list matches labels and ids, and leaves unknown names unmatched', () => {
  const entries = [
    { id: 1, label: 'Grok 4.5', model: 'xai/grok-4.5' },
    { id: 2, label: 'Cursor Grok 4.5', model: 'xai/grok-4.5' },
    { id: 3, label: 'Codex 5.3', model: 'openai/gpt-5.3-codex' },
    { id: 4, label: 'Claude Opus 5', model: 'anthropic/claude-opus-5' },
    { id: 5, label: 'Claude Opus 5.5', model: 'anthropic/claude-opus-5-5' },
    { id: 6, label: 'Claude Haiku 4.5', model: 'anthropic/claude-haiku-4-5' },
    { id: 7, label: 'Claude Opus 4.8', model: 'anthropic/claude-opus-4-8' },
  ];
  const text = [
    'Grok 4.5',
    'GPT-5.3-Codex',
    'openai/gpt-5.3-codex',
    'Claude Opus 5',
    'Claude Opus 4.8 (fast mode) (preview)',
    '- Claude Haiku 4.5',
    'Claude Haiku 4.5\tAnthropic\tGA',
    'Claude Opus 5.5, Claude Opus 4.8',
    '',
    'MAI Code 2',
  ].join('\n');
  const result = matchOfferImport(text, entries);
  assert.deepEqual(result.matched.map(hit => hit.label), [
    'Grok 4.5', 'Codex 5.3', 'Codex 5.3', 'Claude Opus 5', 'Claude Haiku 4.5', 'Claude Haiku 4.5',
    'Claude Opus 5.5', 'Claude Opus 4.8',
  ]);
  assert.deepEqual(result.unmatched, ['Claude Opus 4.8 (fast mode) (preview)', 'MAI Code 2']);
});

test('only explicit model assignments or curated lists produce picker offers', () => {
  const alias: OfferEntry = { id: 1, label: 'Alias', model: null, systems: [] };
  const cursor: OfferEntry = { id: 2, label: 'Cursor model', model: null, systems: ['cursor'] };
  assert.deepEqual(servedSystems(alias, new Map(), slugs), []);
  assert.deepEqual(servedSystems(cursor, new Map(), slugs), ['cursor']);
  const curated = new Map([['claude', new Set([1, 2])], ['cursor', new Set<number>()]]);
  assert.deepEqual(servedSystems(alias, curated, slugs), ['claude']);
  assert.deepEqual(servedSystems(cursor, curated, slugs), ['claude']);
});

test('suggestions include provider models and matching local entries without unrelated assignments', async () => {
  const entries = (await store.listOverlay()).map(e =>
    e.label === 'Gemini 3.5 Flash' ? { ...e, systems: ['claude'] } : e);
  const label = (list: number[] | null) => entries.filter(e => list?.includes(e.id)).map(e => e.label);
  const claude = label(suggestOffers(table, 'claude', entries));
  assert.ok(claude.includes('Claude Opus 5') && claude.includes('Claude Sonnet 4'), 'models.dev rows and the local "Claude Sonnet 4"');
  assert.ok(!claude.some(l => l.startsWith('GPT')));
  assert.ok(!claude.includes('Gemini 3.5 Flash'), 'an explicit external offer is not a provider suggestion');
  assert.ok(label(suggestOffers(table, 'codex', entries)).includes('Codex 5.3'));
  assert.ok(label(suggestOffers(table, 'zcode', entries)).includes('GLM 5.3'), 'z-ai maps to maker zai');
  assert.equal(suggestOffers(table, 'cursor', entries), null, 'Cursor has no crosswalk entry');
  assert.equal(suggestOffers(table, 'qwen-code', entries), null, 'Alibaba matches a models.dev id and is still unmapped');
  assert.equal((await offers('zcode')).system.makerLabel, 'Z.AI');
});

test('the seed lists only recorded offers and keeps every credit alias', async () => {
  const pickerEntries = served();
  assert.equal(pickerEntries.size, seed.entries.filter(e => e.systems?.length).length);
  assert.deepEqual(pickerEntries.get('Composer 2.5'), ['cursor']);
  assert.deepEqual(pickerEntries.get('Claude Opus 5'), ['claude', 'claude-code']);
  const runtime = JSON.parse(readFileSync(runtimeTablePath, 'utf8')) as MatchTable;
  assert.equal(runtime.modelAliases?.length, seed.entries.length);
  assert.ok(runtime.modelAliases?.some(e => e.label === 'Claude Opus 5'));
  const legacyCredit = await (await call('GET', '/api/match-table')).json() as MatchTable;
  assert.equal(legacyCredit.schema, 1);
  assert.equal(legacyCredit.modelAliases, undefined);
  assert.deepEqual(legacyCredit.overlay.map(({ systems: _systems, ...alias }) => alias), runtime.modelAliases);
  assert.ok(new Table(legacyCredit).overlayByLabel.has('claude opus 5'));
  const picker = await (await call('GET', '/api/match-table?schema=2')).json() as MatchTable;
  assert.equal(picker.schema, 2);
  assert.deepEqual(picker.overlay, runtime.overlay);
  assert.deepEqual(picker.modelAliases, runtime.modelAliases);
  assert.equal((await call('GET', '/api/match-table?schema=3')).status, 400);
  const info = await offers('claude');
  assert.equal(info.mode, 'open');
  assert.ok(info.offered.includes((await ids()).get('Claude Opus 5')!));
  assert.ok(info.suggested?.includes((await ids()).get('Claude Opus 5')!));
});

test('an administrator can explicitly record native and cross-vendor offers', async () => {
  const id = await ids();
  const done = await call('PUT', '/api/offers/claude', { mode: 'curated', entries: [id.get('Claude Opus 5'), id.get('Gemini 3.5 Flash')] });
  assert.equal(done.status, 200);
  assert.equal((await offers('claude')).mode, 'curated');
  assert.deepEqual(served().get('Claude Opus 5'), ['claude', 'claude-code']);
  assert.deepEqual(served().get('Gemini 3.5 Flash'), ['antigravity', 'antigravity-cli', 'claude', 'gemini', 'gemini-cli']);
  assert.equal((await offers('chatgpt')).offered.includes(id.get('Claude Opus 5')!), false);
  assert.ok((await offers('gemini')).offered.includes(id.get('Gemini 3.5 Flash')!));
});

test('removing a last offer preserves its alias for previously written credits', async () => {
  const remove = await call('PUT', '/api/offers/cursor', { mode: 'open', entries: [] });
  assert.equal(remove.status, 200);
  assert.equal(served().has('Composer 2.5'), false);
  assert.ok((await store.listOverlay()).some(e => e.label === 'Composer 2.5'));
  const credit = await call('POST', '/api/credit', { provenance: { collaboration: 'ai', contributors: ['Cursor (Composer 2.5)'] } });
  const result = await credit.json() as { contributors: { model: { local: boolean; pickerLabel: string } }[] };
  assert.equal(result.contributors[0].model.local, true);
  assert.equal(result.contributors[0].model.pickerLabel, 'Composer 2.5');
  const id = (await ids()).get('Composer 2.5');
  assert.equal((await call('PUT', '/api/offers/cursor', { mode: 'open', entries: [id] })).status, 200);
  assert.deepEqual(served().get('Composer 2.5'), ['cursor']);
});

test('saving an unscoped alias does not offer it to any picker', async () => {
  const created = await call('POST', '/api/overlay', { label: 'Private model alias', local: true });
  assert.equal(created.status, 201);
  assert.equal(served().has('Private model alias'), false);
  const { entries } = await (await call('GET', '/api/overlay')).json() as { entries: { label: string; offeredTo: string[] }[] };
  assert.deepEqual(entries.find(e => e.label === 'Private model alias')?.offeredTo, []);
});

test('an imported list matches catalog entries and does not save them', async () => {
  const empty = await call('POST', '/api/offers/match', { text: '   ' });
  assert.equal(empty.status, 400);
  const before = (await offers('copilot')).offered.length;
  const res = await call('POST', '/api/offers/match', { text: 'Claude Haiku 4.5\nGPT-5.3-Codex\nMAI Code 2\nNot a model\n' });
  assert.equal(res.status, 200);
  const body = await res.json() as { matched: { label: string }[]; unmatched: string[] };
  assert.deepEqual(body.matched.map(hit => hit.label), ['Claude Haiku 4.5', 'Codex 5.3', 'MAI Code 2']);
  assert.deepEqual(body.unmatched, ['Not a model']);
  assert.equal((await offers('copilot')).offered.length, before);
});

test('offers input is validated', async () => {
  assert.equal((await call('GET', '/api/offers/no-such-system')).status, 404);
  assert.equal((await call('PUT', '/api/offers/claude', { mode: 'closed', entries: [] })).status, 400);
  assert.equal((await call('PUT', '/api/offers/claude', { mode: 'curated', entries: 'all' })).status, 400);
  assert.equal((await call('PUT', '/api/offers/claude', { mode: 'curated', entries: [999999] })).status, 400);
});

test('deleting an entry drops it from curated lists; export round-trips the curated lists', async () => {
  const { entry } = await (await call('POST', '/api/overlay', { label: 'temporary Claude local alias', local: true })).json();
  await call('PUT', '/api/offers/claude', { mode: 'curated', entries: [...(await offers('claude')).offered, entry.id] });
  assert.equal((await call('DELETE', '/api/overlay/' + entry.id)).status, 200);
  assert.ok(!(await offers('claude')).offered.includes(entry.id));
  const exported = await (await call('GET', '/api/overlay/export')).json() as { revision: number; entries: SeedEntry[]; curated: Record<string, string[]> };
  assert.deepEqual(exported.curated.claude, ['Claude Opus 5', 'Gemini 3.5 Flash']);
  const copy = await Store.open(await pgliteDb());
  try {
    await copy.seedOverlay(exported.entries.map(toInput), exported.revision, exported.curated);
    const copiedOffers = await copy.listCurated();
    const labels = (await copy.listOverlay()).filter(e => copiedOffers.get('claude')?.has(e.id)).map(e => e.label);
    assert.deepEqual(labels, exported.curated.claude);
  } finally { await copy.close(); }
  assert.equal((await call('PUT', '/api/offers/claude', { mode: 'open', entries: [] })).status, 200);
  assert.deepEqual((await offers('claude')).offered, []);
});

test('a catalog backfill adds what is missing and does not replace saved edits', async () => {
  const st = await Store.open(await pgliteDb());
  try {
    await st.seedOverlay([
      { label: 'Kept note', model: 'openai/gpt-5.5', local: false, systems: ['chatgpt'], note: 'careful' },
      { label: 'Unassigned', model: 'anthropic/claude-opus-5', local: false, systems: [], note: 'original' },
    ], 2);
    const result = await st.addMissingCatalog([
      { label: 'Kept note', model: 'openai/gpt-5.5', local: false, systems: ['codex'], note: 'overwrite' },
      { label: 'Unassigned', model: 'anthropic/claude-opus-5', local: false, systems: ['claude'], note: 'overwrite' },
      { label: 'New model', model: 'xai/grok-4.7', local: false, systems: ['grok'], note: 'added' },
    ]);
    assert.deepEqual(result, { added: 1, systemsFilled: 1 });
    const rows = await st.listOverlay();
    const kept = rows.find(e => e.label === 'Kept note')!;
    assert.equal(kept.note, 'careful');
    assert.deepEqual(kept.systems, ['chatgpt']);
    const open = rows.find(e => e.label === 'Unassigned')!;
    assert.equal(open.note, 'original');
    assert.deepEqual(open.systems, ['claude']);
    assert.deepEqual(rows.find(e => e.label === 'New model')?.systems, ['grok']);
    assert.equal(rows.length, 3);
  } finally { await st.close(); }
});
