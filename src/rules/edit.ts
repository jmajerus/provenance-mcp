import { N, type Table } from './table.js';
import { fields, resolve, type Contributor } from './resolve.js';
import {
  REASONING, REASONING_LABELS, REVIEWED_BY_MAX, SWITCHES, SWITCH_LABELS, UNIDENTIFIED, type Collaboration, type Provenance,
} from './collaboration.js';
import { bylineName, displayNames, modelDisplay, renderCreditLine, type CreditParams } from './credit.js';
import { reconcile } from './stamp.js';
import { familyMembers, familyRoot } from './families.js';

/**
 * The provenance editor (DESIGN.md, "Editor"): what a person changes on a document's provenance, applied
 * the same way for every app. Pure: the caller stores the returned provenance. Apps keep their own policy
 * (what earns credit, where provenance is stored) and their own document bylines.
 */

/** "Your part": a collaboration mode, or "reviewed" (mode ai, with you as the reviewer). */
export const PARTS = ['human', 'humanPrimary', 'aiPrimary', 'reviewed', 'ai'] as const;
export type Part = typeof PARTS[number];
const PART_VERBS: Record<Part, string> = {
  human: 'Wrote it', humanPrimary: 'Directed it', aiPrimary: 'Edited it', reviewed: 'Reviewed it', ai: 'None',
};
const NAMES_YOU: ReadonlySet<string> = new Set(['human', 'humanPrimary', 'aiPrimary']);

/** One agent row's edits, addressed by the row's key. A field left out keeps its value; "" clears it. */
export interface EditRow { key: string; system?: string; model?: string; reasoning?: string; switch?: string }

export interface EditFields {
  /** Your part; "" or absent leaves the mode as it is. */
  part?: string;
  rows?: EditRow[];
  /** Name the unnamed placeholder ("generative assistance") in place. */
  identify?: { system: string; model?: string };
  /** Credit another agent. While the placeholder is the only agent, this names it instead. */
  add?: { system: string; model?: string; reasoning?: string; switch?: string };
  /** A reviewer other than you; "" removes one. Ignored when your part is "reviewed". */
  reviewedBy?: string;
  /** Contributors to take off, agents or people, by row key. A key no contributor has is ignored. */
  remove?: string[];
}

export interface EditOptions extends CreditParams {
  /** Who "you" is: resolved by the app from its sign-in, never taken from the form. */
  authorName?: string | null;
  /** How a model is stored: 'id' (default) as a models.dev id, 'label' folded into the name (stamp's modelForm). */
  modelForm?: 'id' | 'label';
  /** Picker offers, by system slug: the model labels a row may choose from. */
  offers?: Record<string, string[]>;
  /**
   * Rewrite every recognised agent row into its canonical stored form, the one the credit line prints
   * ("Claude Code (Claude Opus 5.5)" becomes "Claude Code (Opus 5.5)" under modelForm 'label'). Rows named
   * in fields.rows are always rewritten; this reaches the rows nobody touched.
   */
  normalize?: boolean;
  /**
   * Store each row it writes as an object with an explicit kind, never a bare name, so a renderer needs no
   * lookup to tell a person from an agent. With normalize, every row gets one; a name no system matches is
   * stored as human, as the credit line reads it, and reported in `unmatched`.
   */
  storeKind?: boolean;
}

export class EditError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const sameName = (a: unknown, b: unknown) => !!N(a) && N(a) === N(b);
const isGenerative = (table: Table, c: Contributor) => resolve(table, c).kind === 'generative';
const isUnnamed = (table: Table, c: Contributor) => isGenerative(table, c) && N(fields(c).name) === UNIDENTIFIED;

/** A row's key: the contributor's stored name, normalised. Rows are edited together, so a rename moves no other key. */
export const rowKey = (c: Contributor) => N(fields(c).name);

