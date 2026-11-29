import type { ClientFingerprint, Table } from './rules/table.js';
import { identify, systemByName, type Frame, type IdentifiedVia } from './rules/identify.js';
import type { CheckInRecord, ProbeRecord, Sighting, SightingStatus } from './store.js';

const LIST_FIELDS = ['nameEquals', 'titleEquals', 'metaKeys', 'userAgentEquals', 'redirectHosts'] as const;
const MAX_ITEMS = 20;
const MAX_ITEM = 200;

/**
 * Validate a client rule from the admin page. Returns the clean rule, or throws an Error whose message is
 * safe to show. A rule names an existing system and has at least one matcher.
 */
export function validateClientRule(table: Table, raw: unknown): ClientFingerprint {
  const body = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const text = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
  const system = text(body.system, 64);
  if (!system || !table.systemsBySlug.has(system)) throw new Error('system must be an existing generative-systems system slug.');
  const rule: ClientFingerprint = { system };
  const creditAs = text(body.creditAs, 64);
  if (creditAs) {
    if (!table.systemsBySlug.has(creditAs)) throw new Error('creditAs must be an existing system slug.');
    if (creditAs !== system) rule.creditAs = creditAs;
  }
  for (const field of LIST_FIELDS) {
    const value = body[field];
    if (value === undefined || value === null) continue;
    if (!Array.isArray(value) || value.some(v => typeof v !== 'string')) throw new Error(`${field} must be a list of strings.`);
    const items = [...new Set(value.map(v => (field === 'redirectHosts' ? v.trim().toLowerCase() : v.trim())).filter(Boolean))];
    if (items.length > MAX_ITEMS || items.some(v => v.length > MAX_ITEM)) {
      throw new Error(`${field} takes at most ${MAX_ITEMS} entries of at most ${MAX_ITEM} characters.`);
    }
    if (items.length) rule[field] = items;
  }
  const pattern = text(body.namePattern, MAX_ITEM + 1);
  if (pattern) {
    if (pattern.length > MAX_ITEM) throw new Error(`namePattern is longer than ${MAX_ITEM} characters.`);
    try { new RegExp(pattern, 'i'); } catch { throw new Error('namePattern is not a valid regular expression.'); }
    const unsafe = unsafePattern(pattern);
    if (unsafe) throw new Error(`namePattern could backtrack catastrophically (${unsafe}). Use exact names or a simpler pattern.`);
    rule.namePattern = pattern;
  }
  if (!LIST_FIELDS.some(f => rule[f]?.length) && !rule.namePattern) {
    throw new Error('A rule needs at least one matcher: a name, name pattern, title, meta key, user agent or redirect host.');
  }
  const note = text(body.note, 500);
  if (note) rule.note = note;
  return rule;
}

/**
 * A conservative check against catastrophic backtracking, since patterns run on names any client chooses.
 * Rejects a repeated group (*, + or {…}) that itself contains a repeat or an alternation, e.g. (a+)+ or
 * (a|ab)*, and backreferences. Names are clipped to 200 characters, which bounds what's left (polynomial
 * cases such as .*.*). Returns the reason, or null when the pattern passes.
 */
export function unsafePattern(pattern: string): string | null {
  const stack: { repeats: boolean; alternates: boolean }[] = [{ repeats: false, alternates: false }];
  const repeatAt = (i: number) => pattern[i] === '*' || pattern[i] === '+' || (pattern[i] === '{' && /^\{\d+(,\d*)?\}/.test(pattern.slice(i)));
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === '\\') {
      if (/[1-9k]/.test(pattern[i + 1] ?? '')) return 'backreference';
      i++;
      continue;
    }
    if (c === '[') {
      for (i++; i < pattern.length && pattern[i] !== ']'; i++) if (pattern[i] === '\\') i++;
      continue;
    }
    if (c === '(') { stack.push({ repeats: false, alternates: false }); continue; }
    if (c === '|') { stack.at(-1)!.alternates = true; continue; }
    if (c === ')' && stack.length > 1) {
      const group = stack.pop()!;
      const repeated = repeatAt(i + 1);
      if (repeated && group.repeats) return 'nested repeat';
      if (repeated && group.alternates) return 'repeated alternation';
      if (group.repeats || repeated) stack.at(-1)!.repeats = true;
      continue;
    }
    if (repeatAt(i)) stack.at(-1)!.repeats = true;
  }
  return null;
}

