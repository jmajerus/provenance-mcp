import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createApp } from '../src/server.js';
import { pgliteDb } from '../src/db.js';
import { Store } from '../src/store.js';
import { Follower, readClientsFile } from '../src/follow.js';
import { Table, type ClientFingerprint, type MatchTable } from '../src/rules/table.js';
import { identify, systemByName } from '../src/rules/identify.js';
import { unsafePattern } from '../src/client-rules.js';

const baseTablePath = fileURLToPath(new URL('../tables/match-table.json', import.meta.url));
const clientsFile = fileURLToPath(new URL('../data/clients.json', import.meta.url));
const seed = JSON.parse(readFileSync(clientsFile, 'utf8')) as { clients: ClientFingerprint[] };
const baseTable = JSON.parse(readFileSync(baseTablePath, 'utf8')) as MatchTable;
const fileRules = readClientsFile(clientsFile);
const table = new Table({ ...baseTable, clients: fileRules.clients, infrastructure: fileRules.infrastructure });
let store: Store; let server: Server; let base: string; let runtimeTablePath: string;

before(async () => {
  store = await Store.open(await pgliteDb());
  await store.seedClientRules(seed.clients);
  runtimeTablePath = join(mkdtempSync(join(tmpdir(), 'clients-')), 'runtime.json');
  const follower = new Follower({ store, baseUrl: 'http://127.0.0.1:1', baseTablePath, runtimeTablePath });
  await follower.start(false);
  server = createApp({ store, access: { lanHosts: [] }, matchTablePath: runtimeTablePath, follower, clientsFilePath: clientsFile });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => { server.close(); await store.close(); });

const call = (method: string, path: string, body?: unknown) =>
  fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
const served = () => JSON.parse(readFileSync(runtimeTablePath, 'utf8')) as MatchTable;

test('a client named by a system slug or label identifies it without a rule', () => {
  assert.equal(systemByName(table, 'perplexity'), 'perplexity');
  assert.equal(systemByName(table, '  GROK '), 'grok', 'labels count, after N()');
  assert.equal(systemByName(table, 'Continue.dev'), undefined, 'alternative labels are written names, not client ids');
  const byName = identify(table, { clientInfo: { name: 'perplexity' } });
  assert.deepEqual([byName.system, byName.via], ['perplexity', 'systemName']);
  const vscodeAgent = identify(table, { clientInfo: { name: 'vscode-agent-host', version: '1.148.0' } });
  assert.deepEqual([vscodeAgent.matched, vscodeAgent.system, vscodeAgent.via], ['copilot', 'copilot', 'clientInfo']);
  const ruled = identify(table, { clientInfo: { name: 'claude-code' } });
  assert.deepEqual([ruled.matched, ruled.system, ruled.via], ['claude-code', 'claude', 'clientInfo'], 'a table rule outranks the name');
  const reviewed = identify(table, { clientInfo: { name: 'perplexity' } }, new Map([['perplexity', 'grok']]));
  assert.equal(reviewed.system, 'grok', 'a reviewer decision outranks the name');
  const agent = identify(table, { clientInfo: { name: 'perplexity' }, userAgent: 'Claude-User' });
  assert.equal(agent.system, 'perplexity', 'the name outranks a user-agent-only fallback');
});

test('a sighting named by a slug is classified known', async () => {
  await call('POST', '/api/sightings', { name: 'perplexity', version: '1.0' });
  const s = await store.getSighting('perplexity');
  assert.deepEqual([s?.status, s?.system], ['known', 'perplexity']);
});

test('the served table takes its client rules from the database', async () => {
  const t = served();
  assert.equal(t.clients?.length, seed.clients.length);
  assert.ok(t.clients?.every(r => !('note' in r)), 'notes are not served');
  assert.deepEqual(t.sources.clients, { revision: 1, source: 'service' });
  const r = await (await call('GET', '/api/clients')).json() as { seeded: boolean; entries: { rule: ClientFingerprint }[]; infrastructure: unknown[] };
  assert.equal(r.seeded, true);
  assert.equal(r.entries[0].rule.system, seed.clients[0].system);
  assert.ok(r.entries[0].rule.note, 'notes are kept in the database');
  assert.equal(r.infrastructure.length, 1);
});

test('a new rule takes effect at once, moves, and is removed', async () => {
  await call('POST', '/api/sightings', { name: 'weird-agent' });
  assert.equal((await store.getSighting('weird-agent'))?.status, 'unreviewed');
  const res = await call('POST', '/api/clients', { system: 'grok', nameEquals: ['weird-agent', 'weird-agent', ' '], note: 'test' });
  assert.equal(res.status, 201);
  const { entry, revision, reclassified } = await res.json() as { entry: { id: number; position: number; rule: ClientFingerprint }; revision: number; reclassified: number };
  assert.deepEqual(entry.rule, { system: 'grok', nameEquals: ['weird-agent'], note: 'test' });
  assert.equal(entry.position, seed.clients.length, 'appended by default');
  assert.equal(revision, 2);
  assert.ok(reclassified >= 1);
  assert.deepEqual([(await store.getSighting('weird-agent'))?.status, (await store.getSighting('weird-agent'))?.system], ['known', 'grok']);
  assert.ok(served().clients?.some(r => r.nameEquals?.includes('weird-agent')));

  const moved = await call('PUT', `/api/clients/${entry.id}`, { moveOnly: true, position: 0 });
  assert.equal(moved.status, 200);
  const list = await (await call('GET', '/api/clients')).json() as { entries: { id: number; position: number }[] };
  assert.deepEqual([list.entries[0].id, list.entries[0].position], [entry.id, 0]);
  assert.equal(list.entries.length, seed.clients.length + 1);
  assert.deepEqual(list.entries.map(e => e.position), list.entries.map((_, i) => i));

  const edited = await call('PUT', `/api/clients/${entry.id}`, { system: 'kimi', nameEquals: ['weird-agent'] });
  assert.equal(edited.status, 200);
  assert.equal((await store.getSighting('weird-agent'))?.system, 'kimi');
  assert.equal((await store.listClientRules())[0].id, entry.id, 'an edit without position keeps its place');

  assert.equal((await call('DELETE', `/api/clients/${entry.id}`)).status, 200);
  assert.equal((await call('DELETE', `/api/clients/${entry.id}`)).status, 404);
  assert.equal((await store.getSighting('weird-agent'))?.status, 'unreviewed', 'reclassified after delete');
});

test('client rule input is validated', async () => {
  assert.equal((await call('POST', '/api/clients', { nameEquals: ['x'] })).status, 400, 'system is required');
  assert.equal((await call('POST', '/api/clients', { system: 'nope', nameEquals: ['x'] })).status, 400);
  assert.equal((await call('POST', '/api/clients', { system: 'grok' })).status, 400, 'a matcher is required');
  assert.equal((await call('POST', '/api/clients', { system: 'grok', namePattern: '(' })).status, 400);
  for (const namePattern of ['(a+)+$', '(a|ab)*', '(a)\\1']) {
    const res = await call('POST', '/api/clients', { system: 'grok', namePattern });
    assert.equal(res.status, 400, namePattern);
    assert.match((await res.json() as { error: string }).error, /backtrack/);
  }
  assert.equal((await call('POST', '/api/clients', { system: 'grok', metaKeys: 'a,b' })).status, 400);
  assert.equal((await call('POST', '/api/clients', { system: 'grok', nameEquals: ['x'], creditAs: 'nope' })).status, 400);
  assert.equal((await call('POST', '/api/clients', { system: 'grok', nameEquals: ['x'], position: -1 })).status, 400);
  assert.equal((await call('PUT', '/api/clients/999999', { system: 'grok', nameEquals: ['x'] })).status, 404);
});

test('export writes clients.json with notes and the file\'s infrastructure', async () => {
  const res = await call('GET', '/api/clients/export');
  assert.match(res.headers.get('content-disposition') ?? '', /clients\.json/);
  const body = await res.json() as { note: string; clients: ClientFingerprint[]; infrastructure: { note?: string }[] };
  const file = JSON.parse(readFileSync(clientsFile, 'utf8')) as { note: string; infrastructure: unknown[] };
  assert.equal(body.note, file.note);
  assert.deepEqual(body.infrastructure, file.infrastructure);
  assert.deepEqual(body.clients, seed.clients, 'the seed round-trips');
});

test('a probe is paired with its check-in and drafts a rule', async () => {
  const client = new Client({ name: 'odd-cli', version: '0.9' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { 'user-agent': 'odd-cli/0.9 (linux)' } } }));
  await client.callTool({ name: 'probe_mcp_client', arguments: { label: 'grok' }, _meta: { 'ai.odd/sessionID': 's1', 'io.modelcontextprotocol/related': 'x' } });
  await client.close();
  type Suggestion = { checkIns: { name: string }[]; identifiesAs: { system: string | null }; infrastructure: string | null; draft: ClientFingerprint | null };
  const probes = (await (await call('GET', '/api/probes')).json() as { probes: { id: number; label: string; suggestion: Suggestion }[] }).probes;
  const p = probes.find(x => x.label === 'grok')!;
  assert.ok(Number.isInteger(p.id));
  assert.equal(p.suggestion.checkIns[0].name, 'odd-cli');
  assert.equal(p.suggestion.identifiesAs.system, null);
  assert.equal(p.suggestion.infrastructure, null);
  const draft = p.suggestion.draft!;
  assert.deepEqual([draft.system, draft.nameEquals, draft.metaKeys], ['grok', ['odd-cli'], ['ai.odd/sessionID']],
    'system guessed from the label; protocol meta keys dropped');
  assert.match(draft.note ?? '', /odd-cli\/0\.9/);
  assert.equal((await call('POST', '/api/clients', draft)).status, 201, 'the draft saves as is');
  const again = (await (await call('GET', '/api/probes')).json() as { probes: { label: string; suggestion: Suggestion }[] }).probes.find(x => x.label === 'grok')!;
  assert.equal(again.suggestion.identifiesAs.system, 'grok');
  assert.deepEqual([(await store.getSighting('odd-cli'))?.status, (await store.getSighting('odd-cli'))?.system], ['known', 'grok']);
});