function tier(value: unknown, levels: readonly string[], labels: Record<string, string>, field: 'reasoning' | 'switch') {
  const v = str(value);
  if (!v) return '';
  if (levels.includes(v)) return v;
  const byLabel = Object.entries(labels).find(([, label]) => N(label) === N(v));
  if (byLabel) return byLabel[0];
  throw new EditError(`${field}Invalid`, `${field} must be one of ${levels.join(', ')}.`);
}
const reasoningOf = (v: unknown) => tier(v, REASONING, REASONING_LABELS, 'reasoning');
const switchOf = (v: unknown) => tier(v, SWITCHES, SWITCH_LABELS, 'switch');

/** A system named by slug or label. Unknown names never reach a byline. */
function systemSlug(table: Table, value: unknown) {
  const v = str(value);
  const slug = table.systemsBySlug.has(v) ? v : table.systems.get(N(v))?.system.slug;
  if (!slug) throw new EditError('unknownSystem', `"${v}" is not a known drafting client.`);
  return slug;
}

const validKind = (k: unknown) => (k === 'human' || k === 'generative' ? k : null);

/**
 * Compact stored form: derivable fields omitted, and a bare name when nothing else is recorded. With keepKind,
 * the kind is always written and the entry stays an object (options.storeKind).
 */
function compact(table: Table, entry: Record<string, unknown>, keepKind = false): Contributor {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(entry)) if (v !== undefined && v !== null && v !== '') out[k] = v;
  if (keepKind) {
    // Only a valid kind is kept; anything else ("other") is replaced by the derived one, as resolve() reads it.
    const { kind: _k, ...rest } = out;
    return { ...out, kind: validKind(out.kind) ?? resolve(table, rest as Contributor).kind } as Contributor;
  }
  if (out.kind !== undefined) {
    const { kind, ...rest } = out;
    if (resolve(table, rest as Contributor).kind === kind) delete out.kind;
  }
  const keys = Object.keys(out);
  return keys.length === 1 && keys[0] === 'name' ? String(out.name) : out as Contributor;
}

/** A generative contributor for a system and model, in the stored form asked for. */
function compose(table: Table, slug: string, model: string, tiers: { reasoning: string; switch: string },
  form: 'id' | 'label', keepKind = false): Contributor {
  const label = table.systemsBySlug.get(slug)?.label ?? slug;
  if (!model) return compact(table, { name: label, ...tiers }, keepKind);
  if (form === 'label') return compact(table, { name: bylineName(table, { name: label, model }), ...tiers }, keepKind);
  return compact(table, { name: label, model: resolve(table, { name: label, model }).model.id ?? model, ...tiers }, keepKind);
}

/** A row's model as the picker offers it: its catalog label ("Claude Opus 5"), else as the byline shows it. */
const rowModel = (table: Table, c: Contributor) => resolve(table, c).model.pickerLabel ?? modelDisplay(table, c) ?? '';

/**
 * The shape problems in a request's fields, for a 400: every value the editor reads must be a string when
 * present, so a stray number never reads as "" and clears what it names.
 */
export function fieldsProblem(f: unknown): string | null {
  if (!isObject(f)) return 'fields must be an object.';
  const strings = (o: Record<string, unknown>, keys: string[], at: string) => {
    for (const k of keys) if (o[k] !== undefined && typeof o[k] !== 'string') return `${at}.${k} must be a string.`;
    return null;
  };
  const top = strings(f, ['part', 'reviewedBy'], 'fields');
  if (top) return top;
  if (f.remove !== undefined && (!Array.isArray(f.remove) || f.remove.some(k => typeof k !== 'string'))) {
    return 'fields.remove must be a list of strings.';
  }
  if (f.rows !== undefined) {
    if (!Array.isArray(f.rows)) return 'fields.rows must be a list of objects.';
    for (const [i, row] of f.rows.entries()) {
      if (!isObject(row)) return 'fields.rows must be a list of objects.';
      if (typeof row.key !== 'string') return `fields.rows[${i}].key must be a string.`;
      const bad = strings(row, ['system', 'model', 'reasoning', 'switch'], `fields.rows[${i}]`);
      if (bad) return bad;
    }
  }
  for (const key of ['identify', 'add'] as const) {
    const v = f[key];
    if (v === undefined || v === null) continue;
    if (!isObject(v)) return `fields.${key} must be an object.`;
    if (typeof v.system !== 'string') return `fields.${key}.system must be a string.`;
    const bad = strings(v, ['model', 'reasoning', 'switch'], `fields.${key}`);
    if (bad) return bad;
  }
  return null;
}