export interface CheckIn {
  key: string; name: string; title: string | null; version: string | null;
  /** When this initialize arrived. */
  at: string;
  /** The name's sighting status now. */
  status: SightingStatus | null; system: string | null;
}

export type DraftRule = Omit<ClientFingerprint, 'system'> & { system: string | null };

export interface ProbeSuggestion {
  /** initialize check-ins from the same user agent in the hour before, nearest first. The first is the likely pair. */
  checkIns: CheckIn[];
  /** How the service identifies this client today, from the probe plus its likely check-in. */
  identifiesAs: { system: string | null; matched: string | null; via: IdentifiedVia | null };
  /** The gateway this probe came through, when it is infrastructure: there is no client to write a rule for. */
  infrastructure: string | null;
  /**
   * A pre-filled rule for the admin page, or null for infrastructure. `system` is null when nothing points to
   * one: the reviewer picks it before saving.
   */
  draft: DraftRule | null;
}

const isLoopback = (host: string) => host === 'localhost' || host === '::1' || host === '[::1]' || /^127\./.test(host);
/** Protocol-defined meta keys say nothing about which client sent them. */
const isGenericMetaKey = (key: string) => key.startsWith('io.modelcontextprotocol/') || key === 'progressToken';

export function probeFrame(probe: ProbeRecord, pair?: Pick<CheckIn, 'name' | 'title'>): Frame {
  const oauth = (probe.access?.claims?.oauth as { fields?: Record<string, unknown> } | undefined)?.fields;
  const redirectUri = typeof oauth?.client_redirect_uri === 'string' ? oauth.client_redirect_uri : null;
  return {
    clientInfo: { name: probe.client.name ?? pair?.name ?? null, title: probe.client.title ?? pair?.title ?? null },
    userAgent: probe.userAgent,
    metaKeys: probe.metaKeys,
    oauth: { redirectUri },
  };
}

/**
 * Pair a probe with the client's initialize check-in and draft a rule from both. The probe carries what each
 * call sends (meta keys, user agent, Access OAuth fields); the client's name usually only arrives in
 * initialize, which the stateless server records as a separate check-in. `near` holds the check-in events
 * from the probe's exact user agent, nearest first (Store.checkInsNear).
 */
export function suggestFromProbe(table: Table, probe: ProbeRecord, near: CheckInRecord[],
  sightings: ReadonlyMap<string, Sighting>, reviewed?: ReadonlyMap<string, string>): ProbeSuggestion {
  const checkIns: CheckIn[] = near.map(c => ({ key: c.key, name: c.name, title: c.title, version: c.version, at: c.capturedAt,
    status: sightings.get(c.key)?.status ?? null, system: sightings.get(c.key)?.system ?? null }));
  const infra = (table.t.infrastructure ?? []).find(r => (probe.userAgent && r.userAgentEquals?.includes(probe.userAgent))
    || (probe.client.name && r.nameEquals?.includes(probe.client.name)));
  const pair = checkIns[0];
  const frame = probeFrame(probe, pair);
  const name = frame.clientInfo?.name;
  const redirectUri = frame.oauth?.redirectUri;
  const id = identify(table, frame, reviewed);
  const identifiesAs = { system: id.system, matched: id.matched, via: id.via };
  if (infra) return { checkIns, identifiesAs, infrastructure: infra.label, draft: null };

  let host = '';
  try { host = redirectUri ? new URL(redirectUri).hostname.toLowerCase() : ''; } catch { host = ''; }
  const metaKeys = probe.metaKeys.filter(k => !isGenericMetaKey(k));
  // Keep an existing rule's credit: a client matched as claude-code is credited as claude (creditAs).
  const guess = id.matched ?? (probe.label ? systemByName(table, probe.label) : undefined) ?? pair?.system ?? null;
  const creditAs = id.matched && id.system && id.system !== id.matched ? id.system : null;
  const day = probe.capturedAt.slice(0, 10);
  const draft: DraftRule = {
    system: guess,
    ...(creditAs ? { creditAs } : {}),
    ...(name ? { nameEquals: [name] } : {}),
    ...(metaKeys.length ? { metaKeys } : {}),
    ...(host && !isLoopback(host) ? { redirectHosts: [host] } : {}),
    note: `From probe${probe.label ? ` "${probe.label}"` : ''} (${day})${probe.userAgent ? `, user agent ${probe.userAgent}` : ''}.`,
  };
  return { checkIns, identifiesAs, infrastructure: null, draft };
}
