import type { Table } from './table.js';
import { identify } from './identify.js';
import type { Sighting, SightingReview } from '../store.js';

/**
 * Automatic review of a sighting. A reviewer's decision is never overwritten. Classification only uses
 * what the sighting is about, the client's own name (a rule on it, or a system's slug or label): a user agent alone (e.g. Claude-User) or metadata
 * keys don't make an unknown name known. Infrastructure is recognised by user agent.
 */
export function classifySighting(table: Table, s: Sighting): SightingReview | null {
  if (!s.automatic) return null;
  for (const rule of table.t.infrastructure ?? []) {
    const byAgent = s.userAgents.some(ua => rule.userAgentEquals?.includes(ua));
    const byName = s.names.some(n => rule.nameEquals?.includes(n));
    if (byAgent || byName) return { status: 'infrastructure', system: null, note: rule.label, automatic: true };
  }
  for (const name of s.names) {
    const id = identify(table, { clientInfo: { name, title: s.titles[0] ?? null } });
    if (id.matched && (id.via === 'clientInfo' || id.via === 'systemName')) return { status: 'known', system: id.matched, note: null, automatic: true };
  }
  return { status: 'unreviewed', system: null, note: null, automatic: true };
}
