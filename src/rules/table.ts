import { readFileSync } from 'node:fs';

/** Match table. Schema 2 separates picker offers from credit aliases. */
export interface TableSystem {
  slug: string; label: string; altLabels: string[]; status: string; provider: string | null;
  links?: { uri: string; match: string }[];
  /** Explicit generative-systems collections the product belongs to, e.g. chat-assistants. Informational. */
  sets?: string[];
}
export interface Retirement { effectiveOn: string | null; recordedAt: string }
export interface TableModel {
  id: string; provider: string; name: string; family?: string | null; released?: string | null; status?: string | null;
  retirement?: Retirement;
}
export interface ModelAlias { label: string; model: string | null; local?: boolean; localModel?: string | null; retirement?: Retirement }
export interface TableOverlay extends ModelAlias { systems?: string[] }
export interface ClientFingerprint {
  system: string;
  /** Credit a different system than the one matched (the Claude-family rule: claude-code → claude). */
  creditAs?: string;
  nameEquals?: string[];
  /** Case-insensitive regular expression on clientInfo.name. */
  namePattern?: string;
  titleEquals?: string[];
  /** Any of these _meta keys present. */
  metaKeys?: string[];
  userAgentEquals?: string[];
  /** Host of the Access-attested OAuth redirect URI. */
  redirectHosts?: string[];
  note?: string;
}
export interface MakerCrosswalk { provider: string; maker: string }
export interface MatchTable {
  schema: 1 | 2;
  sources: Record<string, unknown>;
  providers: { slug: string; label: string; altLabels?: string[]; status: string }[];
  systems: TableSystem[];
  /**
   * Originators in this models.dev snapshot (`sources.makerCensus`). Not a registry: the next snapshot
   * may omit a company. A provider absent here is not an originator in this table.
   */
  makers: { id: string; label: string }[];
  /**
   * generative-systems provider slug → models.dev maker id for this same snapshot, including pairs whose
   * strings match. A provider with no row is unmapped. See data/makers.json.
   */
  crosswalk?: MakerCrosswalk[];
  models: TableModel[];
  overlay: TableOverlay[];
  /** Complete alias catalog for credit resolution. Legacy tables carry their aliases in overlay. */
  modelAliases?: ModelAlias[];
  credit: { templates: Record<string, string>; preferred: string; maxLength: number };
  /** Additive in schema 1: client identification rules, in priority order. */
  clients?: ClientFingerprint[];
  /** Additive in schema 1: gateways whose sightings are never clients (e.g. the Cloudflare MCP portal). */
  infrastructure?: { label: string; userAgentEquals?: string[]; nameEquals?: string[] }[];
}

/** N(s): trimmed, whitespace collapsed, lowercased (conformance/README.md, "Normalisation"). */
export const N = (s: unknown) => String(s ?? '').trim().replace(/\s+/g, ' ').toLowerCase();

/** Indexed view of a match table. */
export class Table {
  readonly makers: Map<string, string>;
  /** generative-systems provider slug → models.dev maker id. Absent providers are unmapped. */
  readonly makerByProvider: Map<string, string>;
  readonly providerKeys = new Set<string>();
  readonly providerLabels = new Map<string, string>();
  readonly systems = new Map<string, { system: TableSystem; match: 'label' | 'altLabel' }>();
  readonly systemsBySlug = new Map<string, TableSystem>();
  readonly modelsById = new Map<string, TableModel>();
  readonly modelsByBareId = new Map<string, TableModel[]>();
  readonly makerModelsByName = new Map<string, TableModel[]>();
  readonly overlayByLabel = new Map<string, TableOverlay>();

  constructor(readonly t: MatchTable) {
    if (t.schema !== 1 && t.schema !== 2) throw new Error(`match table schema ${String(t.schema)} is not supported`);
    this.makers = new Map(t.makers.map(m => [m.id, m.label]));
    this.makerByProvider = new Map();
    const seenMakers = new Set<string>();
    for (const row of t.crosswalk ?? []) {
      if (!this.makers.has(row.maker)) throw new Error(`crosswalk ${row.provider} → ${row.maker}: unknown maker`);
      if (this.makerByProvider.has(row.provider) || seenMakers.has(row.maker)) {
        throw new Error(`crosswalk repeats ${row.provider} or ${row.maker}`);
      }
      this.makerByProvider.set(row.provider, row.maker);
      seenMakers.add(row.maker);
    }
    for (const p of t.providers) {
      this.providerKeys.add(N(p.label)); this.providerKeys.add(N(p.slug));
      for (const alt of p.altLabels ?? []) this.providerKeys.add(N(alt));
      this.providerLabels.set(p.slug, p.label);
    }
    for (const s of t.systems) {
      this.systemsBySlug.set(s.slug, s);
      for (const alt of s.altLabels) if (!this.systems.has(N(alt))) this.systems.set(N(alt), { system: s, match: 'altLabel' });
    }
    for (const s of t.systems) this.systems.set(N(s.label), { system: s, match: 'label' });
    for (const m of t.models) {
      this.modelsById.set(m.id.toLowerCase(), m);
      const bare = m.id.slice(m.id.indexOf('/') + 1).toLowerCase();
      if (!this.modelsByBareId.has(bare)) this.modelsByBareId.set(bare, []);
      this.modelsByBareId.get(bare)!.push(m);
      if (this.makers.has(m.provider)) {
        const key = N(m.name);
        if (!this.makerModelsByName.has(key)) this.makerModelsByName.set(key, []);
        this.makerModelsByName.get(key)!.push(m);
      }
    }
    for (const o of t.modelAliases ?? t.overlay) if (!this.overlayByLabel.has(N(o.label))) this.overlayByLabel.set(N(o.label), o);
  }

  /** The models.dev maker id for a generative-systems provider, or null when the provider is unmapped. */
  makerForProvider(provider: string | null | undefined): string | null {
    if (!provider) return null;
    return this.makerByProvider.get(provider) ?? null;
  }

  static load(path: string) { return new Table(JSON.parse(readFileSync(path, 'utf8')) as MatchTable); }

  pickerLabelFor(id: string) { return (this.t.modelAliases ?? this.t.overlay).find(o => o.model === id)?.label ?? null; }
}
