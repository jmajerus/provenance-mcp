import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Table, type ClientFingerprint, type MatchTable } from '../src/rules/table.js';
import { editorView, type EditOptions } from '../src/rules/edit.js';
import type { Provenance } from '../src/rules/collaboration.js';
import { NO_PREVIEW, memoryKey, renderEditor, renderFacts, renderUnavailable } from '../src/elements/provenance-editor.js';
import { createApp } from '../src/server.js';
import { pgliteDb } from '../src/db.js';
import { Store } from '../src/store.js';
import { Follower, readClientsFile } from '../src/follow.js';

const tablePath = fileURLToPath(new URL('../tables/match-table.json', import.meta.url));
const clientsFile = fileURLToPath(new URL('../data/clients.json', import.meta.url));
const clientSeed = JSON.parse(readFileSync(clientsFile, 'utf8')) as { clients: ClientFingerprint[] };
const fileRules = readClientsFile(clientsFile);
const table = new Table({ ...(JSON.parse(readFileSync(tablePath, 'utf8')) as MatchTable), clients: fileRules.clients });
const CC: EditOptions = { authorName: 'Jane Editor', modelForm: 'label', mixedDefault: 'aiPrimary', suffixes: true, collapseFamilies: true,
  offers: { claude: ['Claude Opus 5', 'Claude Sonnet 5'], cursor: ['Grok 4.6'] } };
const view = (p: Provenance | null, o: EditOptions = CC) => editorView(table, p, o);

test('the editor draws the view: lines, rows, your part, credited as, reviewer', () => {
  const html = renderEditor(view({ collaboration: 'ai', contributors: ['Claude (Opus 5)', { name: 'Cursor', reasoning: 'high' }] }));
  assert.match(html, /<span class="label">current:<\/span> ai: Claude \(Opus 5\) \(generative\); Cursor \(High\) \(generative\)/);
  assert.match(html, /byline \(derived\):<\/span> Drafted with Claude \(Opus 5\) and Cursor \(High\)/);
  assert.match(html, /data-key="claude \(opus 5\)" data-memory="claude"/);
  assert.match(html, /<option value="Claude Opus 5" selected>Claude Opus 5<\/option>/, 'the row\'s model is its picker label');
  assert.doesNotMatch(html, /not in list/);
  assert.match(renderEditor(view({ collaboration: 'ai', contributors: ['Cursor (Grok 9 Preview)'] })),
    /<option value="Grok 9 Preview" selected>Grok 9 Preview \(not in list\)<\/option>/, 'a model the picker lacks stays visible');
  assert.match(html, /data-field="system" value="claude-code" data-root="claude">/, 'Claude rows can say Claude Code');
  assert.doesNotMatch(html.split('data-key="cursor"')[1], /data-field="system"/, 'a client with no family has no member control');
  assert.match(html, /<option value="high" selected>High<\/option>/);
  assert.match(html, /<option value="ai" selected>None: Drafted with …<\/option>/);
  assert.doesNotMatch(html, /\(not set\)<\/option><option value="human"/, 'a chosen part has no unset choice');
  assert.match(html, /credited as:<\/span> Jane Editor/);
  assert.match(html, /data-add>/, 'an add row');
  assert.match(html, /<div class="field" data-reviewer>/);
});

test('unset, someone else\'s part, you as reviewer, and no name', () => {
  assert.match(renderEditor(view(null)), /<option value="" selected>\(not set\)<\/option>/);
  const others = renderEditor(view({ collaboration: 'humanPrimary', contributors: ['Claude', 'Pat Other'] }));
  assert.match(others, /<option value="" selected>\(unchanged: credits someone else\)<\/option>/);
  assert.match(renderEditor(view({ collaboration: 'ai', contributors: ['Claude'], reviewedBy: 'Jane Editor' })), /data-reviewer hidden/);
  const nameless = renderEditor(view({ collaboration: 'ai', contributors: ['Claude'] }, { ...CC, authorName: null }),
    { noNameMessage: 'Set AUTHORING_AUTHOR_NAME.' });
  assert.match(nameless, /<span class="meta">Set AUTHORING_AUTHOR_NAME\.<\/span>/);
});

test('every agent row and every person other than you can be removed', () => {
  const html = renderEditor(view({ collaboration: 'humanPrimary', contributors: ['Claude', 'Jane Editor', 'Pat Other'] }));
  assert.match(html, /data-key="claude"[^]*?aria-label="Remove Claude">remove<\/button>/);
  assert.match(html, /data-person data-key="pat other">\s*<span class="host person">Pat Other<\/span><span class="meta">person<\/span>/);
  assert.match(html, /aria-label="Remove Pat Other"/);
  assert.doesNotMatch(html, /data-key="jane editor"/, 'you are your part, not a row');
  assert.doesNotMatch(html.split('data-add>')[1], /data-remove/, 'the add row has nothing to remove');
});

test('an unnamed agent is named on its own row, and no add row competes with it', () => {
  const html = renderEditor(view({ collaboration: 'ai', contributors: [{ name: 'generative assistance', kind: 'generative' }] }));
  assert.match(html, /data-field="identify"><option value="">generative assistance \(not identified\)<\/option>/);
  assert.doesNotMatch(html, /data-add>/);
});

test('names are escaped, and the facts mark a preview or a refusal', () => {
  assert.match(renderEditor(view({ collaboration: 'human', contributors: ['<b>Jane</b>'] })), /&lt;b&gt;Jane&lt;\/b&gt;/);
  assert.match(renderFacts({ creditLine: 'B', summary: 'S' }, { preview: true }), /current \(preview, unsaved\):.*byline \(derived; preview, unsaved\)/);
  assert.match(renderFacts({ creditLine: 'B' }, { error: 'No.' }), /role="alert"><span class="label">not saved as asked:<\/span> No\./);
  assert.match(renderFacts({ creditLine: 'B' }, { note: NO_PREVIEW }), /role="status">No preview: the provenance service didn&#39;t answer/);
  assert.match(renderUnavailable(), /data-unavailable>The provenance service didn&#39;t answer.*<slot name="unavailable"><\/slot>\s*<slot name="notes"><\/slot>/s);
  assert.match(renderUnavailable('Down; byline below.'), /data-unavailable>Down; byline below\.<\/p>/);
  assert.equal(memoryKey({ system: { slug: 'claude-code' }, family: [{ slug: 'claude' }, { slug: 'claude-code' }] }), 'claude');
  assert.equal(memoryKey({ system: { slug: 'cursor' }, family: [] }), 'cursor');
});

let store: Store;
let server: Server;
let base: string;

before(async () => {
  store = await Store.open(await pgliteDb());
  await store.seedClientRules(clientSeed.clients);
  const runtimeTablePath = join(mkdtempSync(join(tmpdir(), 'element-')), 'runtime.json');
  const follower = new Follower({ store, baseUrl: 'http://127.0.0.1:1', baseTablePath: tablePath, runtimeTablePath });
  await follower.start(false);
  server = createApp({ store, access: { lanHosts: [] }, matchTablePath: runtimeTablePath, follower, clientsFilePath: clientsFile });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => { server.close(); await store.close(); });

test('GET /elements/provenance-editor.js serves the element as it is', async () => {
  const res = await fetch(`${base}/elements/provenance-editor.js`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'text/javascript; charset=utf-8');
  assert.equal(await res.text(), readFileSync(fileURLToPath(new URL('../src/elements/provenance-editor.js', import.meta.url)), 'utf8'));
});