/** The shape problem in a provenance the editor can't read, for a 400. Validation codes are /api/credit's. */
export function provenanceProblem(p: unknown): string | null {
  if (p === null || p === undefined) return null;
  if (!isObject(p)) return 'provenance must be an object.';
  if (p.contributors === undefined) return null;
  if (!Array.isArray(p.contributors)) return 'provenance.contributors must be a list.';
  const ok = (c: unknown) => (typeof c === 'string' && c.trim() !== '') || (isObject(c) && typeof c.name === 'string' && c.name.trim() !== '');
  const bad = p.contributors.findIndex(c => !ok(c));
  return bad >= 0 ? `provenance.contributors[${bad}] must be a name or an object with a name.` : null;
}

/** Apply the editor's fields. Throws EditError when the edit can't be made as asked; nothing is changed for you. */
export function applyEdit(table: Table, provenance: Provenance | null | undefined, f: EditFields,
  o: EditOptions = {}): { provenance: Provenance; changed: boolean; unmatched: string[] } {
  const before: Provenance = isObject(provenance) ? provenance : {};
  const mixedDefault: Collaboration = o.mixedDefault ?? 'humanPrimary';
  const form = o.modelForm ?? 'id';
  const keep = !!o.storeKind;
  const unmatched: string[] = [];
  let contributors: Contributor[] = Array.isArray(before.contributors) ? [...before.contributors] : [];
  let touched = false;

  // 0. Take off the rows asked: what follows never sees them, so a removed row's edits are dropped with it.
  const removing = new Set((Array.isArray(f.remove) ? f.remove : []).map(k => N(k)).filter(Boolean));
  if (removing.size) {
    const kept = contributors.filter(c => !removing.has(rowKey(c)));
    if (kept.length !== contributors.length) {
      contributors = kept;
      touched = true;
    }
  }

  // 1. Name the placeholder in place: one agent ran, and now it has a name.
  let add = isObject(f.add) && str(f.add.system) ? f.add : undefined;
  let identify = isObject(f.identify) && str(f.identify.system) ? f.identify : undefined;
  const placeholder = contributors.findIndex(c => isUnnamed(table, c));
  if (!identify && add && placeholder >= 0 && contributors.filter(c => isGenerative(table, c)).length === 1) {
    identify = add;
    add = undefined;
  }
  let renamed: string | null = null;
  if (identify) {
    if (placeholder < 0) throw new EditError('noPlaceholder', 'This document has no unnamed agent to name.');
    const slug = systemSlug(table, identify.system);
    const label = table.systemsBySlug.get(slug)?.label ?? slug;
    // A second entry for one client is a duplicate, not a collaborator.
    if (contributors.some((c, i) => i !== placeholder && isGenerative(table, c) && resolve(table, c).system.slug === slug)) {
      throw new EditError('duplicateSystem', `${label} is already a contributor on this document.`);
    }
    const old = fields(contributors[placeholder]);
    const next = compose(table, slug, str(identify.model), { reasoning: str(old.reasoning), switch: str(old.switch) }, form, keep);
    // Same name across kinds would merge a person and an agent into one entry.
    const other = contributors.find((c, i) => i !== placeholder && sameName(fields(c).name, fields(next).name));
    if (other) {
      throw new EditError('nameCollision', `This document already has a contributor named "${fields(other).name}"; `
        + 'naming the agent the same would merge the two.');
    }
    renamed = rowKey(contributors[placeholder]);
    contributors[placeholder] = next;
    touched = true;
  }

  // 2. Row edits, all at once by key.
  const edits = new Map<string, EditRow>();
  for (const row of Array.isArray(f.rows) ? f.rows : []) {
    if (isObject(row) && str(row.key) && N(row.key) !== renamed) edits.set(N(row.key), row);
  }
  const canonical = (c: Contributor, next: Contributor, model: string) => {
    // An unlisted model stays unlisted while it is still the row's model: the marker is what resolve() reads.
    if (fields(c).unlisted === true && N(model) === N(rowModel(table, c))) {
      next = compact(table, { ...fields(next), unlisted: true }, keep);
    }
    if (JSON.stringify(next) === JSON.stringify(c)) return c;
    touched = true;
    return next;
  };
  contributors = contributors.map(c => {
    const edit = edits.get(rowKey(c));
    const fill = o.normalize && keep;
    if (!isGenerative(table, c)) {
      if (!fill) return c;
      // You are a person by sign-in; anyone else is a person only because no system matched.
      if (!validKind(fields(c).kind) && !sameName(fields(c).name, o.authorName)) unmatched.push(fields(c).name.trim());
      return canonical(c, compact(table, { ...fields(c) }, true), '');
    }
    if (!edit) {
      const slug = o.normalize ? resolve(table, c).system.slug : null;
      if (!slug) return fill ? canonical(c, compact(table, { ...fields(c) }, true), '') : c;
      const e = fields(c);
      const model = rowModel(table, c);
      return canonical(c, compose(table, slug, model, { reasoning: str(e.reasoning), switch: str(e.switch) }, form, keep), model);
    }
    const e = fields(c) as Record<string, unknown>;
    const current = resolve(table, c).system.slug;
    const reasoning = edit.reasoning === undefined ? str(e.reasoning) : reasoningOf(edit.reasoning);
    const sw = edit.switch === undefined ? str(e.switch) : switchOf(edit.switch);
    let slug = current;
    if (current && str(edit.system)) {
      const target = systemSlug(table, edit.system);
      if (familyRoot(table, target) !== familyRoot(table, current)) {
        throw new EditError('notInFamily', `A ${table.systemsBySlug.get(current)?.label ?? current} row can't become `
          + `${table.systemsBySlug.get(target)?.label ?? target}: remove it and add that client instead.`);
      }
      slug = target;
    }
    const model = current && edit.model !== undefined ? str(edit.model) : rowModel(table, c);
    // The placeholder and agents no table knows keep their name; only reasoning and switch change.
    if (!slug) {
      if (reasoning === str(e.reasoning) && sw === str(e.switch)) return c;
      touched = true;
      return compact(table, { ...e, reasoning, switch: sw }, keep);
    }
    // A saved row is stored as the credit line prints it, even when its model only matched the old text.
    return canonical(c, compose(table, slug, model, { reasoning, switch: sw }, form, keep), model);
  });

  // 3. Another agent.
  if (add) {
    const slug = systemSlug(table, add.system);
    const next = compose(table, slug, str(add.model), { reasoning: reasoningOf(add.reasoning), switch: switchOf(add.switch) }, form, keep);
    const person = contributors.find(c => !isGenerative(table, c) && sameName(fields(c).name, fields(next).name));
    if (person) {
      throw new EditError('nameCollision', `This document already credits a person named "${fields(person).name}"; `
        + 'an agent of the same name would merge with them.');
    }
    contributors.push(next);
    touched = true;
  }
  if (touched) {
    // Agent rows that end with the same name are one row: the first keeps its place.
    const seen = new Set<string>();
    contributors = contributors.filter(c => !isGenerative(table, c) || (!seen.has(rowKey(c)) && !!seen.add(rowKey(c))));
  }

  let next: Provenance = touched ? reconcile(table, { ...before, contributors }, mixedDefault) : { ...before };

  // 4. Your part. The mode is set as asked or refused; it is never changed for you to one that fits.
  const you = str(o.authorName);
  const part = str(f.part);
  if (part) {
    if (!(PARTS as readonly string[]).includes(part)) throw new EditError('partInvalid', `part must be one of ${PARTS.join(', ')}.`);
    if (part !== 'ai' && !you) throw new EditError('noAuthorName', 'There is no name to credit you by.');
    const mode = part === 'reviewed' ? 'ai' : part as Collaboration;
    let list = Array.isArray(next.contributors) ? [...next.contributors] : [];
    // Kept a person even when the name is also a system's ("Claude"): compact keeps the kind only then.
    if (NAMES_YOU.has(mode) && !list.some(c => !isGenerative(table, c) && sameName(fields(c).name, you))) {
      list.push(compact(table, { name: you, kind: 'human' }, keep));
    }
    // A part that names no contributor (None, Reviewed it) takes you off: the undo of the line above.
    if (!NAMES_YOU.has(mode) && you) list = list.filter(c => isGenerative(table, c) || !sameName(fields(c).name, you));
    const hasHuman = list.some(c => !isGenerative(table, c));
    const hasAgent = list.some(c => isGenerative(table, c));
    if (mode === 'human' && hasAgent) {
      throw new EditError('humanWithAgent', '"Wrote it" means no agent contributed, but this document credits one. '
        + 'Choose another part, or remove the agent first.');
    }
    if (mode === 'ai' && hasHuman) {
      throw new EditError('aiWithHuman', `"${PART_VERBS[part as Part]}" means no person is a contributor, but this `
        + 'document credits one. Choose another part, or remove that person first.');
    }
    if (mode !== 'human' && !hasAgent) {
      throw new EditError('modeNeedsAgent', `"${PART_VERBS[part as Part]}" needs an agent contributor, which this `
        + 'document does not have. Add one first.');
    }
    next = { ...next, collaboration: mode, contributors: list };
    if (part === 'reviewed') next.reviewedBy = you;
  }

  // Credit with no one in it is not a credit: removing the last contributor is refused, not saved empty.
  const left = Array.isArray(next.contributors) ? next.contributors.length : 0;
  if (!left && Array.isArray(before.contributors) && before.contributors.length) {
    throw new EditError('noContributors', 'This would remove every contributor. Keep one, or add a drafting client first.');
  }

  // 5. A reviewer other than you.
  if (part !== 'reviewed' && f.reviewedBy !== undefined) {
    const name = str(f.reviewedBy).replace(/\s+/g, ' ');
    if (name.length > REVIEWED_BY_MAX) {
      throw new EditError('reviewedByTooLong', `reviewedBy must be at most ${REVIEWED_BY_MAX} characters.`);
    }
    if (name) next.reviewedBy = name;
    else delete next.reviewedBy;
  }

  return { provenance: next, changed: JSON.stringify(next) !== JSON.stringify(before), unmatched };
}

