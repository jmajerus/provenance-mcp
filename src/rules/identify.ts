import { N, type ClientFingerprint, type Table } from './table.js';
import { REASONING } from './collaboration.js';

/**
 * What a write server passes about the calling client. Only what describes the client, never the user:
 * no Access subject, email, session id, IP or request content.
 */
export interface Frame {
  clientInfo?: { name?: string | null; title?: string | null; version?: string | null; model?: string | null } | null;
  userAgent?: string | null;
  metaKeys?: string[] | null;
  /** Model hints only. Other _meta values are ignored. */
  meta?: { 'x-codex-turn-metadata'?: { model?: unknown; reasoning_effort?: unknown } } | null;
  /** From the Cloudflare Access token's oauth claim, which Access signs. */
  oauth?: { clientId?: string | null; redirectUri?: string | null } | null;
}

export type IdentifiedVia = 'redirectUri' | 'clientInfo' | 'metaKeys' | 'userAgent' | 'reviewedName' | 'systemName';

export interface Identity {
  /** generative-systems slug the frame matched, before the Claude-family rule. */
  matched: string | null;
  /** Slug to credit (after creditAs). Null when unidentified. */
  system: string | null;
  via: IdentifiedVia | null;
  /** What the client called itself, for the audit trail and the sightings queue. */
  clientName: string | null;
  model: string | null;
  modelSource: 'observed' | 'declared' | null;
  reasoning: string | null;
}

const REASONING_LABELS: Record<string, string> = {
  default: 'Default', light: 'Light', medium: 'Medium', high: 'High', extraHigh: 'Extra High', extra: 'Extra',
  ultra: 'Ultra', max: 'Max', noThinking: 'No Thinking',
};

/** Reasoning level: an enum value, or its label case-insensitively (as Concept Clusters). */
export function normalizeReasoning(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const v = value.trim();
  if (REASONING.includes(v)) return v;
  return Object.entries(REASONING_LABELS).find(([, label]) => label.toLowerCase() === v.toLowerCase())?.[0] ?? null;
}

const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : '');

function redirectHost(uri: unknown) {
  try { return new URL(text(uri)).hostname.toLowerCase(); } catch { return ''; }
}

/** Match a rule's non-user-agent matchers, or (with `userAgentOnly`) only its user agents. */
function matchRule(rule: ClientFingerprint, f: { name: string; title: string; metaKeys: string[]; userAgent: string; host: string },
  userAgentOnly = false): IdentifiedVia | null {
  if (userAgentOnly) return f.userAgent && rule.userAgentEquals?.includes(f.userAgent) ? 'userAgent' : null;
  if (rule.redirectHosts?.some(h => h.toLowerCase() === f.host)) return 'redirectUri';
  if (f.name && rule.nameEquals?.includes(f.name)) return 'clientInfo';
  if (f.name && rule.namePattern && new RegExp(rule.namePattern, 'i').test(f.name)) return 'clientInfo';
  if (f.title && rule.titleEquals?.includes(f.title)) return 'clientInfo';
  if (rule.metaKeys?.some(k => f.metaKeys.includes(k))) return 'metaKeys';
  return null;
}

/**
 * A client name that is exactly a system's slug or label (after N), e.g. "opencode" or "OpenCode". Slugs are
 * the client ids Concept Clusters uses, so a client that names itself by its slug needs no rule. Alternative
 * labels don't count: they are written names, not client ids.
 */
export function systemByName(table: Table, name: string): string | undefined {
  const key = N(name);
  if (!key) return undefined;
  for (const s of table.t.systems) if (N(s.slug) === key) return s.slug;
  const hit = table.systems.get(key);
  return hit?.match === 'label' ? hit.system.slug : undefined;
}

/** Muse's contributor client name carries model and reasoning: "muse-spark-1.3-contributor · high". */
function museDetails(name: string) {
  const m = /^muse-(.+?)-contributor(?:\s*·\s*(.+))?$/i.exec(name);
  if (!m) return { model: null, reasoning: null };
  const model = m[1].split(/[-_]+/).filter(Boolean).map(p => p[0].toUpperCase() + p.slice(1)).join(' ') || null;
  return { model, reasoning: normalizeReasoning(m[2]) };
}

/**
 * Identify the client from the frame. Rules come from the match table, in priority order; the first that
 * matches wins. An observed model (Codex turn metadata, Muse's client name) beats a self-declared one.
 */
export function identify(table: Table, frame: Frame, reviewed?: ReadonlyMap<string, string>,
  rules = table.t.clients ?? [], onMatch?: (rule: ClientFingerprint) => void): Identity {
  const name = text(frame.clientInfo?.name);
  const title = text(frame.clientInfo?.title);
  const userAgent = text(frame.userAgent);
  const f = { name, title, userAgent, metaKeys: frame.metaKeys ?? [], host: redirectHost(frame.oauth?.redirectUri) };
  const clientName = name || title || userAgent || null;
  const declared = text(frame.clientInfo?.model) || null;
  // Rules' redirect hosts, names, titles and meta keys first, then names a reviewer mapped to a system
  // ('altLabel' sightings), then a name that is a system's own slug or label (slugs are client ids), then
  // rules' user agents, so a user agent never outranks the name, whichever rule it sits in (e.g. the generic
  // Claude-User fallback).
  const learned = name ? reviewed?.get(N(name)) : undefined;
  const named = name ? systemByName(table, name) : undefined;
  const ordered: ([ClientFingerprint, boolean] | 'reviewed' | 'named')[] = [
    ...rules.map(r => [r, false] as [ClientFingerprint, boolean]),
    ...(learned ? ['reviewed' as const] : []), ...(named ? ['named' as const] : []),
    ...rules.filter(r => r.userAgentEquals?.length).map(r => [r, true] as [ClientFingerprint, boolean]),
  ];
  for (const entry of ordered) {
    if (entry === 'reviewed' || entry === 'named') {
      const slug = entry === 'reviewed' ? learned! : named!;
      return { matched: slug, system: slug, via: entry === 'reviewed' ? 'reviewedName' : 'systemName', clientName,
        model: declared, modelSource: declared ? 'declared' : null, reasoning: null };
    }
    const [rule, userAgentOnly] = entry;
    const via = matchRule(rule, f, userAgentOnly);
    if (!via) continue;
    onMatch?.(rule);
    let model: string | null = null; let reasoning: string | null = null; let modelSource: Identity['modelSource'] = null;
    if (rule.system === 'codex') {
      const turn = frame.meta?.['x-codex-turn-metadata'];
      model = text(turn?.model) || null;
      reasoning = normalizeReasoning(turn?.reasoning_effort);
    } else if (rule.system === 'muse-code' && name) {
      ({ model, reasoning } = museDetails(name));
    }
    if (model) modelSource = 'observed';
    else if (declared) { model = declared; modelSource = 'declared'; }
    return { matched: rule.system, system: rule.creditAs ?? rule.system, via, clientName, model, modelSource, reasoning };
  }
  return { matched: null, system: null, via: null, clientName, model: null, modelSource: null, reasoning: null };
}
