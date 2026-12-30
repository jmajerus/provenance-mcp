import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { request as httpRequest, type IncomingHttpHeaders, type Server } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { publicPort } from '../src/public-port.js';
import { createApp, createPublicApp } from '../src/server.js';
import { deploymentRecord } from '../src/deployment.js';
import { pgliteDb } from '../src/db.js';
import { SightingLimiter, Store } from '../src/store.js';
import { Client as ModernClient, StreamableHTTPClientTransport as ModernTransport } from '@modelcontextprotocol/client';
import { PER_REQUEST_CLIENT_INFO, describeAccessAssertion } from '../src/mcp.js';

const tablePath = fileURLToPath(new URL('../tables/match-table.json', import.meta.url));
let store: Store;
let server: Server;
let base: string;

before(async () => {
  store = await Store.open(await pgliteDb());
  server = createApp({ store, access: { lanHosts: [] }, matchTablePath: tablePath });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => { server.close(); await store.close(); });

async function connect(name: string, version = '1.2.3') {
  const client = new Client({ name, version });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`)));
  return client;
}

test('initialize is recorded as a silent check-in', async () => {
  const client = await connect('Test Client', '9.9');
  await client.close();
  const s = (await store.getSighting('test client'));
  assert.ok(s);
  assert.deepEqual(s.names, ['Test Client']);
  assert.deepEqual(s.versions, ['9.9']);
  assert.deepEqual(s.sources, ['initialize']);
  assert.equal(s.status, 'unreviewed');
});

test('agents see exactly one tool, read-only', async () => {
  const client = await connect('lister');
  const { tools } = await client.listTools();
  await client.close();
  assert.deepEqual(tools.map(t => t.name), ['probe_mcp_client']);
  assert.equal(tools[0].annotations?.readOnlyHint, true);
});

test('probe returns the frame and records per-request clientInfo', async () => {
  const client = await connect('prober');
  const result = await client.callTool({
    name: 'probe_mcp_client', arguments: { label: 'harness' },
    _meta: { [PER_REQUEST_CLIENT_INFO]: { name: 'Probe Host', version: '2.0' }, 'vendor.conversationId': 'abc' },
  });
  await client.close();
  const probe = (result.structuredContent as { probe: Record<string, unknown> }).probe;
  assert.equal(probe.label, 'harness');
  assert.deepEqual(probe.client, { name: 'Probe Host', title: null, version: '2.0' });
  assert.deepEqual(probe.metaKeys, [PER_REQUEST_CLIENT_INFO, 'vendor.conversationId']);
  const stored = (await store.listProbes(1))[0];
  assert.equal(stored.label, 'harness');
  const s = (await store.getSighting('probe host'));
  assert.ok(s);
  assert.deepEqual(s.sources, ['request', 'probe']);
});

test('a 2026-07-28 client is identified from the per-request envelope, with no initialize', async () => {
  const client = new ModernClient({ name: 'Envelope Host', title: 'Envelope', version: '7.1' },
    { versionNegotiation: { mode: { pin: '2026-07-28' } } });
  await client.connect(new ModernTransport(new URL(`${base}/mcp`), { requestInit: { headers: { 'user-agent': 'envelope-host/7.1' } } }));
  const result = await client.callTool({ name: 'probe_mcp_client', arguments: { label: 'modern' } });
  await client.close();
  const probe = (result.structuredContent as { probe: Record<string, unknown> }).probe;
  assert.deepEqual(probe.client, { name: 'Envelope Host', title: 'Envelope', version: '7.1' });
  assert.equal(probe.protocolVersion, '2026-07-28');
  assert.equal(probe.userAgent, 'envelope-host/7.1');
  assert.ok((probe.metaKeys as string[]).includes(PER_REQUEST_CLIENT_INFO));
  const s = await store.getSighting('envelope host');
  assert.ok(s);
  assert.ok(!s.sources.includes('initialize'), 'a modern client never sends initialize');
  assert.ok(s.sources.includes('request') && s.sources.includes('probe'));
});

test('stored records carry no user, session or request values', async () => {
  const client = await connect('privacy-check');
  await client.callTool({ name: 'probe_mcp_client', arguments: {}, _meta: { 'vendor.conversationId': 'secret-conv' } });
  await client.close();
  const dump = JSON.stringify([(await store.listProbes()), (await store.listSightings())]);
  assert.ok(!dump.includes('secret-conv'), 'metadata values must not be stored, only keys');
  assert.ok(!/session|subject|email|127\.0\.0\.1/i.test(dump));
});

test('forwarded sightings are accepted and merged by normalised name', async () => {
  for (const name of ['Forward Tool', '  forward   TOOL ']) {
    const res = await fetch(`${base}/api/sightings`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, version: '1' }),
    });
    assert.equal(res.status, 202);
  }
  const s = (await store.getSighting('forward tool'));
  assert.ok(s);
  assert.equal(s.count, 2);
  assert.deepEqual(s.names, ['Forward Tool', 'forward TOOL']);
  assert.deepEqual(s.sources, ['forward']);
});

test('forwarded sighting without a name is refused', async () => {
  const res = await fetch(`${base}/api/sightings`, { method: 'POST', body: JSON.stringify({ version: '1' }) });
  assert.equal(res.status, 400);
});

test('match table and health are served', async () => {
  const health = await (await fetch(`${base}/api/health`)).json() as { ok: boolean; service: string; version: string; deployed: unknown; matchTable: { modelsDev: { snapshot: string } } };
  assert.equal(health.ok, true);
  assert.equal(health.service, 'provenance-mcp');
  assert.equal(health.version, '0.1.0');
  assert.equal(health.deployed, null);
  assert.deepEqual(await (await fetch(`${base}/health`)).json(), health);
  assert.equal(health.matchTable.modelsDev.snapshot, '2026-12-29');
  const table = await (await fetch(`${base}/api/match-table`)).json() as { schema: number };
  assert.equal(table.schema, 1);
  const dir = mkdtempSync(join(tmpdir(), 'provenance-deployed-'));
  try {
    const file = join(dir, 'deployed.json');
    const deployed = { branch: 'main', commit: 'a'.repeat(40), at: '2026-11-30T01:46:00.000Z', local: true };
    writeFileSync(file, JSON.stringify(deployed));
    assert.deepEqual(await deploymentRecord(file), deployed);
    writeFileSync(file, '{');
    assert.equal(await deploymentRecord(file), null);
  } finally { rmSync(dir, { recursive: true }); }
});

function raw(method: string, path: string, headers: Record<string, string>, body?: string) {
  return new Promise<{ status: number; headers: IncomingHttpHeaders; text: string }>((resolve, reject) => {
    const url = new URL(path, base);
    const req = httpRequest({ hostname: '127.0.0.1', port: url.port, path: `${url.pathname}${url.search}`, method, headers }, res => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

test('the main port gives a visitor on the public hostname no catalog', async () => {
  const tunnel = { host: 'provenance.majerus.us', 'cf-ray': 'x' };
  for (const path of ['/', '/?q=opus', '/admin', '/mcp', '/api/sightings', '/api/match-table']) assert.equal((await raw('GET', path, tunnel)).status, 401, path);
  assert.equal((await raw('POST', '/api/stamp', { ...tunnel, 'content-type': 'application/json' }, '{}')).status, 401);
  assert.equal((await raw('GET', '/api/health', tunnel)).status, 200);
});

test('the public port defaults to 8001, can be turned off, and never shares the main port', () => {
  for (const value of [undefined, '', ' ']) assert.equal(publicPort(value, 8000), 8001);
  assert.equal(publicPort(undefined, 8001), null);
  for (const value of ['off', 'OFF']) assert.equal(publicPort(value, 8000), null);
  assert.equal(publicPort('9001', 8000), 9001);
  for (const value of ['8000', '0', '65536', '80.5', 'on']) assert.throws(() => publicPort(value, 8000), /PROVENANCE_PUBLIC_PORT/);
});

test('the public port serves the match table as a file', async () => {
  const visitors = createPublicApp({ matchTablePath: tablePath });
  await new Promise<void>(resolve => visitors.listen(0, '127.0.0.1', resolve));
  const at = `http://127.0.0.1:${(visitors.address() as AddressInfo).port}/match-table.json`;
  try {
    const lan = await (await fetch(`${base}/api/match-table`)).text();
    for (const encoding of ['gzip', 'identity']) {
      const res = await fetch(at, { headers: { 'accept-encoding': encoding } });
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('content-encoding'), encoding === 'gzip' ? 'gzip' : null);
      assert.match(String(res.headers.get('content-type')), /application\/json/);
      assert.equal(await res.text(), lan, 'the table the LAN gets');
    }
    const head = await fetch(at, { method: 'HEAD' });
    assert.deepEqual([head.status, await head.text()], [200, '']);
    assert.equal((await fetch(at, { headers: { 'if-none-match': String(head.headers.get('etag')) } })).status, 304);
    assert.equal((await fetch(at, { method: 'POST' })).status, 405);
  } finally { visitors.close(); }
});

