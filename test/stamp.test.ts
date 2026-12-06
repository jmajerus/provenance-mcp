import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Table, type ClientFingerprint, type MatchTable } from '../src/rules/table.js';
import { identify } from '../src/rules/identify.js';
import { stamp } from '../src/rules/stamp.js';
import { createApp } from '../src/server.js';
import { pgliteDb } from '../src/db.js';
import { Store } from '../src/store.js';
import { Follower, readClientsFile } from '../src/follow.js';

const tablePath = fileURLToPath(new URL('../tables/match-table.json', import.meta.url));
const clientsFile = fileURLToPath(new URL('../data/clients.json', import.meta.url));
const overlayFile = fileURLToPath(new URL('../data/overlay.json', import.meta.url));
const clientSeed = JSON.parse(readFileSync(clientsFile, 'utf8')) as { clients: ClientFingerprint[] };
const overlaySeed = JSON.parse(readFileSync(overlayFile, 'utf8')) as { entries: { label: string; model: string | null; local?: boolean; systems?: string[] }[] };
const fileRules = readClientsFile(clientsFile);
const table = new Table({
  ...(JSON.parse(readFileSync(tablePath, 'utf8')) as MatchTable),
  clients: fileRules.clients,
  infrastructure: fileRules.infrastructure,
  overlay: overlaySeed.entries.map(e => ({ label: e.label, model: e.model, ...(e.local ? { local: true } : {}), ...(e.systems?.length ? { systems: e.systems } : {}) })),
});
const CLAUDE_AI = 'https://claude.ai/api/mcp/auth_callback';

test('Access-attested claude.ai redirect outranks clientInfo claude-code', () => {
  const id = identify(table, { clientInfo: { name: 'claude-code', title: 'Claude Code' }, userAgent: 'Claude-User',
    oauth: { redirectUri: CLAUDE_AI } });
  assert.deepEqual([id.matched, id.system, id.via, id.clientName], ['claude', 'claude', 'redirectUri', 'claude-code']);
});

test('claude-code clientInfo credits Claude (Claude-family rule)', () => {
  const id = identify(table, { clientInfo: { name: 'claude-code' } });
  assert.deepEqual([id.matched, id.system, id.via], ['claude-code', 'claude', 'clientInfo']);
});

test('fingerprints: Copilot by meta keys, Claude web by user agent, unknown stays unidentified', () => {
  assert.equal(identify(table, { metaKeys: ['vscode.conversationId'] }).system, 'copilot');
  assert.deepEqual([identify(table, { userAgent: 'Claude-User' }).system, identify(table, { userAgent: 'Claude-User' }).via], ['claude', 'userAgent']);
  const unknown = identify(table, { clientInfo: { name: 'mystery-agent' } });
  assert.deepEqual([unknown.system, unknown.clientName], [null, 'mystery-agent']);
});

test('observed model beats a declared one', () => {
  const id = identify(table, { clientInfo: { name: 'codex-mcp-client', model: 'declared-model' },
    meta: { 'x-codex-turn-metadata': { model: 'gpt-6-sol', reasoning_effort: 'high' } } });
  assert.deepEqual([id.model, id.modelSource, id.reasoning], ['gpt-6-sol', 'observed', 'high']);
  const declared = identify(table, { clientInfo: { name: 'cursor-vscode', model: 'grok-4.7' } });
  assert.deepEqual([declared.model, declared.modelSource], ['grok-4.7', 'declared']);
});

test('Muse contributor name carries model and reasoning', () => {
  const r = stamp(table, { frame: { clientInfo: { name: 'muse-spark-1.3-contributor · high' } }, creditWorthy: true });
  assert.deepEqual(r.provenance.contributors, [{ name: 'Muse Code', model: 'meta/muse-spark-1.3', reasoning: 'high' }]);
});

