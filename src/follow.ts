import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Table, type ClientFingerprint, type MatchTable, type ModelAlias, type TableModel } from './rules/table.js';
import { modelKey, type Store } from './store.js';
import { servedSystems } from './offers.js';
import { currentModels } from './models.js';

/**
 * Follows generative-systems on terminology-mcp as subscriber `provenance-mcp` (terminology-mcp
 * docs/following-changes.md, "A subscriber's loop"), and keeps a runtime match table: the committed base
 * (the originator census and crosswalk, credit, fallback models) with systems and providers from the live
 * scheme, and the database's synced models.dev rows (src/models.ts), overlay and client rules.
 */
export const DEFAULT_CLIENTS_FILE = fileURLToPath(new URL('../data/clients.json', import.meta.url));

/** Client rules and infrastructure as served: notes stay in the database and the file, not in the table. */
export function readClientsFile(path: string): { clients: ClientFingerprint[]; infrastructure: NonNullable<MatchTable['infrastructure']> } {
  const file = JSON.parse(readFileSync(path, 'utf8')) as {
    clients?: ClientFingerprint[];
    infrastructure?: (NonNullable<MatchTable['infrastructure']>[number] & { note?: string })[];
  };
  const strip = <T extends { note?: string }>({ note: _note, ...rest }: T) => rest;
  return { clients: (file.clients ?? []).map(strip), infrastructure: (file.infrastructure ?? []).map(strip) };
}
export const SCHEME = 'generative-systems';
export const SUBSCRIBER = 'provenance-mcp';

interface StateTerm {
  id: string; slug: string; label: string; altLabels: string[]; status: string; depth: number;
  broader: string[]; links?: { uri: string; match: string }[]; scheme: string;
}
interface StateSet { scheme: string; slug: string; members?: string[] }
interface Snapshot { log: string; version: number; terms: StateTerm[]; sets?: StateSet[] }
interface Change { n: number; kind: string; terms: string[]; before?: { slug?: string; scheme?: string } | null;
  after?: { slug?: string } | null; beforeTerms?: { id: string; slug: string; depth?: number; scheme?: string }[];
  afterTerms?: { id: string; slug: string }[] }
export interface FollowStatus {
  log: string | null; through: number | null; lastTick: string | null; lastError: string | null;
  blocked: { at: number; code: string; reason: string } | null;
}

/** Systems and providers in match-table form, from a scheme snapshot (as scripts/build_match_table.py). */
export function systemsFromSnapshot(terms: StateTerm[], sets: StateSet[] = []) {
  const scheme = terms.filter(t => t.scheme === SCHEME);
  const byId = new Map(scheme.map(t => [t.id, t]));
  const setsByTerm = new Map<string, string[]>();
  for (const set of sets.filter(x => x.scheme === SCHEME)) {
    for (const id of set.members ?? []) setsByTerm.set(id, [...(setsByTerm.get(id) ?? []), set.slug]);
  }
  const providers = scheme.filter(t => t.depth === 0)
    .map(t => ({ slug: t.slug, label: t.label, altLabels: t.altLabels ?? [], status: t.status }))
    .sort((a, b) => a.slug.localeCompare(b.slug));
  const systems = scheme.filter(t => t.depth === 1).map(t => ({
    slug: t.slug, label: t.label, altLabels: t.altLabels ?? [], status: t.status,
    provider: t.broader?.length ? byId.get(t.broader[0])?.slug ?? null : null, links: t.links ?? [],
    sets: (setsByTerm.get(t.id) ?? []).sort(),
  })).sort((a, b) => a.slug.localeCompare(b.slug));
  return { providers, systems };
}

/** The served table carries rules without their notes. The database keeps the notes. */
const stripNote = ({ note: _note, ...rule }: ClientFingerprint) => rule;

/** Changes provenance-mcp won't apply on its own: a published system slug is frozen, and the scheme must exist. */
function holdFor(change: Change, snapshot: Snapshot | null): FollowStatus['blocked'] {
  if (change.kind === 'scheme-deleted') return { at: change.n, code: 'scheme-deleted', reason: `${SCHEME} was deleted` };
  if (change.kind === 'slugged') {
    const known = new Map((snapshot?.terms ?? []).map(t => [t.id, t]));
    const systemIds = change.terms.filter(id => known.get(id)?.depth === 1);
    if (systemIds.length) {
      const slugs = systemIds.map(id => known.get(id)!.slug).join(', ');
      return { at: change.n, code: 'slug-change', reason: `System slug changed (${slugs}); slugs are client ids and frozen once published` };
    }
  }
  return null;
}

export class Follower {
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;
  private work: Promise<unknown> = Promise.resolve();

  constructor(private opts: {
    store: Store; baseUrl: string; baseTablePath: string; runtimeTablePath: string;
    onTableChanged?: () => void; intervalMs?: number; fetchImpl?: typeof fetch;
  }) {}

