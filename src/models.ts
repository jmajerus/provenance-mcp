import { createHash } from 'node:crypto';
import type { MakerCrosswalk, MatchTable, TableModel, TableSystem } from './rules/table.js';
import { N } from './rules/table.js';
import { splitBuild } from './builds.js';
import { isOffered } from './offers.js';
import type { Follower } from './follow.js';
import { modelKey, type ModelRetirement, type OverlayEntry, type OverlayInput, type Store } from './store.js';

/**
 * Keeps the service's copy of models.dev current. Once a day it downloads api.json, stores the rows the match
 * table needs, adds new first-party chat and code models to the catalog, and lists what needs a person:
 * models that are no longer listed, companies seen for the first time, and models a hand-kept picker lacks.
 * A failed or implausible download changes nothing.
 */
export const MODELS_URL = 'https://models.dev/api.json';
const MAX_BYTES = 64 * 1024 * 1024;
const DAY = 24 * 60 * 60 * 1000;

/** Hand-kept pickers whose products have a models.dev catalog: system slug → models.dev provider. */
const PRODUCT_CATALOGS: Record<string, string> = { copilot: 'github-copilot', 'copilot-cli': 'github-copilot' };

interface RawModel {
  name?: unknown; family?: unknown; release_date?: unknown; status?: unknown; canonical_model_id?: unknown;
  tool_call?: unknown; modalities?: { output?: unknown };
}
type RawCatalog = Record<string, { models?: Record<string, RawModel> }>;
type Census = Pick<MatchTable, 'makers' | 'crosswalk'>;

/** A first-party chat or code model that may be added to the catalog. */
export interface Candidate { id: string; name: string; maker: string }
/** `base` identifies the committed companies and rows the copy was made with (`baseKey`). */
export interface ModelSnapshot { fetchedAt: string; base: string; models: TableModel[] }
export interface ModelSyncStatus {
  lastAttempt: string | null; lastSuccess: string | null; lastError: string | null;
  /** Catalog changes made by the latest syncs, newest first. */
  added: { label: string; model: string; at: string }[];
  /** Companies first seen by a sync, until someone dismisses them. */
  newLabs: { id: string; at: string }[];
  /** New models left out because another entry (`entry`) already uses their name. */
  clashes: { model: string; label: string; entry?: string }[];
  /** Catalog models whose models.dev id got another name, with the name it had, until it changes back. */
  renamed?: { model: string; from: string }[];
}
export const NO_SYNC: ModelSyncStatus = { lastAttempt: null, lastSuccess: null, lastError: null, added: [], newLabs: [], clashes: [] };

export interface ModelSyncState {
  entries: OverlayEntry[]; curated: Map<string, Set<number>>; retirements: Map<string, ModelRetirement>;
  /** models.dev ids someone deleted from the catalog or moved an entry away from. Never added again. */
  declined: string[]; previous: ModelSnapshot | null; status: ModelSyncStatus;
}
export interface ModelSyncPlan {
  snapshot: ModelSnapshot; status: ModelSyncStatus; additions: OverlayInput[];
  /** Local entries whose model is now on models.dev: overlay id → models.dev id. */
  upgrades: { id: number; model: string }[];
}

const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
const labOf = (id: string | null | undefined) => (id && id.indexOf('/') > 0 ? id.slice(0, id.indexOf('/')) : null);
/** The id without its provider. */
const bareId = (id: string) => id.slice(id.indexOf('/') + 1).toLowerCase();
/**
 * A name without spaces and hyphens, to recognize a hand-added model that models.dev writes differently
 * ("GLM 5.3 Highspeed", "GLM-5.3-Highspeed"). Only the sync uses it: credits are matched with N.
 */
const loose = (name: string) => N(name).replace(/ \(latest\)$/, '').replace(/[ -]/g, '');
/** The loose name without a build, or null for a label that names a build: that one means this build only. */
const looseVersion = (label: string) => (splitBuild(label).build ? null : loose(label));
/** Whether a label is a models.dev name, or its version when the label names no build. */
const isLabelOf = (label: string, name: string) => loose(label) === loose(name) || looseVersion(label) === loose(splitBuild(name).version);
/** The numbers in a name. They tell versions apart, where other words may be left out of a label on purpose. */
const numbers = (name: string) => (name.match(/\d+(?:\.\d+)*/g) ?? []).sort().join(' ');
const byCode = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
/** Changes when a deploy brings another census or other models.dev rows, which makes the stored copy due again. */
export const baseKey = (base: Pick<MatchTable, 'makers' | 'models'>) =>
  createHash('sha256').update(JSON.stringify([base.makers.map(m => m.id).sort(byCode), base.models])).digest('hex');
