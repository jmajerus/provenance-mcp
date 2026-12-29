import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Follower } from '../src/follow.js';
import { ModelSync, readCatalog, readLimited } from '../src/models.js';
import { createApp } from '../src/server.js';
import { pgliteDb } from '../src/db.js';
import { Store } from '../src/store.js';
import { Table, type MatchTable } from '../src/rules/table.js';
import { resolve } from '../src/rules/resolve.js';

const committed = JSON.parse(readFileSync(fileURLToPath(new URL('../tables/match-table.json', import.meta.url)), 'utf8')) as MatchTable;
type Row = Record<string, unknown>;
const chat = (name: string, extra: Row = {}): Row => ({ name, family: 'f', release_date: '2026-12-01', tool_call: true,
  modalities: { input: ['text'], output: ['text'] }, ...extra });
const KEPT = ['anthropic/claude-opus-5', 'anthropic/claude-opus-5-5', 'openai/gpt-6-sol', 'openai/gpt-6-luna'];
/** A committed table with four models, so a small fake catalog is a plausible successor. */
const base: MatchTable = { ...committed, sources: { ...committed.sources, modelsDev: { snapshot: '2026-01-01' } },
  models: committed.models.filter(m => KEPT.includes(m.id)) };
const upstream = (): Record<string, { models: Record<string, Row> }> => ({
  anthropic: { models: { 'claude-opus-5': chat('Claude Opus 5'), 'claude-opus-5-5': chat('Claude Opus 5.5') } },
  openai: { models: { 'gpt-6-sol': chat('GPT-6 Sol'), 'gpt-6-luna': chat('GPT-6 Luna') } },
});