test('the public port serves the catalog, the match table and nothing else, whoever asks', async () => {
  const visitors = createPublicApp({ matchTablePath: tablePath });
  await new Promise<void>(resolve => visitors.listen(0, '127.0.0.1', resolve));
  const at = `http://127.0.0.1:${(visitors.address() as AddressInfo).port}`;
  try {
    const home = await fetch(`${at}/`);
    const text = await home.text();
    assert.match(String(home.headers.get('content-type')), /text\/html/);
    assert.match(String(home.headers.get('content-security-policy')), /form-action 'self'/);
    for (const shown of [/Claude Opus 5/, /with editorial direction/, /claude\.ai/, /models\.dev snapshot/, /rel="canonical" href="https:\/\/provenance\.majerus\.us\/"/]) assert.match(text, shown);
    for (const hidden of [/href="\/admin"/, /<script/, /method="post"/i]) assert.doesNotMatch(text, hidden);
    const filtered = await (await fetch(`${at}/?q=opus`)).text();
    assert.match(filtered, /rel="canonical" href="https:\/\/provenance\.majerus\.us\/\?q=opus"/);
    assert.doesNotMatch(filtered, /Composer 2\.5/);
    const names = (html: string) => [...html.matchAll(/<td><strong>(Claude (?:Opus|Sonnet|Fable|Haiku)[^<]*)<\/strong>/g)].map(m => m[1]);
    const current = names(text);
    assert.deepEqual(current.slice(0, 2).sort(), ['Claude Opus 5.6', 'Claude Sonnet 5.6'], 'newest releases come first');
    assert.ok(current.indexOf('Claude Opus 5.5') < current.indexOf('Claude Opus 5'));
    // Local entries stand with their company's other models, not after everything else.
    const every = [...text.matchAll(/<td><strong>([^<]*)<\/strong>/g)].map(m => m[1]);
    assert.ok(every.includes('Spark 2.0') && every.indexOf('Spark 2.0') < every.indexOf('Spark 1.3'), 'a local model leads its maker');
    assert.equal(every.indexOf('GLM 5.3 Highspeed'), every.indexOf('GLM 5.3') + 1, 'a local variant follows its model');
    assert.match(await (await fetch(`${at}/?q=composer`)).text(), /Composer 2\.5<\/strong> <span class="badge">Local<\/span><\/td>\s*<td><code>—<\/code><div class="s">Anysphere/);
    const retired = names(await (await fetch(`${at}/?models=retired`)).text());
    assert.deepEqual(retired, ['Claude Sonnet 4.5', 'Claude Sonnet 4']);
    assert.ok(retired.every(name => !current.includes(name)), 'retired models leave the current view');
    assert.match(await (await fetch(`${at}/?models=retired&q=no-such-model`)).text(), /No models match this search/);
    // A direct request from a private address, which the main port would treat as the LAN; and one with a token.
    for (const headers of [{}, { 'cf-ray': 'x' }, { 'cf-ray': 'x', 'cf-access-jwt-assertion': 'anything' }] as Record<string, string>[]) {
      const page = await fetch(`${at}/?q=opus`, { headers });
      assert.equal(page.status, 200);
      const html = await page.text();
      assert.match(html, /Claude Opus 5/);
      assert.doesNotMatch(html, /href="\/admin"/);
      assert.equal((await fetch(`${at}/favicon.svg`, { headers })).status, 200);
      assert.equal(await (await fetch(`${at}/`, { method: 'HEAD', headers })).text(), '');
      for (const path of ['/admin', '/mcp', '/health', '/api/health', '/api/overlay', '/api/sightings', '/api/match-table', '/api/stamps', '/elements/provenance-editor.js'])
        assert.equal((await fetch(`${at}${path}`, { headers })).status, 404, path);
      for (const path of ['/mcp', '/api/stamp', '/api/overlay', '/api/follow/tick'])
        assert.equal((await fetch(`${at}${path}`, { method: 'POST', headers })).status, 404, path);
      assert.equal((await fetch(`${at}/`, { method: 'POST', headers })).status, 405);
    }
  } finally {
    visitors.close();
  }
});

