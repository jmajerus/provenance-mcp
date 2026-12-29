import type { Db } from './db.js';
import type { ClientFingerprint, Retirement, TableModel } from './rules/table.js';
import { isOffered } from './offers.js';
import { NO_SYNC, type ModelSnapshot, type ModelSyncPlan, type ModelSyncState, type ModelSyncStatus,
  type ModelUse, type UsedModel } from './models.js';

/**
 * Sightings and probes. They store only what a client says about itself (name, title, version, user agent,
 * protocol metadata keys), never a user, Access subject, session id, IP address or request content: identifying
 * a client doesn't need them (handoff from terminology-mcp). The rule is for these logs, not for provenance,
 * which names people on purpose.
 */

/** `request`: the clientInfo a 2026-07-28 client sends in every request's _meta envelope. */
export type SightingSource = 'initialize' | 'request' | 'probe' | 'forward' | 'stamp';
/**
 * Review status. Set automatically: 'known' (the match table's client rules recognise it) and
 * 'infrastructure' (a gateway such as the Cloudflare MCP portal, never a client). Set by a reviewer:
 * 'newSystem' (propose to generative-systems), 'altLabel' (another name for `system`), 'ignored'.
 */
export const SIGHTING_STATUSES = ['unreviewed', 'known', 'infrastructure', 'newSystem', 'altLabel', 'ignored'] as const;
export type SightingStatus = typeof SIGHTING_STATUSES[number];
/** Statuses a reviewer may set. */
export const REVIEW_STATUSES = ['unreviewed', 'newSystem', 'altLabel', 'ignored'] as const;
export type ReviewStatus = typeof REVIEW_STATUSES[number];

export interface SightingReview {
  status: SightingStatus;
  /** generative-systems slug: the recognised system ('known') or the one this is another name for ('altLabel'). */
  system?: string | null;
  note?: string | null;
  /** True when set by classification, false when set by a reviewer. */
  automatic: boolean;
}

export interface ClientSelfReport {
  name: string;
  title?: string | null;
  version?: string | null;
  userAgent?: string | null;
}

export interface Sighting {
  key: string;
  names: string[];
  titles: string[];
  versions: string[];
  userAgents: string[];
  sources: SightingSource[];
  firstSeen: string;
  lastSeen: string;
  count: number;
  status: SightingStatus;
  system: string | null;
  note: string | null;
  reviewedAt: string | null;
  automatic: boolean;
  /** Outcome of proposing this sighting to generative-systems, when attempted. */
  proposal: ProposalOutcome | null;
}

export interface ProposalOutcome {
  at: string;
  ok: boolean;
  status: number;
  /** On success: the provisional term terminology-mcp created. */
  term?: { id: string; slug: string; label: string; status: string } | null;
  change?: number | null;
  /** On refusal: terminology-mcp's reason and message. */
  reason?: string | null;
  error?: string | null;
}

export interface ProbeRecord {
  capturedAt: string;
  label: string | null;
  client: { name: string | null; title: string | null; version: string | null };
  metaKeys: string[];
  perRequestClientInfo: Record<string, unknown> | null;
  userAgent: string | null;
  protocolVersion: string | null;
  /** The Cloudflare Access assertion, reduced to claim names plus non-personal claims. Null when absent. */
  access?: { claimNames: string[]; claims: Record<string, unknown> } | null;
  /** How the probed client reached its server. Absent on direct probes, which are always http. */
  transport?: 'http' | 'stdio';
  /** The server that relayed this probe (POST /api/probes), e.g. concept-clusters. Absent on direct probes. */
  via?: string | null;
}

/** One model-overlay entry: a picker label mapped to a models.dev id, or a flagged local exception. */
export interface OverlayEntry {
  id: number;
  label: string;
  model: string | null;
  local: boolean;
  localModel?: string | null;
  systems: string[];
  note: string | null;
  updatedAt: string;
}
export type OverlayInput = Omit<OverlayEntry, 'id' | 'updatedAt'>;
export interface ModelRetirement extends Retirement {
  label: string;
  model: string | null;
  snapshot: TableModel | null;
  note: string | null;
  localModel?: string | null;
  version?: number;
  undoneAt?: string;
}
export interface OfferRemoval { label: string; model: string | null; recordedAt: string; effectiveOn: string | null }
export const modelKey = (entry: { model: string | null; label: string; localModel?: string | null }) =>
  entry.model ? `id:${entry.model.toLowerCase()}` : entry.localModel ? `local-id:${entry.localModel}` : `local:${sightingKey(entry.label)}`;
export class RetiredModelError extends Error {}

/** One client identification rule, as stored. Order is priority: the first rule that matches wins. */
export interface ClientRuleEntry { id: number; position: number; rule: ClientFingerprint; updatedAt: string }

/** Audit record of one stamp call. Describes the client and the outcome, never the user or the document. */
export interface StampRecord {
  capturedAt: string;
  app: string;
  tool: string | null;
  creditWorthy: boolean;
  changed: boolean;
  client:
    | { system: string; matched: string | null; via: string | null; clientName: string | null; model: string | null;
        modelSource: string | null; reasoning: string | null }
    | { historical: true; system: string; model: string }
    | { unidentified: true; clientName: string | null; model?: string; modelSource?: string };
  collaboration: string | null;
  warnings?: string[];
  historicalCorrection?: { occurredOn: string; reason: string };
}

const MAX_TEXT = 200;
const MAX_LIST = 20;

/** Normalised sighting key: trimmed, whitespace collapsed, lowercased. Matches the conformance N(). */
export const sightingKey = (name: string) => name.trim().replace(/\s+/g, ' ').toLowerCase();

