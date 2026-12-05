import { N, type Retirement, type Table, type TableModel } from './table.js';
import { familyMembers, familyRoot } from './families.js';

/** A contributor as written: a bare name or a structured entry (docs/DESIGN.md, "The provenance object"). */
export type Contributor = string | {
  name: string; model?: string; reasoning?: string; kind?: string; unlisted?: boolean; [k: string]: unknown;
};

export type SystemMatch = 'label' | 'altLabel' | 'kindOverride' | 'unresolved';
export type ModelMatch = 'providerId' | 'modelId' | 'modelName' | 'overlayLabel' | 'unlisted' | 'unresolved' | 'none';

export interface Resolution {
  kind: 'human' | 'generative';
  system: { slug: string | null; label: string | null; status: string | null; provider: string | null; providerLabel: string | null; match: SystemMatch };
  model: { id: string | null; name: string | null; maker: string | null; makerLabel: string | null; pickerLabel: string | null; local: boolean; localModel?: string; written: string | null; match: ModelMatch; retirement?: Retirement };
  warnings: string[];
}

const TAIL = /^(.+?)\s+\((.+)\)$/s;

export const fields = (c: Contributor) => (typeof c === 'string' ? { name: c } : c);

/** Split `Label (tail)` at the first ' (' and the final ')'. */
export function splitTail(name: string) {
  const m = TAIL.exec(name.trim());
  return m ? { base: m[1].trim(), tail: m[2].trim() } : { base: name.trim(), tail: null };
}

/** resolve(contributor): conformance/README.md, "System matching", "Kind", "Model resolution". */
export function resolve(table: Table, contributor: Contributor): Resolution {
  const e = fields(contributor);
  const name = String(e.name ?? '').trim();
  const warnings: string[] = [];
  let hit = table.systems.get(N(name));
  let base = name;
  let tail: string | null = null;
  if (!hit) {
    const split = splitTail(name);
    if (split.tail !== null) {
      base = split.base; tail = split.tail;
      hit = table.systems.get(N(base));
    }
  }
  let system = hit?.system ?? null;
  let smatch: SystemMatch = hit?.match ?? 'unresolved';
  if (!hit) {
    if (table.providerKeys.has(N(base))) warnings.push('providerNotContributor');
    else if (tail !== null) warnings.push('generativeTailUnknownName');
  }
  let kind: Resolution['kind'] = system ? 'generative' : 'human';
  if (e.kind === 'human' || e.kind === 'generative') {
    if (e.kind === 'human') { system = null; smatch = 'kindOverride'; }
    else if (!system) smatch = 'kindOverride';
    const i = warnings.indexOf('generativeTailUnknownName');
    if (i >= 0) warnings.splice(i, 1);
    kind = e.kind;
  }
  if (system && system.status === 'retired') warnings.push('retiredSystem');
  const written = (typeof e.model === 'string' && e.model.trim()) ? e.model : tail;
  // A family member's models are written with any family label: a Claude Code row's "Opus 5.5" is "Claude Opus 5.5".
  const labels = system ? familyMembers(table, familyRoot(table, system.slug))
    .map(s => table.systemsBySlug.get(s)?.label).filter((l): l is string => !!l) : [];
  const model = resolveModel(table, written, system ? [system.label, ...labels.filter(l => l !== system!.label)] : [],
    e.unlisted === true, warnings);
  // A provider-bound system officially runs only its provider's models: warn (never reject) on another
  // maker's model. The provider joins a maker through the crosswalk. An unmapped provider is not judged.
  const boundMaker = system?.sets?.includes('provider-bound') ? table.makerForProvider(system.provider) : null;
  if (boundMaker && model.maker && model.maker !== boundMaker) warnings.push('modelMakerMismatch');
  return {
    kind,
    system: system
      ? { slug: system.slug, label: system.label, status: system.status, provider: system.provider,
          providerLabel: system.provider ? table.providerLabels.get(system.provider) ?? null : null, match: smatch }
      : { slug: null, label: null, status: null, provider: null, providerLabel: null, match: smatch },
    model,
    warnings,
  };
}

function modelOut(table: Table, row: TableModel | null, match: ModelMatch, written: string | null,
  local = false, label: string | null = null): Resolution['model'] {
  if (!row) return { id: null, name: null, maker: null, makerLabel: null, pickerLabel: label, local, written, match };
  // status (deprecated or null) is not read: a retired model keeps its maker.
  const maker = table.makerOf(row);
  return { id: row.id, name: row.name, maker, makerLabel: maker ? table.makers.get(maker) ?? null : null,
    pickerLabel: table.pickerLabelFor(row.id), local: false, written, match, ...(row.retirement ? { retirement: row.retirement } : {}) };
}

function resolveModel(table: Table, written: string | null, systemLabels: string[], unlisted: boolean,
  warnings: string[]): Resolution['model'] {
  if (!written) return modelOut(table, null, 'none', null);
  const w = written.trim();
  const unresolved = () => {
    if (unlisted) return modelOut(table, null, 'unlisted', w);
    warnings.push('unknownModel');
    return modelOut(table, null, 'unresolved', w);
  };
  if (w.includes('/')) {
    const row = table.modelsById.get(N(w));
    return row ? modelOut(table, row, 'providerId', w) : unresolved();
  }
  const bare = table.modelsByBareId.get(N(w));
  if (bare?.length) {
    const makers = bare.filter(m => table.makers.has(m.provider));
    if (makers.length === 1) return modelOut(table, makers[0], 'modelId', w);
    if (!makers.length) {
      const adopted = bare.filter(m => table.makerOf(m));
      if (adopted.length === 1) return modelOut(table, adopted[0], 'modelId', w);
      if (adopted.length > 1) { warnings.push('bareIdAmbiguous'); return modelOut(table, null, 'unresolved', w); }
    }
    warnings.push(makers.length > 1 ? 'bareIdAmbiguous' : 'bareIdNoMaker');
    return modelOut(table, null, 'unresolved', w);
  }
  const candidates = [w, ...systemLabels.map(label => `${label} ${w}`)];
  for (const c of candidates) {
    const rows = table.makerModelsByName.get(N(c));
    if (rows?.length === 1) return modelOut(table, rows[0], 'modelName', w);
  }
  for (const c of candidates) {
    const o = table.overlayByLabel.get(N(c));
    if (!o) continue;
    if (o.local || !o.model) return { ...modelOut(table, null, 'overlayLabel', w, true, o.label),
      ...(o.localModel ? { localModel: o.localModel } : {}),
      ...(o.retirement ? { retirement: o.retirement } : {}) };
    const row = table.modelsById.get(o.model.toLowerCase());
    if (row) return modelOut(table, row, 'overlayLabel', w);
  }
  return unresolved();
}