test('the service hostname still requires Access, including its root', async () => {
  const mcp = { host: 'provenance-mcp.majerus.us', 'cf-ray': 'x' };
  assert.equal((await raw('GET', '/', mcp)).status, 401);
  assert.equal((await raw('GET', '/mcp', mcp)).status, 401);
  assert.equal((await raw('GET', '/admin', mcp)).status, 401);
});

test('the catalog on the LAN links to the editor', async () => {
  const html = await (await fetch(`${base}/`)).text();
  assert.match(html, /href="\/admin"/);
  assert.match(html, /Composer 2\.5/);
  assert.match(html, /Cursor/);
});

test('Access assertion is reduced to claim names and client claims, never the user', () => {
  const payload = { aud: ['tag'], azp: 'oauth-client-1', email: 'someone@example.org', sub: 'user-uuid',
    country: 'US', type: 'app', identity_nonce: 'n', iss: 'https://team.cloudflareaccess.com' };
  const token = ['e30', Buffer.from(JSON.stringify(payload)).toString('base64url'), 'sig'].join('.');
  const described = describeAccessAssertion(token);
  assert.deepEqual(described?.claimNames, Object.keys(payload).sort());
  assert.deepEqual(described?.claims, { aud: ['tag'], azp: 'oauth-client-1', type: 'app', iss: 'https://team.cloudflareaccess.com' });
  assert.ok(!JSON.stringify(described).includes('someone@example.org'));
  assert.ok(!JSON.stringify(described).includes('user-uuid'));
  const withOauth = describeAccessAssertion(['e30', Buffer.from(JSON.stringify({
    sub: 'u', oauth: { client_id: 'c-123', client_name: 'Claude', client_redirect_uri: 'https://claude.ai/cb', user_email: 'someone@example.org' },
  })).toString('base64url'), 's'].join('.'));
  assert.deepEqual(withOauth?.claims.oauth, { keys: ['client_id', 'client_name', 'client_redirect_uri', 'user_email'], fields: { client_id: 'c-123', client_name: 'Claude', client_redirect_uri: 'https://claude.ai/cb' } });
  assert.ok(!JSON.stringify(withOauth).includes('someone@example.org'));
  assert.equal(describeAccessAssertion(undefined), null);
  assert.equal(describeAccessAssertion('not-a-jwt'), null);
});