const clip = (value: unknown): string | null => {
  if (typeof value !== 'string') return null;
  const text = value.trim().replace(/\s+/g, ' ');
  return text ? text.slice(0, MAX_TEXT) : null;
};

const addTo = (list: string[], value: string | null | undefined) => {
  if (value && !list.includes(value) && list.length < MAX_LIST) list.push(value);
  return list;
};

/** Schema migrations, applied in order and recorded in schema_migrations. Never edit one that has shipped. */
const MIGRATIONS: string[] = [
  `CREATE TABLE sightings (
     key text PRIMARY KEY,
     names jsonb NOT NULL, titles jsonb NOT NULL, versions jsonb NOT NULL, user_agents jsonb NOT NULL, sources jsonb NOT NULL,
     first_seen timestamptz NOT NULL, last_seen timestamptz NOT NULL, count integer NOT NULL,
     status text NOT NULL DEFAULT 'unreviewed', system text, note text, reviewed_at timestamptz,
     automatic boolean NOT NULL DEFAULT true, proposal jsonb);
   CREATE INDEX sightings_status ON sightings (status);
   CREATE TABLE stamps (id bigserial PRIMARY KEY, captured_at timestamptz NOT NULL, app text NOT NULL, record jsonb NOT NULL);
   CREATE INDEX stamps_app ON stamps (app, id DESC);
   CREATE TABLE probes (id bigserial PRIMARY KEY, captured_at timestamptz NOT NULL, record jsonb NOT NULL);
   CREATE TABLE overlay (
     id serial PRIMARY KEY, label text NOT NULL, label_key text NOT NULL UNIQUE, model text,
     local boolean NOT NULL DEFAULT false, systems jsonb NOT NULL DEFAULT '[]', note text,
     position integer NOT NULL, updated_at timestamptz NOT NULL);
   CREATE TABLE kv (key text PRIMARY KEY, value jsonb NOT NULL);`,
  `CREATE TABLE client_rules (id serial PRIMARY KEY, position integer NOT NULL, rule jsonb NOT NULL, updated_at timestamptz NOT NULL);`,
  `CREATE TABLE check_ins (id bigserial PRIMARY KEY, captured_at timestamptz NOT NULL, key text NOT NULL, name text NOT NULL,
     title text, version text, user_agent text);
   CREATE INDEX check_ins_agent ON check_ins (user_agent, captured_at);`,
  `CREATE TABLE curated_systems (system text PRIMARY KEY, entries jsonb NOT NULL, updated_at timestamptz NOT NULL);`,
  `CREATE TABLE model_retirements (key text PRIMARY KEY, record jsonb NOT NULL);
   CREATE TABLE offer_removals (id bigserial PRIMARY KEY, system text NOT NULL, record jsonb NOT NULL);
   CREATE INDEX offer_removals_system ON offer_removals (system, id DESC);`,
  `ALTER TABLE overlay ADD COLUMN local_model text;
   UPDATE overlay SET local_model = 'muse-spark-2.0'
     WHERE local AND model IS NULL AND label_key IN ('spark 2.0', 'muse spark 2.0');
   INSERT INTO model_retirements (key, record)
     SELECT 'local-id:muse-spark-2.0', record || '{"localModel":"muse-spark-2.0"}'::jsonb
     FROM model_retirements WHERE key IN ('local:spark 2.0', 'local:muse spark 2.0')
     ORDER BY COALESCE(record->>'undoneAt', record->>'recordedAt') DESC, key LIMIT 1
     ON CONFLICT (key) DO NOTHING;
   DELETE FROM model_retirements WHERE key IN ('local:spark 2.0', 'local:muse spark 2.0');`,
  `CREATE TABLE model_uses (key text PRIMARY KEY, system text, system_label text, model text NOT NULL, app text NOT NULL,
     first_seen timestamptz NOT NULL, last_seen timestamptz NOT NULL, count integer NOT NULL);`,
];

/** Check-in events kept for pairing probes; older ones are pruned. */
const CHECK_IN_KEEP = 2000;

/** One initialize, as the client described itself. Kept so a probe can be paired with the check-in it followed. */
export interface CheckInRecord { capturedAt: string; key: string; name: string; title: string | null; version: string | null; userAgent: string | null }

const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v === null || v === undefined ? null : new Date(String(v)).toISOString());

/**
 * The service's storage on Postgres: sightings, stamps, probes, the model overlay, client rules, and small state (kv).
 * Logs of agent connections keep only what the client says about itself (see the top of this file).
 */
export class Store {
  private constructor(readonly db: Db) {}

