import { N, type Table } from './table.js';
import { fields, resolve, type Contributor } from './resolve.js';

export const COLLABORATION = ['human', 'humanPrimary', 'aiPrimary', 'ai'] as const;
export type Collaboration = typeof COLLABORATION[number];
export const REASONING = ['default', 'light', 'medium', 'high', 'extra', 'extraHigh', 'ultra', 'max', 'noThinking'];
export const REASONING_LABELS: Record<string, string> = {
  default: 'Default', light: 'Light', medium: 'Medium', high: 'High', extra: 'Extra', extraHigh: 'Extra High',
  ultra: 'Ultra', max: 'Max', noThinking: 'No Thinking',
};
/** A client UI toggle used while drafting (schema: contributors[].switch). Unset is the client's default. */
export const SWITCHES = ['fast', 'thinking'];
export const SWITCH_LABELS: Record<string, string> = { fast: 'Fast', thinking: 'Thinking' };
export const UNIDENTIFIED = 'generative assistance';
export const REVIEWED_BY_MAX = 80;

export interface Provenance {
  collaboration?: string;
  contributors?: Contributor[];
  reviewedBy?: unknown;
  [k: string]: unknown;
}

export function inferCollaboration(table: Table, contributors: Contributor[], mixedDefault: Collaboration = 'humanPrimary'): Collaboration | null {
  let humans = false; let generative = false;
  for (const c of contributors) {
    if (resolve(table, c).kind === 'human') humans = true; else generative = true;
  }
  if (humans && generative) return mixedDefault;
  if (humans) return 'human';
  if (generative) return 'ai';
  return null;
}

const validEntry = (c: unknown): c is Contributor =>
  (typeof c === 'string' && c.trim() !== '')
  || (!!c && typeof c === 'object' && !Array.isArray(c) && typeof (c as { name?: unknown }).name === 'string'
      && ((c as { name: string }).name).trim() !== '');

/** validate(provenance, {authors}): error codes from conformance/README.md, "Collaboration". */
export function validate(table: Table, prov: unknown, params: { authors?: string[] } = {}): string[] {
  if (!prov || typeof prov !== 'object' || Array.isArray(prov)) return ['provenanceNotObject'];
  const p = prov as Provenance;
  if (!Array.isArray(p.contributors) || p.contributors.length === 0) return ['contributorsEmpty'];
  const errors: string[] = [];
  const seen = new Set<string>();
  const humans: string[] = [];
  let generative = 0;
  for (const c of p.contributors as unknown[]) {
    if (!validEntry(c)) { errors.push('contributorInvalid'); continue; }
    if (typeof c === 'object') {
      if ('kind' in c && c.kind !== 'human' && c.kind !== 'generative') { errors.push('kindInvalid'); continue; }
      if (c.reasoning !== undefined && c.reasoning !== null && c.reasoning !== ''
          && !REASONING.includes(c.reasoning as string)) errors.push('reasoningInvalid');
    }
    const key = N(fields(c).name);
    if (seen.has(key)) errors.push('duplicateName');
    seen.add(key);
    if (resolve(table, c).kind === 'human') humans.push(key); else generative += 1;
  }
  const mode = p.collaboration;
  if (mode !== undefined && mode !== null) {
    if (!(COLLABORATION as readonly string[]).includes(mode)) errors.push('collaborationInvalid');
    else {
      if (mode === 'human' && generative) errors.push('humanWithGenerative');
      if (mode === 'ai' && humans.length) errors.push('aiWithHuman');
      if ((mode === 'humanPrimary' || mode === 'aiPrimary') && (!humans.length || !generative)) errors.push('primaryNeedsBoth');
    }
  }
  if (p.reviewedBy !== undefined && p.reviewedBy !== null) {
    const rb = p.reviewedBy;
    if (typeof rb !== 'string' || !rb.trim()) errors.push('reviewedByInvalid');
    else if (rb.trim().replace(/\s+/g, ' ').length > REVIEWED_BY_MAX) errors.push('reviewedByTooLong');
  }
  for (const a of params.authors ?? []) if (!humans.includes(N(a))) errors.push('authorNotContributor');
  return errors;
}
