import type { MakerCrosswalk, MatchTable, Table, TableModel, TableSystem } from './rules/table.js';
import { N } from './rules/table.js';
import { resolve, type Contributor } from './rules/resolve.js';
import { isOffered } from './offers.js';
import type { Follower } from './follow.js';
import { modelKey, type ModelRetirement, type OverlayEntry, type OverlayInput, type Store } from './store.js';

/**
 * Keeps the service's copy of models.dev current. Once a day it downloads api.json, stores the rows the match
 * table needs, adds new first-party chat and code models to the catalog, and lists what needs a person:
 * models that are no longer listed, companies seen for the first time, and models a hand-kept picker lacks.
 * A failed or implausible download changes nothing.
 *
 * Models that documents already credit matter most. The apps' stamps and edits report them (`noteUse`): one
 * the catalog lacks is added at once when models.dev has it, and otherwise heads the list of what needs a person.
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
export interface ModelSnapshot { fetchedAt: string; census: string; models: TableModel[] }
export interface ModelSyncStatus {
  lastAttempt: string | null; lastSuccess: string | null; lastError: string | null;
  /** Catalog changes made by the latest syncs, newest first. */
  added: { label: string; model: string; at: string }[];
  /** Companies first seen by a sync, until someone dismisses them. */
  newLabs: { id: string; at: string }[];
  /** New models left out because another entry already uses their name. */
  clashes: { model: string; label: string }[];
}
export const NO_SYNC: ModelSyncStatus = { lastAttempt: null, lastSuccess: null, lastError: null, added: [], newLabs: [], clashes: [] };

/** A model some document credits, as written there. */
export interface ModelUse { system: string | null; systemLabel: string | null; model: string }
export interface UsedModel extends ModelUse { key: string; app: string; firstSeen: string; lastSeen: string; count: number }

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
const byCode = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
/** The companies a stored copy was read for. A deploy that changes the census makes the copy due again. */
export const censusKey = (census: Census) => census.makers.map(m => m.id).sort(byCode).join(',');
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
  const previous = currentModels(base, state.previous).models;
  if (!options.force) checkPlausible(models, previous, base);

  // Rows that credits may name outlive their listing: every maker's, and any the catalog uses.
  const makers = new Set(base.makers.map(m => m.id));
  const listed = new Set(models.map(m => m.id.toLowerCase()));
  const used = new Set(state.entries.flatMap(e => e.model ? [e.model.toLowerCase()] : []));
  const providers = new Set(models.map(m => m.provider));
  for (const row of previous) {
    const lab = labOf(row.canonical);
    if (listed.has(row.id.toLowerCase())) continue;
    if (!makers.has(row.provider) && !(lab && makers.has(lab) && !providers.has(lab)) && !used.has(row.id.toLowerCase())) continue;
    const { retirement: _retirement, ...rest } = row;
    models.push({ ...rest, delisted: row.delisted ?? at.slice(0, 10) });
  }

  const byLabel = new Map(state.entries.map(e => [N(e.label), e]));
  const declined = new Set(state.declined);
  const additions: OverlayInput[] = [];
  const upgrades: ModelSyncPlan['upgrades'] = [];
  const clashes: ModelSyncStatus['clashes'] = [];
  const added: ModelSyncStatus['added'] = [];
  for (const { id, name, maker } of candidates) {
    if (used.has(id.toLowerCase()) || declined.has(id.toLowerCase())) continue;
    const same = byLabel.get(N(name));
    if (same) {
      // Someone added the model by hand before models.dev listed it.
      if (same.local && !same.localModel && !state.retirements.has(modelKey(same)) && !upgrades.some(u => u.id === same.id)) {
        upgrades.push({ id: same.id, model: id });
        added.push({ label: same.label, model: id, at });
      } else clashes.push({ model: id, label: name });
      continue;
    }
    const entry = { id: -1, label: name, model: id, local: false, updatedAt: at, note: null,
      systems: ownSystems(maker, systems, base.crosswalk ?? [], state.curated) };
    const { id: _id, updatedAt: _updatedAt, ...input } = entry;
    byLabel.set(N(name), entry);
    additions.push(input);
    added.push({ label: name, model: id, at });
  }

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
    snapshot: { fetchedAt: at, census: censusKey(base), models },
    additions, upgrades,
    status: { lastAttempt: at, lastSuccess: at, lastError: null, clashes, added: [...added, ...state.status.added].slice(0, 50),
      newLabs: [...state.status.newLabs.filter(l => !makers.has(l.id)), ...newLabs] },
  };
}