  static async open(db: Db): Promise<Store> {
    await db.query('CREATE TABLE IF NOT EXISTS schema_migrations (version integer PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
    const applied = new Set((await db.query<{ version: number }>('SELECT version FROM schema_migrations')).rows.map(r => r.version));
    for (let i = 0; i < MIGRATIONS.length; i++) {
      if (applied.has(i + 1)) continue;
      await db.transaction(async tx => {
        for (const statement of MIGRATIONS[i].split(/;\s*\n/).map(x => x.trim()).filter(Boolean)) await tx.query(statement);
        await tx.query('INSERT INTO schema_migrations (version) VALUES ($1)', [i + 1]);
      });
    }
    return new Store(db);
  }

  /** Set a sighting's review status. Returns the updated sighting, or null when it doesn't exist. */
  async setReview(key: string, review: SightingReview, options: { now?: Date; onlyIfAutomatic?: boolean } = {}): Promise<Sighting | null> {
    const { now = new Date(), onlyIfAutomatic = false } = options;
    const { rows } = await this.db.query(`UPDATE sightings
      SET status = $1, system = $2, note = $3, reviewed_at = $4, automatic = $5
      WHERE key = $6 AND (NOT $7::boolean OR automatic) RETURNING *`,
      [review.status, review.system ?? null, review.note ?? null, now, review.automatic, key, onlyIfAutomatic]);
    return rows[0] ? rowToSighting(rows[0]) : null;
  }

  async setProposal(key: string, outcome: ProposalOutcome) {
    await this.db.query('UPDATE sightings SET proposal = $1 WHERE key = $2', [JSON.stringify(outcome), key]);
    return this.getSighting(key);
  }

  /** Every raw name of a sighting a reviewer mapped to a system, normalised → system slug. */
  async reviewedNames(): Promise<Map<string, string>> {
    const map = new Map<string, string>();
    for (const s of await this.listSightings('altLabel')) {
      if (!s.system) continue;
      for (const n of s.names) map.set(sightingKey(n), s.system);
    }
    return map;
  }

  async listSightings(status?: SightingStatus): Promise<Sighting[]> {
    const r = status
      ? await this.db.query('SELECT * FROM sightings WHERE status = $1 ORDER BY last_seen DESC', [status])
      : await this.db.query('SELECT * FROM sightings ORDER BY last_seen DESC');
    return r.rows.map(rowToSighting);
  }

  /** Record one self-report. Returns the updated sighting, or null when the name is unusable. */
  async recordSighting(report: ClientSelfReport, source: SightingSource, now = new Date()): Promise<Sighting | null> {
    const name = clip(report.name);
    if (!name) return null;
    const key = sightingKey(name);
    return this.db.transaction(async tx => {
      const row = (await tx.query('SELECT * FROM sightings WHERE key = $1 FOR UPDATE', [key])).rows[0];
      const at = now.toISOString();
      const s: Sighting = row ? rowToSighting(row) : {
        key, names: [], titles: [], versions: [], userAgents: [], sources: [],
        firstSeen: at, lastSeen: at, count: 0, status: 'unreviewed', system: null, note: null, reviewedAt: null, automatic: true,
        proposal: null,
      };
      addTo(s.names, name);
      addTo(s.titles, clip(report.title));
      addTo(s.versions, clip(report.version));
      addTo(s.userAgents, clip(report.userAgent));
      if (!s.sources.includes(source)) s.sources.push(source);
      s.lastSeen = at;
      s.count += 1;
      await tx.query(`INSERT INTO sightings (key, names, titles, versions, user_agents, sources, first_seen, last_seen, count)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
        ON CONFLICT (key) DO UPDATE SET names = $2, titles = $3, versions = $4, user_agents = $5, sources = $6,
          last_seen = $8, count = $9`,
        [key, JSON.stringify(s.names), JSON.stringify(s.titles), JSON.stringify(s.versions), JSON.stringify(s.userAgents),
          JSON.stringify(s.sources), s.firstSeen, s.lastSeen, s.count]);
      return s;
    });
  }

  async getSighting(key: string): Promise<Sighting | null> {
    const row = (await this.db.query('SELECT * FROM sightings WHERE key = $1', [key])).rows[0];
    return row ? rowToSighting(row) : null;
  }

  async recordCheckIn(report: ClientSelfReport, now = new Date()) {
    const name = clip(report.name);
    if (!name) return;
    await this.db.query('INSERT INTO check_ins (captured_at, key, name, title, version, user_agent) VALUES ($1, $2, $3, $4, $5, $6)',
      [now, sightingKey(name), name, clip(report.title), clip(report.version), clip(report.userAgent)]);
    await this.db.query('DELETE FROM check_ins WHERE id <= (SELECT MAX(id) FROM check_ins) - $1', [CHECK_IN_KEEP]);
  }

  /**
   * Check-ins from exactly this user agent within `beforeMs` before `at` (and a minute after, for clock skew),
   * nearest first.
   */
  async checkInsNear(userAgent: string, at: Date, beforeMs = 60 * 60 * 1000, limit = 3): Promise<CheckInRecord[]> {
    const r = await this.db.query(`SELECT * FROM check_ins WHERE user_agent = $1 AND captured_at BETWEEN $2 AND $3
      ORDER BY ABS(EXTRACT(EPOCH FROM (captured_at - $4::timestamptz))), id DESC LIMIT $5`,
      [userAgent, new Date(at.getTime() - beforeMs), new Date(at.getTime() + 60_000), at, limit]);
    return r.rows.map(row => ({ capturedAt: iso(row.captured_at)!, key: row.key as string, name: row.name as string,
      title: (row.title as string | null) ?? null, version: (row.version as string | null) ?? null, userAgent: (row.user_agent as string | null) ?? null }));
  }

  async recordProbe(record: ProbeRecord) {
    await this.db.query('INSERT INTO probes (captured_at, record) VALUES ($1, $2)', [record.capturedAt, JSON.stringify(record)]);
  }

  async recordStamp(record: StampRecord) {
    await this.db.query('INSERT INTO stamps (captured_at, app, record) VALUES ($1, $2, $3)', [record.capturedAt, record.app, JSON.stringify(record)]);
  }

  async listStamps(limit = 100, app?: string): Promise<StampRecord[]> {
    const r = app
      ? await this.db.query<{ record: StampRecord }>('SELECT record FROM stamps WHERE app = $1 ORDER BY id DESC LIMIT $2', [app, limit])
      : await this.db.query<{ record: StampRecord }>('SELECT record FROM stamps ORDER BY id DESC LIMIT $1', [limit]);
    return r.rows.map(x => x.record);
  }

  async listProbes(limit = 100): Promise<(ProbeRecord & { id: number })[]> {
    return (await this.db.query<{ id: number; record: ProbeRecord }>('SELECT id, record FROM probes ORDER BY id DESC LIMIT $1', [limit]))
      .rows.map(x => ({ ...x.record, id: Number(x.id) }));
  }

  async getProbe(id: number): Promise<(ProbeRecord & { id: number }) | null> {
    const row = (await this.db.query<{ record: ProbeRecord }>('SELECT record FROM probes WHERE id = $1', [id])).rows[0];
    return row ? { ...row.record, id } : null;
  }

  /** Client rules are seeded once from the repo's data/clients.json; afterwards the admin page owns them. */
  async clientRulesSeeded() { return (await this.getValue<boolean>('clients.seeded')) === true; }

  async seedClientRules(rules: ClientFingerprint[]) {
    const at = new Date();
    await this.db.transaction(async tx => {
      await tx.query('DELETE FROM client_rules');
      for (const [i, rule] of rules.entries()) {
        await tx.query('INSERT INTO client_rules (position, rule, updated_at) VALUES ($1, $2, $3)', [i, JSON.stringify(rule), at]);
      }
      await setValueIn(tx, 'clients.revision', 1);
      await setValueIn(tx, 'clients.seeded', true);
    });
  }

  async clientRulesRevision() { return (await this.getValue<number>('clients.revision')) ?? 0; }

  async listClientRules(): Promise<ClientRuleEntry[]> {
    return (await this.db.query('SELECT * FROM client_rules ORDER BY position, id')).rows.map((r, i) => ({
      id: r.id as number, position: i, rule: r.rule as ClientFingerprint, updatedAt: iso(r.updated_at)!,
    }));
  }

  async getClientRule(id: number) { return (await this.listClientRules()).find(e => e.id === id) ?? null; }

  /**
   * Insert a rule at `position` (default: the end), or replace one by id, moving it when `position` is given.
   * Positions are renumbered 0..n-1 and the revision bumped.
   */
  async saveClientRule(rule: ClientFingerprint, opts: { id?: number; position?: number } = {}): Promise<ClientRuleEntry> {
    const rowId = await this.db.transaction(async tx => {
      // Concurrent saves would each renumber from their own read of the order: take the revision row first.
      await lockRevision(tx, 'clients.revision');
      const order = (await tx.query<{ id: number }>('SELECT id FROM client_rules ORDER BY position, id')).rows.map(r => r.id);
      let rid: number;
      let at: number;
      if (opts.id === undefined) {
        rid = (await tx.query<{ id: number }>('INSERT INTO client_rules (position, rule, updated_at) VALUES ($1, $2, $3) RETURNING id',
          [order.length, JSON.stringify(rule), new Date()])).rows[0].id;
        at = opts.position ?? order.length;
      } else {
        rid = opts.id;
        await tx.query('UPDATE client_rules SET rule = $1, updated_at = $2 WHERE id = $3', [JSON.stringify(rule), new Date(), rid]);
        const was = order.indexOf(rid);
        if (was >= 0) order.splice(was, 1);
        at = opts.position ?? (was >= 0 ? was : order.length);
      }
      order.splice(Math.max(0, Math.min(at, order.length)), 0, rid);
      for (const [i, id] of order.entries()) await tx.query('UPDATE client_rules SET position = $1 WHERE id = $2', [i, id]);
      await bumpRevision(tx, 'clients.revision');
      return rid;
    });
    return (await this.getClientRule(rowId))!;
  }

  async deleteClientRule(id: number) {
    return this.db.transaction(async tx => {
      await lockRevision(tx, 'clients.revision');
      const r = await tx.query('DELETE FROM client_rules WHERE id = $1', [id]);
      if (r.rowCount) await bumpRevision(tx, 'clients.revision');
      return r.rowCount > 0;
    });
  }

  /** The overlay is seeded once from the repo's data/overlay.json; afterwards the admin page owns it. */
  async overlaySeeded() { return (await this.getValue<boolean>('overlay.seeded')) === true; }

  /** Seed the overlay, and curated systems' lists given as entry labels (overlay.json's `curated`). */
  async seedOverlay(entries: OverlayInput[], revision: number, curated: Record<string, string[]> = {}, retirements: ModelRetirement[] = []) {
    const at = new Date();
    await this.db.transaction(async tx => {
      await tx.query('DELETE FROM overlay');
      await tx.query('DELETE FROM curated_systems');
      const ids = new Map<string, number>();
      for (const [i, e] of entries.entries()) {
        const r = await tx.query<{ id: number }>(`INSERT INTO overlay (label, label_key, model, local, systems, note, position, updated_at, local_model)
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
          [e.label, sightingKey(e.label), e.model ?? null, !!e.local, JSON.stringify(e.systems ?? []), e.note ?? null, i, at, e.localModel ?? null]);
        ids.set(sightingKey(e.label), r.rows[0].id);
      }
      for (const [system, labels] of Object.entries(curated)) {
        const list = labels.map(l => ids.get(sightingKey(l)));
        if (list.some(id => id === undefined)) throw new Error(`curated ${system}: unknown overlay label in ${JSON.stringify(labels)}`);
        await tx.query('INSERT INTO curated_systems (system, entries, updated_at) VALUES ($1, $2, $3)', [system, JSON.stringify(list), at]);
      }
      for (const retirement of retirements) {
        await tx.query('INSERT INTO model_retirements (key, record) VALUES ($1, $2) ON CONFLICT (key) DO NOTHING',
          [modelKey(retirement), JSON.stringify(retirement)]);
      }
      await setValueIn(tx, 'overlay.revision', revision);
      await setValueIn(tx, 'overlay.seeded', true);
    });
  }

  /**
   * Add catalog entries that are not already stored, and fill systems only where a stored entry has none.
   * Existing labels, notes, models, and non-empty system lists are left as the admin saved them.
   */
  async addMissingCatalog(entries: OverlayInput[]): Promise<{ added: number; systemsFilled: number }> {
    return this.db.transaction(async tx => {
      await lockRevision(tx, 'overlay.revision');
      const existing = (await tx.query('SELECT * FROM overlay ORDER BY position, id')).rows.map(rowToOverlay);
      const byLabel = new Map(existing.map(entry => [sightingKey(entry.label), entry]));
      let position = existing.reduce((max, entry) => Math.max(max, entry.id), -1);
      const at = new Date();
      let added = 0;
      let systemsFilled = 0;
      for (const entry of entries) {
        const key = sightingKey(entry.label);
        const found = byLabel.get(key);
        const systems = entry.systems ?? [];
        if (!found) {
          position += 1;
          await tx.query(`INSERT INTO overlay (label, label_key, model, local, systems, note, position, updated_at, local_model)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
            [entry.label, key, entry.model ?? null, !!entry.local, JSON.stringify(systems), entry.note ?? null, position, at, entry.localModel ?? null]);
          added += 1;
        } else if (found.systems.length === 0 && systems.length > 0) {
          await tx.query('UPDATE overlay SET systems = $1, updated_at = $2 WHERE id = $3', [JSON.stringify(systems), at, found.id]);
          systemsFilled += 1;
        }
      }
      if (added || systemsFilled) await bumpRevision(tx);
      return { added, systemsFilled };
    });
  }

