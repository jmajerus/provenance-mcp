import { N, type Table } from './table.js';
import { fields, resolve, splitTail, type Contributor } from './resolve.js';
import {
  COLLABORATION, inferCollaboration, REASONING_LABELS, REVIEWED_BY_MAX, SWITCH_LABELS, UNIDENTIFIED, type Collaboration, type Provenance,
} from './collaboration.js';
import { familyMembers, familyRoot } from './families.js';

export interface CreditParams {
  mixedDefault?: Collaboration;
  preferred?: string;
  maxLength?: number;
  /** Local template override: allowed only when absolutely necessary, and the caller must log it. */
  templates?: Record<string, string>;
  /** Show each contributor's reasoning and switch after its model: "Cursor (Grok 4.6 High Fast)". */
  suffixes?: boolean;
  /** Show a family's rows (Claude, Claude Code) as one entry: "Claude (Opus 5.5, Sonnet 5.5)". */
  collapseFamilies?: boolean;
}

/** "A", "A and B", "A, B, and C". */
export function joinList(items: string[]) {
  if (items.length <= 1) return items[0] ?? '';
  if (items.length === 2) return `${items[0]} and ${items[1]}`;
  return `${items.slice(0, -1).join(', ')}, and ${items[items.length - 1]}`;
}

/** The label a generative contributor is shown under: its system's, else the name without its tail. */
export function bylineLabel(table: Table, c: Contributor) {
  const e = fields(c);
  return resolve(table, c).system.label
    ?? ((typeof e.model === 'string' && e.model.trim()) ? e.name.trim() : splitTail(e.name).base);
}

/** A contributor's model as shown after its label, or null (conformance/README.md, "Credit line", step 3). */
export function modelDisplay(table: Table, c: Contributor, label = bylineLabel(table, c)) {
  const r = resolve(table, c);
  let display = r.model.pickerLabel ?? r.model.name ?? r.model.written;
  if (!display) return null;
  display = display.trim();
  // The label, or its family's: a Claude Code row's "Claude Sonnet 5" shows as "Sonnet 5".
  const slug = r.system.slug;
  const labels = [label, ...(slug ? familyMembers(table, familyRoot(table, slug)) : [])
    .map(s => table.systemsBySlug.get(s)?.label ?? '')].filter(Boolean).sort((a, b) => b.length - a.length);
  const prefix = labels.find(l => N(display).startsWith(N(l) + ' ') && display!.length > l.length);
  if (prefix) display = display.slice(prefix.length).trim();
  return labels.some(l => N(display) === N(l)) ? null : display;
}

/** Reasoning then switch, as labels: "High Fast". */
export function tierSuffix(c: Contributor) {
  const e = fields(c);
  const label = (labels: Record<string, string>, v: unknown) => (typeof v === 'string' ? labels[v.trim()] ?? '' : '');
  return [label(REASONING_LABELS, e.reasoning), label(SWITCH_LABELS, e.switch)].filter(Boolean).join(' ');
}

/** Byline name for a generative contributor (conformance/README.md, "Credit line", step 3). */
export function bylineName(table: Table, c: Contributor, params: Pick<CreditParams, 'suffixes'> = {}) {
  const e = fields(c);
  if (N(e.name) === UNIDENTIFIED) return UNIDENTIFIED;
  const label = bylineLabel(table, c);
  const inner = [modelDisplay(table, c, label), params.suffixes ? tierSuffix(c) : ''].filter(Boolean).join(' ');
  return inner ? `${label} (${inner})` : label;
}

/**
 * Display names in order. With collapseFamilies, two or more rows of one family become one entry where the
 * first stood: the member's label when every row is that member, else the family root's; distinct models in
 * order; reasoning and switch only when every row agrees. Stored rows are untouched: this is display only.
 */