/** One model a person chose in the editor: the system it was chosen for, its models.dev id if any, and its label. */
export interface Selection { system: string; model: string | null; label: string }

/**
 * The models an edit put on agent rows that didn't have them. Moving a row to another client of its family
 * ("Claude" to "Claude Code") with the same model chooses no model.
 */
export function selectedModels(table: Table, before: Provenance | null | undefined, after: Provenance): Selection[] {
  const read = (p: Provenance | null | undefined) => (isObject(p) && Array.isArray(p.contributors) ? p.contributors as Contributor[] : [])
    .flatMap(c => {
      const { kind, system, model } = resolve(table, c);
      const label = model.pickerLabel ?? model.name ?? model.written;
      return kind === 'generative' && system.slug && label
        ? [{ key: `${familyRoot(table, system.slug)}|${model.id ?? N(label)}`, system: system.slug, model: model.id, label }] : [];
    });
  const had = new Set(read(before).map(x => x.key));
  return read(after).filter(x => !had.has(x.key)).map(({ key: _key, ...selection }) => selection);
}

/** The part a provenance gives you: a mode naming a person is yours only when that person is you. */
export function partOf(table: Table, provenance: Provenance | null | undefined, you: string | null | undefined): Part | '' {
  const p: Provenance = isObject(provenance) ? provenance : {};
  const mode = str(p.collaboration);
  if (mode === 'ai') return you && sameName(p.reviewedBy, you) ? 'reviewed' : 'ai';
  if (!NAMES_YOU.has(mode)) return '';
  const list = Array.isArray(p.contributors) ? p.contributors : [];
  return you && list.some(c => !isGenerative(table, c) && sameName(fields(c).name, you)) ? mode as Part : '';
}