/** The models a document's agents are credited with. People, and agents with no model, have none. */
export function modelsCredited(table: Table, contributors: unknown): ModelUse[] {
  if (!Array.isArray(contributors)) return [];
  return contributors.flatMap(c => {
    if (!(typeof c === 'string' || (c && typeof c === 'object' && typeof c.name === 'string'))) return [];
    const { kind, system, model } = resolve(table, c as Contributor);
    const written = model.written?.trim();
    return kind === 'generative' && written && written.length <= 100
      ? [{ system: system.slug, systemLabel: system.label, model: written }] : [];
  });
}

/** A credited model, looked up under its system. "Cursor Grok 4.7" in Cursor is also tried as "Grok 4.7". */
function lookUp(table: Table, use: ModelUse) {
  const find = (model: string) => resolve(table, { name: use.systemLabel ?? 'unknown', kind: 'generative', model }).model;
  const found = find(use.model);
  const prefix = use.systemLabel ? `${N(use.systemLabel)} ` : null;
  if (found.id || found.local || !prefix || !N(use.model).startsWith(prefix)) return { ...found, prefixed: false };
  const rest = find(use.model.trim().slice(prefix.length));
  return rest.id ? { ...rest, prefixed: true } : { ...found, prefixed: false };
}

/** Which credited models the catalog lacks: those models.dev has, to add, and the rest, for a person. */
export function planUsed(table: Table, state: ModelSyncState, uses: readonly UsedModel[], now = new Date()): {
  additions: OverlayInput[]; missing: UsedModel[]; status: ModelSyncStatus;
} {
  const at = now.toISOString();
  const ids = new Set(state.entries.flatMap(e => e.model ? [e.model.toLowerCase()] : []));
  const labels = new Set(state.entries.map(e => N(e.label)));
  const declined = new Set(state.declined);
  const additions: OverlayInput[] = [];
  const missing: UsedModel[] = [];
  for (const use of uses) {
    if (labels.has(N(use.model))) continue;
    const found = lookUp(table, use);
    if (found.local || found.retirement) continue;
    const id = found.id;
    // A prefixed name needs an entry of its own, or the credit still wouldn't resolve.
    if (id && !found.prefixed && ids.has(id.toLowerCase())) continue;
    const label = found.prefixed ? use.model.trim() : (found.name ?? '').replace(/ \(latest\)$/i, '');
    if (!id || !label || labels.has(N(label)) || declined.has(id.toLowerCase())) { missing.push(use); continue; }
    const own = found.prefixed || !found.maker ? [] : ownSystems(found.maker, table.t.systems, table.t.crosswalk ?? [], state.curated);
    const systems = [...new Set([...own, ...(use.system && !state.curated.has(use.system) ? [use.system] : [])])];
    additions.push({ label, model: id, local: false, systems, note: `Added ${at.slice(0, 10)}: credited in ${use.app}.` });
    labels.add(N(label));
    ids.add(id.toLowerCase());
  }
  const added = additions.map(a => ({ label: a.label, model: a.model!, at }));
  return { additions, missing, status: { ...state.status, added: [...added, ...state.status.added].slice(0, 50) } };
}

/** The newer of the committed models.dev rows and the synced copy, with the `sources` entry that describes it. */
export function currentModels(base: MatchTable, synced: ModelSnapshot | null): { models: TableModel[]; source: unknown } {
  const committed = (base.sources.modelsDev as { snapshot?: string } | undefined)?.snapshot ?? '';
  const date = synced?.fetchedAt.slice(0, 10) ?? '';
  return synced && date >= committed
    ? { models: synced.models, source: { snapshot: date, syncedAt: synced.fetchedAt, followed: true } }
    : { models: base.models, source: base.sources.modelsDev };
}

export interface Attention { key: string; kind: 'used' | 'delisted' | 'company' | 'offer' | 'clash'; label: string; detail: string; model?: string;
  system?: string }