let answer: { status: number; body: string } = { status: 200, body: '{}' };
let fake: Server; let url: string;
before(async () => {
  fake = createServer((_req, res) => { res.statusCode = answer.status; res.end(answer.body); });
  await new Promise<void>(r => fake.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${(fake.address() as AddressInfo).port}/`;
});
after(() => fake.close());
const serve = (catalog: unknown) => { answer = { status: 200, body: JSON.stringify(catalog) }; };

const entry = (label: string, model: string | null, systems: string[]) => ({ label, model, local: !model, systems, note: null });
async function setup(extra: ReturnType<typeof entry>[] = [], curated: Record<string, string[]> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'models-'));
  const baseTablePath = join(dir, 'base.json');
  const runtimeTablePath = join(dir, 'runtime.json');
  writeFileSync(baseTablePath, JSON.stringify(base));
  const store = await Store.open(await pgliteDb());
  await store.seedOverlay([entry('Claude Opus 5', 'anthropic/claude-opus-5', ['claude', 'claude-code']),
    entry('Claude Opus 5.5', 'anthropic/claude-opus-5-5', ['claude', 'claude-code']),
    entry('GPT-6 Sol', 'openai/gpt-6-sol', ['chatgpt', 'codex']), entry('GPT-6 Luna', 'openai/gpt-6-luna', ['chatgpt', 'codex']), ...extra], 1, curated);
  const follower = new Follower({ store, baseUrl: 'http://127.0.0.1:1', baseTablePath, runtimeTablePath });
  await follower.start(false);
  const sync = new ModelSync({ store, follower, url });
  const table = () => new Table(JSON.parse(readFileSync(runtimeTablePath, 'utf8')) as MatchTable);
  const find = async (label: string) => (await store.listOverlay()).find(e => e.label === label);
  return { store, follower, sync, table, find, runtimeTablePath };
}

test('only first-party chat and code models that can be credited by name are candidates', () => {
  const { models, candidates } = readCatalog({
    anthropic: { models: { 'claude-x': chat('Claude X'), 'claude-x-alias': chat('Claude X (latest)'), 'claude-old': chat('Claude Old', { status: 'deprecated' }) } },
    openai: { models: { 'gpt-latest': chat('GPT'), embed: chat('Embed', { tool_call: false }), draw: chat('Draw', { modalities: { output: ['image'] } }) } },
    'github-copilot': { models: { 'claude-x': chat('Claude X', { canonical_model_id: 'anthropic/claude-x' }),
      'mai-code-9': chat('MAI Code 9', { canonical_model_id: 'microsoft/mai-code-9' }) } },
    reseller: { models: { wizard: chat('Wizard', { canonical_model_id: 'microsoft/wizard' }) } },
  }, base);
  assert.equal(models.length, 9, 'every row stays in the table');
  assert.deepEqual(candidates.map(c => [c.id, c.maker]), [['anthropic/claude-x', 'anthropic'], ['github-copilot/mai-code-9', 'microsoft']]);
});

test('a new model joins the catalog, its maker’s own pickers and the served table', async () => {
  const { store, sync, table, find } = await setup();
  const catalog = upstream();
  catalog.anthropic.models['claude-opus-9'] = chat('Claude Opus 9');
  catalog.anthropic.models['claude-opus-5'].status = 'deprecated';
  serve(catalog);
  const revision = await store.overlayRevision();
  const status = await sync.sync();
  assert.equal(status.lastError, null);
  assert.deepEqual(status.added.map(a => a.label), ['Claude Opus 9']);
  assert.deepEqual((await find('Claude Opus 9'))?.systems, ['claude', 'claude-code']);
  assert.equal(await store.overlayRevision(), revision + 1);
  const served = table();
  assert.deepEqual(served.t.overlay.find(o => o.label === 'Claude Opus 9')?.systems, ['claude', 'claude-code']);
  assert.equal(served.modelsById.get('anthropic/claude-opus-5')?.status, 'deprecated');
  assert.equal((served.t.sources.modelsDev as { followed?: boolean }).followed, true);
  await sync.sync();
  assert.equal(await store.overlayRevision(), revision + 1, 'a second sync adds nothing');
});

test('a hand-kept picker is never changed, only pointed out', async () => {
  const { store, sync } = await setup([entry('Another Sol', 'openai/gpt-6-sol', [])], { copilot: ['GPT-6 Sol'] });
  const catalog = upstream();
  catalog['github-copilot'] = { models: { 'gpt-6-sol': chat('GPT-6 Sol', { canonical_model_id: 'openai/gpt-6-sol' }),
    'gpt-6-luna': chat('GPT-6 Luna', { canonical_model_id: 'openai/gpt-6-luna' }) } };
  serve(catalog);
  const before = await store.listCurated();
  await sync.sync();
  assert.deepEqual(await store.listCurated(), before);
  assert.deepEqual((await sync.attention()).map(a => [a.kind, a.label]), [['offer', 'GPT-6 Luna']]);
});

test('a model that disappears stays credited until someone retires it', async () => {
  const { store, sync, table, find } = await setup();
  const catalog = upstream();
  delete catalog.openai.models['gpt-6-luna'];
  serve(catalog);
  await sync.sync();
  const row = table().modelsById.get('openai/gpt-6-luna');
  assert.match(String(row?.delisted), /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(resolve(table(), { name: 'ChatGPT', model: 'openai/gpt-6-luna' }).model.id, 'openai/gpt-6-luna');
  const [notice] = await sync.attention();
  assert.equal(notice.kind, 'delisted');
  assert.equal((await store.listRetirements()).size, 0, 'never retired automatically');
  await store.retireModel((await find('GPT-6 Luna'))!.id, { effectiveOn: null, note: null }, id => table().modelsById.get(id));
  assert.deepEqual(await sync.attention(), []);
  serve(upstream());
  await sync.sync();
  assert.equal(table().modelsById.get('openai/gpt-6-luna')?.delisted, undefined, 'listed again');
});

test('a model someone removed, or moved an entry away from, is not added again', async () => {
  const { store, sync, find } = await setup();
  serve(upstream());
  await store.deleteOverlay((await find('GPT-6 Luna'))!.id);
  const sol = (await find('GPT-6 Sol'))!;
  await store.saveOverlay({ ...sol, label: 'Sol', model: null, local: true }, sol.id);
  await sync.sync();
  assert.deepEqual((await store.listOverlay()).map(e => e.label), ['Claude Opus 5', 'Claude Opus 5.5', 'Sol']);
});

test('a hand-added local model gets its id once models.dev lists it, and other name clashes are reported', async () => {
  const { sync, find } = await setup([entry('Claude Opus 9', null, ['cursor']), entry('GPT-9', 'openai/gpt-6-sol', [])]);
  const catalog = upstream();
  catalog.anthropic.models['claude-opus-9'] = chat('Claude Opus 9');
  catalog.openai.models['gpt-9'] = chat('GPT-9');
  serve(catalog);
  await sync.sync();
  const upgraded = await find('Claude Opus 9');
  assert.deepEqual([upgraded?.model, upgraded?.local, upgraded?.systems], ['anthropic/claude-opus-9', false, ['cursor']]);
  assert.equal((await find('GPT-9'))?.model, 'openai/gpt-6-sol');
  assert.deepEqual((await sync.attention()).map(a => [a.kind, a.model]), [['clash', 'openai/gpt-9']]);
});

test('a failed or implausible download changes nothing, and can be accepted by hand', async () => {
  const { store, sync, find, runtimeTablePath } = await setup();
  serve(upstream());
  await sync.sync();
  const good = { snapshot: await store.getValue('models.snapshot'), table: readFileSync(runtimeTablePath, 'utf8'), success: (await sync.status()).lastSuccess };
  const gutted = { anthropic: upstream().anthropic, openai: { models: {} }, other: { models: { a: chat('A'), b: chat('B') } } };
  for (const [reply, error] of [
    [{ status: 503, body: '{}' }, /answered 503/], [{ status: 200, body: '<html>' }, /did not return JSON/],
    [{ status: 200, body: '[]' }, /did not return a catalog/], [{ status: 200, body: '{}' }, /returned no models/],
    [{ status: 200, body: JSON.stringify(gutted) }, /0 OpenAI models, down from 2\. Nothing was changed/],
  ] as const) {
    answer = reply;
    const status = await sync.sync();
    assert.match(String(status.lastError), error);
    assert.equal(status.lastSuccess, good.success);
    assert.deepEqual(await store.getValue('models.snapshot'), good.snapshot);
    assert.equal(readFileSync(runtimeTablePath, 'utf8'), good.table);
  }
  const forced = await sync.sync({ force: true });
  assert.equal(forced.lastError, null);
  assert.ok(await find('GPT-6 Sol'), 'the catalog entry stays');
  assert.equal((await sync.attention()).filter(a => a.kind === 'delisted').length, 2);
});

test('a company with its own list is flagged once, and a sync is due daily or after a census change', async () => {
  const { store, sync } = await setup();
  assert.equal(await sync.due(), true);
  const catalog = upstream();
  catalog.newlab = { models: { one: chat('One', { canonical_model_id: 'newlab/one' }), two: chat('Two', { canonical_model_id: 'tuner/two' }) } };
  serve(catalog);
  await sync.sync();
  await sync.sync();
  assert.deepEqual((await sync.attention()).map(a => a.key), ['company:newlab']);
  assert.equal(await sync.due(), false);
  assert.equal(await sync.due(new Date(Date.now() + 25 * 60 * 60 * 1000)), true);
  const snapshot = (await store.getValue<Row>('models.snapshot'))!;
  await store.setValue('models.snapshot', { ...snapshot, census: 'anthropic' });
  assert.equal(await sync.due(), true);
});

test('a new company is flagged when its rows name no lab, and a new reseller is not', async () => {
  const { sync } = await setup();
  const catalog = upstream();
  serve(catalog);
  await sync.sync();
  const copy = (id: string) => chat(id, { canonical_model_id: `openai/${id}` });
  catalog.newlab = { models: { one: chat('One'), two: chat('Two'), 'gpt-6-sol': copy('gpt-6-sol') } };
  catalog.reseller = { models: { auto: chat('Auto'), 'gpt-6-sol': copy('gpt-6-sol'), 'gpt-6-luna': copy('gpt-6-luna') } };
  serve(catalog);
  assert.deepEqual((await sync.sync()).newLabs.map(l => l.id), ['newlab']);
  assert.deepEqual((await sync.sync()).newLabs.map(l => l.id), ['newlab'], 'flagged once');
});

test('a download without a length stops at the size limit', async () => {
  let sent = 0; let cancelled = false;
  const endless = () => new Response(new ReadableStream<Uint8Array>({
    pull(c) { sent += 1000; c.enqueue(new Uint8Array(1000)); }, cancel() { cancelled = true; },
  }));
  await assert.rejects(readLimited(endless(), 5000), /too large/);
  assert.ok(cancelled && sent <= 8000, `stopped after ${sent} bytes`);
  const split = new TextEncoder().encode('é');
  const parts = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(split.slice(0, 1)); c.enqueue(split.slice(1)); c.close(); } });
  assert.equal(await readLimited(new Response(parts), 2), 'é', 'a body of exactly the limit is read whole');
});

/** Poll for something a request does after its reply. */
async function eventually<T>(read: () => Promise<T | undefined>): Promise<T> {
  for (let i = 0; i < 100; i += 1) {
    const value = await read();
    if (value !== undefined) return value;
    await new Promise(r => setTimeout(r, 50));
  }
  throw new Error('It never happened.');
}

test('a model a document credits joins the catalog, whether a stamp or an edit shows it', async () => {
  const { store, follower, sync, find, runtimeTablePath } = await setup([entry('Grok 4.7', 'xai/grok-4.7', ['grok'])]);
  // Synced rows the catalog has no entries for: someone deleted none of them, they were never added.
  const rows = (await follower.table()).t.models;
  const row = (provider: string, key: string, name: string) => ({ id: `${provider}/${key}`, provider, name, family: null, released: '2026-12-20', status: null });
  await store.setValue('models.snapshot', { fetchedAt: new Date().toISOString(), census: 'x',
    models: [...rows, row('anthropic', 'claude-opus-5-6', 'Claude Opus 5.6'), row('xai', 'grok-4.7', 'Grok 4.7'), row('zai', 'glm-9', 'GLM 9')] });
  await store.setValue('models.status', { ...(await sync.status()), lastAttempt: new Date().toISOString() });
  await follower.rebuildTable();
  const server = createApp({ store, access: { lanHosts: [] }, matchTablePath: runtimeTablePath, follower, modelSync: sync });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  const at = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = async (path: string, body: unknown) => {
    const res = await fetch(at + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    assert.equal(res.status, 200);
    return await res.json() as { credited?: number; attention?: { key: string }[] };
  };
  try {
    // Claude doesn't report its model, so a person picks it in the editor: only the edited document shows it.
    await post('/api/edit', { provenance: { contributors: [{ name: 'Claude (Opus 5.6)', kind: 'generative' }] }, fields: {} });
    const opus = await eventually(() => find('Claude Opus 5.6'));
    assert.equal(opus.model, 'anthropic/claude-opus-5-6');
    assert.deepEqual(opus.systems, ['claude', 'claude-code']);
    assert.match(await (await fetch(`${at}/`)).text(), /Claude Opus 5\.6/, 'the public page lists it');
    // A stamp shows every credited row, not only the client's own.
    await post('/api/stamp', { app: 'cc', creditWorthy: false, frame: {}, provenance: { contributors: [
      { name: 'Cursor (Grok 4.7)', model: 'Cursor Grok 4.7' }, { name: 'Kilo Code (GLM 9)' }, { name: 'John', kind: 'human' }] } });
    const grok = await eventually(() => find('Cursor Grok 4.7'));
    assert.deepEqual([grok.model, grok.systems], ['xai/grok-4.7', ['cursor']]);
    assert.ok((await eventually(() => find('GLM 9'))).systems.includes('kilo-code'), 'offered where it was used');
    assert.equal(resolve((await follower.table()), { name: 'Cursor', model: 'Cursor Grok 4.7' }).model.id, 'xai/grok-4.7');
    // A rendering check and a half-typed edit are not documents.
    const before = (await store.modelUses()).length;
    await post('/api/edit', { provenance: { contributors: [{ name: 'Claude (Opus 77)' }] }, options: { normalize: true } });
    await post('/api/edit', { provenance: { contributors: [] }, fields: { add: { system: 'claude', model: 'Opus 5.' } } });
    const reported = await post('/api/models/used', { app: 'cc', contributors: [{ name: 'Gemini 1.5 Pro', model: 'Gemini 1.5 Pro', kind: 'generative' }, { name: 'Claude' }] });
    assert.equal(reported.credited, 1);
    assert.deepEqual(reported.attention!.map(a => a.key), ['used::gemini 1.5 pro'], 'an unmatched model is a person’s to judge');
    assert.equal((await store.modelUses()).length, before + 1);
    assert.equal(await find('Gemini 1.5 Pro'), undefined);
  } finally { server.close(); }
});

test('a credited model models.dev does not list yet starts a download, at most hourly', async () => {
  const { store, follower, sync, find } = await setup();
  serve(upstream());
  await sync.sync();
  const use = async (model: string) => sync.noteUse('cc', [{ name: 'Claude', model }], await follower.table());
  const catalog = upstream();
  catalog.anthropic.models['claude-opus-9'] = chat('Claude Opus 9');
  serve(catalog);
  await use('Claude Opus 9');
  assert.equal(await find('Claude Opus 9'), undefined, 'the last download was minutes ago');
  assert.equal((await sync.attention())[0].kind, 'used');
  await store.setValue('models.status', { ...(await sync.status()), lastAttempt: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString() });
  await sync.catalogUsed();
  assert.equal((await find('Claude Opus 9'))?.model, 'anthropic/claude-opus-9');
  assert.deepEqual(await sync.attention(), []);
  // A model someone deleted stays deleted, but its use is pointed out.
  await store.deleteOverlay((await find('Claude Opus 9'))!.id);
  await follower.rebuildTable();
  await sync.catalogUsed({ download: false });
  assert.equal(await find('Claude Opus 9'), undefined);
  assert.deepEqual((await sync.attention()).map(a => a.key), ['used:claude:claude opus 9']);
});

test('the admin API syncs, lists notices and dismisses them', async () => {
  const { store, follower, sync, runtimeTablePath } = await setup();
  const server = createApp({ store, access: { lanHosts: [] }, matchTablePath: runtimeTablePath, follower, modelSync: sync });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  const at = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = (path: string, body: unknown) => fetch(at + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  try {
    const catalog = upstream();
    delete catalog.openai.models['gpt-6-luna'];
    serve(catalog);
    const synced = await (await post('/api/models/sync', {})).json() as { lastError: string | null; attention: { key: string }[] };
    assert.equal(synced.lastError, null);
    assert.equal(synced.attention.length, 1);
    assert.equal((await post('/api/models/dismiss', { key: 'nope' })).status, 404);
    assert.deepEqual(await (await post('/api/models/dismiss', { key: synced.attention[0].key })).json(), { attention: [] });
    assert.deepEqual((await (await fetch(`${at}/api/models/sync`)).json() as { attention: unknown[] }).attention, []);
    assert.match(await (await fetch(`${at}/`)).text(), /models\.dev, last synced/);
  } finally { server.close(); }
});