test('credit-worthy stamp adds the system with its models.dev id and reconciles collaboration', () => {
  const frame = { clientInfo: { name: 'codex-mcp-client' }, meta: { 'x-codex-turn-metadata': { model: 'gpt-6-sol' } } };
  const r = stamp(table, { frame, provenance: { collaboration: 'human', contributors: ['John Majerus'] }, creditWorthy: true });
  assert.deepEqual(r.provenance, { collaboration: 'humanPrimary', contributors: ['John Majerus', { name: 'Codex', model: 'openai/gpt-6-sol' }] });
  assert.equal(r.creditLine, 'By Codex (GPT-6 Sol), with editorial direction by John Majerus');
  const cc = stamp(table, { frame, provenance: { contributors: ['John Majerus'] }, creditWorthy: true, mixedDefault: 'aiPrimary' });
  assert.equal(cc.provenance.collaboration, 'aiPrimary');
  assert.equal(cc.creditLine, 'Drafted with Codex (GPT-6 Sol); edited by John Majerus');
});

test('same system updates in place; a stamp without a model preserves the stored one', () => {
  const prov = { collaboration: 'ai', contributors: ['Codex (GPT-5.6 Sol)'] };
  const withModel = stamp(table, { frame: { clientInfo: { name: 'codex-mcp-client' },
    meta: { 'x-codex-turn-metadata': { model: 'gpt-6-sol' } } }, provenance: prov, creditWorthy: true });
  assert.deepEqual(withModel.provenance.contributors, [{ name: 'Codex', model: 'openai/gpt-6-sol' }]);
  const without = stamp(table, { frame: { clientInfo: { name: 'codex-mcp-client' } }, provenance: prov, creditWorthy: true });
  assert.equal(without.changed, false);
  assert.deepEqual(without.provenance, prov);
});

test('not credit-worthy changes nothing', () => {
  const prov = { collaboration: 'human', contributors: ['Jane Doe'] };
  const r = stamp(table, { frame: { clientInfo: { name: 'cursor-vscode' } }, provenance: prov, creditWorthy: false });
  assert.equal(r.changed, false);
  assert.deepEqual(r.provenance, prov);
  assert.equal(r.client.system, 'cursor');
});

test('unidentified client gets the unnamed contributor only when nothing generative is on record', () => {
  const first = stamp(table, { frame: { clientInfo: { name: 'mystery-agent' } }, provenance: null, creditWorthy: true });
  assert.deepEqual(first.provenance, { contributors: [{ name: 'generative assistance', kind: 'generative' }], collaboration: 'ai' });
  assert.equal(first.creditLine, 'Drafted with generative assistance');
  const named = stamp(table, { frame: { clientInfo: { name: 'mystery-agent' } },
    provenance: { collaboration: 'ai', contributors: ['Cursor'] }, creditWorthy: true });
  assert.equal(named.changed, false);
});

test('Claude rows belong to the editor', () => {
  const claudeCode = { collaboration: 'ai', contributors: ['Claude Code'] };
  const noModel = stamp(table, { frame: { clientInfo: { name: 'claude-code' } }, provenance: claudeCode, creditWorthy: true });
  assert.equal(noModel.changed, false);
  const newModel = stamp(table, { frame: { clientInfo: { name: 'claude-code', model: 'anthropic/claude-opus-5-5' } },
    provenance: claudeCode, creditWorthy: true });
  assert.deepEqual(newModel.provenance.contributors, ['Claude Code', { name: 'Claude Code', model: 'anthropic/claude-opus-5-5' }]);
  const same = stamp(table, { frame: { oauth: { redirectUri: CLAUDE_AI }, clientInfo: { model: 'claude-opus-5-5' } },
    provenance: { collaboration: 'ai', contributors: [{ name: 'Claude', model: 'anthropic/claude-opus-5-5' }] }, creditWorthy: true });
  assert.equal(same.changed, false);
  const fresh = stamp(table, { frame: { oauth: { redirectUri: CLAUDE_AI } }, provenance: { contributors: ['John Majerus'] }, creditWorthy: true });
  assert.deepEqual(fresh.provenance.contributors, ['John Majerus', 'Claude']);
});