  async overlayRevision() { return (await this.getValue<number>('overlay.revision')) ?? 0; }

  async listOverlay(): Promise<OverlayEntry[]> {
    return (await this.db.query('SELECT * FROM overlay ORDER BY position, id')).rows.map(rowToOverlay);
  }

  async getOverlay(id: number) { return (await this.listOverlay()).find(e => e.id === id) ?? null; }

  async listRetirements({ includeUndone = false } = {}) {
    const { rows } = await this.db.query<{ key: string; record: ModelRetirement }>('SELECT key, record FROM model_retirements ORDER BY key');
    return new Map(rows.filter(r => includeUndone || !r.record.undoneAt).map(r => [r.key, r.record]));
  }

  async retireModel(id: number, details: { effectiveOn: string | null; note: string | null }, lookup: (id: string) => TableModel | undefined) {
    return this.db.transaction(async tx => {
      await lockRevision(tx, 'overlay.revision');
      const row = (await tx.query('SELECT * FROM overlay WHERE id = $1', [id])).rows[0];
      if (!row) return null;
      const entry = rowToOverlay(row);
      const key = modelKey(entry);
      const previous = (await tx.query<{ record: ModelRetirement }>('SELECT record FROM model_retirements WHERE key = $1', [key])).rows[0]?.record;
      const version = (await new Store(tx).overlayRevision()) + 1;
      const record: ModelRetirement = { ...details, label: previous?.label ?? entry.label, model: entry.model,
        ...(entry.localModel ? { localModel: entry.localModel } : {}), version,
        snapshot: previous?.snapshot ?? (entry.model ? lookup(entry.model)
          ?? { id: entry.model, provider: entry.model.split('/')[0], name: entry.label } : null),
        recordedAt: previous && !previous.undoneAt ? previous.recordedAt : new Date().toISOString() };
      const released = record.snapshot?.released;
      if (record.effectiveOn && released && /^\d{4}-\d{2}-\d{2}$/.test(released) && record.effectiveOn < released) {
        throw new RetiredModelError('The effective retirement date predates this model’s release.');
      }
      await tx.query('INSERT INTO model_retirements (key, record) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET record = EXCLUDED.record',
        [key, JSON.stringify(record)]);
      await bumpRevision(tx);
      return record;
    });
  }