export function displayNames(table: Table, list: Contributor[], params: Pick<CreditParams, 'suffixes' | 'collapseFamilies'> = {}) {
  const rows = list.map(c => {
    const r = resolve(table, c);
    const slug = r.kind === 'generative' ? r.system.slug : null;
    const root = slug && familyMembers(table, familyRoot(table, slug)).length > 1 ? familyRoot(table, slug) : null;
    return { c, kind: r.kind, slug, root };
  });
  const groups = new Map<string, typeof rows>();
  if (params.collapseFamilies) {
    for (const row of rows) if (row.root) groups.set(row.root, [...(groups.get(row.root) ?? []), row]);
  }
  const out: { kind: 'human' | 'generative'; name: string }[] = [];
  for (const row of rows) {
    const group = row.root ? groups.get(row.root) : undefined;
    if (!group || group.length < 2) {
      out.push({ kind: row.kind, name: row.kind === 'generative' ? bylineName(table, row.c, params) : fields(row.c).name.trim() });
      continue;
    }
    if (group[0] !== row) continue;
    const slug = group.every(x => x.slug === row.slug) ? row.slug! : row.root!;
    const label = table.systemsBySlug.get(slug)?.label ?? slug;
    const models: string[] = [];
    for (const x of group) {
      const m = modelDisplay(table, x.c);
      if (m && !models.some(y => N(y) === N(m))) models.push(m);
    }
    const agreed = (field: 'reasoning' | 'switch') => {
      const values = new Set(group.map(x => { const v = fields(x.c)[field]; return typeof v === 'string' ? v.trim() : ''; }));
      return values.size === 1 ? [...values][0] : '';
    };
    const suffix = params.suffixes ? tierSuffix({ name: label, reasoning: agreed('reasoning'), switch: agreed('switch') }) : '';
    const inner = [models.join(', '), suffix].filter(Boolean).join(' ');
    out.push({ kind: 'generative', name: inner ? `${label} (${inner})` : label });
  }
  return out;
}

const normalReviewer = (rb: unknown) => {
  if (typeof rb !== 'string' || !rb.trim()) return null;
  const v = rb.trim().replace(/\s+/g, ' ');
  return v.length <= REVIEWED_BY_MAX ? v : null;
};

export function renderCreditLine(table: Table, prov: Provenance, params: CreditParams = {}): string | null {
  const credit = table.t.credit;
  const templates = { ...credit.templates, ...(params.templates ?? {}) };
  const preferred = params.preferred ?? credit.preferred;
  const maxLength = params.maxLength ?? credit.maxLength;
  const contributors = Array.isArray(prov.contributors) ? prov.contributors : [];
  const mode = prov.collaboration ?? inferCollaboration(table, contributors, params.mixedDefault ?? 'humanPrimary');
  if (!mode || !(COLLABORATION as readonly string[]).includes(mode)) return null;
  const resolved = contributors.map(c => ({ c, kind: resolve(table, c).kind }));
  const authors = resolved.filter(x => x.kind === 'human').map(x => fields(x.c).name.trim());
  let gens = resolved.filter(x => x.kind === 'generative').map(x => x.c);
  const named = gens.filter(c => N(fields(c).name) !== UNIDENTIFIED);
  if (named.length) gens = named;
  const hosts = joinList(displayNames(table, gens, params).map(x => x.name));
  const author = joinList(authors);
  const fill = (id: string) => (templates[id] ?? '').replace('{hosts}', () => hosts).replace('{author}', () => author);
  let line: string | null = null;
  if (mode === 'human') line = author ? fill('humanOnly') : null;
  else if (mode === 'ai') line = hosts ? fill('draftedOnly') : null;
  else if (hosts && author) line = fill(mode === 'humanPrimary' ? preferred : 'aiPrimary');
  else if (hosts) line = fill('draftedOnly');
  else if (author) line = fill('humanOnly');
  if (line === null) return null;
  const reviewer = normalReviewer(prov.reviewedBy);
  const full = reviewer ? `${line}; reviewed by ${reviewer}` : line;
  if (full.length <= maxLength) return full;
  return line.length <= maxLength ? line : null;
}