/** What a person should look at. Dismissed keys are left out; a model that is listed again and dropped again gets a new key. */
export function attention(state: ModelSyncState, models: readonly TableModel[], systems: readonly TableSystem[], dismissed: readonly string[],
  missing: readonly UsedModel[] = []): Attention[] {
  const rows = new Map(models.map(m => [m.id.toLowerCase(), m]));
  const live = state.entries.filter(e => !state.retirements.has(modelKey(e)));
  const items: Attention[] = missing.map(use => ({ key: `used:${use.key}`, kind: 'used', label: use.model,
    ...(use.system ? { system: use.system } : {}),
    detail: `In use: ${use.app} credits it${use.systemLabel ? ` in ${use.systemLabel}` : ''}, but it isn't in the catalog and couldn't be matched to models.dev.` }));
  for (const e of live) {
    const row = e.model ? rows.get(e.model.toLowerCase()) : null;
    if (row?.delisted) items.push({ key: `delisted:${row.id}:${row.delisted}`, kind: 'delisted', label: e.label, model: row.id,
      detail: `Not on models.dev since ${row.delisted}. Retire it if its maker has withdrawn it.` });
  }
  for (const { id } of state.status.newLabs) items.push({ key: `company:${id}`, kind: 'company', label: id,
    detail: 'First seen on models.dev. To credit it as a maker, add it to data/makers.json and deploy.' });
  for (const { model, label } of state.status.clashes) items.push({ key: `clash:${model}`, kind: 'clash', label, model,
    detail: 'New on models.dev, but another catalog entry already uses this name.' });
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

  constructor(private opts: {
    store: Store; follower: Follower; url?: string; intervalMs?: number; checkMs?: number; fetchImpl?: typeof fetch;
    /** False when syncing is off: a credited model then never starts a download. */
    downloads?: boolean;
  }) {}

  async status(): Promise<ModelSyncStatus> { return (await this.opts.store.modelSyncState()).status; }

  async attention() {
    const { store, follower } = this.opts;
    const [state, dismissed, table, uses] = await Promise.all([store.modelSyncState(), store.dismissedModelNotices(), follower.table(), store.modelUses()]);
    return attention(state, table.t.models, table.t.systems, dismissed, planUsed(table, state, uses).missing);
  }

  /** Record the models a document credits, and add any the catalog lacks. Returns how many it credits. */
  async noteUse(app: string, contributors: unknown, table: Table): Promise<number> {
    const uses = modelsCredited(table, contributors);
    if (await this.opts.store.recordModelUses(uses, app)) await this.catalogUsed();
    return uses.length;
  }

  /** Add the credited models the catalog lacks. One models.dev doesn't have yet may be brand new: look again within the hour. */
  async catalogUsed(options: { download?: boolean } = {}): Promise<void> {
    const { store, follower } = this.opts;
    const table = await follower.table();
    const { additions, missing, status } = await store.applyUsedModels((state, uses) => planUsed(table, state, uses));
    if (additions.length) await follower.rebuildTable();
    const last = Date.parse(status.lastAttempt ?? '') || 0;
    if (options.download !== false && this.opts.downloads !== false && Date.now() - last >= 60 * 60 * 1000
      && missing.some(use => Date.parse(use.firstSeen) > last)) await this.sync();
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
    try {
      const raw = await this.download();
      const base = await follower.base();
      await store.applyModelSync(state => planModelSync(raw, base, base.systems, state, options));
      await follower.rebuildTable();
      await this.catalogUsed({ download: false });
    } catch (error) {
      const lastError = error instanceof Error ? error.message : String(error);
      console.error(JSON.stringify({ message: 'models.dev sync failed', error: lastError }));
      await store.failModelSync(new Date().toISOString(), lastError)
        .catch(e => console.error(JSON.stringify({ message: 'models.dev sync status write failed', error: String(e) })));
    }
    return this.status();
  }

  /** True when the stored copy is a day old, or was read for another set of companies. */
  async due(now = new Date()): Promise<boolean> {
    const { previous } = await this.opts.store.modelSyncState();
    if (!previous) return true;
    return now.getTime() - Date.parse(previous.fetchedAt) >= (this.opts.intervalMs ?? DAY) || previous.census !== censusKey(await this.opts.follower.base());
  }

  /** Look every hour, so a failed sync is retried within the hour and a restart doesn't cause an extra one. */
  start() {
    const check = () => this.due().then(due => due ? this.sync().then(() => {}) : this.catalogUsed())
      .catch(error => console.error(JSON.stringify({ message: 'models.dev sync check failed', error: String(error) })));
    void check();
    this.timer = setInterval(() => void check(), this.opts.checkMs ?? 60 * 60 * 1000);
    this.timer.unref();
  }

  stop() { if (this.timer) clearInterval(this.timer); }
}