test('a user agent never outranks the name, even inside a rule with other matchers', () => {
  const mixed = new Table({ ...table.t, clients: [{ system: 'grok', nameEquals: ['other'], userAgentEquals: ['Claude-User'] }, ...(table.t.clients ?? [])] });
  const byName = identify(mixed, { clientInfo: { name: 'perplexity' }, userAgent: 'Claude-User' });
  assert.deepEqual([byName.system, byName.via], ['perplexity', 'systemName']);
  const byAgent = identify(mixed, { clientInfo: { name: 'nobody-knows' }, userAgent: 'Claude-User' });
  assert.deepEqual([byAgent.system, byAgent.via], ['grok', 'userAgent'], 'the mixed rule still matches by user agent, last');
  const byOther = identify(mixed, { clientInfo: { name: 'other' } });
  assert.deepEqual([byOther.system, byOther.via], ['grok', 'clientInfo']);
});

test('drafts keep creditAs, and leave the system empty when nothing points to one', async () => {
  const at = new Date().toISOString();
  const probe = (label: string | null, userAgent: string) => store.recordProbe({ capturedAt: at, label, client: { name: null, title: null, version: null },
    metaKeys: [], perRequestClientInfo: null, userAgent, protocolVersion: null, access: null });
  await store.recordCheckIn({ name: 'claude-code', userAgent: 'cc-test-agent' });
  await probe('cc', 'cc-test-agent');
  await store.recordCheckIn({ name: 'nameless-thing', userAgent: 'nameless/1' });
  await probe(null, 'nameless/1');
  type P = { label: string | null; userAgent: string; suggestion: { draft: { system: string | null; creditAs?: string; nameEquals?: string[] } } };
  const probes = (await (await call('GET', '/api/probes')).json() as { probes: P[] }).probes;
  const cc = probes.find(p => p.userAgent === 'cc-test-agent')!.suggestion.draft;
  assert.deepEqual([cc.system, cc.creditAs], ['claude-code', 'claude']);
  const none = probes.find(p => p.userAgent === 'nameless/1')!.suggestion.draft;
  assert.deepEqual([none.system, none.nameEquals], [null, ['nameless-thing']]);
  assert.equal((await call('POST', '/api/clients', none)).status, 400, 'the reviewer must pick a system');
});