  /** Called after the runtime table is rewritten (e.g. to reclassify sightings). */
  onTableChanged(fn: () => void) { this.opts.onTableChanged = fn; }

  /**
   * After the owner has dealt with a held change (coordinated it, or decided provenance-mcp should take it),
   * accept the current scheme state and clear the hold.
   */
  resolveHold() {
    return this.serialize(async () => {
      const status = await this.status();
      const snap = await this.snapshot();
      const reset = !!status.log && status.log !== snap.log;
      const accepted = await this.applySnapshot(snap, status, reset);
      await this.reportProgress(accepted);
      return accepted;
    });
  }

  private serialize<T>(run: () => Promise<T>): Promise<T> {
    const next = this.work.then(run);
    this.work = next.catch(() => {});
    return next;
  }

  async status(): Promise<FollowStatus> {
    return (await this.opts.store.getValue<FollowStatus>('follow.status'))
      ?? { log: null, through: null, lastTick: null, lastError: null, blocked: null };
  }

  /** Write the runtime table from the committed base plus the stored snapshot (or the base alone). */
  rebuildTable() {
    return this.serialize(async () => {
      const snapshot = await this.opts.store.getValue<Snapshot>('follow.snapshot');
      return this.publish(await this.buildTable(snapshot));
    });
  }

  /** The committed table with systems and providers from the live scheme, before anything from the database's catalog. */
  async base(snapshot?: Snapshot | null): Promise<MatchTable> {
    const live = snapshot === undefined ? await this.opts.store.getValue<Snapshot>('follow.snapshot') : snapshot;
    const base = JSON.parse(readFileSync(this.opts.baseTablePath, 'utf8')) as MatchTable;
    return live
      ? { ...base, ...systemsFromSnapshot(live.terms, live.sets),
          sources: { ...base.sources, generativeSystems: { version: live.version, log: live.log, followed: true } } }
      : base;
  }

  /** The table as it would be served now. */
  async table(): Promise<Table> {
    return new Table(await this.buildTable(await this.opts.store.getValue<Snapshot>('follow.snapshot')));
  }

  private async buildTable(snapshot: Snapshot | null) {
    const { overlay, clients, models: synced } = await this.opts.store.tableSettings();
    let table = await this.base(snapshot);
    const modelsDev = currentModels(table, synced);
    const base: MatchTable = { ...table, models: modelsDev.models, sources: { ...table.sources, modelsDev: modelsDev.source } };
    table = base;
    const slugs = table.systems.map(x => x.slug);
    const catalog = overlay?.entries ?? base.modelAliases ?? base.overlay;
    const alias = (entry: ModelAlias): ModelAlias => {
      const { label, model, local, localModel } = entry;
      const record = overlay?.retirements.get(modelKey(entry));
      const retired = record?.undoneAt ? undefined : record ?? entry.retirement;
      return { label, model, ...(local ? { local: true } : {}), ...(localModel ? { localModel } : {}),
        ...(retired ? { retirement: { effectiveOn: retired.effectiveOn, recordedAt: retired.recordedAt } } : {}) };
    };
    const offers = overlay
      ? overlay.entries.map(e => ({ ...alias(e), systems: servedSystems(e, overlay.curated, slugs) }))
      : base.overlay.map(e => ({ ...alias(e), systems: slugs.filter(slug => e.systems?.includes(slug)) }));
    let models = base.models;
    if (overlay) {
      const byId = new Map<string, TableModel>(base.models.map(({ retirement: _retirement, ...model }) => [model.id.toLowerCase(), model]));
      for (const retired of overlay.retirements.values()) {
        if (!retired.model) continue;
        const id = retired.model.toLowerCase();
        const model = byId.get(id) ?? retired.snapshot;
        if (model) {
          const { retirement: _prior, ...rest } = model;
          byId.set(id, retired.undoneAt ? rest
            : { ...rest, retirement: { effectiveOn: retired.effectiveOn, recordedAt: retired.recordedAt } });
        }
      }
      models = [...byId.values()];
    }
    table = { ...table, schema: 2, models, modelAliases: catalog.map(alias), overlay: offers.filter(e => e.systems.length && !e.retirement),
      ...(overlay ? { sources: { ...table.sources, overlay: { revision: overlay.revision, source: 'service' } } } : {}) };
    if (clients) {
      table = { ...table, clients: clients.entries.map(e => stripNote(e.rule)),
        sources: { ...table.sources, clients: { revision: clients.revision, source: 'service' } } };
    }
    return table;
  }

