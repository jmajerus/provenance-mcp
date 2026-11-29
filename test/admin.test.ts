import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Script } from 'node:vm';
import { createApp } from '../src/server.js';
import { pgliteDb } from '../src/db.js';
import { Store, type ModelRetirement, type OverlayEntry } from '../src/store.js';
import { Follower } from '../src/follow.js';

const baseTablePath = fileURLToPath(new URL('../tables/match-table.json', import.meta.url));
const seed = JSON.parse(readFileSync(fileURLToPath(new URL('../data/overlay.json', import.meta.url)), 'utf8')) as
  { revision: number; entries: { label: string; model: string | null; local?: boolean; localModel?: string; systems?: string[]; note?: string }[] };
let store: Store; let server: Server; let base: string; let runtimeTablePath: string;

before(async () => {
  store = await Store.open(await pgliteDb());
  await store.seedOverlay(seed.entries.map(e => ({ label: e.label, model: e.model, local: !!e.local, localModel: e.localModel,
    systems: e.systems ?? [], note: e.note ?? null })), seed.revision);
  runtimeTablePath = join(mkdtempSync(join(tmpdir(), 'admin-')), 'runtime.json');
  const follower = new Follower({ store, baseUrl: 'http://127.0.0.1:1', baseTablePath, runtimeTablePath });
  await follower.start(false);
  server = createApp({ store, access: { lanHosts: [] }, matchTablePath: runtimeTablePath, follower });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => { server.close(); await store.close(); });

const call = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
  fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });

