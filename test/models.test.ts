import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { currentBuild, splitBuild } from '../src/builds.js';
import { Follower } from '../src/follow.js';
import { ModelSync, readCatalog, readLimited } from '../src/models.js';
import { createApp } from '../src/server.js';
import { pgliteDb } from '../src/db.js';
import { Store, type OverlayInput } from '../src/store.js';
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
  // A reused connection that idled past the server's 5 seconds, as on a busy machine, fails the next request.
  fake = createServer((_req, res) => { res.setHeader('connection', 'close'); res.statusCode = answer.status; res.end(answer.body); });
  await new Promise<void>(r => fake.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${(fake.address() as AddressInfo).port}/`;
});
after(() => fake.close());
const serve = (catalog: unknown) => { answer = { status: 200, body: JSON.stringify(catalog) }; };

const entry = (label: string, model: string | null, systems: string[]): OverlayInput => ({ label, model, local: !model, systems, note: null });
async function setup(extra: OverlayInput[] = [], curated: Record<string, string[]> = {}) {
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
  return { store, follower, sync, table, find, baseTablePath, runtimeTablePath };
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

test('a local model is linked when models.dev writes its name differently, and names of one model together', async () => {
  const spark = (label: string, localModel: string) => ({ ...entry(label, null, ['muse']), localModel });
  const { store, sync, table, find } = await setup([entry('Claude 9 Highspeed', null, ['cursor']), spark('Nova 2.0', 'nova-2.0'),
    spark('Big Nova 2.0', 'nova-2.0'), spark('Nova 3', 'other-3'), entry('GPT-9 Pro', null, [])]);
  const catalog = upstream();
  catalog.anthropic.models['claude-9-highspeed'] = chat('Claude-9-HighSpeed');
  catalog.openai.models['nova-2.0'] = chat('Big Nova 2.0');
  catalog.openai.models['nova-3'] = chat('Nova 3');
  catalog.openai.models['gpt-9'] = chat('GPT-9');
  serve(catalog);
  const revision = await store.overlayRevision();
  await sync.sync();
  const linked = async (label: string) => { const e = await find(label); return [e?.model, e?.local, e?.localModel]; };
  assert.deepEqual(await linked('Claude 9 Highspeed'), ['anthropic/claude-9-highspeed', false, undefined]);
  assert.deepEqual(await linked('Nova 2.0'), ['openai/nova-2.0', false, undefined]);
  assert.deepEqual(await linked('Big Nova 2.0'), ['openai/nova-2.0', false, undefined]);
  assert.deepEqual(await linked('Nova 3'), [null, true, 'other-3'], 'another local id is left for a person');
  assert.deepEqual(await linked('GPT-9 Pro'), [null, true, undefined]);
  assert.equal(await find('Claude-9-HighSpeed'), undefined, 'no second entry');
  assert.ok(await find('GPT-9'));
  for (const model of ['Nova 2.0', 'Big Nova 2.0']) assert.equal(resolve(table(), { name: 'Muse', model }).model.id, 'openai/nova-2.0');
  assert.ok(!table().t.overlay.some(o => o.model && o.localModel), 'a linked entry serves no local id');
  const [clash, ...rest] = await sync.attention();
  assert.deepEqual([clash.kind, clash.model, rest.length], ['clash', 'openai/nova-3', 0]);
  assert.match(clash.detail, /your entry “Nova 3”/);
  await sync.sync();
  assert.equal(await store.overlayRevision(), revision + 1, 'a second sync links nothing');
});

test('a retired local model is not linked, under its name or its local id', async () => {
  const { store, sync, table, find } = await setup([{ ...entry('Nova 2.0', null, []), localModel: 'nova-2.0' }]);
  await store.retireModel((await find('Nova 2.0'))!.id, { effectiveOn: null, note: null }, id => table().modelsById.get(id));
  const catalog = upstream();
  catalog.openai.models['nova-2.0'] = chat('Big Nova 2.0');
  serve(catalog);
  await sync.sync();
  assert.equal((await find('Nova 2.0'))?.model, null);
  assert.equal(await find('Big Nova 2.0'), undefined);
  assert.deepEqual((await sync.attention()).map(a => a.kind), ['clash']);
});

test('a local model that only others list is pointed out once, and never linked', async () => {
  const { store, sync, find } = await setup([entry('Composer 9', null, ['cursor']), entry('Unlisted 1', null, []),
    entry('Claude Opus 5 Fast', null, [])]);
  const catalog = upstream();
  catalog.cursor = { models: { 'composer-9': chat('Composer-9') } };
  for (const reseller of ['r1', 'r2']) catalog[reseller] = { models: {
    fast: chat('Claude Opus 5 Fast', { canonical_model_id: 'anthropic/claude-opus-5' }), gone: chat('Other', { canonical_model_id: 'x/y' }) } };
  serve(catalog);
  await sync.sync();
  const notices = (await sync.attention()).filter(a => a.kind === 'match');
  assert.deepEqual(notices.map(a => [a.label, a.model]), [['Composer 9', 'cursor/composer-9'], ['Claude Opus 5 Fast', 'anthropic/claude-opus-5']]);
  assert.match(notices[0].detail, /cursor lists this name/);
  assert.match(notices[1].detail, /2 providers list this name as the model shown, which you have as “Claude Opus 5”/);
  assert.equal((await find('Composer 9'))?.model, null);
  await store.dismissModelNotice(notices[1].key);
  catalog.r3 = catalog.r2;
  serve(catalog);
  await sync.sync();
  assert.deepEqual((await sync.attention()).filter(a => a.kind === 'match').map(a => a.label), ['Composer 9'], 'more resellers don’t bring it back');
});

test('entries that share a local id each have their own notice, and dismissing one leaves the other', async () => {
  const spark = (label: string): OverlayInput => ({ ...entry(label, null, []), localModel: 'spark-9' });
  const { store, sync } = await setup([spark('Spark 9'), spark('Muse Spark 9')]);
  const catalog = upstream();
  catalog.r1 = { models: { 'spark-9': chat('Spark 9') } };
  serve(catalog);
  await sync.sync();
  const matches = async () => (await sync.attention()).filter(a => a.kind === 'match');
  const notices = await matches();
  assert.deepEqual(notices.map(a => a.label), ['Spark 9', 'Muse Spark 9']);
  await store.dismissModelNotice(notices[0].key);
  assert.deepEqual((await matches()).map(a => a.label), ['Muse Spark 9']);
});

test('a local model its own company lists in a way the sync skips is pointed out, except as a moving “latest” id', async () => {
  const { sync, find } = await setup([entry('GPT-9 Old', null, []), entry('GPT-9 Chat', null, []), entry('GPT-9 Large', null, [])]);
  const catalog = upstream();
  Object.assign(catalog.openai.models, { 'gpt-9-old': chat('GPT-9 Old', { status: 'deprecated' }),
    'gpt-9-chat': chat('GPT-9 Chat', { tool_call: false }), 'gpt-9-large-latest': chat('GPT-9 Large (latest)') });
  serve(catalog);
  await sync.sync();
  assert.deepEqual((await sync.attention()).filter(a => a.kind === 'match').map(a => [a.label, a.model]),
    [['GPT-9 Old', 'openai/gpt-9-old'], ['GPT-9 Chat', 'openai/gpt-9-chat']]);
  assert.equal((await find('GPT-9 Old'))?.model, null, 'only a person links it');
});

test('an id that gets another name is pointed out until it has the old name or the label follows', async () => {
  const { store, sync, find } = await setup([entry('Sol 6', 'openai/gpt-6-sol', []), entry('Opus 5', 'anthropic/claude-opus-5', [])]);
  await store.deleteOverlay((await find('Claude Opus 5'))!.id);
  const renamed = async () => (await sync.attention()).filter(a => a.kind === 'renamed').map(a => [a.label, a.model, a.detail]);
  const rename = async (name: string) => {
    const catalog = upstream();
    catalog.openai.models['gpt-6-luna'] = chat(name);
    serve(catalog);
    assert.equal((await sync.sync()).lastError, null);
  };
  await rename('GPT-6 Luna (latest)');
  assert.deepEqual(await renamed(), [], 'a short label, a second name and a “latest” mark are not changes');
  await rename('GPT-6 Luna Max');
  await rename('GPT-6 Luna Max');
  const [notice, ...rest] = await renamed();
  assert.deepEqual([notice[0], notice[1], rest.length], ['GPT-6 Luna', 'openai/gpt-6-luna', 0]);
  assert.match(String(notice[2]), /now calls this ID “GPT-6 Luna Max”, before “GPT-6 Luna/);
  await rename('GPT-6 Luna');
  assert.deepEqual(await renamed(), []);
  await rename('GPT-7 Luna');
  await store.setValue('models.status', { ...await sync.status(), renamed: undefined });
  assert.equal((await renamed()).length, 1, 'another version number shows without a recorded change');
  const luna = (await find('GPT-6 Luna'))!;
  await store.saveOverlay({ ...luna, label: 'GPT 7 Luna' }, luna.id);
  assert.deepEqual(await renamed(), []);
});

test('a build date at the end of a name is told from a version or another number', () => {
  for (const [name, version, build] of [['DeepSeek V4.1 Flash 1214', 'DeepSeek V4.1 Flash', '1214'], ['Qwen3 235B 2507', 'Qwen3 235B', '2507'],
    ['GPT-4o (2024-11-20)', 'GPT-4o', '2024-11-20'], ['GPT-4o-2024-08-06', 'GPT-4o', '2024-08-06'], ['Claude Haiku 4.5 (20251001)', 'Claude Haiku 4.5', '20251001'],
    ['Seed 2 260428', 'Seed 2', '260428'], ['Qwen 4 Max 202608', 'Qwen 4 Max', '202608']]) assert.deepEqual(splitBuild(name), { version, build });
  for (const name of ['Devstral 2512', 'GLM-4-32B-0414-128K', 'Llama 3 8192', 'GPT-6 1000', 'Claude Opus 5.5', 'Nova 2 128K', 'Yi 1.5 34B', 'Gemini Embedding 001'])
    assert.deepEqual(splitBuild(name), { version: name, build: null });
  assert.equal(currentBuild('Nova 4', 'Nova 4 1214'), '1214');
  assert.equal(currentBuild('Nova 4 1214', 'Nova 4 1214'), null, 'the label says it');
  assert.equal(currentBuild('Nova 4', undefined), null);
});

test('several builds of a version are one entry, and a build in a hand-added label means that build only', async () => {
  const { store, sync, find } = await setup([entry('GPT-9 Mini', null, []), entry('GPT-9 Nano 1017', null, [])]);
  const catalog = upstream();
  Object.assign(catalog.openai.models, { 'gpt-9-1017': chat('GPT-9 1017'), 'gpt-9-1214': chat('GPT-9 1214'),
    'gpt-9-mini-1017': chat('GPT-9 Mini 1017'), 'gpt-9-mini-1214': chat('GPT-9 Mini 1214'), 'gpt-9-nano-1214': chat('GPT-9 Nano 1214') });
  serve(catalog);
  await sync.sync();
  const of = async (label: string) => (await find(label))?.model;
  assert.equal(await of('GPT-9'), 'openai/gpt-9-1214');
  assert.equal(await of('GPT-9 Mini'), 'openai/gpt-9-mini-1214');
  assert.equal(await of('GPT-9 Nano'), 'openai/gpt-9-nano-1214');
  assert.equal(await of('GPT-9 Nano 1017'), null, 'another build is not linked to it');
  assert.equal((await store.listOverlay()).length, 4 + 2 + 2);
  assert.deepEqual(await sync.attention(), []);
  // A build under a new id, and the hand-added build under its own name.
  catalog.openai.models['gpt-9-0215'] = chat('GPT-9 0215');
  catalog.openai.models['gpt-9-nano-1017'] = chat('GPT-9 Nano 1017');
  serve(catalog);
  await sync.sync();
  assert.equal(await of('GPT-9'), 'openai/gpt-9-1214');
  assert.equal(await of('GPT-9 Nano 1017'), 'openai/gpt-9-nano-1017');
  assert.equal((await store.listOverlay()).length, 4 + 2 + 2);
  assert.deepEqual(await sync.attention(), []);
});

test('an id that moves to another build is no notice for a version’s label, but is for one that names a build or a new version', async () => {
  const { sync } = await setup([entry('GPT-9 Flash', 'openai/gpt-9-flash', []), entry('GPT-9 Pro 1017', 'openai/gpt-9-pro', [])]);
  const catalog = upstream();
  const name = async (build: string, version = '9') => {
    catalog.openai.models['gpt-9-flash'] = chat(`GPT-${version} Flash ${build}`);
    catalog.openai.models['gpt-9-pro'] = chat(`GPT-9 Pro ${build}`);
    serve(catalog);
    await sync.sync();
    return (await sync.attention()).map(a => [a.kind, a.label]);
  };
  assert.deepEqual(await name('1017'), []);
  assert.deepEqual(await name('1214'), [['renamed', 'GPT-9 Pro 1017']]);
  assert.deepEqual(await name('0105', '9.1'), [['renamed', 'GPT-9 Flash'], ['renamed', 'GPT-9 Pro 1017']]);
});

test('a label that names another build is pointed out beside labels that still fit, which are not', async () => {
  const { store, sync } = await setup(['GPT-9 Pro 1017', 'GPT-9 Pro 0731', 'Cursor Pro 9', 'Pro 9 1214']
    .map(label => entry(label, 'openai/gpt-9-pro', [])));
  const catalog = upstream();
  catalog.openai.models['gpt-9-pro'] = chat('GPT-9 Pro 1214');
  serve(catalog);
  await sync.sync();
  const notices = async () => (await sync.attention()).filter(a => a.kind === 'renamed');
  const [first, ...rest] = await notices();
  assert.deepEqual([first.label, ...rest.map(a => a.label)], ['GPT-9 Pro 1017', 'GPT-9 Pro 0731']);
  await store.dismissModelNotice(first.key);
  assert.deepEqual((await notices()).map(a => a.label), ['GPT-9 Pro 0731'], 'each has its own notice');
});

test('a hand-added build is not pointed out when its version has an id', async () => {
  const { sync } = await setup([entry('GPT-6 Sol 1017', null, []), entry('Nova 8 1017', null, []), entry('Nova 7', null, [])]);
  const catalog = upstream();
  catalog.r1 = { models: { a: chat('GPT-6 Sol 1017'), b: chat('Nova 8 1017'), c: chat('Nova 7 1214') } };
  serve(catalog);
  await sync.sync();
  assert.deepEqual((await sync.attention()).filter(a => a.kind === 'match').map(a => [a.label, a.model]), [['Nova 8 1017', 'r1/b'], ['Nova 7', 'r1/c']]);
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
  const { sync, baseTablePath } = await setup();
  assert.equal(await sync.due(), true);
  const catalog = upstream();
  catalog.newlab = { models: { one: chat('One', { canonical_model_id: 'newlab/one' }), two: chat('Two', { canonical_model_id: 'tuner/two' }) } };
  serve(catalog);
  await sync.sync();
  await sync.sync();
  assert.deepEqual((await sync.attention()).map(a => a.key), ['company:newlab']);
  assert.equal(await sync.due(), false);
  assert.equal(await sync.due(new Date(Date.now() + 25 * 60 * 60 * 1000)), true);
  const table = JSON.parse(readFileSync(baseTablePath, 'utf8')) as MatchTable;
  writeFileSync(baseTablePath, JSON.stringify({ ...table, makers: table.makers.slice(1) }));
  assert.equal(await sync.due(), true);
});

test('rows that only the committed table or only the synced copy has survive the other one', async () => {
  const { store, sync, follower, table, baseTablePath } = await setup();
  const catalog = upstream();
  catalog.anthropic.models['claude-opus-9'] = chat('Claude Opus 9');
  serve(catalog);
  await sync.sync();
  assert.equal(await sync.due(), false);
  const today = (await store.getValue<{ fetchedAt: string }>('models.snapshot'))!.fetchedAt.slice(0, 10);
  const old = { ...base.models[0], id: 'anthropic/claude-old', name: 'Claude Old', delisted: '2026-11-01' };
  const deploy = async (snapshot: string) => {
    writeFileSync(baseTablePath, JSON.stringify({ ...base, sources: { ...base.sources, modelsDev: { snapshot } }, models: [...base.models, old] }));
    await follower.rebuildTable();
  };
  for (const date of ['2026-01-01', today, '2999-01-01']) {
    await deploy(date);
    assert.equal(table().modelsById.get('anthropic/claude-old')?.delisted, '2026-11-01', `committed row, table of ${date}`);
    assert.ok(table().modelsById.get('anthropic/claude-opus-9'), `synced row, table of ${date}`);
  }
  await deploy(today);
  assert.equal(await sync.due(), true, 'a deploy with other rows makes a sync due');
  await sync.sync();
  assert.equal(await sync.due(), false);
  assert.equal(table().modelsById.get('anthropic/claude-old')?.delisted, '2026-11-01');
});

test('a rebuild that fails after the catalog was saved is retried, even while models.dev is down', async () => {
  const { store, follower, sync, table } = await setup();
  const catalog = upstream();
  catalog.anthropic.models['claude-opus-9'] = chat('Claude Opus 9');
  serve(catalog);
  const rebuild = follower.rebuildTable;
  const fail = store.failModelSync;
  follower.rebuildTable = async () => { throw new Error('disk full'); };
  store.failModelSync = async () => { throw new Error('database gone'); };
  await sync.sync();
  assert.equal(table().modelsById.get('anthropic/claude-opus-9'), undefined);
  assert.equal(await sync.due(), true, 'retried although the error could not be stored');
  follower.rebuildTable = rebuild;
  store.failModelSync = fail;
  answer = { status: 503, body: '{}' };
  await sync.sync();
  assert.ok(table().modelsById.get('anthropic/claude-opus-9'), 'served without a new download');
  assert.equal(await sync.due(), false);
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

test('the admin list and the public page show the current build beside a version', async () => {
  const { store, follower, sync, runtimeTablePath } = await setup();
  const server = createApp({ store, access: { lanHosts: [] }, matchTablePath: runtimeTablePath, follower, modelSync: sync });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  const at = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const catalog = upstream();
    catalog.openai.models['gpt-6-sol'] = chat('GPT-6 Sol 1214');
    serve(catalog);
    await sync.sync();
    const { entries } = await (await fetch(`${at}/api/overlay`)).json() as { entries: { label: string; build?: string }[] };
    assert.deepEqual(entries.filter(e => e.build).map(e => [e.label, e.build]), [['GPT-6 Sol', '1214']]);
    const page = await (await fetch(`${at}/`)).text();
    assert.match(page, /<strong>GPT-6 Sol<\/strong><div class="s">Build 1214<\/div>/);
    assert.equal(page.match(/Build /g)?.length, 1);
  } finally { server.close(); }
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
