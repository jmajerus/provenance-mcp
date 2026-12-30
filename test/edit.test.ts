import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Table, type ClientFingerprint, type MatchTable } from '../src/rules/table.js';
import { fields, resolve } from '../src/rules/resolve.js';
import { renderCreditLine } from '../src/rules/credit.js';
import { applyEdit, editorView, EditError, partOf, selectedModels, type EditFields, type EditOptions } from '../src/rules/edit.js';
import type { Provenance } from '../src/rules/collaboration.js';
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

// Concept Clusters' settings: models folded into names, mixed documents start as agent drafts,
// bylines show reasoning and switch and one Claude entry.
const CC: EditOptions = { authorName: 'Jane Editor', modelForm: 'label', mixedDefault: 'aiPrimary', suffixes: true, collapseFamilies: true };
const edit = (p: Provenance | null, f: EditFields, o: EditOptions = CC) => applyEdit(table, p, f, o).provenance;
const line = (p: Provenance, o: EditOptions = CC) => renderCreditLine(table, p, o);
const refused = (fn: () => unknown, code: string) => assert.throws(fn, (e: unknown) => e instanceof EditError && e.code === code);

/** What an editor posts back from its view, unchanged. */
function viewFields(p: Provenance, o: EditOptions = CC): EditFields {
  const v = editorView(table, p, o);
  return { part: v.part, reviewedBy: v.reviewedBy,
    rows: v.rows.map(r => ({ key: r.key, system: r.system?.slug, model: r.model, reasoning: r.reasoning, switch: r.switch })) };
}

const stamped: Provenance = { collaboration: 'ai', contributors: ['Claude'] };

test('saving the view unchanged changes nothing', () => {
  for (const p of [stamped,
    { collaboration: 'humanPrimary', contributors: ['Claude (Opus 5)', 'Jane Editor'], reviewedBy: 'Sam Reviewer' },
    { collaboration: 'aiPrimary', contributors: [{ name: 'Cursor (Grok 4.6)', reasoning: 'high', switch: 'fast' }, 'Pat Other'] },
    { collaboration: 'ai', contributors: ['Claude'], reviewedBy: 'Jane Editor' },
    { collaboration: 'ai', contributors: [{ name: 'generative assistance', kind: 'generative' }] }] as Provenance[]) {
    const r = applyEdit(table, p, viewFields(p), CC);
    assert.equal(r.changed, false, JSON.stringify(p));
    assert.deepEqual(r.provenance, p);
  }
});

test('only a model the credit did not have counts as selected', () => {
  const chosen = (p: Provenance, f: EditFields, o: EditOptions = CC) => selectedModels(table, p, edit(p, f, o)).map(s => [s.system, s.label, s.model]);
  const opus: Provenance = { collaboration: 'ai', contributors: ['Claude (Opus 5)'] };
  assert.deepEqual(chosen(opus, viewFields(opus)), [], 'saved unchanged');
  assert.deepEqual(chosen({ collaboration: 'ai', contributors: ['Claude (Claude Opus 5)'] }, {}, { ...CC, normalize: true }), [], 'only rewritten');
  const row = { key: 'claude (opus 5)' };
  assert.deepEqual(chosen(opus, { rows: [{ ...row, reasoning: 'high' }] }), []);
  assert.deepEqual(chosen(opus, { rows: [{ ...row, system: 'claude-code', model: 'Claude Opus 5' }] }), [], 'moved within the family');
  assert.deepEqual(chosen(opus, { rows: [{ ...row, model: '' }] }), [], 'cleared');
  assert.deepEqual(chosen(opus, { rows: [{ ...row, model: 'Claude Opus 5.5' }] }), [['claude', 'Claude Opus 5.5', 'anthropic/claude-opus-5-5']]);
  assert.deepEqual(chosen(opus, { add: { system: 'cursor', model: 'Composer 2.5' } }), [['cursor', 'Composer 2.5', null]], 'a local model');
  assert.deepEqual(chosen({ collaboration: 'ai', contributors: [{ name: 'generative assistance', kind: 'generative' }] },
    { identify: { system: 'claude', model: 'Claude Opus 5' } }), [['claude', 'Claude Opus 5', 'anthropic/claude-opus-5']]);
});