test('concurrent saves keep positions distinct', async () => {
  const before = (await store.listClientRules()).length;
  const saved = await Promise.all([1, 2, 3, 4].map(i => store.saveClientRule({ system: 'grok', nameEquals: [`race-${i}`] })));
  const rows = (await store.db.query<{ position: number }>('SELECT position FROM client_rules ORDER BY position')).rows.map(r => r.position);
  assert.deepEqual(rows, rows.map((_, i) => i), 'positions are 0..n-1 with no duplicates');
  assert.equal(rows.length, before + 4);
  for (const e of saved) await store.deleteClientRule(e.id);
});

test('seeded patterns pass the backtracking check', () => {
  for (const r of seed.clients) if (r.namePattern) assert.equal(unsafePattern(r.namePattern), null, r.namePattern);
  assert.equal(unsafePattern('[(+]+'), null, 'characters in a class are not groups');
  assert.equal(unsafePattern('^a\\(b\\)+$'), null, 'escaped parentheses are not groups');
  assert.equal(unsafePattern('(?:x*){2,}'), 'nested repeat');
});

test('a probe pairs only with check-ins from its own user agent, not a sighting\'s other agents', async () => {
  // The name checked in with agent A, then was stamped with agent B: a probe from B must not pair with it.
  await store.recordCheckIn({ name: 'two-agents', userAgent: 'agent-a/1' });
  await store.recordSighting({ name: 'two-agents', userAgent: 'agent-a/1' }, 'initialize');
  await store.recordSighting({ name: 'two-agents', userAgent: 'agent-b/1' }, 'stamp');
  await store.recordProbe({ capturedAt: new Date().toISOString(), label: null, client: { name: null, title: null, version: null },
    metaKeys: [], perRequestClientInfo: null, userAgent: 'agent-b/1', protocolVersion: null, access: null });
  type P = { userAgent: string; suggestion: { checkIns: { name: string }[] } };
  const probes = (await (await call('GET', '/api/probes')).json() as { probes: P[] }).probes;
  assert.deepEqual(probes.find(p => p.userAgent === 'agent-b/1')!.suggestion.checkIns, []);
  const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
  await store.recordCheckIn({ name: 'stale', userAgent: 'agent-c/1' }, old);
  assert.deepEqual(await store.checkInsNear('agent-c/1', new Date()), [], 'check-ins over an hour before the probe are not paired');
});