  async undoModelRetirement(id: number, version: string) {
    return this.db.transaction(async tx => {
      await lockRevision(tx, 'overlay.revision');
      const row = (await tx.query('SELECT * FROM overlay WHERE id = $1', [id])).rows[0];
      if (!row) return null;
      const key = modelKey(rowToOverlay(row));
      const previous = (await tx.query<{ record: ModelRetirement }>('SELECT record FROM model_retirements WHERE key = $1', [key])).rows[0]?.record;
      if (previous && String(previous.version ?? previous.recordedAt) !== version) {
        throw new RetiredModelError('This retirement changed. Reload the catalog before undoing it.');
      }
      if (!previous || previous.undoneAt) return previous ?? null;
      const record = { ...previous, undoneAt: new Date().toISOString() };
      await tx.query('UPDATE model_retirements SET record = $1 WHERE key = $2', [JSON.stringify(record), key]);
      await bumpRevision(tx);
      return record;
    });
  }

  async listOfferRemovals(system: string) {
    return (await this.db.query<{ record: OfferRemoval }>('SELECT record FROM offer_removals WHERE system = $1 ORDER BY id DESC LIMIT 100',
      [system])).rows.map(r => r.record);
  }

  /**
   * Insert or update one entry (by id) and bump the revision. Throws on a duplicate label. Naming a curated
   * system in the entry's `systems` adds the entry to that system's list.
   */
  async saveOverlay(input: OverlayInput, id?: number, effectiveOn: string | null = null): Promise<OverlayEntry> {
    const key = sightingKey(input.label);
    const rowId = await this.db.transaction(async tx => {
      // Every overlay write takes the revision row first, so it can't interleave with setOffers.
      await lockRevision(tx, 'overlay.revision');
      const clash = (await tx.query<{ id: number }>('SELECT id FROM overlay WHERE label_key = $1', [key])).rows[0];
      if (clash && clash.id !== id) throw new Error(`duplicate label: ${input.label}`);
      const retirements = await new Store(tx).listRetirements();
      const previousRow = id === undefined ? null : (await tx.query('SELECT * FROM overlay WHERE id = $1', [id])).rows[0];
      const previous = previousRow ? rowToOverlay(previousRow) : null;
      const localModel = input.local ? (input.localModel === undefined ? previous?.localModel ?? null : input.localModel) : null;
      const updated = { ...input, localModel };
      if (retirements.has(modelKey(updated)) || (previous && retirements.has(modelKey(previous)))) {
        throw new RetiredModelError('Retired models remain in the historical catalog.');
      }
      const args = [input.label, key, input.model, input.local, JSON.stringify(input.systems), input.note, new Date(), localModel];
      let rid = id;
      if (id === undefined) {
        const position = ((await tx.query<{ p: number | null }>('SELECT MAX(position) AS p FROM overlay')).rows[0]?.p ?? -1) + 1;
        rid = (await tx.query<{ id: number }>(`INSERT INTO overlay (label, label_key, model, local, systems, note, updated_at, local_model, position)
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`, [...args, position])).rows[0].id;
      } else {
        await tx.query(`UPDATE overlay SET label = $1, label_key = $2, model = $3, local = $4, systems = $5, note = $6,
          updated_at = $7, local_model = $8 WHERE id = $9`, [...args, id]);
      }
      const curated = new Map((await tx.query<{ system: string; entries: number[] }>('SELECT system, entries FROM curated_systems')).rows
        .map(row => [row.system, new Set(row.entries)]));
      if (previous) {
        const identityChanged = modelKey(previous) !== modelKey(updated);
        for (const system of new Set([...previous.systems, ...curated.keys()])) {
          if (isOffered(system, previous, curated) && (identityChanged || !isOffered(system, { ...updated, id: previous.id }, curated))) {
            await recordOfferRemoval(tx, system, previous, effectiveOn, new Date());
          }
        }
      }
      for (const system of input.systems) {
        const list = curated.get(system);
        if (!list || list.has(rid!)) continue;
        list.add(rid!);
        await tx.query('UPDATE curated_systems SET entries = $1, updated_at = $2 WHERE system = $3', [JSON.stringify([...list]), new Date(), system]);
      }
      if (previous?.model && modelKey(previous) !== modelKey(updated)) await declineModel(tx, previous.model);
      await bumpRevision(tx);
      return rid!;
    });
    return (await this.getOverlay(rowId))!;
  }