test('your part sets the mode and credits you by the name the app gives', () => {
  const directed = edit(stamped, { part: 'humanPrimary', rows: [{ key: 'claude', model: 'Claude Opus 5' }] });
  assert.deepEqual(directed, { collaboration: 'humanPrimary', contributors: ['Claude (Opus 5)', 'Jane Editor'] });
  assert.equal(line(directed), 'By Claude (Opus 5), with editorial direction by Jane Editor');
  assert.equal(line(edit(stamped, { part: 'aiPrimary' })), 'Drafted with Claude; edited by Jane Editor');
  const reviewed = edit(stamped, { part: 'reviewed', reviewedBy: 'Someone Else' });
  assert.deepEqual(reviewed, { collaboration: 'ai', contributors: ['Claude'], reviewedBy: 'Jane Editor' });
  assert.equal(partOf(table, reviewed, 'Jane Editor'), 'reviewed');
  assert.equal(editorView(table, reviewed, CC).reviewedBy, '', 'the reviewer box is for someone other than you');
  assert.equal(line(edit(stamped, { reviewedBy: '  Sam   Reviewer ' })), 'Drafted with Claude; reviewed by Sam Reviewer');
});

test('a part that names you needs a name, and the mode is never changed to one that fits', () => {
  const other: Provenance = { collaboration: 'humanPrimary', contributors: ['Claude', 'Pat Other'] };
  refused(() => edit(stamped, { part: 'humanPrimary' }, { ...CC, authorName: '' }), 'noAuthorName');
  refused(() => edit(other, { part: 'aiPrimary' }, { ...CC, authorName: null }), 'noAuthorName');
  refused(() => edit(stamped, { part: 'human' }), 'humanWithAgent');
  refused(() => edit(other, { part: 'ai' }), 'aiWithHuman');
  refused(() => edit({ contributors: ['Pat Other'] }, { part: 'humanPrimary' }), 'modeNeedsAgent');
  refused(() => edit(stamped, { part: 'nonsense' }), 'partInvalid');
  assert.equal(edit(stamped, { part: 'ai' }, { ...CC, authorName: '' }).collaboration, 'ai', '"None" names no one');
});

test('a part that names no contributor takes you off', () => {
  // Credited yourself by mistake: "None" undoes it.
  const mistaken = edit(stamped, { part: 'humanPrimary' });
  assert.deepEqual(edit(mistaken, { part: 'ai' }), stamped);
  assert.deepEqual(edit(mistaken, { part: 'reviewed' }), { ...stamped, reviewedBy: 'Jane Editor' });
  // Stored with a kind, or spelled differently, it is still you.
  assert.deepEqual(edit({ collaboration: 'aiPrimary', contributors: ['Claude', { name: 'jane  editor', kind: 'human' }] }, { part: 'ai' }), stamped);
  // Anyone else stays, and still blocks "None".
  refused(() => edit({ collaboration: 'humanPrimary', contributors: ['Claude', 'Jane Editor', 'Pat Other'] }, { part: 'ai' }), 'aiWithHuman');
  // With no agent to leave behind, it is the agent that is missing.
  refused(() => edit({ collaboration: 'human', contributors: ['Jane Editor'] }, { part: 'ai' }), 'modeNeedsAgent');
});

