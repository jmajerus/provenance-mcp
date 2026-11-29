import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Script } from 'node:vm';
import { createApp } from '../src/server.js';
import { pgliteDb } from '../src/db.js';
import { Store } from '../src/store.js';
import { Follower } from '../src/follow.js';

const baseTablePath = fileURLToPath(new URL('../tables/match-table.json', import.meta.url));
const seed = JSON.parse(readFileSync(fileURLToPath(new URL('../data/overlay.json', import.meta.url)), 'utf8')) as
  { revision: number; entries: { label: string; model: string | null; local?: boolean; systems?: string[]; note?: string }[] };
let store: Store; let server: Server; let base: string; let runtimeTablePath: string;

before(async () => {
  store = await Store.open(await pgliteDb());
  await store.seedOverlay(seed.entries.map(e => ({ label: e.label, model: e.model, local: !!e.local, systems: e.systems ?? [], note: e.note ?? null })), seed.revision);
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
  assert.doesNotThrow(() => new Script(page.split('<script>')[1].split('</script>')[0]));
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
  assert.equal(credit.creditLine, 'Drafted with Codex (Opus Five Five)');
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