test('label form stores models the way Concept Clusters does', () => {
  const codex = { clientInfo: { name: 'codex-mcp-client' }, meta: { 'x-codex-turn-metadata': { model: 'gpt-6-sol' } } };
  const added = stamp(table, { frame: codex, provenance: { contributors: ['John Majerus'] }, creditWorthy: true, modelForm: 'label', mixedDefault: 'aiPrimary' });
  assert.deepEqual(added.provenance.contributors, ['John Majerus', 'Codex (GPT-6 Sol)']);
  const updated = stamp(table, { frame: codex, provenance: { collaboration: 'ai', contributors: ['Codex (GPT-5.6 Sol)'] }, creditWorthy: true, modelForm: 'label' });
  assert.deepEqual(updated.provenance.contributors, ['Codex (GPT-6 Sol)']);
  const again = stamp(table, { frame: codex, provenance: updated.provenance, creditWorthy: true, modelForm: 'label' });
  assert.equal(again.changed, false);
  const claude = { clientInfo: { name: 'claude-code', model: 'claude-opus-5-5' } };
  const cc = stamp(table, { frame: claude, provenance: { collaboration: 'ai', contributors: ['Claude Code'] }, creditWorthy: true, modelForm: 'label' });
  assert.deepEqual(cc.provenance.contributors, ['Claude Code', 'Claude Code (Opus 5.5)']);
  assert.equal(stamp(table, { frame: claude, provenance: cc.provenance, creditWorthy: true, modelForm: 'label' }).changed, false);
  const web = stamp(table, { frame: { oauth: { redirectUri: CLAUDE_AI }, clientInfo: { model: 'claude-opus-5-5' } },
    provenance: { contributors: ['John Majerus'] }, creditWorthy: true, modelForm: 'label' });
  assert.deepEqual(web.provenance.contributors, ['John Majerus', 'Claude (Opus 5.5)']);
  assert.equal(stamp(table, { frame: { oauth: { redirectUri: CLAUDE_AI }, clientInfo: { model: 'claude-opus-5-5' } },
    provenance: web.provenance, creditWorthy: true, modelForm: 'label' }).changed, false);
});