/** Each part named by the byline it gives, in the table's templates: "Directed it: By …, with editorial direction by you". */
function partLabel(table: Table, part: Part, o: CreditParams) {
  const templates = { ...table.t.credit.templates, ...(o.templates ?? {}) };
  const fill = (id: string) => (templates[id] ?? '').replace('{hosts}', '…').replace('{author}', 'you');
  const line = part === 'human' ? fill('humanOnly')
    : part === 'humanPrimary' ? fill(o.preferred ?? table.t.credit.preferred)
    : part === 'aiPrimary' ? fill('aiPrimary')
    : part === 'reviewed' ? `${fill('draftedOnly')}; reviewed by you`
    : fill('draftedOnly');
  return `${PART_VERBS[part]}: ${line}`;
}

/** The admin summary: mode, then each contributor and its kind, then the reviewer. */
export function summaryLine(table: Table, provenance: Provenance, o: CreditParams = {}) {
  const mode = str(provenance.collaboration);
  const list = Array.isArray(provenance.contributors) ? provenance.contributors : [];
  if (!mode || !list.length) return null;
  const names = displayNames(table, list, { suffixes: o.suffixes, collapseFamilies: o.collapseFamilies }).map(x => `${x.name} (${x.kind})`);
  const reviewer = str(provenance.reviewedBy);
  return `${mode}: ${names.join('; ')}${reviewer ? `; reviewed by ${reviewer}` : ''}`;
}