/** A name that moves from one model to the next, so it can't credit a particular one. */
const isMovingAlias = (id: string, name: string) => /-latest$/i.test(id) || /\blatest\)?$/i.test(name);

/** Rows in match-table form (as scripts/build_match_table.py), and the first-party models worth cataloguing. */
export function readCatalog(raw: unknown, census: Census): { models: TableModel[]; candidates: Candidate[] } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('models.dev did not return a catalog.');
  const catalog = raw as RawCatalog;
  const makers = new Set(census.makers.map(m => m.id));
  const models: TableModel[] = [];
  const candidates: Candidate[] = [];
  for (const provider of Object.keys(catalog).sort(byCode)) {
    const rows = catalog[provider]?.models;
    if (!rows || typeof rows !== 'object') continue;
    for (const key of Object.keys(rows).sort(byCode)) {
      const row = rows[key];
      if (!row || typeof row !== 'object') continue;
      const id = `${provider}/${key}`;
      const name = text(row.name) ?? key;
      const canonical = text(row.canonical_model_id);
      const firstParty = makers.has(provider);
      models.push({ id, provider, name, ...(canonical ? { canonical } : {}),
        ...(firstParty ? { family: text(row.family), released: text(row.release_date), status: text(row.status) } : {}) });
      const lab = labOf(canonical);
      // Microsoft's MAI models are listed only as GitHub Copilot rows (see Table.makerOf). Resellers' copies of
      // its older models don't count.
      const maker = firstParty ? provider
        : lab && makers.has(lab) && !catalog[lab] && Object.values(PRODUCT_CATALOGS).includes(provider) ? lab : null;
      const output = row.modalities?.output;
      if (maker && row.status !== 'deprecated' && row.tool_call === true && Array.isArray(output) && output.includes('text')
        && name.length <= 100 && !isMovingAlias(key, name)) candidates.push({ id, name, maker });
    }
  }
  if (!models.length) throw new Error('models.dev returned no models.');
  return { models, candidates };
}

/** Refuse a download that lost so much of a list that it is more likely broken than true. */
export function checkPlausible(next: readonly TableModel[], previous: readonly TableModel[], census: Census) {
  const listed = previous.filter(m => !m.delisted && !m.retirement);
  const count = (rows: readonly TableModel[], provider: string) => rows.filter(m => m.provider === provider).length;
  if (next.length < listed.length / 2) throw new Error(`models.dev listed ${next.length} models, down from ${listed.length}. Nothing was changed.`);
  for (const { id, label } of census.makers) {
    const [before, after] = [count(listed, id), count(next, id)];
    if (after < before / 2) throw new Error(`models.dev listed ${after} ${label} models, down from ${before}. Nothing was changed.`);
  }
}

/** Active systems of the maker's own that are not kept by hand. */
function ownSystems(maker: string, systems: readonly TableSystem[], crosswalk: readonly MakerCrosswalk[], curated: ReadonlyMap<string, unknown>) {
  const providers = new Set(crosswalk.filter(c => c.maker === maker).map(c => c.provider));
  return systems.filter(s => s.status === 'active' && s.provider && providers.has(s.provider) && !curated.has(s.slug)).map(s => s.slug);
}

