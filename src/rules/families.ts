import type { Table } from './table.js';

/**
 * System families, read from the client rules: a client credited as another system (`creditAs`, the
 * Claude-family rule) belongs to that system's family. Today that is Claude and Claude Code. The scheme
 * keeps both systems; the family only says that an editor may switch a row between them and that a byline
 * may show them as one entry (DESIGN.md, "Families").
 */
const rootsByTable = new WeakMap<Table, Map<string, string>>();

function roots(table: Table) {
  let map = rootsByTable.get(table);
  if (!map) {
    map = new Map();
    for (const rule of table.t.clients ?? []) {
      if (rule.creditAs && rule.creditAs !== rule.system && table.systemsBySlug.has(rule.creditAs)
          && table.systemsBySlug.has(rule.system)) map.set(rule.system, rule.creditAs);
    }
    rootsByTable.set(table, map);
  }
  return map;
}

/** The family a system belongs to, named by its root system: the system itself when it has no family. */
export function familyRoot(table: Table, slug: string) {
  return roots(table).get(slug) ?? slug;
}

/** A family's systems, root first. A system with no family is a family of one. */
export function familyMembers(table: Table, root: string) {
  const members = [root];
  for (const [member, of] of roots(table)) if (of === root && !members.includes(member)) members.push(member);
  return members;
}
