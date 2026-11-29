import { N, type Table } from './rules/table.js';

/**
 * Which picker entries each system offers. Every system is *open* unless it is *curated*:
 *
 * - an open system offers only entries that explicitly name it, e.g. Composer for Cursor;
 * - a curated system offers exactly the entries in its list, whatever their own `systems` say.
 *
 * An unassigned model is still a provenance alias. It has no picker offer.
 */
export interface OfferEntry { id: number; label: string; model: string | null; systems: string[] }
export type Curated = ReadonlyMap<string, ReadonlySet<number>>;

export function isOffered(slug: string, entry: OfferEntry, curated: Curated): boolean {
  const list = curated.get(slug);
  if (list) return list.has(entry.id);
  return entry.systems.includes(slug);
}

/** Systems with an explicitly recorded offer for this entry, in table order. */
export function servedSystems(entry: OfferEntry, curated: Curated, slugs: readonly string[]): string[] {
  return slugs.filter(s => isOffered(s, entry, curated));
}

/** A picker entry a pasted model name can match. */
export interface OfferImportEntry { id: number; label: string; model: string | null }
export interface OfferImportHit { line: string; id: number; label: string }
export interface OfferImportResult { matched: OfferImportHit[]; unmatched: string[] }

/** Hyphens, slashes and underscores count as spaces, so "GPT-5.3-Codex" can meet a models.dev id. */
const looseModelKey = (value: string) => N(value).replace(/[/_-]+/g, ' ').replace(/\s+/g, ' ').trim();
const LIST_MARKER = /^(?:[-*•]|\d+[.)])\s+/;

function stripListMarker(line: string): string {
  return line.trim().replace(LIST_MARKER, '').trim();
}

function preferOne(entries: readonly OfferImportEntry[]): OfferImportEntry {
  return [...entries].sort((a, b) => a.label.length - b.label.length || a.id - b.id)[0];
}

/**
 * Match lines from a copied model list to catalog entries. A line matches a picker label, or else one
 * models.dev id. The same id on several labels resolves to the shortest label, so "Grok 4.5" stays
 * "Grok 4.5" rather than "Cursor Grok 4.5". A parenthetical variant that is not itself a label stays
 * unmatched. A tab- or comma-separated row counts when one of its cells matches; the other cells are
 * columns, not extra names.
 */
export function matchOfferImport(text: string, entries: readonly OfferImportEntry[]): OfferImportResult {
  const byLabel = new Map<string, OfferImportEntry[]>();
  const byId = new Map<string, OfferImportEntry[]>();
  const add = (map: Map<string, OfferImportEntry[]>, key: string, entry: OfferImportEntry) => {
    if (!key) return;
    const list = map.get(key);
    if (list) list.push(entry); else map.set(key, [entry]);
  };
  for (const entry of entries) {
    add(byLabel, looseModelKey(entry.label), entry);
    if (!entry.model) continue;
    const bare = entry.model.slice(entry.model.indexOf('/') + 1);
    for (const key of new Set([N(entry.model), N(bare), looseModelKey(entry.model), looseModelKey(bare)])) add(byId, key, entry);
  }
  const lookup = (raw: string): OfferImportEntry[] | null => {
    const text = stripListMarker(raw);
    if (!text) return null;
    const labels = byLabel.get(looseModelKey(text));
    if (labels?.length) return labels;
    const ids = byId.get(N(text)) ?? byId.get(looseModelKey(text));
    return ids?.length ? [preferOne(ids)] : null;
  };
  const matched: OfferImportHit[] = [];
  const unmatched: string[] = [];
  for (const line of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const shown = line.trim();
    if (!shown) continue;
    const direct = lookup(shown);
    if (direct) {
      for (const entry of direct) matched.push({ line: shown, id: entry.id, label: entry.label });
      continue;
    }
    const cleaned = stripListMarker(shown);
    const parts = cleaned.includes('\t') ? cleaned.split('\t') : cleaned.includes(',') ? cleaned.split(',') : [];
    const hits = parts.flatMap(part => {
      const name = part.trim();
      const found = name ? lookup(name) : null;
      return found ? found.map(entry => ({ line: name, id: entry.id, label: entry.label })) : [];
    });
    if (!hits.length) { unmatched.push(shown); continue; }
    matched.push(...hits);
  }
  return { matched, unmatched };
}

/**
 * A starting list for curating a system: the entries whose model its provider's maker makes, and local
 * exceptions whose label starts with the system's or that maker's name (e.g. "Claude Sonnet 4" for Claude).
 * Null when the provider has no crosswalk entry.
 */
export function suggestOffers(table: Table, slug: string, entries: readonly OfferEntry[]): number[] | null {
  const system = table.systemsBySlug.get(slug);
  const maker = table.makerForProvider(system?.provider);
  if (!system || !maker) return null;
  const prefixes = [system.label, table.makers.get(maker)!].map(x => N(x) + ' ');
  return entries.filter(e => (e.model !== null && table.modelsById.get(e.model.toLowerCase())?.provider === maker)
    || (e.model === null && prefixes.some(p => N(e.label).startsWith(p)))).map(e => e.id);
}