  private publish(table: MatchTable) {
    const text = JSON.stringify(table, null, 1) + '\n';
    if (existsSync(this.opts.runtimeTablePath) && readFileSync(this.opts.runtimeTablePath, 'utf8') === text) return false;
    const tmp = `${this.opts.runtimeTablePath}.next`;
    writeFileSync(tmp, text);
    renameSync(tmp, this.opts.runtimeTablePath);
    this.opts.onTableChanged?.();
    return true;
  }

  private async applySnapshot(snapshot: Snapshot, previous: FollowStatus, reset: boolean) {
    this.publish(await this.buildTable(snapshot));
    const status: FollowStatus = { ...previous, log: snapshot.log, through: snapshot.version, blocked: null,
      lastTick: new Date().toISOString(), lastError: null };
    await this.opts.store.setValues({
      'follow.snapshot': snapshot,
      'follow.status': status,
      ...(reset ? { 'follow.resetPending': true } : {}),
    });
    return status;
  }

  private async get(path: string) {
    const res = await (this.opts.fetchImpl ?? fetch)(new URL(path, this.opts.baseUrl), { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`terminology-mcp ${path} answered ${res.status}`);
    return res.json() as Promise<Record<string, unknown>>;
  }

  private async report(status: FollowStatus, reset = false) {
    if (!status.log || status.through === null) return;
    const res = await (this.opts.fetchImpl ?? fetch)(new URL(`/api/subscribers/${SUBSCRIBER}/progress`, this.opts.baseUrl), {
      method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(10_000),
      body: JSON.stringify({ log: status.log, through: status.through, label: 'provenance-mcp', schemes: [SCHEME],
        ...(status.blocked && status.blocked.at > status.through ? { blocked: status.blocked } : {}), ...(reset ? { reset: true } : {}) }),
    });
    if (res.status === 409) throw new Error('terminology-mcp refused the progress report (log changed or cursor went back)');
    if (!res.ok) throw new Error(`progress report answered ${res.status}`);
  }

  private async reportProgress(status: FollowStatus) {
    if (!status.log || status.through === null) return;
    const reset = (await this.opts.store.getValue<boolean>('follow.resetPending')) === true;
    await this.report(status, reset);
    if (reset) await this.opts.store.setValue('follow.resetPending', false);
  }

  private async snapshot(expected?: { log: string; version: number }): Promise<Snapshot> {
    const at = expected ? `&at=${expected.version}` : '';
    const state = await this.get(`/api/state?scheme=${SCHEME}${at}`);
    if (expected && (state.log !== expected.log || state.version !== expected.version)) {
      throw new Error('Terminology changed while reading its state. The next tick will check the new changes.');
    }
    return { log: state.log as string, version: state.version as number, terms: state.terms as StateTerm[],
      sets: (state.sets as StateSet[] | undefined) ?? [] };
  }

  /** One pass of the loop. Never throws: errors are kept in the status. */
  tick(): Promise<void> {
    if (this.running) return this.running;
    this.running = this.serialize(() => this.doTick()).finally(() => { this.running = null; });
    return this.running;
  }

  private async doTick() {
    const store = this.opts.store;
    let status: FollowStatus | undefined;
    let head: { log: string; version: number } | undefined;
    let reset = false;
    try {
      status = await this.status();
      const previous = await store.getValue<Snapshot>('follow.snapshot');
      let changes: Change[] = [];
      if (status.log && status.through !== null) {
        const reply = await this.get(`/api/changes?since=${status.through}&scheme=${SCHEME}`);
        head = { log: reply.log as string, version: reply.version as number };
        reset = head.log !== status.log;
        if (!reset) changes = (reply.changes as Change[]) ?? [];
      }
      const hold = !reset && (changes.map(c => holdFor(c, previous)).find(Boolean)
        || (status.blocked?.code !== 'unoffered-models' && status.blocked));
      if (hold) {
        status = { ...status, blocked: hold };
      } else if (!head || reset || changes.length || !Array.isArray(previous?.sets) || status.blocked) {
        status = await this.applySnapshot(await this.snapshot(head), status, reset);
      } else {
        status = { ...status, through: head.version };
      }
      status = { ...status, lastTick: new Date().toISOString(), lastError: null };
      await store.setValue('follow.status', status);
      await this.reportProgress(status);
    } catch (error) {
      if (status) {
        await store.setValue('follow.status', { ...status, lastTick: new Date().toISOString(), lastError: String(error) })
          .catch(e => console.error(JSON.stringify({ message: 'follow status write failed', error: String(e) })));
      } else {
        console.error(JSON.stringify({ message: 'follow status read failed', error: String(error) }));
      }
    }
  }

  /** Rebuild the table and, unless following is off, start ticking. */
  async start(follow = true) {
    await this.rebuildTable();
    if (!follow) return;
    void this.tick();
    this.timer = setInterval(() => void this.tick(), this.opts.intervalMs ?? 5 * 60 * 1000);
    this.timer.unref();
  }

  stop() { if (this.timer) clearInterval(this.timer); }
}