  /** Curated systems and the overlay entry ids each offers. Systems not listed are open. */
  async listCurated(): Promise<Map<string, Set<number>>> {
    const r = await this.db.query<{ system: string; entries: number[] }>('SELECT system, entries FROM curated_systems ORDER BY system');
    return new Map(r.rows.map(row => [row.system, new Set(row.entries)]));
  }

  /**
   * Set what one system offers. A curated list overrides the model-by-model assignments.
   * In open mode, update those assignments without changing any other system.
   */
  async setOffers(system: string, mode: 'open' | 'curated', ids: number[], effectiveOn: string | null = null) {
    await this.db.transaction(async tx => {
      await lockRevision(tx, 'overlay.revision');
      const entries = (await tx.query('SELECT * FROM overlay ORDER BY position, id')).rows.map(rowToOverlay);
      const known = new Set(entries.map(e => e.id));
      const unknown = ids.filter(id => !known.has(id));
      if (unknown.length) throw new Error(`unknown overlay entries: ${unknown.join(', ')}`);
      const want = new Set(ids);
      const at = new Date();
      const scoped = new Store(tx);
      const retirements = await scoped.listRetirements();
      const curated = await scoped.listCurated();
      if (entries.some(e => want.has(e.id) && retirements.has(modelKey(e)))) {
        throw new RetiredModelError('Retired models cannot be offered in a picker.');
      }
      for (const e of entries) {
        if (retirements.has(modelKey(e))) {
          // Retain hidden assignments from either prior mode so undo can restore them.
          if (mode === 'curated' && isOffered(system, e, curated)) want.add(e.id);
        } else if (isOffered(system, e, curated) && !want.has(e.id)) {
          await recordOfferRemoval(tx, system, e, effectiveOn, at);
        }
      }
      if (mode === 'open') {
        for (const e of entries) {
          if (retirements.has(modelKey(e))) continue;
          const has = e.systems.includes(system);
          if (has === want.has(e.id)) continue;
          const systems = has ? e.systems.filter(s => s !== system) : [...e.systems, system];
          await tx.query('UPDATE overlay SET systems = $1, updated_at = $2 WHERE id = $3', [JSON.stringify(systems), at, e.id]);
        }
      }
      if (mode === 'curated') {
        await tx.query(`INSERT INTO curated_systems (system, entries, updated_at) VALUES ($1, $2, $3)
          ON CONFLICT (system) DO UPDATE SET entries = EXCLUDED.entries, updated_at = EXCLUDED.updated_at`, [system, JSON.stringify([...want]), at]);
      } else {
        await tx.query('DELETE FROM curated_systems WHERE system = $1', [system]);
      }
      await bumpRevision(tx);
    });
  }