/** Decide what one download changes. Pure: the store applies the result in the transaction that read `state`. */
export function planModelSync(raw: unknown, base: MatchTable, systems: readonly TableSystem[], state: ModelSyncState,
  options: { now?: Date; force?: boolean } = {}): ModelSyncPlan {
  const at = (options.now ?? new Date()).toISOString();
  const { models, candidates } = readCatalog(raw, base);
  const previous = currentModels(base, state.previous, state.entries).models;
  if (!options.force) checkPlausible(models, previous, base);

  const makers = new Set(base.makers.map(m => m.id));
  const used = new Set(state.entries.flatMap(e => e.model ? [e.model.toLowerCase()] : []));
  const providers = new Set(models.map(m => m.provider));
  models.push(...keptRows(models, previous, base, state.entries).map(row => ({ ...row, delisted: row.delisted ?? at.slice(0, 10) })));

  const byName = new Map<string, OverlayEntry[]>();
  const nameEntry = (e: OverlayEntry) => byName.set(loose(e.label), [...(byName.get(loose(e.label)) ?? []), e]);
  state.entries.forEach(nameEntry);
  // Someone added the model by hand before models.dev listed it.
  const linked = new Set<number>();
  const linkable = (e: OverlayEntry) => e.local && !e.model && !linked.has(e.id) && !state.retirements.has(modelKey(e));
  const declined = new Set(state.declined);
  const additions: OverlayInput[] = [];
  const upgrades: ModelSyncPlan['upgrades'] = [];
  const clashes: ModelSyncStatus['clashes'] = [];
  const added: ModelSyncStatus['added'] = [];
  // Builds last, and the last id first, so that several builds of a new version add one entry, for the newest.
  const isBuild = (c: Candidate) => splitBuild(c.name).build !== null;
  const ordered = [...candidates.filter(c => !isBuild(c)), ...candidates.filter(isBuild).reverse()];
  for (const { id, name, maker } of ordered) {
    if (used.has(id.toLowerCase()) || declined.has(id.toLowerCase())) continue;
    // Entries that share a local id are names of one model, so they are linked together. An entry that has the
    // name but another local id is left for a person.
    const { version, build } = splitBuild(name);
    const exact = byName.get(loose(name)) ?? [];
    const named = exact.length || !build ? exact : byName.get(loose(version)) ?? [];
    // Another build of a version the catalog has is not news.
    if (build && !exact.length && named.some(e => (e.model || linked.has(e.id)) && !state.retirements.has(modelKey(e)))) continue;
    const sameId = (e: OverlayEntry) => e.localModel?.toLowerCase() === bareId(id);
    const same = [...named, ...state.entries.filter(e => !e.model && sameId(e) && !named.includes(e))];
    if (same.length) {
      const blocker = same.find(e => !linkable(e) || (e.localModel && !sameId(e)));
      if (blocker) clashes.push({ model: id, label: name, entry: blocker.label });
      else for (const e of same) {
        linked.add(e.id);
        upgrades.push({ id: e.id, model: id });
        added.push({ label: e.label, model: id, at });
      }
      continue;
    }
    const entry = { id: -1, label: version, model: id, local: false, updatedAt: at, note: null,
      systems: ownSystems(maker, systems, base.crosswalk ?? [], state.curated) };
    const { id: _id, updatedAt: _updatedAt, ...input } = entry;
    nameEntry(entry);
    additions.push(input);
    added.push({ label: version, model: id, at });
  }

  const before = new Map(previous.map(m => [m.id.toLowerCase(), m.name]));
  const noted = new Map((state.status.renamed ?? []).map(r => [r.model.toLowerCase(), r.from]));
  const renamed = models.filter(m => used.has(m.id.toLowerCase())).flatMap(m => {
    const from = noted.get(m.id.toLowerCase()) ?? before.get(m.id.toLowerCase());
    return from && loose(splitBuild(from).version) !== loose(splitBuild(m.name).version) ? [{ model: m.id, from }] : [];
  });

  // A company is new when it has its own models.dev list or is a known vendor, so one-off fine-tuners stay out.
  // Its rows may name no lab at all. Most rows of a reseller's list do name one, which keeps new resellers out.
  const labs = (rows: readonly TableModel[]) => new Set(rows.flatMap(m => labOf(m.canonical) ?? []));
  const known = labs(previous);
  const vendors = new Set(systems.flatMap(s => s.provider ?? []));
  const flagged = new Set(state.status.newLabs.map(l => l.id));
  const knownProviders = new Set(previous.map(m => m.provider));
  const unattributed = [...providers].filter(provider => {
    if (knownProviders.has(provider)) return false;
    const rows = models.filter(m => m.provider === provider);
    return rows.filter(m => !m.canonical).length > rows.length / 2;
  });
  const named = [...labs(models)].filter(lab => providers.has(lab) || vendors.has(lab));
  const newLabs = [...new Set([...named, ...unattributed])].filter(lab => !known.has(lab) && !makers.has(lab) && !flagged.has(lab))
    .sort(byCode).map(id => ({ id, at }));
  return {
    snapshot: { fetchedAt: at, base: baseKey(base), models },
    additions, upgrades,
    status: { lastAttempt: at, lastSuccess: at, lastError: null, clashes, renamed, added: [...added, ...state.status.added].slice(0, 50),
      newLabs: [...state.status.newLabs.filter(l => !makers.has(l.id)), ...newLabs] },
  };
}

