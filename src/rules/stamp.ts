import { N, type Table } from './table.js';
import { fields, resolve, type Contributor } from './resolve.js';
import { COLLABORATION, inferCollaboration, UNIDENTIFIED, type Collaboration, type Provenance } from './collaboration.js';
import { renderCreditLine } from './credit.js';
import { identify, type Frame, type Identity } from './identify.js';

/** The Claude family (DESIGN.md open question 1: a package constant until families are modelled). */
const CLAUDE_FAMILY = new Set(['claude', 'claude-code']);

export interface StampInput {
  frame: Frame;
  provenance?: Provenance | null;
  /** The write server's own policy decides this (e.g. CC: drafted, or a substantial edit in a credited domain). */
  creditWorthy: boolean;
  mixedDefault?: Collaboration;
}

export interface StampResult {
  client: Identity;
  provenance: Provenance;
  changed: boolean;
  creditLine: string | null;
  /** resolve() warnings for the credited model, if any. */
  warnings: string[];
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Compact stored form: a bare name when nothing else is recorded. */
function compact(entry: Record<string, unknown>): Contributor {
  const keys = Object.keys(entry).filter(k => entry[k] !== undefined && entry[k] !== null && entry[k] !== '');
  return keys.length === 1 && keys[0] === 'name' ? String(entry.name) : Object.fromEntries(keys.map(k => [k, entry[k]])) as Contributor;
}

/**
 * Keep collaboration consistent after a stamp (Concept Clusters' reconcileCollaboration): sole-kind modes
 * move to the inferred mode when the other kind appears; an explicit primary mode is kept while both remain.
 */
export function reconcile(table: Table, prov: Provenance, mixedDefault: Collaboration): Provenance {
  const contributors = Array.isArray(prov.contributors) ? prov.contributors : [];
  const inferred = inferCollaboration(table, contributors, mixedDefault);
  if (!inferred) return prov;
  let mode = prov.collaboration as string | undefined;
  const primary = (m?: string) => m === 'humanPrimary' || m === 'aiPrimary';
  if (!mode || !(COLLABORATION as readonly string[]).includes(mode)) mode = inferred;
  else if (mode === 'human' && inferred !== 'human') mode = inferred;
  else if (mode === 'ai' && inferred !== 'ai') mode = inferred;
  else if (primary(mode) && !primary(inferred)) mode = inferred;
  return { ...prov, collaboration: mode };
}

/** Stored model value: the normalized models.dev id when it resolves, otherwise as observed. */
function storedModel(table: Table, label: string, model: string | null) {
  if (!model) return { value: null as string | null, warnings: [] as string[] };
  const r = resolve(table, { name: label, model });
  return { value: r.model.id ?? model.trim(), warnings: r.warnings };
}

/**
 * Stamp one credit-worthy (or not) write. Pure: the caller persists the returned provenance in its document.
 * Mirrors Concept Clusters' stampDocumentAssistanceFromMcp, minus its puzzle-specific credit policy.
 */
export function stamp(table: Table, input: StampInput): StampResult {
  const client = identify(table, input.frame);
  const mixedDefault = input.mixedDefault ?? 'humanPrimary';
  const before: Provenance = isObject(input.provenance) ? input.provenance : {};
  const contributors: Contributor[] = Array.isArray(before.contributors) ? [...before.contributors] : [];
  const rows = contributors.map(c => ({ c, r: resolve(table, c) }));
  const generative = rows.filter(x => x.r.kind === 'generative');
  let warnings: string[] = [];
  let changed = false;

  if (input.creditWorthy) {
    if (client.system) {
      let slug = client.system;
      const familyRows = CLAUDE_FAMILY.has(slug) ? generative.filter(x => CLAUDE_FAMILY.has(x.r.system.slug ?? '')) : [];
      if (CLAUDE_FAMILY.has(slug)) {
        // The editor's "Claude Code" stands when it is the only Claude-family row.
        slug = familyRows.length && familyRows.every(x => x.r.system.slug === 'claude-code') ? 'claude-code' : 'claude';
      }
      const label = table.systemsBySlug.get(slug)?.label ?? slug;
      const m = storedModel(table, label, client.model);
      warnings = m.warnings;
      if (familyRows.length) {
        // Claude rows are the editor's: a stamp only adds a row for a model no Claude row has yet.
        const known = familyRows.some(x => m.value && N(x.r.model.id ?? x.r.model.written ?? '') === N(m.value));
        if (m.value && !known) {
          contributors.push(compact({ name: label, model: m.value, reasoning: client.reasoning }));
          changed = true;
        }
      } else {
        const index = rows.findIndex(x => x.r.kind === 'generative' && x.r.system.slug === slug);
        if (index < 0) {
          contributors.push(compact({ name: label, model: m.value, reasoning: client.reasoning }));
          changed = true;
        } else if (m.value || client.reasoning) {
          const existing = fields(contributors[index]) as Record<string, unknown>;
          const next = compact({
            ...existing,
            name: m.value ? label : existing.name,
            model: m.value ?? existing.model,
            reasoning: client.reasoning ?? existing.reasoning,
          });
          if (JSON.stringify(next) !== JSON.stringify(contributors[index])) { contributors[index] = next; changed = true; }
        }
      }
    } else if (!generative.length) {
      // Reaching a write tool over MCP is itself evidence of generative authorship.
      contributors.push({ name: UNIDENTIFIED, kind: 'generative' });
      changed = true;
    }
  }

  let provenance: Provenance = changed ? { ...before, contributors } : before;
  if (changed) provenance = reconcile(table, provenance, mixedDefault);
  else if (contributors.length && !before.collaboration) provenance = reconcile(table, provenance, mixedDefault);
  changed = changed || provenance.collaboration !== before.collaboration;
  const creditLine = Array.isArray(provenance.contributors) && provenance.contributors.length
    ? renderCreditLine(table, provenance, { mixedDefault }) : null;
  return { client, provenance, changed, creditLine, warnings };
}