test('limiter caps writes per name and new names per window', () => {
  const limiter = new SightingLimiter(2, 1, 1000);
  assert.equal(limiter.allow('a', true, 0), true);
  assert.equal(limiter.allow('a', false, 1), true);
  assert.equal(limiter.allow('a', false, 2), false);
  assert.equal(limiter.allow('b', true, 3), false);
  assert.equal(limiter.allow('b', true, 2000), true);
});

test('a relayed stdio probe is stored with its relay, keeping keys but never values', async () => {
  const res = await fetch(`${base}/api/probes`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      transport: 'stdio', via: 'concept-clusters',
      probe: {
        capturedAt: new Date().toISOString(), label: 'codex-stdio',
        client: { name: 'Stdio Host', title: null, version: '3.0', secret: 'x' },
        metaKeys: ['vendor.turn', 'progressToken'], perRequestClientInfo: null,
        userAgent: null, protocolVersion: '2025-11-25',
        access: { claimNames: ['sub'], claims: { aud: 'forged' } }, extra: 'secret-relay-value',
      },
    }),
  });
  assert.equal(res.status, 201);
  const stored = (await store.listProbes(1))[0];
  assert.equal(stored.via, 'concept-clusters');
  assert.equal(stored.transport, 'stdio');
  assert.deepEqual(stored.client, { name: 'Stdio Host', title: null, version: '3.0' });
  assert.deepEqual(stored.metaKeys, ['vendor.turn']);
  assert.equal(stored.access, null);
  assert.ok(!JSON.stringify(stored).includes('secret'));
  assert.deepEqual((await store.getSighting('stdio host'))?.sources, ['probe']);

  for (const body of [{}, { probe: {}, via: '' }, { probe: {}, via: 'cc', transport: 'carrier-pigeon' }]) {
    const bad = await fetch(`${base}/api/probes`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    assert.equal(bad.status, 400);
  }
});