/** Rows missing from `models` that credits may still name: every maker's, and any the catalog uses. */
function keptRows(models: readonly TableModel[], other: readonly TableModel[], census: Census, entries: readonly { model: string | null }[]): TableModel[] {
  const makers = new Set(census.makers.map(m => m.id));
  const listed = new Set(models.map(m => m.id.toLowerCase()));
  const providers = new Set(models.map(m => m.provider));
  const used = new Set(entries.flatMap(e => e.model ? [e.model.toLowerCase()] : []));
  return other.filter(row => {
    const lab = labOf(row.canonical);
    return !listed.has(row.id.toLowerCase())
      && (makers.has(row.provider) || !!(lab && makers.has(lab) && !providers.has(lab)) || used.has(row.id.toLowerCase()));
  }).map(({ retirement: _retirement, ...row }) => row);
}

/**
 * The newer of the committed models.dev rows and the synced copy, with the `sources` entry that describes it.
 * Rows only the other one has are kept too: a deploy can bring rows the synced copy never had, and the reverse.
 */
export function currentModels(base: MatchTable, synced: ModelSnapshot | null, entries: readonly { model: string | null }[]): { models: TableModel[]; source: unknown } {
  if (!synced) return { models: base.models, source: base.sources.modelsDev };
  const committed = (base.sources.modelsDev as { snapshot?: string } | undefined)?.snapshot ?? '';
  const date = synced.fetchedAt.slice(0, 10);
  const [newer, older] = date >= committed ? [synced.models, base.models] : [base.models, synced.models];
  return { models: [...newer, ...keptRows(newer, older, base, entries)],
    source: date >= committed ? { snapshot: date, syncedAt: synced.fetchedAt, followed: true } : base.sources.modelsDev };
}

export interface Attention { key: string; kind: 'delisted' | 'company' | 'offer' | 'clash' | 'match' | 'renamed'; label: string; detail: string; model?: string }

/**
 * Local entries whose name or local id models.dev has only in rows the sync doesn't link: resellers' copies, a
 * company outside the census, or a maker's own row that isn't a candidate, such as a deprecated model. Names that
 * move from one model to the next are left out, and so are entries for a build of a version that has an id.
 * One notice for each entry, however many rows there are.
 */
function uncertainMatches(state: ModelSyncState, live: readonly OverlayEntry[], models: readonly TableModel[]): Attention[] {
  const reported = new Set(state.status.clashes.flatMap(c => c.entry ? [N(c.entry)] : []));
  const declined = new Set(state.declined);
  const versions = new Set(live.flatMap(e => e.model ? looseVersion(e.label) ?? [] : []));
  const local = live.filter(e => e.local && !e.model && !reported.has(N(e.label))
    && !(splitBuild(e.label).build && versions.has(loose(splitBuild(e.label).version))));
  if (!local.length) return [];
  const listing = models.filter(m => !m.delisted && !isMovingAlias(m.id, m.name)
    && !declined.has(m.id.toLowerCase()) && !declined.has((m.canonical ?? '').toLowerCase()))
    .map(row => ({ row, name: loose(row.name), version: loose(splitBuild(row.name).version), id: bareId(row.id) }));
  return local.flatMap((e): Attention[] => {
    const name = loose(e.label);
    const version = looseVersion(e.label);
    const found = listing.filter(m => m.name === name || m.version === version || m.id === e.localModel?.toLowerCase()).map(m => m.row);
    if (!found.length) return [];
    const counts = new Map<string, number>();
    for (const m of found) counts.set(m.canonical ?? m.id, (counts.get(m.canonical ?? m.id) ?? 0) + 1);
    const [likely] = [...counts].sort((a, b) => b[1] - a[1] || byCode(a[0], b[0]))[0];
    const listed = live.find(other => other.model?.toLowerCase() === likely.toLowerCase());
    const providers = new Set(found.map(m => m.provider)).size;
    // The entry's own id, because entries that share a local id have the same model key.
    return [{ key: `match:${e.id}:${modelKey(e)}`, kind: 'match', label: e.label, model: likely,
      detail: `Your local entry may now be on models.dev: ${providers === 1 ? `${found[0].provider} lists` : `${providers} providers list`} `
        + `this name${counts.size > 1 ? ', most often' : ''} as the model shown${listed ? `, which you have as “${listed.label}”` : ''}. `
        + 'Nothing was linked.' }];
  });
}

