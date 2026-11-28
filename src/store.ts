import Database from 'better-sqlite3';

/**
 * Sightings and probes. Privacy rule (handoff from terminology-mcp): store only what a client says about
 * itself (name, title, version, user agent, protocol metadata keys). Never a user, Access subject,
 * session id, IP address or request content.
 */

export type SightingSource = 'initialize' | 'probe' | 'forward' | 'stamp';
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
}

/** One model-overlay entry: a picker label mapped to a models.dev id, or a flagged local exception. */
export interface OverlayEntry {
  id: number;
  label: string;
  model: string | null;
  local: boolean;
  systems: string[];
  note: string | null;
  updatedAt: string;
}
export type OverlayInput = Omit<OverlayEntry, 'id' | 'updatedAt'>;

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
    | { unidentified: true; clientName: string | null };
  collaboration: string | null;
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

export class Store {
  readonly db: Database.Database;

  constructor(path: string) {
    this.db = new Database(path);
    this.db.pragma('journal_mode = WAL');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS sightings (
        key TEXT PRIMARY KEY,
        names TEXT NOT NULL,
        titles TEXT NOT NULL,
        versions TEXT NOT NULL,
        user_agents TEXT NOT NULL,
        sources TEXT NOT NULL,
        first_seen TEXT NOT NULL,
        last_seen TEXT NOT NULL,
        count INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'unreviewed'
      ) STRICT;
      CREATE TABLE IF NOT EXISTS stamps (
        id INTEGER PRIMARY KEY,
        captured_at TEXT NOT NULL,
        app TEXT NOT NULL,
        record TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS overlay (
        id INTEGER PRIMARY KEY,
        label TEXT NOT NULL,
        label_key TEXT NOT NULL UNIQUE,
        model TEXT,
        local INTEGER NOT NULL DEFAULT 0,
        systems TEXT NOT NULL DEFAULT '[]',
        note TEXT,
        position INTEGER NOT NULL,
        updated_at TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS kv (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS probes (
        id INTEGER PRIMARY KEY,
        captured_at TEXT NOT NULL,
        record TEXT NOT NULL
      ) STRICT;
    `);
    const columns = new Set((this.db.prepare('PRAGMA table_info(sightings)').all() as { name: string }[]).map(c => c.name));
    for (const [name, type] of [['system', 'TEXT'], ['note', 'TEXT'], ['reviewed_at', 'TEXT'], ['automatic', 'INTEGER NOT NULL DEFAULT 1'],
      ['proposal', 'TEXT']]) {
      if (!columns.has(name)) this.db.exec(`ALTER TABLE sightings ADD COLUMN ${name} ${type}`);
    }
  }

  /** Set a sighting's review status. Returns the updated sighting, or null when it doesn't exist. */
  setReview(key: string, review: SightingReview, now = new Date()): Sighting | null {
    const result = this.db.prepare(`UPDATE sightings SET status = ?, system = ?, note = ?, reviewed_at = ?, automatic = ? WHERE key = ?`)
      .run(review.status, review.system ?? null, review.note ?? null, now.toISOString(), review.automatic ? 1 : 0, key);
    return result.changes ? this.getSighting(key) : null;
  }

  setProposal(key: string, outcome: ProposalOutcome) {
    this.db.prepare('UPDATE sightings SET proposal = ? WHERE key = ?').run(JSON.stringify(outcome), key);
    return this.getSighting(key);
  }

  /** Every raw name of a sighting a reviewer mapped to a system, normalised → system slug. */
  reviewedNames(): Map<string, string> {
    const map = new Map<string, string>();
    for (const s of this.listSightings('altLabel')) {
      if (!s.system) continue;
      for (const n of s.names) map.set(sightingKey(n), s.system);
    }
    return map;
  }

  listSightings(status?: SightingStatus): Sighting[] {
    const rows = (status
      ? this.db.prepare('SELECT * FROM sightings WHERE status = ? ORDER BY last_seen DESC').all(status)
      : this.db.prepare('SELECT * FROM sightings ORDER BY last_seen DESC').all()) as Record<string, unknown>[];
    return rows.map(rowToSighting);
  }

  /** Record one self-report. Returns the updated sighting, or null when the name is unusable. */
  recordSighting(report: ClientSelfReport, source: SightingSource, now = new Date()): Sighting | null {
    const name = clip(report.name);
    if (!name) return null;
    const key = sightingKey(name);
    const at = now.toISOString();
    const existing = this.getSighting(key);
    const s: Sighting = existing ?? {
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
    this.db.prepare(`
      INSERT INTO sightings (key, names, titles, versions, user_agents, sources, first_seen, last_seen, count, status, automatic)
      VALUES (@key, @names, @titles, @versions, @userAgents, @sources, @firstSeen, @lastSeen, @count, @status, 1)
      ON CONFLICT(key) DO UPDATE SET names = @names, titles = @titles, versions = @versions,
        user_agents = @userAgents, sources = @sources, last_seen = @lastSeen, count = @count
    `).run({
      key: s.key, firstSeen: s.firstSeen, lastSeen: s.lastSeen, count: s.count, status: s.status,
      names: JSON.stringify(s.names), titles: JSON.stringify(s.titles), versions: JSON.stringify(s.versions),
      userAgents: JSON.stringify(s.userAgents), sources: JSON.stringify(s.sources),
    });
    return s;
  }

  getSighting(key: string): Sighting | null {
    const row = this.db.prepare('SELECT * FROM sightings WHERE key = ?').get(key) as Record<string, unknown> | undefined;
    return row ? rowToSighting(row) : null;
  }

  recordProbe(record: ProbeRecord) {
    this.db.prepare('INSERT INTO probes (captured_at, record) VALUES (?, ?)').run(record.capturedAt, JSON.stringify(record));
  }

  recordStamp(record: StampRecord) {
    this.db.prepare('INSERT INTO stamps (captured_at, app, record) VALUES (?, ?, ?)')
      .run(record.capturedAt, record.app, JSON.stringify(record));
  }

  listStamps(limit = 100, app?: string): StampRecord[] {
    const rows = (app
      ? this.db.prepare('SELECT record FROM stamps WHERE app = ? ORDER BY id DESC LIMIT ?').all(app, limit)
      : this.db.prepare('SELECT record FROM stamps ORDER BY id DESC LIMIT ?').all(limit)) as { record: string }[];
    return rows.map(r => JSON.parse(r.record));
  }

  listProbes(limit = 100): ProbeRecord[] {
    return (this.db.prepare('SELECT record FROM probes ORDER BY id DESC LIMIT ?').all(limit) as { record: string }[])
      .map(r => JSON.parse(r.record));
  }

  /** The overlay is seeded once from the repo's data/overlay.json; afterwards the admin page owns it. */
  overlaySeeded() { return this.getValue<boolean>('overlay.seeded') === true; }

  seedOverlay(entries: OverlayInput[], revision: number) {
    const insert = this.db.prepare(`INSERT INTO overlay (label, label_key, model, local, systems, note, position, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
    const at = new Date().toISOString();
    this.db.transaction(() => {
      this.db.exec('DELETE FROM overlay');
      entries.forEach((e, i) => insert.run(e.label, sightingKey(e.label), e.model ?? null, e.local ? 1 : 0,
        JSON.stringify(e.systems ?? []), e.note ?? null, i, at));
      this.setValue('overlay.revision', revision);
      this.setValue('overlay.seeded', true);
    })();
  }

  overlayRevision() { return this.getValue<number>('overlay.revision') ?? 0; }

  listOverlay(): OverlayEntry[] {
    return (this.db.prepare('SELECT * FROM overlay ORDER BY position, id').all() as Record<string, unknown>[]).map(r => ({
      id: r.id as number, label: r.label as string, model: (r.model as string | null) ?? null, local: r.local === 1,
      systems: JSON.parse(r.systems as string), note: (r.note as string | null) ?? null, updatedAt: r.updated_at as string,
    }));
  }

  getOverlay(id: number) { return this.listOverlay().find(e => e.id === id) ?? null; }

  /** Insert or update one entry (by id) and bump the revision. Throws on a duplicate label. */
  saveOverlay(input: OverlayInput, id?: number): OverlayEntry {
    const at = new Date().toISOString();
    const key = sightingKey(input.label);
    const clash = this.db.prepare('SELECT id FROM overlay WHERE label_key = ?').get(key) as { id: number } | undefined;
    if (clash && clash.id !== id) throw new Error(`duplicate label: ${input.label}`);
    const args = [input.label, key, input.model, input.local ? 1 : 0, JSON.stringify(input.systems), input.note, at] as const;
    let rowId = id;
    this.db.transaction(() => {
      if (id === undefined) {
        const position = ((this.db.prepare('SELECT MAX(position) AS p FROM overlay').get() as { p: number | null }).p ?? -1) + 1;
        rowId = Number(this.db.prepare(`INSERT INTO overlay (label, label_key, model, local, systems, note, updated_at, position)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(...args, position).lastInsertRowid);
      } else {
        this.db.prepare(`UPDATE overlay SET label = ?, label_key = ?, model = ?, local = ?, systems = ?, note = ?, updated_at = ?
          WHERE id = ?`).run(...args, id);
      }
      this.setValue('overlay.revision', this.overlayRevision() + 1);
    })();
    return this.getOverlay(rowId!)!;
  }

  deleteOverlay(id: number) {
    const changes = this.db.prepare('DELETE FROM overlay WHERE id = ?').run(id).changes;
    if (changes) this.setValue('overlay.revision', this.overlayRevision() + 1);
    return changes > 0;
  }

  getValue<T>(key: string): T | null {
    const row = this.db.prepare('SELECT value FROM kv WHERE key = ?').get(key) as { value: string } | undefined;
    return row ? JSON.parse(row.value) as T : null;
  }

  setValue(key: string, value: unknown) {
    this.db.prepare('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, JSON.stringify(value));
  }

  close() { this.db.close(); }
}

function rowToSighting(row: Record<string, unknown>): Sighting {
  return {
    key: row.key as string,
    names: JSON.parse(row.names as string),
    titles: JSON.parse(row.titles as string),
    versions: JSON.parse(row.versions as string),
    userAgents: JSON.parse(row.user_agents as string),
    sources: JSON.parse(row.sources as string),
    firstSeen: row.first_seen as string,
    lastSeen: row.last_seen as string,
    count: row.count as number,
    status: row.status as SightingStatus,
    system: (row.system as string | null) ?? null,
    note: (row.note as string | null) ?? null,
    reviewedAt: (row.reviewed_at as string | null) ?? null,
    automatic: row.automatic === undefined ? true : row.automatic === 1,
    proposal: typeof row.proposal === 'string' ? JSON.parse(row.proposal) : null,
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