  async deleteOverlay(id: number) {
    return this.db.transaction(async tx => {
      await lockRevision(tx, 'overlay.revision');
      const row = (await tx.query('SELECT * FROM overlay WHERE id = $1', [id])).rows[0];
      if (!row) return false;
      const entry = rowToOverlay(row);
      const scoped = new Store(tx);
      if ((await scoped.listRetirements()).has(modelKey(entry))) {
        throw new RetiredModelError('Retired models remain in the historical catalog.');
      }
      const curated = await scoped.listCurated();
      for (const system of new Set([...entry.systems, ...curated.keys()])) {
        if (isOffered(system, entry, curated)) await recordOfferRemoval(tx, system, entry, null, new Date());
      }
      const r = await tx.query('DELETE FROM overlay WHERE id = $1', [id]);
      if (r.rowCount) {
        // Curated lists drop the entry too.
        const lists = (await tx.query<{ system: string; entries: number[] }>('SELECT system, entries FROM curated_systems')).rows;
        for (const l of lists.filter(x => x.entries.includes(id))) {
          await tx.query('UPDATE curated_systems SET entries = $1 WHERE system = $2', [JSON.stringify(l.entries.filter(x => x !== id)), l.system]);
        }
        if (entry.model) await declineModel(tx, entry.model);
        await bumpRevision(tx);
      }
      return r.rowCount > 0;
    });
  }

  async modelSyncState(): Promise<ModelSyncState> {
    return { entries: await this.listOverlay(), curated: await this.listCurated(), retirements: await this.listRetirements(),
      declined: (await this.getValue<string[]>('models.declined')) ?? [], previous: await this.getValue<ModelSnapshot>('models.snapshot'),
      status: (await this.getValue<ModelSyncStatus>('models.status')) ?? NO_SYNC };
  }

  /** Plan and apply one models.dev sync while overlay edits wait. If the plan throws, nothing changes. */
  async applyModelSync(plan: (state: ModelSyncState) => ModelSyncPlan): Promise<ModelSyncPlan> {
    return this.db.transaction(async tx => {
      await lockRevision(tx, 'overlay.revision');
      const result = plan(await new Store(tx).modelSyncState());
      const at = new Date();
      await addModels(tx, result.additions, at);
      for (const { id, model } of result.upgrades) {
        await tx.query('UPDATE overlay SET model = $1, local = false, updated_at = $2 WHERE id = $3', [model, at, id]);
      }
      await setValueIn(tx, 'models.snapshot', result.snapshot);
      await setValueIn(tx, 'models.status', result.status);
      if (result.additions.length || result.upgrades.length) await bumpRevision(tx);
      return result;
    });
  }

  async failModelSync(at: string, error: string) {
    const status = (await this.getValue<ModelSyncStatus>('models.status')) ?? NO_SYNC;
    await this.setValue('models.status', { ...status, lastAttempt: at, lastError: error });
  }

  /** Count the models a document credits. True when one of them wasn't on record. */
  async recordModelUses(uses: readonly ModelUse[], app: string, now = new Date()): Promise<boolean> {
    let fresh = false;
    for (const [key, use] of new Map(uses.map(u => [`${u.system ?? ''}:${sightingKey(u.model)}`, u]))) {
      const { rows } = await this.db.query<{ count: number }>(`INSERT INTO model_uses (key, system, system_label, model, app, first_seen, last_seen, count)
        VALUES ($1, $2, $3, $4, $5, $6, $6, 1)
        ON CONFLICT (key) DO UPDATE SET last_seen = EXCLUDED.last_seen, app = EXCLUDED.app, count = model_uses.count + 1 RETURNING count`,
        [key, use.system, use.systemLabel, use.model, app, now]);
      if (Number(rows[0].count) === 1) fresh = true;
    }
    return fresh;
  }

  async modelUses(): Promise<UsedModel[]> {
    return (await this.db.query('SELECT * FROM model_uses ORDER BY first_seen, key')).rows.map(r => ({ key: r.key as string,
      system: (r.system as string | null) ?? null, systemLabel: (r.system_label as string | null) ?? null, model: r.model as string,
      app: r.app as string, firstSeen: iso(r.first_seen)!, lastSeen: iso(r.last_seen)!, count: Number(r.count) }));
  }

  /** Plan and add credited models the catalog lacks, while overlay edits wait. */
  async applyUsedModels<T extends { additions: OverlayInput[]; status: ModelSyncStatus }>(plan: (state: ModelSyncState, uses: UsedModel[]) => T): Promise<T> {
    return this.db.transaction(async tx => {
      await lockRevision(tx, 'overlay.revision');
      const store = new Store(tx);
      const result = plan(await store.modelSyncState(), await store.modelUses());
      if (result.additions.length) {
        await addModels(tx, result.additions, new Date());
        await setValueIn(tx, 'models.status', result.status);
        await bumpRevision(tx);
      }
      return result;
    });
  }

  async dismissedModelNotices() { return (await this.getValue<string[]>('models.dismissed')) ?? []; }

  async dismissModelNotice(key: string) {
    await this.db.transaction(async tx => {
      await lockRevision(tx, 'overlay.revision');
      const keys = await new Store(tx).dismissedModelNotices();
      if (!keys.includes(key)) await setValueIn(tx, 'models.dismissed', [...keys, key]);
    });
  }