let store: Store; let server: Server; let base: string;
before(async () => {
  store = await Store.open(await pgliteDb());
  await store.seedClientRules(clientSeed.clients);
  const runtimeTablePath = join(mkdtempSync(join(tmpdir(), 'stamp-')), 'runtime.json');
  const follower = new Follower({ store, baseUrl: 'http://127.0.0.1:1', baseTablePath: tablePath, runtimeTablePath });
  await follower.start(false);
  server = createApp({ store, access: { lanHosts: [] }, matchTablePath: runtimeTablePath, follower, clientsFilePath: clientsFile });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => { server.close(); await store.close(); });

const post = (body: unknown) => fetch(`${base}/api/stamp`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

test('POST /api/stamp returns the stamp, logs it, and stores nothing about the user', async () => {
  const res = await post({ app: 'concept-clusters', tool: 'save_puzzle_draft', creditWorthy: true,
    frame: { clientInfo: { name: 'claude-code' }, userAgent: 'Claude-User', oauth: { redirectUri: CLAUDE_AI },
      email: 'someone@example.org', accessSubject: 'secret-sub', meta: { 'com.anthropic/session': 'secret-session' } },
    provenance: { contributors: ['John Majerus'] } });
  assert.equal(res.status, 200);
  const r = await res.json() as { client: { system: string; via: string }; provenance: { contributors: unknown[] }; creditLine: string };
  assert.deepEqual([r.client.system, r.client.via], ['claude', 'redirectUri']);
  assert.equal(r.creditLine, 'By Claude, with editorial direction by John Majerus');
  const logged = (await store.listStamps(1, 'concept-clusters'))[0];
  assert.equal(logged.tool, 'save_puzzle_draft');
  const dump = JSON.stringify((await store.listStamps()));
  for (const secret of ['someone@example.org', 'secret-sub', 'secret-session', 'John Majerus']) assert.ok(!dump.includes(secret), secret);
});

test('unidentified stamps feed the sightings queue', async () => {
  const res = await post({ app: 'test-app', creditWorthy: true, frame: { clientInfo: { name: 'Brand New Agent', version: '0.1' } } });
  assert.equal(res.status, 200);
  const s = (await store.getSighting('brand new agent'));
  assert.ok(s);
  assert.deepEqual(s.sources, ['stamp']);
});

test('POST /api/stamp validates its input', async () => {
  assert.equal((await post({ creditWorthy: true, frame: {} })).status, 400);
  assert.equal((await post({ app: 'x', frame: {} })).status, 400);
  assert.equal((await post({ app: 'x', creditWorthy: true, frame: {}, mixedDefault: 'mostly' })).status, 400);
  assert.equal((await post({ app: 'x', creditWorthy: true, frame: {}, provenance: ['a'] })).status, 400);
  assert.equal((await post({ app: 'x', creditWorthy: true, frame: {}, modelForm: 'slug' })).status, 400);
});

test('Qwen Code and DeepSeek Harness client names (from their source)', () => {
  assert.equal(identify(table, { clientInfo: { name: 'qwen-cli-mcp-client-corpus' } }).system, 'qwen-code');
  assert.equal(identify(table, { clientInfo: { name: 'qwen-code-mcp-client' } }).system, 'qwen-code');
  assert.equal(identify(table, { clientInfo: { name: 'dsh-mcp-client' } }).system, 'deepseek-harness');
  assert.equal(identify(table, { clientInfo: { name: 'deepseek-cli' } }).system, null, 'deepseek-cli is an unrelated tool');
  const r = stamp(table, { frame: { clientInfo: { name: 'dsh-mcp-client' } }, provenance: null, creditWorthy: true });
  assert.deepEqual(r.provenance.contributors, ['DeepSeek Harness']);
});

test('vocabulary v710: Grok and Perplexity are systems; provider names and alt labels never are', async () => {
  const { resolve } = await import('../src/rules/resolve.js');
  assert.equal(resolve(table, 'Grok').system.slug, 'grok');
  assert.equal(resolve(table, 'Perplexity').system.slug, 'perplexity', 'the depth-1 system, not the provider');
  assert.deepEqual(resolve(table, 'Perplexity AI').warnings, ['providerNotContributor']);
  assert.deepEqual(resolve(table, 'SpaceX Super Intelligence').warnings, ['providerNotContributor']);
  const cursorGrok = resolve(table, 'Cursor (Grok 4.7)');
  assert.deepEqual([cursorGrok.system.slug, cursorGrok.model.id], ['cursor', 'xai/grok-4.7'], 'Grok as a model under Cursor is unchanged');
  assert.deepEqual(table.systemsBySlug.get('copilot')?.sets, ['agent-harnesses', 'chat-assistants']);
});

test('vocabulary v717: Cline by client name; Copilot CLI and Kimi by written name only', async () => {
  const { resolve } = await import('../src/rules/resolve.js');
  assert.equal(identify(table, { clientInfo: { name: 'Cline', version: '3.40.0' } }).system, 'cline');
  assert.equal(resolve(table, 'GitHub Copilot CLI').system.slug, 'copilot-cli');
  assert.equal(resolve(table, 'Copilot CLI').system.slug, 'copilot-cli');
  assert.equal(resolve(table, 'Kimi').system.slug, 'kimi');
  assert.equal(identify(table, { clientInfo: { name: 'kimi-code' } }).system, null, 'Kimi Code CLI is not kimi');
});

test('changed: false returns the provenance exactly as sent', () => {
  const prov = { collaboration: 'ai', contributors: ['Cursor'], reviewedBy: 'Jane' };
  const r = stamp(table, { frame: { clientInfo: { name: 'cursor-vscode' } }, provenance: prov, creditWorthy: true });
  assert.equal(r.changed, false);
  assert.equal(r.provenance, prov, 'the same object, untouched');
  const none = stamp(table, { frame: {}, provenance: null, creditWorthy: false });
  assert.deepEqual([none.changed, none.provenance], [false, {}]);
});

test('POST /api/identify names the client without a stamp row; unknown names still become sightings', async () => {
  const before = (await store.listStamps(1000)).length;
  const res = await fetch(`${base}/api/identify`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ frame: { oauth: { redirectUri: CLAUDE_AI }, clientInfo: { name: 'claude-code' } } }) });
  const body = await res.json() as { client: { system: string; via: string; label: string | null } };
  assert.deepEqual([res.status, body.client.system, body.client.via, body.client.label], [200, 'claude', 'redirectUri', 'Claude']);
  const unknown = await (await fetch(`${base}/api/identify`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ frame: { clientInfo: { name: 'Reviewer Bot' } } }) })).json() as { client: { system: null; label: null } };
  assert.deepEqual([unknown.client.system, unknown.client.label], [null, null]);
  assert.equal((await store.listStamps(1000)).length, before, 'no stamp rows');
  assert.ok((await store.getSighting('reviewer bot')));
});

