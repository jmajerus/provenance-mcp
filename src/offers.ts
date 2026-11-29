import { N, type Table } from './rules/table.js';

/**
 * Which picker entries each system offers. Every system is *open* unless it is *curated*:
 *
 * - an open system offers every general entry (no `systems` of its own) and the system-specific entries
 *   that name it, e.g. Composer for Cursor;
 * - a curated system offers exactly the entries in its list, whatever their own `systems` say.
 *
 * The served table keeps its shape: each overlay entry's `systems` is derived from this, and is empty only
 * for a general entry that every system offers (so systems added later get it too).
 */
export interface OfferEntry { id: number; label: string; model: string | null; systems: string[] }
export type Curated = ReadonlyMap<string, ReadonlySet<number>>;

export function isOffered(slug: string, entry: OfferEntry, curated: Curated): boolean {
  const list = curated.get(slug);
  if (list) return list.has(entry.id);
  return entry.systems.length === 0 || entry.systems.includes(slug);
}

/** The entry's `systems` in the served table: [] when it's general and every system offers it. */
export function servedSystems(entry: OfferEntry, curated: Curated, slugs: readonly string[]): string[] {
  const to = slugs.filter(s => isOffered(s, entry, curated));
  return entry.systems.length === 0 && to.length === slugs.length ? [] : to;
}

/**
 * Entries no system would offer. The served format can't say "nowhere" (an empty list means every system),
 * so changes that would leave one are refused.
 */
export function unoffered(entries: readonly OfferEntry[], curated: Curated, slugs: readonly string[]): OfferEntry[] {
  return entries.filter(e => !slugs.some(s => isOffered(s, e, curated)));
}

/**
 * A starting list for curating a system: the entries whose model its provider makes, local exceptions whose
 * label starts with the system's or the maker's name (e.g. "Claude Sonnet 4" for Claude), and the entries that
 * already name it. Null when the system's provider isn't a models.dev maker (no basis for a suggestion).
 */
export function suggestOffers(table: Table, slug: string, entries: readonly OfferEntry[]): number[] | null {
  const system = table.systemsBySlug.get(slug);
  const provider = system?.provider;
  if (!system || !provider || !table.makers.has(provider)) return null;
  const prefixes = [system.label, table.makers.get(provider)!].map(x => N(x) + ' ');
  return entries.filter(e => e.systems.includes(slug)
    || (e.model !== null && table.modelsById.get(e.model.toLowerCase())?.provider === provider)
    || (e.model === null && prefixes.some(p => N(e.label).startsWith(p)))).map(e => e.id);
}