  /** Capture entries, membership and revision together while overlay and client-rule edits wait. */
  async tableSettings() {
    return this.db.transaction(async tx => {
      const store = new Store(tx);
      let overlay = null;
      let clients = null;
      if (await store.overlaySeeded()) {
        await lockRevision(tx, 'overlay.revision');
        overlay = { entries: await store.listOverlay(), curated: await store.listCurated(),
          retirements: await store.listRetirements({ includeUndone: true }), revision: await store.overlayRevision() };
      }
      if (await store.clientRulesSeeded()) {
        await lockRevision(tx, 'clients.revision');
        clients = { entries: await store.listClientRules(), revision: await store.clientRulesRevision() };
      }
      return { overlay, clients, models: await store.getValue<ModelSnapshot>('models.snapshot') };
    });
  }

  async getValue<T>(key: string): Promise<T | null> {
    const row = (await this.db.query<{ value: T }>('SELECT value FROM kv WHERE key = $1', [key])).rows[0];
    return row ? row.value : null;
  }

  async setValue(key: string, value: unknown) { await setValueIn(this.db, key, value); }

  async setValues(values: Record<string, unknown>) {
    await this.db.transaction(async tx => {
      for (const [key, value] of Object.entries(values)) await setValueIn(tx, key, value);
    });
  }

  async close() { await this.db.close(); }
}

async function setValueIn(db: Db, key: string, value: unknown) {
  await db.query('INSERT INTO kv (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value', [key, JSON.stringify(value)]);
}

/** Append models.dev entries to the catalog. */
async function addModels(tx: Db, additions: readonly OverlayInput[], at: Date) {
  let position = (await tx.query<{ p: number | null }>('SELECT MAX(position) AS p FROM overlay')).rows[0]?.p ?? -1;
  for (const e of additions) {
    position += 1;
    await tx.query(`INSERT INTO overlay (label, label_key, model, local, systems, note, position, updated_at)
      VALUES ($1, $2, $3, false, $4, $5, $6, $7)`,
      [e.label, sightingKey(e.label), e.model, JSON.stringify(e.systems), e.note, position, at]);
  }
}

/** Remember a model someone took out of the catalog, so a models.dev sync doesn't put it back. */
async function declineModel(db: Db, model: string) {
  const rows = (await db.query<{ value: string[] }>("SELECT value FROM kv WHERE key = 'models.declined'")).rows;
  await setValueIn(db, 'models.declined', [...new Set([...(rows[0]?.value ?? []), model.toLowerCase()])]);
}

async function recordOfferRemoval(db: Db, system: string, entry: OverlayEntry, effectiveOn: string | null, at: Date) {
  const record: OfferRemoval = { label: entry.label, model: entry.model, recordedAt: at.toISOString(), effectiveOn };
  await db.query('INSERT INTO offer_removals (system, record) VALUES ($1, $2)', [system, JSON.stringify(record)]);
}

/** Lock a revision row for the rest of the transaction, creating it when missing. */
async function lockRevision(db: Db, key: string) {
  await db.query('INSERT INTO kv (key, value) VALUES ($1, $2) ON CONFLICT (key) DO NOTHING', [key, '0']);
  await db.query('SELECT value FROM kv WHERE key = $1 FOR UPDATE', [key]);
}

async function bumpRevision(db: Db, key = 'overlay.revision') {
  const current = (await db.query<{ value: number }>('SELECT value FROM kv WHERE key = $1 FOR UPDATE', [key])).rows[0]?.value ?? 0;
  await setValueIn(db, key, Number(current) + 1);
}

function rowToOverlay(r: Record<string, unknown>): OverlayEntry {
  return {
    id: r.id as number, label: r.label as string, model: (r.model as string | null) ?? null, local: r.local === true,
    ...((r.local_model as string | null) ? { localModel: r.local_model as string } : {}),
    systems: r.systems as string[], note: (r.note as string | null) ?? null, updatedAt: iso(r.updated_at)!,
  };
}

function rowToSighting(row: Record<string, unknown>): Sighting {
  return {
    key: row.key as string,
    names: row.names as string[], titles: row.titles as string[], versions: row.versions as string[],
    userAgents: row.user_agents as string[], sources: row.sources as SightingSource[],
    firstSeen: iso(row.first_seen)!, lastSeen: iso(row.last_seen)!,
    count: row.count as number,
    status: row.status as SightingStatus,
    system: (row.system as string | null) ?? null,
    note: (row.note as string | null) ?? null,
    reviewedAt: iso(row.reviewed_at),
    automatic: row.automatic !== false,
    proposal: (row.proposal as ProposalOutcome | null) ?? null,
  };
}

/**
 * Per-key rate limit on sighting writes: at most `perKey` writes per window for one name, and at most
 * `newKeys` previously unseen names per window overall, so a misbehaving client cannot flood the queue.
 */
export class SightingLimiter {
  private hits = new Map<string, number[]>();
  private fresh: number[] = [];

  constructor(private perKey = 30, private newKeys = 50, private windowMs = 60 * 60 * 1000) {}

  allow(key: string, isNew: boolean, now = Date.now()): boolean {
    const since = now - this.windowMs;
    const list = (this.hits.get(key) ?? []).filter(t => t > since);
    this.fresh = this.fresh.filter(t => t > since);
    if (list.length >= this.perKey) return false;
    if (isNew && this.fresh.length >= this.newKeys) return false;
    list.push(now);
    this.hits.set(key, list);
    if (isNew) this.fresh.push(now);
    return true;
  }
}