/**
 * Models whose id models.dev now gives another name. A maker may have moved the id to a newer version. A new build
 * of the same version is reported only for a label that names another build.
 */
function renamedModels(state: ModelSyncState, live: readonly OverlayEntry[], rows: ReadonlyMap<string, TableModel>): Attention[] {
  const noted = new Map((state.status.renamed ?? []).map(r => [r.model.toLowerCase(), r.from]));
  const labels = new Map<string, string[]>();
  for (const e of live) if (e.model) labels.set(e.model.toLowerCase(), [...(labels.get(e.model.toLowerCase()) ?? []), e.label]);
  return [...labels].flatMap(([id, known]): Attention[] => {
    const row = rows.get(id);
    if (!row) return [];
    const { version, build } = splitBuild(row.name);
    const from = noted.get(id);
    // A label for another build is wrong whatever the other labels say. The others share one notice, and one label
    // that fits is enough: a label may be shorter than the name on purpose ("Codex 5.3"). Other numbers mean another
    // version, which also catches a change made before changes were recorded.
    const otherBuild = known.filter(label => ![null, build].includes(splitBuild(label).build));
    const rest = known.filter(label => !otherBuild.includes(label));
    const fits = rest.some(label => isLabelOf(label, row.name)) || (from === undefined && rest.some(label => numbers(splitBuild(label).version) === numbers(version)));
    const key = `renamed:${row.id}:${loose(row.name)}`;
    return [...(fits ? [] : rest.slice(0, 1).map(label => ({ key, label }))), ...otherBuild.map(label => ({ key: `${key}:${loose(label)}`, label }))]
      .map(({ key, label }) => ({ key, kind: 'renamed', label, model: row.id,
        detail: `models.dev now calls this ID “${row.name}”${from ? `, before “${from}”` : ''}. If it is another version or build, credits for `
          + `“${label}” now point to it.` }));
  });
}

/** What a person should look at. Dismissed keys are left out; a model that is listed again and dropped again gets a new key. */
export function attention(state: ModelSyncState, models: readonly TableModel[], systems: readonly TableSystem[], dismissed: readonly string[]): Attention[] {
  const rows = new Map(models.map(m => [m.id.toLowerCase(), m]));
  const live = state.entries.filter(e => !state.retirements.has(modelKey(e)));
  const items: Attention[] = [];
  for (const e of live) {
    const row = e.model ? rows.get(e.model.toLowerCase()) : null;
    if (row?.delisted) items.push({ key: `delisted:${row.id}:${row.delisted}`, kind: 'delisted', label: e.label, model: row.id,
      detail: `Not on models.dev since ${row.delisted}. Retire it if its maker has withdrawn it.` });
  }
  for (const { id } of state.status.newLabs) items.push({ key: `company:${id}`, kind: 'company', label: id,
    detail: 'First seen on models.dev. To credit it as a maker, add it to data/makers.json and deploy.' });
  for (const { model, label, entry } of state.status.clashes) items.push({ key: `clash:${model}`, kind: 'clash', label, model,
    detail: `New on models.dev, but ${entry ? `your entry “${entry}”` : 'another catalog entry'} already uses this name.` });
  items.push(...uncertainMatches(state, live, models), ...renamedModels(state, live, rows));
  const lists = new Map<string, TableSystem[]>();
  for (const system of systems) {
    const catalog = PRODUCT_CATALOGS[system.slug];
    if (catalog && state.curated.has(system.slug)) lists.set(catalog, [...(lists.get(catalog) ?? []), system]);
  }
  for (const [catalog, products] of lists) {
    const sold = models.filter(m => m.provider === catalog && !m.delisted);
    const ids = new Set(sold.flatMap(m => [m.id.toLowerCase(), ...(m.canonical ? [m.canonical.toLowerCase()] : [])]));
    const soldNames = new Set(sold.map(m => N(m.name).replace(/ \(latest\)$/, '')));
    for (const e of live) {
      if (!e.model || !(ids.has(e.model.toLowerCase()) || soldNames.has(N(e.label)))) continue;
      // One model can have several names, such as "Grok 4.5" and "Cursor Grok 4.5". Any of them will do.
      const names = live.filter(other => other.model?.toLowerCase() === e.model!.toLowerCase());
      if (names[0] !== e) continue;
      const missing = products.filter(s => !names.some(other => isOffered(s.slug, other, state.curated)));
      if (missing.length) items.push({ key: `offer:${catalog}:${e.model}`, kind: 'offer', label: e.label, model: e.model,
        detail: `models.dev lists it for ${missing.map(s => s.label).join(' and ')}, but your offer list doesn't have it.` });
    }
  }
  const hidden = new Set(dismissed);
  return items.filter(item => !hidden.has(item.key));
}