/** Everything an editor shows for a provenance: the read-only lines, your part, and one row per agent. */
export function editorView(table: Table, provenance: Provenance | null | undefined, o: EditOptions = {}) {
  const p: Provenance = isObject(provenance) ? provenance : {};
  const you = str(o.authorName) || null;
  const list = Array.isArray(p.contributors) ? p.contributors : [];
  const part = partOf(table, p, you);
  const label = (slug: string) => table.systemsBySlug.get(slug)?.label ?? slug;
  const rows = list.filter(c => isGenerative(table, c)).map(c => {
    const e = fields(c);
    const slug = resolve(table, c).system.slug;
    const family = slug ? familyMembers(table, familyRoot(table, slug)) : [];
    return {
      key: rowKey(c),
      name: e.name.trim(),
      unnamed: isUnnamed(table, c),
      system: slug ? { slug, label: label(slug) } : null,
      model: slug ? rowModel(table, c) : '',
      models: slug ? o.offers?.[slug] ?? [] : [],
      reasoning: str(e.reasoning),
      switch: str(e.switch),
      family: family.length > 1 ? family.map(s => ({ slug: s, label: label(s) })) : [],
    };
  });
  // People other than you, each removable. You are left to "your part" while it credits you as a contributor
  // (Wrote, Directed, Edited it). A saved None or Reviewed it that still lists you is invalid credit, and
  // your row is the visible way to take you off.
  const managed = NAMES_YOU.has(part);
  const people = list.filter(c => !isGenerative(table, c) && !(managed && sameName(fields(c).name, you)))
    .map(c => ({ key: rowKey(c), name: fields(c).name.trim(), you: !!you && sameName(fields(c).name, you) }));
  return {
    creditLine: list.length ? renderCreditLine(table, p, o) : null,
    summary: summaryLine(table, p, o),
    you,
    part,
    parts: PARTS.map(value => ({ value, label: partLabel(table, value, o) })),
    // Someone other than you: when you are the reviewer, the box is empty.
    reviewedBy: part === 'reviewed' ? '' : str(p.reviewedBy),
    reviewedByMax: REVIEWED_BY_MAX,
    rows,
    people,
    systems: table.t.systems.filter(s => s.status !== 'retired')
      .map(s => ({ slug: s.slug, label: s.label, family: familyRoot(table, s.slug), models: o.offers?.[s.slug] ?? [] }))
      .sort((a, b) => a.label.localeCompare(b.label)),
    reasoning: REASONING.map(value => ({ value, label: REASONING_LABELS[value] })),
    switches: SWITCHES.map(value => ({ value, label: SWITCH_LABELS[value] })),
  };
}
