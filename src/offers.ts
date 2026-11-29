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

/**
 * A starting list for curating a system: the entries whose model its provider makes, local exceptions whose
 * label starts with the system's or the maker's name (e.g. "Claude Sonnet 4" for Claude).
 * Null when the system's provider isn't a models.dev maker (no basis for a suggestion).
 */
export function suggestOffers(table: Table, slug: string, entries: readonly OfferEntry[]): number[] | null {
  const system = table.systemsBySlug.get(slug);
  const provider = system?.provider;
  if (!system || !provider || !table.makers.has(provider)) return null;
  const prefixes = [system.label, table.makers.get(provider)!].map(x => N(x) + ' ');
  return entries.filter(e => (e.model !== null && table.modelsById.get(e.model.toLowerCase())?.provider === provider)
    || (e.model === null && prefixes.some(p => N(e.label).startsWith(p)))).map(e => e.id);
}