test('remove takes off agents and people by row key', () => {
  const p: Provenance = { collaboration: 'humanPrimary', contributors: ['Claude (Opus 5)', 'Cursor', 'Pat Other'] };
  assert.deepEqual(edit(p, { remove: ['Pat Other'] }), { collaboration: 'ai', contributors: ['Claude (Opus 5)', 'Cursor'] },
    'no person left: the mode follows');
  assert.deepEqual(edit(p, { remove: ['cursor'] }).contributors, ['Claude (Opus 5)', 'Pat Other']);
  // A removed row's edits go with it; a key nobody has is ignored.
  assert.deepEqual(edit(p, { remove: ['cursor', 'nobody'], rows: [{ key: 'cursor', model: 'Grok 4.6' }] }).contributors,
    ['Claude (Opus 5)', 'Pat Other']);
  // Remove one client and add another in one save.
  assert.deepEqual(edit(stamped, { remove: ['claude'], add: { system: 'codex' } }), { collaboration: 'ai', contributors: ['Codex'] });
  // The placeholder can go too, once another agent stands.
  assert.deepEqual(edit({ collaboration: 'ai', contributors: [{ name: 'generative assistance', kind: 'generative' }, 'Cursor'] },
    { remove: ['generative assistance'] }).contributors, ['Cursor']);
  // Remove someone else, then take your part.
  assert.deepEqual(edit({ collaboration: 'humanPrimary', contributors: ['Claude', 'Pat Other'] }, { remove: ['pat other'], part: 'ai' }), stamped);
  refused(() => edit(stamped, { remove: ['claude'] }), 'noContributors');
  refused(() => edit(p, { remove: ['claude (opus 5)', 'cursor', 'pat other'] }), 'noContributors');
});

test('the view lists the people other than you, and you while your part does not name you', () => {
  const people = (p: Provenance) => editorView(table, p, CC).people;
  assert.deepEqual(people({ collaboration: 'humanPrimary', contributors: ['Claude', 'Jane Editor', 'Pat Other'] }),
    [{ key: 'pat other', name: 'Pat Other', you: false }]);
  assert.deepEqual(people(stamped), []);
  // A saved mode that names no one, yet credits you: you are a row to remove.
  assert.deepEqual(people({ collaboration: 'ai', contributors: ['Claude', 'Jane Editor'] }), [{ key: 'jane editor', name: 'Jane Editor', you: true }]);
  // Reviewed it names you as reviewer, not as a contributor: a stale self-credit beside it is a row too.
  const stale: Provenance = { collaboration: 'ai', contributors: ['Claude', 'Jane Editor'], reviewedBy: 'Jane Editor' };
  assert.equal(editorView(table, stale, CC).part, 'reviewed');
  assert.deepEqual(people(stale), [{ key: 'jane editor', name: 'Jane Editor', you: true }]);
  assert.deepEqual(edit(stale, { remove: ['jane editor'] }), { ...stale, contributors: ['Claude'] });
});

test('a saved part is yours only when its person is you', () => {
  const other: Provenance = { collaboration: 'humanPrimary', contributors: ['Claude', 'Pat Other'] };
  assert.equal(partOf(table, other, 'Jane Editor'), '');
  assert.equal(partOf(table, other, 'pat  other'), 'humanPrimary');
  assert.deepEqual(edit(other, viewFields(other)), other, 'unset part keeps their credit');
});

test('naming the unnamed agent replaces it in place', () => {
  const blank: Provenance = { collaboration: 'humanPrimary',
    contributors: [{ name: 'generative assistance', kind: 'generative', reasoning: 'high' }, 'Jane Editor'] };
  const named = edit(blank, { identify: { system: 'Cursor', model: 'Grok 4.6' }, rows: [{ key: 'generative assistance', model: 'x' }] });
  assert.deepEqual(named.contributors, [{ name: 'Cursor (Grok 4.6)', reasoning: 'high' }, 'Jane Editor']);
  assert.equal(line(named), 'By Cursor (Grok 4.6 High), with editorial direction by Jane Editor');
  // The add row names it while it is the only agent.
  assert.deepEqual(edit(blank, { add: { system: 'codex' } }).contributors, [{ name: 'Codex', reasoning: 'high' }, 'Jane Editor']);
  refused(() => edit(blank, { identify: { system: 'NotAClient' } }), 'unknownSystem');
  refused(() => edit({ contributors: [{ name: 'generative assistance', kind: 'generative' }, 'Cursor'] },
    { identify: { system: 'cursor' } }), 'duplicateSystem');
  refused(() => edit({ contributors: [{ name: 'generative assistance', kind: 'generative' }, { name: 'Codex', kind: 'human' }] },
    { identify: { system: 'codex' } }), 'nameCollision');
  refused(() => edit(stamped, { identify: { system: 'cursor' } }), 'noPlaceholder');
  // With another agent credited, the add row adds a second one.
  assert.equal(edit({ contributors: [{ name: 'generative assistance', kind: 'generative' }, 'Cursor'] }, { add: { system: 'codex' } })
    .contributors?.length, 3);
});

