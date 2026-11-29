import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import type { ClientFingerprint, MatchTable } from './rules/table.js';
import type { Store } from './store.js';
import { servedSystems } from './offers.js';

/**
 * Follows generative-systems on terminology-mcp as subscriber `provenance-mcp` (terminology-mcp
 * docs/following-changes.md, "A subscriber's loop"), and keeps a runtime match table: the committed table
 * (models, credit templates) with systems and providers from the live scheme, and the database's overlay and client rules.
 */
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

/** The served table carries rules without their notes, as scripts/build_match_table.py writes them. */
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
  async resolveHold() {
    const snap = await this.snapshot();
    await this.opts.store.setValue('follow.snapshot', snap);
    const status: FollowStatus = { ...(await this.status()), log: snap.log, through: snap.version, blocked: null,
      lastTick: new Date().toISOString(), lastError: null };
    await this.opts.store.setValue('follow.status', status);
    await this.rebuildTable();
    await this.report(status);
    return status;
  }

  async status(): Promise<FollowStatus> {
    return (await this.opts.store.getValue<FollowStatus>('follow.status'))
      ?? { log: null, through: null, lastTick: null, lastError: null, blocked: null };
  }

  /** Write the runtime table from the committed base plus the stored snapshot (or the base alone). */
  async rebuildTable() {
    const base = JSON.parse(readFileSync(this.opts.baseTablePath, 'utf8')) as MatchTable;
    const snapshot = await this.opts.store.getValue<Snapshot>('follow.snapshot');
    let table: MatchTable = snapshot
      ? { ...base, ...systemsFromSnapshot(snapshot.terms, snapshot.sets),
          sources: { ...base.sources, generativeSystems: { version: snapshot.version, log: snapshot.log, followed: true } } }
      : base;
    // The model overlay is owned by the admin page once seeded: it replaces the committed table's overlay.
    // Each entry's systems are derived from what every system offers (src/offers.ts).
    if (await this.opts.store.overlaySeeded()) {
      const curated = await this.opts.store.listCurated();
      const slugs = table.systems.map(x => x.slug);
      table = { ...table,
        overlay: (await this.opts.store.listOverlay()).map(e => {
          const systems = servedSystems(e, curated, slugs);
          return { label: e.label, model: e.model, ...(e.local ? { local: true } : {}), ...(systems.length ? { systems } : {}) };
        }),
        sources: { ...table.sources, overlay: { revision: await this.opts.store.overlayRevision(), source: 'service' } } };
    }
    // Client rules likewise, once seeded from data/clients.json. Infrastructure rules stay in the committed table.
    if (await this.opts.store.clientRulesSeeded()) {
      table = { ...table,
        clients: (await this.opts.store.listClientRules()).map(e => stripNote(e.rule)),
        sources: { ...table.sources, clients: { revision: await this.opts.store.clientRulesRevision(), source: 'service' } } };
    }
    const text = JSON.stringify(table, null, 1) + '\n';
    if (existsSync(this.opts.runtimeTablePath) && readFileSync(this.opts.runtimeTablePath, 'utf8') === text) return false;
    const tmp = `${this.opts.runtimeTablePath}.next`;
    writeFileSync(tmp, text);
    renameSync(tmp, this.opts.runtimeTablePath);
    this.opts.onTableChanged?.();
    return true;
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
        ...(status.blocked ? { blocked: status.blocked } : {}), ...(reset ? { reset: true } : {}) }),
    });
    if (res.status === 409) throw new Error('terminology-mcp refused the progress report (log changed or cursor went back)');
    if (!res.ok) throw new Error(`progress report answered ${res.status}`);
  }

  private async snapshot(): Promise<Snapshot> {
    const state = await this.get(`/api/state?scheme=${SCHEME}`);
    return { log: state.log as string, version: state.version as number, terms: state.terms as StateTerm[],
      sets: (state.sets as StateSet[] | undefined) ?? [] };
  }

  /** One pass of the loop. Never throws: errors are kept in the status. */
  tick(): Promise<void> {
    if (this.running) return this.running;
    this.running = this.doTick().finally(() => { this.running = null; });
    return this.running;
  }

  private async doTick() {
    const store = this.opts.store;
    let status = await this.status();
    try {
      let reset = false;
      let changes: Change[] = [];
      let head: { log: string; version: number } | null = null;
      if (status.log && status.through !== null) {
        const reply = await this.get(`/api/changes?since=${status.through}&scheme=${SCHEME}`);
        head = { log: reply.log as string, version: reply.version as number };
        if (head.log !== status.log) reset = true;
        else changes = (reply.changes as Change[]) ?? [];
      }
      // A snapshot stored by an older release may lack fields the table now carries (e.g. sets): take a new one.
      const stale = !!status.log && !Array.isArray((await store.getValue<Snapshot>('follow.snapshot'))?.sets);
      if (!status.log || reset || stale) {
        const snap = await this.snapshot();
        await store.setValue('follow.snapshot', snap);
        status = { ...status, log: snap.log, through: snap.version, blocked: null };
        await this.rebuildTable();
      } else if (changes.length) {
        const previous = await store.getValue<Snapshot>('follow.snapshot');
        const hold = changes.map(c => holdFor(c, previous)).find(Boolean) ?? null;
        if (hold) {
          status = { ...status, through: hold.at - 1, blocked: hold };
        } else {
          const snap = await this.snapshot();
          await store.setValue('follow.snapshot', snap);
          status = { ...status, through: snap.version, blocked: null };
          await this.rebuildTable();
        }
      } else if (head && !status.blocked) {
        status = { ...status, through: head.version };
      }
      status = { ...status, lastTick: new Date().toISOString(), lastError: null };
      await store.setValue('follow.status', status);
      await this.report(status, reset);
    } catch (error) {
      await store.setValue('follow.status', { ...status, lastTick: new Date().toISOString(), lastError: String(error) })
        .catch(e => console.error(JSON.stringify({ message: 'follow status write failed', error: String(e) })));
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