test('a probe preview uses the saved rule order and reports the winner without writing a rule', async () => {
  const userAgent = 'preview-agent/1';
  await store.recordCheckIn({ name: 'claude-code', userAgent });
  await store.recordProbe({ capturedAt: new Date().toISOString(), label: 'Preview', client: { name: null, title: null, version: null },
    metaKeys: [], perRequestClientInfo: null, userAgent, protocolVersion: null });
  const probeId = (await store.listProbes()).find(p => p.userAgent === userAgent)!.id;
  const before = await store.listClientRules();
  const draft = { probeId, system: 'grok', nameEquals: ['claude-code'] };
  const preview = async (position: number) => {
    const res = await call('POST', '/api/clients/preview', { ...draft, position });
    assert.equal(res.status, 200);
    return res.json();
  };
  const front = await preview(0);
  assert.deepEqual(front.current.winner, { position: 3, system: 'claude-code', draft: false });
  assert.equal(front.current.system, 'claude');
  assert.deepEqual(front.proposed.winner, { position: 1, system: 'grok', draft: true });
  assert.equal(front.proposed.system, 'grok');
  const end = await preview(before.length);
  assert.deepEqual(end.proposed, end.current, 'the earlier rule still wins');
  assert.deepEqual(await store.listClientRules(), before);
});