test('rows: model, reasoning, switch, and a family member', () => {
  const p: Provenance = { collaboration: 'ai', contributors: ['Claude (Opus 5)', 'Cursor'] };
  const tuned = edit(p, { rows: [{ key: 'cursor', model: 'Grok 4.6', reasoning: 'High', switch: 'fast' },
    { key: 'claude (opus 5)', system: 'claude-code' }] });
  assert.deepEqual(tuned.contributors, ['Claude Code (Opus 5)', { name: 'Cursor (Grok 4.6)', reasoning: 'high', switch: 'fast' }]);
  assert.equal(line(tuned), 'Drafted with Claude Code (Opus 5) and Cursor (Grok 4.6 High Fast)');
  assert.equal(line(tuned, { ...CC, suffixes: false }), 'Drafted with Claude Code (Opus 5) and Cursor (Grok 4.6)');
  assert.deepEqual(edit(tuned, { rows: [{ key: 'cursor (grok 4.6)', model: '', reasoning: '', switch: '' }] }).contributors?.[1], 'Cursor');
  refused(() => edit(p, { rows: [{ key: 'cursor', system: 'codex' }] }), 'notInFamily');
  refused(() => edit(p, { rows: [{ key: 'cursor', reasoning: 'loud' }] }), 'reasoningInvalid');
  refused(() => edit(p, { rows: [{ key: 'cursor', switch: 'turbo' }] }), 'switchInvalid');
  // Stored as models.dev ids by default.
  assert.deepEqual(edit(p, { rows: [{ key: 'cursor', model: 'Grok 4.6' }] }, { authorName: 'Jane Editor' }).contributors?.[1],
    { name: 'Cursor', model: 'xai/grok-4.6' });
});

test('family rows collapse into one byline entry', () => {
  const two = edit(stamped, { rows: [{ key: 'claude', model: 'Claude Opus 5' }], add: { system: 'claude-code', model: 'Claude Sonnet 5' } });
  assert.deepEqual(two.contributors, ['Claude (Opus 5)', 'Claude Code (Sonnet 5)']);
  assert.equal(line(two), 'Drafted with Claude (Opus 5, Sonnet 5)');
  assert.equal(line(two, { ...CC, collapseFamilies: false }), 'Drafted with Claude (Opus 5) and Claude Code (Sonnet 5)');
  const v = editorView(table, two, CC);
  assert.deepEqual(v.rows[0].family.map(f => f.slug), ['claude', 'claude-code']);
  assert.deepEqual(v.rows.map(r => r.model), ['Claude Opus 5', 'Claude Sonnet 5'], 'the picker\'s labels');
  assert.equal(v.summary, 'ai: Claude (Opus 5, Sonnet 5) (generative)');
  // The same model again is the same row.
  assert.deepEqual(edit(two, { add: { system: 'claude', model: 'Claude Opus 5' } }).contributors, two.contributors);
});