/** The body as text. Stops reading past `limit` bytes: content-length can be missing, or count compressed bytes. */
export async function readLimited(res: Response, limit: number): Promise<string> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  // Leaving the loop early cancels the download.
  for await (const chunk of res.body ?? []) {
    size += chunk.byteLength;
    if (size > limit) throw new Error('The models.dev catalog is too large.');
    chunks.push(chunk);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

export class ModelSync {
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<ModelSyncStatus> | null = null;
  /** A sync was saved but may not be served yet. Kept here because the database may be what failed; a restart rebuilds anyway. */
  private unserved = false;

  constructor(private opts: {
    store: Store; follower: Follower; url?: string; intervalMs?: number; checkMs?: number; fetchImpl?: typeof fetch;
  }) {}

  async status(): Promise<ModelSyncStatus> { return (await this.opts.store.modelSyncState()).status; }

  async attention() {
    const { store, follower } = this.opts;
    const [state, dismissed, table] = await Promise.all([store.modelSyncState(), store.dismissedModelNotices(), follower.base()]);
    return attention(state, currentModels(table, state.previous, state.entries).models, table.systems, dismissed);
  }

  private async download(): Promise<unknown> {
    const res = await (this.opts.fetchImpl ?? fetch)(this.opts.url ?? MODELS_URL, { signal: AbortSignal.timeout(60_000) });
    if (!res.ok) throw new Error(`models.dev answered ${res.status}.`);
    if (Number(res.headers.get('content-length') ?? 0) > MAX_BYTES) throw new Error('The models.dev catalog is too large.');
    const body = await readLimited(res, MAX_BYTES);
    try { return JSON.parse(body); } catch { throw new Error('models.dev did not return JSON.'); }
  }

  /** One sync. Never throws: a failure is kept in the status and the last good copy stays. */
  sync(options: { force?: boolean } = {}): Promise<ModelSyncStatus> {
    this.running ??= this.run(options).finally(() => { this.running = null; });
    return this.running;
  }

  private async run(options: { force?: boolean }): Promise<ModelSyncStatus> {
    const { store, follower } = this.opts;
    const serve = async () => { await follower.rebuildTable(); this.unserved = false; };
    try {
      if (this.unserved) await serve();
      const raw = await this.download();
      const base = await follower.base();
      const plan = (state: ModelSyncState) => planModelSync(raw, base, base.systems, state, options);
      await store.applyModelSync(state => { const result = plan(state); this.unserved = true; return result; });
      await serve();
    } catch (error) {
      const lastError = error instanceof Error ? error.message : String(error);
      console.error(JSON.stringify({ message: 'models.dev sync failed', error: lastError }));
      await store.failModelSync(new Date().toISOString(), lastError)
        .catch(e => console.error(JSON.stringify({ message: 'models.dev sync status write failed', error: String(e) })));
    }
    return this.status();
  }

  /** True when the last sync isn't served yet, or the stored copy is a day old or was made with another committed table. */
  async due(now = new Date()): Promise<boolean> {
    if (this.unserved) return true;
    const { previous } = await this.opts.store.modelSyncState();
    if (!previous) return true;
    return now.getTime() - Date.parse(previous.fetchedAt) >= (this.opts.intervalMs ?? DAY) || previous.base !== baseKey(await this.opts.follower.base());
  }

  /** Look every hour, so a failed sync is retried within the hour and a restart doesn't cause an extra one. */
  start() {
    const check = () => this.due().then(due => due ? this.sync() : null)
      .catch(error => console.error(JSON.stringify({ message: 'models.dev sync check failed', error: String(error) })));
    void check();
    this.timer = setInterval(() => void check(), this.opts.checkMs ?? 60 * 60 * 1000);
    this.timer.unref();
  }

  stop() { if (this.timer) clearInterval(this.timer); }
}