test('the admin page is served with a strict content security policy', async () => {
  const res = await fetch(`${base}/admin`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') ?? '', /text\/html/);
  assert.match(res.headers.get('content-security-policy') ?? '', /default-src 'self'/);
  const page = await res.text();
  assert.match(page, /provenance-mcp admin/);
  assert.match(page, /id="offer-import"/);
  assert.doesNotThrow(() => new Script(page.split('<script>')[1].split('</script>')[0]));
});

test('the admin page opens Models on By system', async () => {
  const page = await (await fetch(`${base}/admin`)).text();
  assert.match(page, /data-view="by-system" aria-pressed="true"/);
  assert.match(page, /<div id="by-model" hidden>/);
});

test('the admin page links a tab icon that is served as SVG', async () => {
  assert.match(await (await fetch(`${base}/admin`)).text(), /<link rel="icon" type="image\/svg\+xml" href="\/favicon.svg">/);
  const res = await fetch(`${base}/favicon.svg`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') ?? '', /image\/svg\+xml/);
  assert.match(await res.text(), /^<svg [^>]*viewBox="0 0 64 64"/);
});

test('the seeded overlay is listed and served in the table', async () => {
  const r = await (await call('GET', '/api/overlay')).json() as { revision: number; entries: { label: string }[] };
  assert.equal(r.revision, seed.revision);
  assert.equal(r.entries.length, seed.entries.length);
  const served = JSON.parse(readFileSync(runtimeTablePath, 'utf8'));
  assert.deepEqual(served.sources.overlay, { revision: seed.revision, source: 'service' });
});

test('an added entry takes effect at once', async () => {
  const res = await call('POST', '/api/overlay', { label: 'Opus Five Five', model: 'anthropic/claude-opus-5-5', systems: ['cursor'], note: 'test' });
  assert.equal(res.status, 201);
  const { entry, revision } = await res.json() as { entry: { id: number }; revision: number };
  assert.equal(revision, seed.revision + 1);
  const credit = await (await call('POST', '/api/credit', { provenance: { collaboration: 'ai', contributors: [{ name: 'Codex', model: 'Opus Five Five' }] } })).json() as
    { creditLine: string; contributors: { model: { id: string; match: string } }[] };
  assert.deepEqual([credit.contributors[0].model.id, credit.contributors[0].model.match], ['anthropic/claude-opus-5-5', 'overlayLabel']);
  assert.equal(credit.creditLine, 'Drafted with Codex (Claude Opus 5.5)');
  assert.equal((await call('PUT', `/api/overlay/${entry.id}`, { label: 'Opus 5.5 (picker)', model: 'anthropic/claude-opus-5-5' })).status, 200);
  assert.equal((await call('DELETE', `/api/overlay/${entry.id}`)).status, 200);
  assert.equal((await call('DELETE', `/api/overlay/${entry.id}`)).status, 404);
  const after = await (await call('POST', '/api/credit', { provenance: { collaboration: 'ai', contributors: [{ name: 'Codex', model: 'Opus Five Five' }] } })).json() as
    { warnings: { code: string }[] };
  assert.deepEqual(after.warnings.map(w => w.code), ['unknownModel'], 'deleted entries stop resolving');
});

test('overlay input is validated', async () => {
  assert.equal((await call('POST', '/api/overlay', { model: 'anthropic/claude-opus-5-5' })).status, 400);
  assert.equal((await call('POST', '/api/overlay', { label: 'X1' })).status, 400, 'model or local is required');
  assert.equal((await call('POST', '/api/overlay', { label: 'X2', model: 'anthropic/no-such-model' })).status, 400);
  assert.equal((await call('POST', '/api/overlay', { label: 'X3', model: 'anthropic/claude-opus-5-5', local: true })).status, 400);
  assert.equal((await call('POST', '/api/overlay', { label: 'X4', model: 'anthropic/claude-opus-5-5', systems: ['nope'] })).status, 400);
  assert.equal((await call('POST', '/api/overlay', { label: 'claude opus 5', model: 'anthropic/claude-opus-5' })).status, 409, 'labels are unique, case-insensitively');
  assert.equal((await call('PUT', '/api/overlay/999999', { label: 'X5', local: true })).status, 404);
  const local = await call('POST', '/api/overlay', { label: 'Mystery 1.0', local: true });
  assert.equal(local.status, 201);
});

test('a cross-origin write is refused; the same origin is allowed', async () => {
  assert.equal((await call('POST', '/api/overlay', { label: 'Evil', local: true }, { origin: 'http://evil.example' })).status, 403);
  assert.equal((await call('POST', '/api/overlay', { label: 'Same Origin', local: true }, { origin: base })).status, 201);
});

test('model search, export and read-only views', async () => {
  const m = await (await call('GET', '/api/models?q=gpt-6-sol')).json() as { models: { id: string; maker: boolean }[] };
  assert.equal(m.models[0].id, 'openai/gpt-6-sol', 'maker rows first');
  const exported = await call('GET', '/api/overlay/export');
  assert.match(exported.headers.get('content-disposition') ?? '', /overlay\.json/);
  const body = await exported.json() as { revision: number; entries: { label: string; local?: boolean }[] };
  assert.ok(body.entries.some(e => e.label === 'Mystery 1.0' && e.local));
  const tpl = await (await call('GET', '/api/credit-templates')).json() as { preferred: string };
  assert.equal(tpl.preferred, 'directed');
  const sys = await (await call('GET', '/api/systems')).json() as { systems: { slug: string }[] };
  assert.ok(sys.systems.some(s => s.slug === 'claude-code'));
});

test('removing an offer is dated and affects only that system', async () => {
  const alias = (await store.listOverlay()).find(e => e.label === 'Composer 2.5')!;
  const set = (system: string, entries: number[], removedOn?: string) =>
    call('PUT', '/api/offers/' + system, { mode: 'curated', entries, removedOn });
  assert.equal((await set('codex', [alias.id])).status, 200);
  const before = await (await call('GET', '/api/offers/cursor')).json();
  assert.equal((await set('cursor', before.offered.filter((id: number) => id !== alias.id), '2026-06-01')).status, 200);
  const [removal] = await store.listOfferRemovals('cursor');
  assert.deepEqual([removal.label, removal.effectiveOn], [alias.label, '2026-06-01']);
  assert.equal((await store.listRetirements()).size, 0);
  const offers = await (await call('GET', '/api/offers/codex')).json();
  assert.deepEqual(offers.offered, [alias.id]);
  const cursor = await (await call('GET', '/api/offers/cursor')).json();
  assert.equal(cursor.removals[0].effectiveOn, '2026-06-01');
  assert.ok(cursor.removals[0].recordedAt);

  const retired = await call('POST', `/api/overlay/${alias.id}/retire`, {});
  assert.equal(retired.status, 200);
  const { retirement } = await retired.json();
  const credit = await (await call('POST', '/api/credit', { provenance: { contributors: ['Cursor (Composer 2.5)'] } })).json();
  assert.equal(credit.contributors[0].model.retirement.effectiveOn, null);
  assert.deepEqual(credit.errors, []);
  const stamp = await (await call('POST', '/api/stamp', { app: 'unknown-client', creditWorthy: true,
    frame: { clientInfo: { name: 'new-unclassified-agent', model: 'Composer 2.5' } } })).json();
  assert.ok(stamp.warnings.includes('retiredModel'));
  const logged = (await store.listStamps(1, 'unknown-client'))[0];
  assert.equal(logged.client.model, 'Composer 2.5');
  const correction = await call('POST', '/api/credit/correct', { app: 'unknown-date', occurredOn: '2026-06-01',
    reason: 'Original contribution log', provenance: {}, contributor: { name: 'Cursor', model: 'Composer 2.5' } });
  assert.equal(correction.status, 200);
  assert.deepEqual((await correction.json()).warnings, ['retirementDateUnknown']);
  assert.equal((await call('DELETE', `/api/overlay/${alias.id}/retire?version=${retirement.version}`)).status, 200);
  assert.deepEqual((await (await call('GET', '/api/offers/codex')).json()).offered, [alias.id]);
  assert.ok(!(await (await call('GET', '/api/offers/cursor')).json()).offered.includes(alias.id));
});

test('global retirement excludes all aliases from new offers and makes historical correction explicit', async () => {
  const model = 'openai/gpt-5.5';
  const alias = (await store.listOverlay()).find(e => e.model === model)!;
  const { entry: alternate } = await (await call('POST', '/api/overlay', { label: 'Alternate GPT label', model, systems: ['codex'] })).json();
  assert.equal((await call('PUT', '/api/offers/chatgpt', { mode: 'curated', entries: [alias.id] })).status, 200);
  const retire = (effectiveOn: string) => call('POST', `/api/overlay/${alias.id}/retire`, { effectiveOn, note: 'Provider withdrew it' });
  assert.equal((await retire('2026-02-31')).status, 400);
  const retiredResponse = await retire('2026-10-01');
  assert.equal(retiredResponse.status, 200);
  const retirement = (await retiredResponse.json()).retirement as ModelRetirement;
  const table = JSON.parse(readFileSync(runtimeTablePath, 'utf8'));
  assert.ok(!table.overlay.some((e: { model: string }) => e.model === model));
  const retired = table.modelAliases.filter((e: { model: string }) => e.model === model);
  assert.equal(retired.length, 2);
  assert.ok(retired.every((e: { retirement: { effectiveOn: string } }) => e.retirement.effectiveOn === '2026-10-01'));
  assert.equal((await call('PUT', '/api/offers/chatgpt', { mode: 'curated', entries: [alias.id] })).status, 409);
  assert.equal((await call('DELETE', '/api/overlay/' + alternate.id)).status, 409);
  const chatgpt = await (await call('GET', '/api/offers/chatgpt')).json();
  assert.ok(!chatgpt.offered.includes(alias.id) && !chatgpt.suggested.includes(alias.id));

  const old = { collaboration: 'ai', contributors: [{ name: 'Codex', model: 'Alternate GPT label' }] };
  const credit = await (await call('POST', '/api/credit', { provenance: old })).json();
  assert.deepEqual(credit.errors, []);
  assert.equal(credit.contributors[0].model.id, model);
  assert.equal(credit.contributors[0].model.retirement.effectiveOn, '2026-10-01');
  const authoring = await (await call('POST', '/api/credit', { provenance: old, params: { newContributorIndexes: [0] } })).json();
  assert.deepEqual(authoring.errors, ['retiredModel']);
  assert.deepEqual(authoring.warnings, [{ index: 0, code: 'retiredModel' }]);
  const stampBody = { app: 'retirement-test', creditWorthy: true, frame: { clientInfo: { name: 'codex-mcp-client', model } } };
  const stamped = await (await call('POST', '/api/stamp', stampBody)).json();
  assert.deepEqual(stamped.warnings, ['retiredModel']);
  assert.deepEqual(stamped.provenance.contributors, ['Codex']);
  const live = (await store.listStamps(1, 'retirement-test'))[0];
  assert.equal(live.client.model, model);
  assert.deepEqual(live.warnings, ['retiredModel']);
  const edit = await (await call('POST', '/api/stamp', { ...stampBody, provenance: old })).json();
  assert.equal(edit.changed, false);
  assert.deepEqual(edit.provenance, old);

  const correct = (occurredOn: string) => call('POST', '/api/credit/correct', {
    app: 'retirement-test', occurredOn, reason: 'Original contribution log', contributorIndex: 0,
    provenance: { collaboration: 'ai', contributors: ['Codex'] }, contributor: { name: 'Codex', model },
  });
  assert.equal((await correct('2026-10-01')).status, 422);
  const corrected = await correct('2026-08-01');
  assert.equal(corrected.status, 200);
  assert.deepEqual((await corrected.json()).provenance.contributors, [{ name: 'Codex', model }]);
  assert.deepEqual((await store.listStamps(1, 'retirement-test'))[0].historicalCorrection,
    { occurredOn: '2026-08-01', reason: 'Original contribution log' });
  const exported = await (await call('GET', '/api/overlay/export')).json() as { retirements: ModelRetirement[] };
  assert.equal(exported.retirements.find(e => e.model === model)?.snapshot?.id, model);

  const dir = mkdtempSync(join(tmpdir(), 'retired-snapshot-'));
  try {
    const base = JSON.parse(readFileSync(baseTablePath, 'utf8'));
    base.models = base.models.filter((e: { id: string }) => e.id !== model);
    const basePath = join(dir, 'base.json');
    const runtime = join(dir, 'runtime.json');
    writeFileSync(basePath, JSON.stringify(base));
    const follower = new Follower({ store, baseUrl: 'http://127.0.0.1:1', baseTablePath: basePath, runtimeTablePath: runtime });
    await follower.rebuildTable();
    const retained = JSON.parse(readFileSync(runtime, 'utf8')).models.find((e: { id: string }) => e.id === model);
    assert.equal(retained.retirement.effectiveOn, '2026-10-01');

    const another = (await store.listOverlay()).find(e => e.label === 'GPT-5.4')!;
    assert.equal((await call('PUT', '/api/offers/chatgpt', { mode: 'curated', entries: [another.id] })).status, 200);
    assert.deepEqual((await (await call('GET', '/api/offers/chatgpt')).json()).offered, [another.id]);
    const undoPath = `/api/overlay/${alternate.id}/retire`;
    const edited = await call('POST', `/api/overlay/${alias.id}/retire`, { effectiveOn: '2026-10-02', note: 'Corrected date' });
    assert.equal(edited.status, 200);
    const revision = (await edited.json()).retirement as ModelRetirement;
    assert.equal(revision.recordedAt, retirement.recordedAt);
    assert.notEqual(revision.version, retirement.version);
    assert.equal((await call('DELETE', undoPath + '?version=' + retirement.version)).status, 409);
    const undone = await call('DELETE', undoPath + '?version=' + revision.version);
    assert.equal(undone.status, 200);
    assert.ok((await undone.json()).retirement.undoneAt);
    assert.deepEqual((await (await call('GET', '/api/offers/chatgpt')).json()).offered, [alias.id, another.id]);
    assert.ok((await (await call('GET', '/api/offers/codex')).json()).offered.includes(alternate.id));
    assert.equal((await store.listRetirements()).size, 0);
    const afterUndo = await (await call('POST', '/api/stamp', stampBody)).json();
    assert.deepEqual(afterUndo.provenance.contributors, [{ name: 'Codex', model }]);
    assert.deepEqual(afterUndo.warnings, []);

    await follower.rebuildTable();
    const restored = JSON.parse(readFileSync(runtime, 'utf8')).models.find((e: { id: string }) => e.id === model);
    assert.equal(restored.id, model, 'undo retains the snapshot even if models.dev no longer lists it');
    assert.equal(restored.retirement, undefined);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('label corrections fall back to a canonical ID when the Kimi short name does not round-trip', async () => {
  const entry = (await store.listOverlay()).find(e => e.model === 'moonshotai/kimi-k3')!;
  assert.equal((await call('POST', `/api/overlay/${entry.id}/retire`, { effectiveOn: '2026-10-01' })).status, 200);
  const response = await call('POST', '/api/credit/correct', {
    app: 'kimi-history', occurredOn: '2026-08-01', reason: 'Original contribution record', modelForm: 'label',
    provenance: {}, contributor: { name: 'Kimi', model: entry.model },
  });
  assert.equal(response.status, 200);
  const { provenance } = await response.json();
  assert.deepEqual(provenance.contributors, [{ name: 'Kimi', model: entry.model }]);
  const read = await (await call('POST', '/api/credit', { provenance })).json();
  assert.equal(read.contributors[0].model.id, entry.model);
  assert.equal(read.contributors[0].model.retirement.effectiveOn, '2026-10-01');
});

test('local model aliases retire together and a transition from open to curated preserves hidden offers', async () => {
  const entries = (await store.listOverlay()).filter(e => e.localModel === 'muse-spark-2.0');
  assert.deepEqual(entries.map(e => e.label), ['Spark 2.0', 'Muse Spark 2.0']);
  const response = await call('POST', `/api/overlay/${entries[0].id}/retire`, {});
  assert.equal(response.status, 200);
  const { retirement } = await response.json();
  const offers = async () => (await (await call('GET', '/api/offers/muse')).json()).offered as number[];
  assert.ok((await offers()).every(id => !entries.some(e => e.id === id)));
  const catalog: { entries: (OverlayEntry & { retirement?: ModelRetirement })[] } = await (await call('GET', '/api/overlay')).json();
  const aliases = catalog.entries.filter(e => e.localModel === 'muse-spark-2.0');
  assert.deepEqual(aliases.map(e => e.retirement?.version), [retirement.version, retirement.version]);
  for (const entry of entries) {
    const report = await (await call('POST', '/api/stamp', { app: 'spark', creditWorthy: true,
      frame: { clientInfo: { name: 'muse', model: entry.label } } })).json();
    assert.ok(report.warnings.includes('retiredModel'));
  }
  assert.equal((await call('PUT', '/api/offers/muse', { mode: 'curated', entries: await offers() })).status, 200);
  assert.equal((await call('DELETE', `/api/overlay/${entries[1].id}/retire?version=${retirement.version}`)).status, 200);
  const restored = await offers();
  for (const entry of entries) assert.ok(restored.includes(entry.id));
});

test('changing a model identity records removals for its previous effective offers', async () => {
  const original = { label: 'Replaceable model label', model: 'openai/gpt-5.2', systems: ['gemini'] };
  const { entry } = await (await call('POST', '/api/overlay', original)).json();
  const { offered } = await (await call('GET', '/api/offers/codex')).json();
  assert.equal((await call('PUT', '/api/offers/codex', { mode: 'curated', entries: [...offered, entry.id] })).status, 200);
  const updated = { ...original, model: 'openai/gpt-5.1', removedOn: '2026-10-01' };
  assert.equal((await call('PUT', `/api/overlay/${entry.id}`, updated)).status, 200);
  for (const slug of ['gemini', 'codex']) {
    const [removal] = await store.listOfferRemovals(slug);
    assert.deepEqual([removal.label, removal.model, removal.effectiveOn], [original.label, original.model, '2026-10-01']);
  }
});

test('base retirement flags are ignored when the database owns the catalog', async () => {
  const model = 'openai/gpt-5.2';
  const dir = mkdtempSync(join(tmpdir(), 'base-retirement-'));
  try {
    const base = JSON.parse(readFileSync(baseTablePath, 'utf8'));
    base.models.find((e: { id: string }) => e.id === model).retirement =
      { effectiveOn: '2026-10-01', recordedAt: '2026-10-01T00:00:00Z' };
    const basePath = join(dir, 'base.json');
    const runtimeTablePath = join(dir, 'runtime.json');
    writeFileSync(basePath, JSON.stringify(base));
    await new Follower({ store, baseUrl: 'http://127.0.0.1:1', baseTablePath: basePath, runtimeTablePath }).rebuildTable();
    const runtime = JSON.parse(readFileSync(runtimeTablePath, 'utf8'));
    assert.equal(runtime.models.find((e: { id: string }) => e.id === model).retirement, undefined);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