test('a person and an agent with the same name stay apart', () => {
  // An author named like a system is still a person.
  const p = edit(stamped, { part: 'humanPrimary' }, { ...CC, authorName: 'Codex' });
  assert.deepEqual(p.contributors, ['Claude', { name: 'Codex', kind: 'human' }]);
  assert.equal(partOf(table, p, 'Codex'), 'humanPrimary');
  assert.equal(line(p), 'By Claude, with editorial direction by Codex');
  // Adding an agent named like a person is refused, never dropped.
  refused(() => edit({ collaboration: 'humanPrimary', contributors: ['Claude', { name: 'Codex', kind: 'human' }] },
    { add: { system: 'codex' } }), 'nameCollision');
});

test('the summary follows the credit options', () => {
  const p: Provenance = { collaboration: 'ai', contributors: [{ name: 'Cursor (Grok 4.6)', reasoning: 'high' }] };
  assert.equal(editorView(table, p, CC).summary, 'ai: Cursor (Grok 4.6 High) (generative)');
  assert.equal(editorView(table, p, { ...CC, suffixes: false }).summary, 'ai: Cursor (Grok 4.6) (generative)');
});

test('the view names each part by the byline it gives', () => {
  const v = editorView(table, stamped, CC);
  assert.deepEqual(v.parts.map(p => p.label), [
    'Wrote it: By you',
    'Directed it: By …, with editorial direction by you',
    'Edited it: Drafted with …; edited by you',
    'Reviewed it: Drafted with …; reviewed by you',
    'None: Drafted with …',
  ]);
  assert.deepEqual([v.creditLine, v.summary, v.you, v.part], ['Drafted with Claude', 'ai: Claude (generative)', 'Jane Editor', 'ai']);
  assert.ok(v.systems.some(s => s.slug === 'cursor' && s.family === 'cursor'));
  assert.equal(v.systems.find(s => s.slug === 'claude-code')?.family, 'claude', 'a member names its family root');
});

let store: Store;
let server: Server;
let base: string;

