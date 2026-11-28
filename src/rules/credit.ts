import { N, type Table } from './table.js';
import { fields, resolve, splitTail, type Contributor } from './resolve.js';
import { COLLABORATION, inferCollaboration, REVIEWED_BY_MAX, UNIDENTIFIED, type Collaboration, type Provenance } from './collaboration.js';

export interface CreditParams {
  mixedDefault?: Collaboration;
  preferred?: string;
  maxLength?: number;
  /** Local template override: allowed only when absolutely necessary, and the caller must log it. */
  templates?: Record<string, string>;
}

/** "A", "A and B", "A, B, and C". */
export function joinList(items: string[]) {
  if (items.length <= 1) return items[0] ?? '';
  if (items.length === 2) return `${items[0]} and ${items[1]}`;
  return `${items.slice(0, -1).join(', ')}, and ${items[items.length - 1]}`;
}

/** Byline name for a generative contributor (conformance/README.md, "Credit line", step 3). */
export function bylineName(table: Table, c: Contributor) {
  const e = fields(c);
  if (N(e.name) === UNIDENTIFIED) return UNIDENTIFIED;
  const r = resolve(table, c);
  let label = r.system.label;
  if (!label) label = (typeof e.model === 'string' && e.model.trim()) ? e.name.trim() : splitTail(e.name).base;
  let display = r.model.pickerLabel ?? r.model.name ?? r.model.written;
  if (display) {
    display = display.trim();
    if (N(display).startsWith(N(label) + ' ') && display.length > label.length) display = display.slice(label.length).trim();
    if (N(display) === N(label)) display = null;
  }
  return display ? `${label} (${display})` : label;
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
  const hosts = joinList(gens.map(c => bylineName(table, c)));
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