test('vocabulary v726: Continue, OpenClaw and Hermes Agent client names (from source)', async () => {
  const { resolve } = await import('../src/rules/resolve.js');
  for (const [name, slug] of [['continue-client', 'continue'], ['continue-cli-client', 'continue'],
    ['openclaw-node-host', 'openclaw'], ['hermes-agent', 'hermes-agent']]) {
    assert.equal(identify(table, { clientInfo: { name } }).system, slug, name);
  }
  assert.equal(resolve(table, 'Continue.dev').system.slug, 'continue');
  assert.equal(resolve(table, 'Hermes').system.slug, null, 'Hermes alone is a model family, not the agent');
});

test('vocabulary v732: Antigravity and agy are unbound Google systems', async () => {
  const { resolve } = await import('../src/rules/resolve.js');
  assert.equal(resolve(table, 'agy').system.slug, 'antigravity-cli');
  assert.equal(resolve(table, 'Antigravity').system.slug, 'antigravity');
  assert.deepEqual(resolve(table, 'Google Antigravity (claude-opus-5-5)').warnings, [], 'not provider-bound');
  assert.deepEqual(resolve(table, 'Antigravity CLI (claude-opus-5-5)').warnings, []);
});

const credit = (body: unknown) => fetch(`${base}/api/credit`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

test('POST /api/credit renders the credit line with resolved contributors, warnings and errors', async () => {
  const res = await credit({ provenance: { collaboration: 'humanPrimary', reviewedBy: 'Jane Editor',
    contributors: ['John Majerus', 'Codex (gpt-6-sol)', { name: 'Gemini CLI', model: 'claude-opus-5-5' }] }, params: { authors: ['John Majerus'] } });
  assert.equal(res.status, 200);
  const r = await res.json() as { creditLine: string; contributors: { kind: string; bylineName: string | null; system: { slug: string } | null }[];
    warnings: { index: number; code: string }[]; errors: string[] };
  assert.equal(r.creditLine, 'By Codex (GPT-6 Sol) and Gemini CLI (Claude Opus 5.5), with editorial direction by John Majerus; reviewed by Jane Editor');
  assert.deepEqual(r.contributors.map(c => [c.kind, c.system?.slug ?? null, c.bylineName]),
    [['human', null, null], ['generative', 'codex', 'Codex (GPT-6 Sol)'], ['generative', 'gemini-cli', 'Gemini CLI (Claude Opus 5.5)']]);
  assert.deepEqual(r.warnings, [{ index: 2, code: 'modelMakerMismatch' }]);
  assert.deepEqual(r.errors, []);
});

test('POST /api/credit: params, errors and malformed input', async () => {
  const compact = await (await credit({ provenance: { contributors: ['John Majerus', 'Claude'] }, params: { preferred: 'compact' } })).json() as { creditLine: string };
  assert.equal(compact.creditLine, 'Claude; editor: John Majerus');
  const override = await (await credit({ provenance: { collaboration: 'ai', contributors: ['Claude'] }, params: { templates: { draftedOnly: 'Made with {hosts}' } } })).json() as { creditLine: string };
  assert.equal(override.creditLine, 'Made with Claude');
  const bad = await (await credit({ provenance: { collaboration: 'human', contributors: ['Claude', 42] }, params: { authors: ['Nobody'] } })).json() as { creditLine: string | null; errors: string[] };
  assert.equal(bad.creditLine, null, 'no line from malformed contributors');
  assert.deepEqual(bad.errors.sort(), ['authorNotContributor', 'contributorInvalid', 'humanWithGenerative'].sort());
  const empty = await (await credit({ provenance: { contributors: [] } })).json() as { creditLine: string | null; errors: string[] };
  assert.deepEqual([empty.creditLine, empty.errors], [null, ['contributorsEmpty']]);
  assert.equal((await credit({ provenance: {}, params: { preferred: 'nope' } })).status, 400);
  assert.equal((await credit({ provenance: {}, params: { maxLength: 5 } })).status, 400);
  assert.equal((await credit({ provenance: {}, params: { mixedDefault: 'mostly' } })).status, 400);
  assert.equal((await credit([])).status, 400);
});

test('storeKind: every row a stamp writes is an object with kind generative; rows it leaves alone stay as stored', () => {
  const frame = { clientInfo: { name: 'codex-mcp-client' }, meta: { 'x-codex-turn-metadata': { model: 'gpt-6-sol' } } };
  const prov = { collaboration: 'aiPrimary' as const, contributors: ['John Majerus', 'Cursor'] };
  const r = stamp(table, { frame, provenance: prov, creditWorthy: true, modelForm: 'label', mixedDefault: 'aiPrimary', storeKind: true });
  assert.deepEqual(r.provenance.contributors, ['John Majerus', 'Cursor', { name: 'Codex (GPT-6 Sol)', kind: 'generative' }]);
  // Updated in place with reasoning: still kinded. Restamped unchanged: left exactly as stored.
  const high = stamp(table, { frame: { ...frame, meta: { 'x-codex-turn-metadata': { model: 'gpt-6-sol', reasoning_effort: 'high' } } },
    provenance: { contributors: ['Codex (GPT-6 Sol)'] }, creditWorthy: true, modelForm: 'label', storeKind: true });
  assert.equal(JSON.stringify(high.provenance.contributors).includes('"kind":"generative"'), true);
  const same = stamp(table, { frame, provenance: r.provenance, creditWorthy: true, modelForm: 'label', mixedDefault: 'aiPrimary', storeKind: true });
  assert.equal(same.changed, false);
  // A model-less stamp still writes an object, not a bare "Claude".
  const bare = stamp(table, { frame: { clientInfo: { name: 'claude-code' } }, creditWorthy: true, storeKind: true });
  assert.deepEqual(bare.provenance.contributors, [{ name: 'Claude', kind: 'generative' }]);
  // Without storeKind, the compact form is as before.
  assert.deepEqual(stamp(table, { frame: { clientInfo: { name: 'claude-code' } }, creditWorthy: true }).provenance.contributors, ['Claude']);
});

test('POST /api/stamp takes storeKind and refuses one that is not a boolean', async () => {
  const body = { app: 'test-app', creditWorthy: true, frame: { clientInfo: { name: 'claude-code' } }, provenance: { contributors: ['John Majerus'] } };
  const r = await (await post({ ...body, storeKind: true })).json() as { provenance: { contributors: unknown[] } };
  assert.deepEqual(r.provenance.contributors, ['John Majerus', { name: 'Claude', kind: 'generative' }]);
  assert.equal((await post({ ...body, storeKind: 'yes' })).status, 400);
});