before(async () => {
  store = await Store.open(await pgliteDb());
  await store.seedClientRules(clientSeed.clients);
  await store.seedOverlay(overlaySeed.entries.map(e => ({ label: e.label, model: e.model, local: !!e.local, systems: e.systems ?? [], note: null })), 1);
  const runtimeTablePath = join(mkdtempSync(join(tmpdir(), 'edit-')), 'runtime.json');
  const follower = new Follower({ store, baseUrl: 'http://127.0.0.1:1', baseTablePath: tablePath, runtimeTablePath });
  await follower.start(false);
  server = createApp({ store, access: { lanHosts: [] }, matchTablePath: runtimeTablePath, follower, clientsFilePath: clientsFile });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => { server.close(); await store.close(); });

const post = (body: unknown) => fetch(`${base}/api/edit`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const options = { authorName: 'Jane Editor', modelForm: 'label', mixedDefault: 'aiPrimary', suffixes: true, collapseFamilies: true };

test('POST /api/edit applies the fields and returns the view; it stores no stamp', async () => {
  const res = await post({ provenance: stamped, fields: { part: 'humanPrimary' }, options });
  assert.equal(res.status, 200);
  const r = await res.json() as { provenance: Provenance; changed: boolean; view: { creditLine: string; part: string } };
  assert.deepEqual(r.provenance, { collaboration: 'humanPrimary', contributors: ['Claude', 'Jane Editor'] });
  assert.equal(r.changed, true);
  assert.deepEqual([r.view.creditLine, r.view.part], ['By Claude, with editorial direction by Jane Editor', 'humanPrimary']);
  assert.equal((await store.listStamps()).length, 0);

  const viewOnly = await (await post({ provenance: stamped, options })).json() as { changed: boolean; view: { rows: { models: string[] }[] } };
  assert.equal(viewOnly.changed, false);
  assert.ok(viewOnly.view.rows[0].models.length > 0, 'rows carry their picker offers');
});

test('POST /api/edit refuses with a code and the unchanged view', async () => {
  const res = await post({ provenance: stamped, fields: { part: 'human' }, options });
  assert.equal(res.status, 422);
  const r = await res.json() as { error: { code: string; message: string }; view: { creditLine: string } };
  assert.equal(r.error.code, 'humanWithAgent');
  assert.equal(r.view.creditLine, 'Drafted with Claude');
  assert.equal((await post({ provenance: [], options })).status, 400);
  assert.equal((await post({ provenance: stamped, fields: { rows: 'x' } })).status, 400);
  assert.equal((await post({ provenance: stamped, options: { suffixes: 'yes' } })).status, 400);
  assert.equal((await post({ provenance: stamped, options: { modelForm: 'other' } })).status, 400);
  for (const provenance of [{ contributors: [null] }, { contributors: [42] }, { contributors: 'Claude' }]) {
    assert.equal((await post({ provenance, options })).status, 400, JSON.stringify(provenance));
  }
  const reviewed = { ...stamped, reviewedBy: 'Sam Reviewer' };
  for (const fields of [{ reviewedBy: 123 }, { part: 1 }, { rows: [{ key: 'claude', reasoning: 2 }] }, { rows: [{ model: 'x' }] },
    { add: { model: 'x' } }, { identify: { system: 'cursor', model: 5 } }, { remove: 'claude' }, { remove: ['claude', 3] }]) {
    assert.equal((await post({ provenance: reviewed, fields, options })).status, 400, JSON.stringify(fields));
  }
});

test('saved and normalised rows are stored as the credit line prints them', () => {
  const prov: Provenance = {
    collaboration: 'aiPrimary',
    contributors: [
      { name: 'Jane Editor', kind: 'human' },
      { name: 'Claude Code (Claude Opus 5.5)', reasoning: 'medium' },
      { name: 'Codex (gpt-6-luna)', reasoning: 'max' },
    ],
  } as Provenance;
  const line = renderCreditLine(table, prov, CC);
  // Untouched rows stay as stored: posting nothing changes nothing.
  assert.equal(applyEdit(table, prov, {}, CC).changed, false);
  // normalize rewrites every recognised row, and the line is unchanged.
  const all = applyEdit(table, prov, {}, { ...CC, normalize: true });
  assert.equal(all.changed, true);
  assert.deepEqual(all.provenance.contributors, [
    { name: 'Jane Editor', kind: 'human' },
    { name: 'Claude Code (Opus 5.5)', reasoning: 'medium' },
    { name: 'Codex (GPT-6 Luna)', reasoning: 'max' },
  ]);
  assert.equal(renderCreditLine(table, all.provenance, CC), line);
  assert.equal(applyEdit(table, all.provenance, {}, { ...CC, normalize: true }).changed, false);
  // A row resubmitted as the view shows it is rewritten; the other is left alone.
  const view = editorView(table, prov, CC);
  const claude = view.rows.find(r => r.system?.slug === 'claude-code')!;
  const one = applyEdit(table, prov, { rows: [{ key: claude.key, system: 'claude-code', model: claude.model }] }, CC);
  assert.equal(one.changed, true);
  assert.deepEqual(one.provenance.contributors?.slice(1), [
    { name: 'Claude Code (Opus 5.5)', reasoning: 'medium' },
    { name: 'Codex (gpt-6-luna)', reasoning: 'max' },
  ]);
});

test('canonical rows keep an unlisted model unlisted, until the model changes', () => {
  const prov: Provenance = { collaboration: 'ai', contributors: [{ name: 'Cursor (Grok 9 Preview)', unlisted: true }] } as Provenance;
  const match = (p: Provenance) => resolve(table, p.contributors![0]).model.match;
  assert.equal(match(prov), 'unlisted');
  // Already canonical in label form: normalising changes nothing.
  assert.equal(applyEdit(table, prov, {}, { ...CC, normalize: true }).changed, false);
  // Into id form, the marker comes along.
  const ids = applyEdit(table, prov, {}, { ...CC, modelForm: 'id', normalize: true }).provenance;
  assert.deepEqual(ids.contributors, [{ name: 'Cursor', model: 'Grok 9 Preview', unlisted: true }]);
  assert.equal(match(ids), 'unlisted');
  // A saved row with the same model keeps it; a new model drops it.
  const key = editorView(table, prov, CC).rows[0].key;
  assert.deepEqual(edit(prov, { rows: [{ key, reasoning: 'high' }] }).contributors,
    [{ name: 'Cursor (Grok 9 Preview)', unlisted: true, reasoning: 'high' }]);
  assert.equal(fields(edit(prov, { rows: [{ key, model: 'Grok 4.6' }] }).contributors![0]).unlisted, undefined);
});

test('POST /api/edit takes normalize, and refuses one that is not a boolean', async () => {
  const provenance = { collaboration: 'ai', contributors: [{ name: 'Codex (gpt-6-luna)', reasoning: 'max' }] };
  const plain = await (await post({ provenance, options })).json() as { changed: boolean };
  assert.equal(plain.changed, false);
  const res = await post({ provenance, options: { ...options, normalize: true } });
  assert.equal(res.status, 200);
  const r = await res.json() as { provenance: Provenance; changed: boolean };
  assert.equal(r.changed, true);
  assert.deepEqual(r.provenance.contributors, [{ name: 'Codex (GPT-6 Luna)', reasoning: 'max' }]);
  for (const normalize of ['yes', 1, null]) {
    assert.equal((await post({ provenance, options: { ...options, normalize } })).status, 400, JSON.stringify(normalize));
  }
});

test('storeKind writes an explicit kind and never a bare name; normalize fills every row and reports the unmatched', () => {
  const prov = {
    collaboration: 'aiPrimary',
    contributors: [
      'John Majerus', 'Grok', { name: 'Claude (Sonnet 5)' }, { name: 'Cursor', kind: 'generative' },
      { name: 'Claude', kind: 'human' }, 'Jane Editor',
    ],
  } as Provenance;
  const o: EditOptions = { ...CC, storeKind: true, normalize: true };
  const r = applyEdit(table, prov, {}, o);
  assert.equal(r.changed, true);
  assert.deepEqual(r.provenance.contributors, [
    { name: 'John Majerus', kind: 'human' }, { name: 'Grok', kind: 'generative' },
    { name: 'Claude (Sonnet 5)', kind: 'generative' }, { name: 'Cursor', kind: 'generative' },
    { name: 'Claude', kind: 'human' }, { name: 'Jane Editor', kind: 'human' },
  ]);
  // Jane Editor is the signed-in author; Claude-the-person already said so.
  assert.deepEqual(r.unmatched, ['John Majerus']);
  assert.equal(line(r.provenance), line(prov));
  assert.equal(r.provenance.collaboration, prov.collaboration);
  const again = applyEdit(table, r.provenance, {}, o);
  assert.deepEqual([again.changed, again.unmatched], [false, []]);
  // Without normalize, only the rows a save writes take a kind.
  const key = editorView(table, prov, CC).rows.find(x => x.system?.slug === 'claude')!.key;
  const saved = applyEdit(table, prov, { rows: [{ key, reasoning: 'high' }] }, { ...CC, storeKind: true }).provenance.contributors!;
  assert.deepEqual(saved[2], { name: 'Claude (Sonnet 5)', reasoning: 'high', kind: 'generative' });
  assert.equal(saved[0], 'John Majerus');
  // Without storeKind, the compact form is as before.
  assert.equal(applyEdit(table, prov, {}, { ...CC, normalize: true }).provenance.contributors![2], 'Claude (Sonnet 5)');
});

test('POST /api/edit takes storeKind, returns unmatched with it, and refuses one that is not a boolean', async () => {
  const provenance = { collaboration: 'aiPrimary', contributors: ['John Majerus', 'Grok'] };
  const r = await (await post({ provenance, options: { ...options, storeKind: true, normalize: true } })).json() as
    { provenance: Provenance; unmatched: string[] };
  assert.deepEqual(r.provenance.contributors, [{ name: 'John Majerus', kind: 'human' }, { name: 'Grok', kind: 'generative' }]);
  assert.deepEqual(r.unmatched, ['John Majerus']);
  assert.equal('unmatched' in (await (await post({ provenance, options })).json() as object), false);
  assert.equal((await post({ provenance, options: { ...options, storeKind: 'yes' } })).status, 400);
});

test('storeKind replaces an invalid stored kind with the derived one', () => {
  const prov = { collaboration: 'aiPrimary', contributors: [{ name: 'Sam', kind: 'other' }, { name: 'Grok', kind: 'robot' }] } as Provenance;
  const r = applyEdit(table, prov, {}, { ...CC, storeKind: true, normalize: true });
  assert.deepEqual(r.provenance.contributors, [{ name: 'Sam', kind: 'human' }, { name: 'Grok', kind: 'generative' }]);
  assert.deepEqual(r.unmatched, ['Sam']);
});

test('models chosen in the editor are counted once a day per credit, by month', async () => {
  const totals = async () => await (await fetch(`${base}/api/selections`)).json() as
    { months: string[]; models: { label: string; model: string | null; total: number; months: Record<string, number>; systems: Record<string, number> }[] };
  const count = async () => Object.fromEntries((await totals()).models.map(m => [m.label, m.total]));
  await store.db.query('DELETE FROM selections');
  assert.deepEqual(await totals(), { months: [], models: [] });
  const choose = (provenance: Provenance, model: string, extra: EditFields = {}) =>
    post({ provenance, fields: { rows: [{ key: String(provenance.contributors![0]).toLowerCase(), model }], ...extra }, options });
  const claude: Provenance = { collaboration: 'ai', contributors: ['Claude (Sonnet 5)'] };
  // Three previews at once, one after another change, and the save.
  await Promise.all([1, 2, 3].map(() => choose(claude, 'Claude Opus 5.5')));
  await choose(claude, 'Claude Opus 5.5', { part: 'aiPrimary' });
  assert.deepEqual(await count(), { 'Claude Opus 5.5': 1 });
  await choose({ ...claude, contributors: ['Claude (Sonnet 5)', 'Pat Other'], collaboration: 'aiPrimary' }, 'Claude Opus 5.5');
  await choose({ collaboration: 'ai', contributors: ['Cursor'] }, 'Composer 2.5');
  assert.deepEqual(await count(), { 'Claude Opus 5.5': 2, 'Composer 2.5': 1 });
  assert.equal((await choose(claude, 'Claude Opus 5', { part: 'human' })).status, 422);
  assert.equal((await count())['Claude Opus 5'], undefined, 'a refused edit chooses nothing');

  // A local model keeps its history when models.dev lists it later.
  await store.countSelection('2026-01-31', { system: 'claude-code', model: null, label: 'Claude Opus 5.5' });
  const { months, models } = await totals();
  const month = new Date().toISOString().slice(0, 7);
  assert.deepEqual(months, ['2026-01', month]);
  assert.deepEqual(models[0], { label: 'Claude Opus 5.5', model: 'anthropic/claude-opus-5-5', total: 3,
    months: { '2026-01': 1, [month]: 2 }, systems: { claude: 2, 'claude-code': 1 } });

  // A count that can't be stored never fails the edit, and is taken up by the next preview.
  const countSelection = store.countSelection;
  store.countSelection = async () => { throw new Error('database gone'); };
  const error = console.error; console.error = () => {};
  try { assert.equal((await choose(claude, 'Claude Opus 5')).status, 200); }
  finally { store.countSelection = countSelection; console.error = error; }
  await choose(claude, 'Claude Opus 5');
  assert.equal((await count())['Claude Opus 5'], 1);
});
