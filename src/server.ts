import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { JWTVerifyGetKey } from 'jose';
import { AccessError, authorizeRequest, type RequestAccessConfig } from './access.js';
import { createMcpServer } from './mcp.js';
import { OfferConflict, REVIEW_STATUSES, SIGHTING_STATUSES, SightingLimiter, sightingKey, type ClientSelfReport, type ReviewStatus,
  type Sighting, type SightingSource, type SightingStatus, type StampRecord, type Store } from './store.js';
import { classifySighting } from './rules/classify.js';
import { TerminologyClient } from './terminology.js';
import { StaleOfferRecovery, UnofferedModels, type Follower, type OfferRecovery } from './follow.js';
import { ADMIN_PAGE } from './admin-page.js';
import { FAVICON } from './favicon.js';
import { N as normalise } from './rules/table.js';
import type { OverlayInput } from './store.js';
import { Table, type MatchTable as MatchTableData } from './rules/table.js';
import { COLLABORATION, type Collaboration, type Provenance } from './rules/collaboration.js';
import { stamp } from './rules/stamp.js';
import { identify } from './rules/identify.js';
import { resolve, fields as contributorFields, type Contributor } from './rules/resolve.js';
import { bylineName, renderCreditLine } from './rules/credit.js';
import { validate } from './rules/collaboration.js';
import type { Frame } from './rules/identify.js';
import { probeFrame, suggestFromProbe, validateClientRule } from './client-rules.js';
import { isOffered, suggestOffers, unoffered, type Curated, type OfferEntry } from './offers.js';

export const MAX_BODY_BYTES = 1_000_000;

export interface AppOptions {
  store: Store;
  access: RequestAccessConfig;
  matchTablePath: string;
  /** terminology-mcp base URL, for proposals. Defaults to the LAN address. */
  terminologyUrl?: string;
  limiter?: SightingLimiter;
  /** Follows generative-systems and keeps the runtime table at matchTablePath current. */
  follower?: Follower;
  /** The repo's data/clients.json, for its infrastructure rules and note on export. */
  clientsFilePath?: string;
  /** Test hook: JWKS for Access tokens. */
  keys?: JWTVerifyGetKey;
}

class HttpError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers });
  res.end(text);
}

async function readJson(req: IncomingMessage, empty?: Record<string, never>): Promise<unknown> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    total += (chunk as Buffer).length;
    if (total > MAX_BODY_BYTES) throw new HttpError(413, 'Request body is too large.');
    chunks.push(chunk as Buffer);
  }
  if (!total && empty) return empty;
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new HttpError(400, 'Request body is not valid JSON.'); }
}

const header = (req: IncomingMessage, name: string) => {
  const v = req.headers[name];
  return Array.isArray(v) ? v[0] : v;
};

/** Match table, re-read when the file changes so a rebuilt table is served without a restart. */
class MatchTable {
  private fileVersion = '';
  private text = '';
  private sources: unknown = null;
  private table: Table | null = null;
  constructor(private path: string) {}
  current() {
    const { ino, mtimeMs } = statSync(this.path);
    const fileVersion = `${ino}:${mtimeMs}`;
    if (fileVersion !== this.fileVersion) {
      const text = readFileSync(this.path, 'utf8');
      const table = new Table(JSON.parse(text) as MatchTableData);
      this.text = text; this.sources = table.t.sources ?? null; this.table = table; this.fileVersion = fileVersion;
    }
    return { text: this.text, sources: this.sources, table: this.table! };
  }
}

/** terminology-mcp refuses proposal evidence over 4 KiB of JSON (its src/model.ts). */
export const EVIDENCE_LIMIT = 4096;

/**
 * Proposal evidence from a sighting, kept under EVIDENCE_LIMIT: distinct names and titles, the latest
 * versions and user agents with counts of the rest, dates, count, the review note, and where the full
 * sighting lives. Lists shrink, then the note is cut, until it fits.
 */
export function sightingEvidence(s: Sighting): Record<string, unknown> {
  const build = (keep: number, note: string | null) => {
    const latest = (list: string[]) => list.slice(-keep);
    return {
      source: 'provenance-mcp sightings', sighting: s.key,
      fullRecord: 'GET /api/sightings on provenance-mcp (LAN: http://provenance-mcp.localdomain:8000)',
      names: s.names.slice(0, Math.max(keep, 1)), titles: s.titles.slice(0, keep),
      versions: latest(s.versions), versionsTotal: s.versions.length,
      userAgents: latest(s.userAgents), userAgentsTotal: s.userAgents.length,
      sources: s.sources, firstSeen: s.firstSeen, lastSeen: s.lastSeen, count: s.count,
      ...(note ? { reviewNote: note } : {}),
    };
  };
  const size = (v: unknown) => Buffer.byteLength(JSON.stringify(v), 'utf8');
  for (const keep of [10, 5, 3, 1]) {
    const evidence = build(keep, s.note);
    if (size(evidence) <= EVIDENCE_LIMIT) return evidence;
  }
  let note = s.note ?? '';
  let evidence = build(1, note || null);
  while (size(evidence) > EVIDENCE_LIMIT && note) { note = note.slice(0, Math.floor(note.length / 2)); evidence = build(1, note || null); }
  return evidence;
}

const clipText = (v: unknown, max = 200) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);

/** Keep only what describes the client. Anything else a caller sends is dropped, never stored. */
export function sanitizeFrame(raw: unknown): Frame {
  const f = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const obj = (v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null);
  const ci = obj(f.clientInfo);
  const turn = obj(obj(f.meta)?.['x-codex-turn-metadata']);
  const oauth = obj(f.oauth);
  return {
    clientInfo: ci ? { name: clipText(ci.name), title: clipText(ci.title), version: clipText(ci.version), model: clipText(ci.model) } : null,
    userAgent: clipText(f.userAgent),
    metaKeys: Array.isArray(f.metaKeys) ? f.metaKeys.filter((k): k is string => typeof k === 'string').slice(0, 50).map(k => k.slice(0, 100)) : [],
    meta: turn ? { 'x-codex-turn-metadata': { model: clipText(turn.model), reasoning_effort: clipText(turn.reasoning_effort) } } : null,
    oauth: oauth ? { clientId: clipText(oauth.clientId), redirectUri: clipText(oauth.redirectUri, 500) } : null,
  };
}

export function createApp(options: AppOptions) {
  const { store, access, keys } = options;
  const limiter = options.limiter ?? new SightingLimiter();
  const table = new MatchTable(options.matchTablePath);
  const terminology = new TerminologyClient(options.terminologyUrl ?? 'http://terminology-mcp.localdomain:8000');

  const sight = async (report: ClientSelfReport, source: SightingSource) => {
    if (typeof report.name !== 'string' || !report.name.trim()) return null;
    const key = sightingKey(report.name);
    if (!limiter.allow(key, !(await store.getSighting(key)))) return null;
    const s = await store.recordSighting(report, source);
    return s ? (await classify(s.key)) ?? s : null;
  };

  /** Apply automatic classification to one sighting; reviewer decisions are left alone. */
  const classify = async (key: string) => {
    const s = await store.getSighting(key);
    if (!s) return null;
    const review = classifySighting(table.current().table, s);
    if (!review || (review.status === s.status && (review.system ?? null) === s.system && (review.note ?? null) === s.note)) return s;
    return (await store.setReview(key, review, { onlyIfAutomatic: true })) ?? store.getSighting(key);
  };
  const reclassifyAll = async () => {
    let changed = 0;
    for (const s of await store.listSightings()) {
      const before = JSON.stringify([s.status, s.system, s.note]);
      const after = await classify(s.key);
      if (after && JSON.stringify([after.status, after.system, after.note]) !== before) changed += 1;
    }
    return changed;
  };
  const logFailure = (message: string) => (error: unknown) => console.error(JSON.stringify({ message, error: String(error) }));
  options.follower?.onTableChanged(() => { reclassifyAll().catch(logFailure('reclassify failed')); });
  reclassifyAll().catch(logFailure('sighting classification failed'));

  /** Every initialize carries clientInfo: record it as a silent check-in. */
  const checkIn = async (body: unknown, req: IncomingMessage) => {
    for (const message of Array.isArray(body) ? body : [body]) {
      if (!message || typeof message !== 'object') continue;
      const m = message as { method?: unknown; params?: { clientInfo?: Record<string, unknown> } };
      const info = m.method === 'initialize' ? m.params?.clientInfo : undefined;
      if (info && typeof info.name === 'string') {
        const report = { name: info.name, title: info.title as string | undefined, version: info.version as string | undefined,
          userAgent: header(req, 'user-agent') ?? null };
        // The check-in event itself is kept too (rate-limited with the sighting), for pairing probes.
        if (await sight(report, 'initialize')) await store.recordCheckIn(report);
      }
    }
  };

  async function handleMcp(req: IncomingMessage, res: ServerResponse) {
    if (req.method !== 'POST') return send(res, 405, { error: 'Method not allowed.' }, { allow: 'POST' });
    const body = await readJson(req);
    await checkIn(body, req).catch(logFailure('check-in failed'));
    const mcp = createMcpServer({
      onProbe: record => {
        (async () => {
          await store.recordProbe(record);
          if (record.client.name) {
            await sight({ name: record.client.name, title: record.client.title, version: record.client.version,
              userAgent: record.userAgent }, 'probe');
          }
        })().catch(logFailure('probe persistence failed'));
      },
    });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => { void transport.close(); void mcp.close(); });
    await mcp.connect(transport);
    await transport.handleRequest(req, res, body);
  }

  async function handleStamp(req: IncomingMessage, res: ServerResponse) {
    const body = await readJson(req) as Record<string, unknown> | null;
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'Body must be an object.');
    const app = clipText(body.app, 64);
    if (!app) throw new HttpError(400, 'app is required.');
    if (typeof body.creditWorthy !== 'boolean') throw new HttpError(400, 'creditWorthy must be a boolean.');
    const mixedDefault = body.mixedDefault ?? 'humanPrimary';
    if (!(COLLABORATION as readonly unknown[]).includes(mixedDefault)) throw new HttpError(400, 'mixedDefault is not a collaboration mode.');
    const provenance = body.provenance ?? null;
    if (provenance !== null && (typeof provenance !== 'object' || Array.isArray(provenance))) {
      throw new HttpError(400, 'provenance must be an object when present.');
    }
    const modelForm = body.modelForm ?? 'id';
    if (modelForm !== 'id' && modelForm !== 'label') throw new HttpError(400, 'modelForm must be "id" or "label".');
    const frame = sanitizeFrame(body.frame);
    const result = stamp(table.current().table, {
      frame, provenance: provenance as Provenance | null, creditWorthy: body.creditWorthy, mixedDefault: mixedDefault as Collaboration,
      modelForm, reviewedNames: await store.reviewedNames(),
    });
    const c = result.client;
    const record: StampRecord = {
      capturedAt: new Date().toISOString(), app, tool: clipText(body.tool, 100), creditWorthy: body.creditWorthy,
      changed: result.changed,
      client: c.system
        ? { system: c.system, matched: c.matched, via: c.via, clientName: c.clientName, model: c.model, modelSource: c.modelSource, reasoning: c.reasoning }
        : { unidentified: true, clientName: c.clientName },
      collaboration: (result.provenance.collaboration as string | undefined) ?? null,
    };
    // Audit and sighting writes never fail the stamp: the caller's provenance is what matters.
    try {
      await store.recordStamp(record);
      if (!c.system && frame.clientInfo?.name) {
        await sight({ name: frame.clientInfo.name, title: frame.clientInfo.title ?? null, version: frame.clientInfo.version ?? null,
          userAgent: frame.userAgent ?? null }, 'stamp');
      }
    } catch (error) {
      console.error(JSON.stringify({ message: 'stamp persistence failed', error: String(error) }));
    }
    return send(res, 200, result);
  }

  /** A reviewer's decision: newSystem, altLabel (with the system it names), ignored, or back to unreviewed. */
  async function handleReview(key: string, req: IncomingMessage, res: ServerResponse) {
    const body = await readJson(req) as Record<string, unknown> | null;
    const status = body?.status;
    if (!(REVIEW_STATUSES as readonly unknown[]).includes(status)) {
      throw new HttpError(400, `status must be one of ${REVIEW_STATUSES.join(', ')}.`);
    }
    const system = clipText(body?.system, 64);
    if (status === 'altLabel' && (!system || !table.current().table.systemsBySlug.has(system))) {
      throw new HttpError(400, 'altLabel needs system: an existing generative-systems system slug.');
    }
    if (status !== 'altLabel' && system) throw new HttpError(400, 'system applies only to altLabel.');
    if (!(await store.getSighting(key))) throw new HttpError(404, 'No such sighting.');
    let updated;
    if (status === 'unreviewed') {
      await store.setReview(key, { status: 'unreviewed', automatic: true });
      updated = await classify(key);
    } else {
      updated = await store.setReview(key, { status: status as ReviewStatus, system, note: clipText(body?.note, 500), automatic: false });
    }
    return send(res, 200, { sighting: updated });
  }

  /**
   * Propose a sighting a reviewer marked newSystem to generative-systems, as a provisional system under its
   * provider. The evidence is the sighting itself. The outcome, accepted or refused, is kept on the sighting.
   */
  async function handlePropose(key: string, req: IncomingMessage, res: ServerResponse) {
    const s = await store.getSighting(key);
    if (!s) throw new HttpError(404, 'No such sighting.');
    if (s.status !== 'newSystem') throw new HttpError(409, 'Review the sighting as newSystem before proposing it.');
    const body = await readJson(req) as Record<string, unknown> | null;
    const label = clipText(body?.label, 100);
    const provider = clipText(body?.provider, 64);
    const slug = clipText(body?.slug, 64);
    if (!label) throw new HttpError(400, 'label is required: the system\'s display name.');
    if (!provider || !table.current().table.t.providers.some(p => p.slug === provider)) {
      throw new HttpError(400, 'provider must be an existing generative-systems provider slug.');
    }
    if (slug && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) throw new HttpError(400, 'slug must be lowercase words joined by hyphens.');
    let reply;
    try {
      reply = await terminology.propose({
        label, provider, slug, scopeNote: clipText(body?.scopeNote, 500), requestId: `sighting:${s.key}`,
        evidence: sightingEvidence(s),
      });
    } catch (error) {
      const sighting = await store.setProposal(key, { at: new Date().toISOString(), ok: false, status: 0, error: `terminology-mcp unreachable: ${String(error)}` });
      return send(res, 502, { sighting, error: 'terminology-mcp is unreachable.' });
    }
    const ok = reply.status === 200 || reply.status === 201;
    const term = reply.body.term as { id: string; slug: string; label: string; status: string } | undefined;
    const sighting = await store.setProposal(key, {
      at: new Date().toISOString(), ok, status: reply.status,
      ...(ok ? { term: term ? { id: term.id, slug: term.slug, label: term.label, status: term.status } : null,
        change: (reply.body.change as number | undefined) ?? null }
        : { reason: (reply.body.reason as string | undefined) ?? null, error: (reply.body.error as string | undefined) ?? null }),
    });
    // Fast path: pull the new provisional system into the table now, and let this sighting's raw names
    // identify it straight away.
    let linked = sighting;
    if (ok && term?.slug && options.follower) {
      await options.follower.tick();
      if (table.current().table.systemsBySlug.has(term.slug)) {
        linked = await store.setReview(key, { status: 'altLabel', system: term.slug, automatic: false,
          note: `Proposed as ${term.label} (provisional in generative-systems)${s.note ? `; ${s.note}` : ''}` });
      }
    }
    return send(res, ok ? 200 : 422, { sighting: linked, terminology: reply });
  }

  /**
   * Identify the client only, for calls that write nothing (e.g. CC's agent reviews). No stamp row; an
   * unidentified client name still feeds the sightings queue.
   */
  async function handleIdentify(req: IncomingMessage, res: ServerResponse) {
    const body = await readJson(req) as Record<string, unknown> | null;
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'Body must be an object.');
    const frame = sanitizeFrame(body.frame);
    const client = identify(table.current().table, frame, await store.reviewedNames());
    if (!client.system && frame.clientInfo?.name) {
      try {
        await sight({ name: frame.clientInfo.name, title: frame.clientInfo.title ?? null, version: frame.clientInfo.version ?? null,
          userAgent: frame.userAgent ?? null }, 'stamp');
      } catch (error) { console.error(JSON.stringify({ message: 'sighting failed', error: String(error) })); }
    }
    return send(res, 200, { client });
  }

  /**
   * Credit line for a document's own provenance, for renderers (iasp-mcp). Reads nothing but the request:
   * no stamp, no sighting. Errors are validation codes; the line is still rendered when it can be.
   */
  async function handleCredit(req: IncomingMessage, res: ServerResponse) {
    const body = await readJson(req) as Record<string, unknown> | null;
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'Body must be an object.');
    const params = (body.params ?? {}) as Record<string, unknown>;
    if (typeof params !== 'object' || Array.isArray(params)) throw new HttpError(400, 'params must be an object.');
    const t = table.current().table;
    const mixedDefault = params.mixedDefault ?? 'humanPrimary';
    if (!(COLLABORATION as readonly unknown[]).includes(mixedDefault)) throw new HttpError(400, 'mixedDefault is not a collaboration mode.');
    const templates = params.templates ?? {};
    if (!templates || typeof templates !== 'object' || Array.isArray(templates)
        || Object.values(templates).some(v => typeof v !== 'string' || v.length > 300)) {
      throw new HttpError(400, 'templates must map template ids to strings of at most 300 characters.');
    }
    const merged = { ...t.t.credit.templates, ...(templates as Record<string, string>) };
    if (params.preferred !== undefined && (typeof params.preferred !== 'string' || !(params.preferred in merged))) {
      throw new HttpError(400, `preferred must be a template id: ${Object.keys(merged).join(', ')}.`);
    }
    if (params.maxLength !== undefined && (!Number.isInteger(params.maxLength) || (params.maxLength as number) < 20 || (params.maxLength as number) > 2000)) {
      throw new HttpError(400, 'maxLength must be an integer from 20 to 2000.');
    }
    const authors = Array.isArray(params.authors) ? params.authors.filter((a): a is string => typeof a === 'string') : [];
    const prov = body.provenance;
    const errors = validate(t, prov, { authors });
    const valid = !!prov && typeof prov === 'object' && !Array.isArray(prov);
    const list = valid && Array.isArray((prov as Provenance).contributors) ? (prov as Provenance).contributors as unknown[] : [];
    const contributors = list.map((c, index) => {
      if (!(typeof c === 'string' && c.trim()) && !(c && typeof c === 'object' && !Array.isArray(c)
          && typeof (c as { name?: unknown }).name === 'string' && (c as { name: string }).name.trim())) {
        return { index, valid: false };
      }
      const r = resolve(t, c as Contributor);
      return {
        index, valid: true, name: contributorFields(c as Contributor).name, kind: r.kind,
        system: r.system.slug ? { slug: r.system.slug, label: r.system.label, status: r.system.status, match: r.system.match } : null,
        model: r.model.match === 'none' ? null : { id: r.model.id, name: r.model.name, pickerLabel: r.model.pickerLabel,
          local: r.model.local, written: r.model.written, match: r.model.match },
        bylineName: r.kind === 'generative' ? bylineName(t, c as Contributor) : null,
        warnings: r.warnings,
      };
    });
    const warnings = contributors.flatMap(c => ('warnings' in c ? (c.warnings as string[]) : []).map(code => ({ index: c.index, code })));
    const renderable = valid && list.length > 0 && !errors.some(e => e === 'contributorInvalid' || e === 'kindInvalid');
    const creditLine = renderable
      ? renderCreditLine(t, prov as Provenance, {
          mixedDefault: mixedDefault as Collaboration, templates: templates as Record<string, string>,
          ...(params.preferred !== undefined ? { preferred: params.preferred as string } : {}),
          ...(params.maxLength !== undefined ? { maxLength: params.maxLength as number } : {}),
        })
      : null;
    return send(res, 200, { creditLine, contributors, warnings, errors, matchTable: t.t.sources });
  }

  /** Add (no id) or edit an overlay entry. The served table is rebuilt at once. */
  async function saveOverlay(req: IncomingMessage, res: ServerResponse, id?: number) {
    if (id !== undefined && !(await store.getOverlay(id))) throw new HttpError(404, 'No such overlay entry.');
    const body = await readJson(req) as Record<string, unknown> | null;
    const t = table.current().table;
    const label = clipText(body?.label, 100);
    if (!label) throw new HttpError(400, 'label is required.');
    const local = body?.local === true;
    const model = clipText(body?.model, 200);
    if (local && model) throw new HttpError(400, 'A local exception has no models.dev id.');
    if (!local && !model) throw new HttpError(400, 'model (a models.dev provider/id) is required unless local is set.');
    const row = model ? t.modelsById.get(model.toLowerCase()) : null;
    if (model && !row) throw new HttpError(400, `${model} is not in the models.dev snapshot. Use provider/id, or mark it local.`);
    const systems = Array.isArray(body?.systems) ? [...new Set(body.systems.filter((x): x is string => typeof x === 'string'))] : [];
    const unknown = systems.filter(x => !t.systemsBySlug.has(x));
    if (unknown.length) throw new HttpError(400, `Unknown systems: ${unknown.join(', ')}.`);
    const input: OverlayInput = { label, model: row ? row.id : null, local, systems, note: clipText(body?.note, 500) };
    // The entry must still reach some picker: a system-specific entry's systems may all be curated without
    // it, and a general one is offered by no system when every system is curated. Checked under the lock.
    const reachable = (savedId: number, curated: Curated) => {
      const probe: OfferEntry = { id: savedId, label, model: input.model, systems };
      if (unoffered([probe], curated, t.t.systems.map(x => x.slug)).length) {
        throw new HttpError(409, systems.length
          ? `No picker would offer "${label}": ${systems.join(', ')} ${systems.length > 1 ? 'are' : 'is'} unknown.`
          : `No picker would offer "${label}": every system is curated. Name the systems that should offer it in "Only for systems".`);
      }
    };
    let entry;
    try { entry = await store.saveOverlay(input, id, reachable); } catch (error) {
      if (error instanceof HttpError) throw error;
      if (/duplicate label/.test(String(error))) throw new HttpError(409, `Another entry already uses the label "${label}".`);
      throw error;
    }
    await options.follower?.rebuildTable();
    return send(res, id === undefined ? 201 : 200, { entry, revision: await store.overlayRevision() });
  }

  /** What one system's picker offers: its mode, the offered entry ids, and a suggested list for curating. */
  async function offersFor(slug: string) {
    const t = table.current().table;
    const system = t.systemsBySlug.get(slug);
    if (!system) throw new HttpError(404, 'No such system.');
    const [entries, curated] = await Promise.all([store.listOverlay(), store.listCurated()]);
    return {
      system: { slug, label: system.label, provider: system.provider, sets: system.sets ?? [],
        makerLabel: system.provider ? t.makers.get(system.provider) ?? null : null },
      mode: curated.has(slug) ? 'curated' : 'open',
      offered: entries.filter(e => isOffered(slug, e, curated)).map(e => e.id),
      suggested: suggestOffers(t, slug, entries),
    };
  }

  async function setOffers(slug: string, req: IncomingMessage, res: ServerResponse) {
    const t = table.current().table;
    if (!t.systemsBySlug.has(slug)) throw new HttpError(404, 'No such system.');
    const body = await readJson(req) as Record<string, unknown> | null;
    const mode = body?.mode;
    if (mode !== 'open' && mode !== 'curated') throw new HttpError(400, 'mode must be "open" or "curated".');
    const ids = body?.entries;
    if (!Array.isArray(ids) || ids.some(x => !Number.isInteger(x))) throw new HttpError(400, 'entries must be a list of overlay entry ids.');
    const slugs = t.t.systems.map(x => x.slug);
    try {
      await store.setOffers(slug, mode, [...new Set(ids as number[])], (entries: OfferEntry[], curated: Curated) => {
        const orphans = unoffered(entries, curated, slugs);
        if (orphans.length) {
          throw new HttpError(409, `No picker would offer ${orphans.map(e => '"' + e.label + '"').join(', ')}. Keep ${orphans.length > 1 ? 'them' : 'it'} here, offer ${orphans.length > 1 ? 'them' : 'it'} elsewhere first, or delete ${orphans.length > 1 ? 'them' : 'it'}.`);
        }
      });
    } catch (error) {
      if (error instanceof HttpError) throw error;
      if (error instanceof OfferConflict) throw new HttpError(409, error.message);
      if (/unknown overlay entries/.test(String(error))) throw new HttpError(400, (error as Error).message);
      throw error;
    }
    await options.follower?.rebuildTable();
    return send(res, 200, { ...(await offersFor(slug)), revision: await store.overlayRevision() });
  }

  /** Add (no id) or edit a client rule, optionally moving it. The served table is rebuilt and sightings reclassified. */
  async function saveClientRule(req: IncomingMessage, res: ServerResponse, id?: number) {
    if (!(await store.clientRulesSeeded())) throw new HttpError(409, 'Client rules are not seeded yet: restart the service to seed them from data/clients.json.');
    const existing = id === undefined ? null : await store.getClientRule(id);
    if (id !== undefined && !existing) throw new HttpError(404, 'No such client rule.');
    const body = await readJson(req) as Record<string, unknown> | null;
    const position = body?.position;
    if (position !== undefined && (!Number.isInteger(position) || (position as number) < 0)) throw new HttpError(400, 'position must be a whole number from 0.');
    let rule;
    if (body?.moveOnly === true && existing) rule = existing.rule;
    else {
      try { rule = validateClientRule(table.current().table, body); } catch (error) { throw new HttpError(400, (error as Error).message); }
    }
    const entry = await store.saveClientRule(rule, { id, position: position as number | undefined });
    return afterClientRules(res, id === undefined ? 201 : 200, { entry });
  }

  async function afterClientRules(res: ServerResponse, status: number, body: Record<string, unknown>) {
    await options.follower?.rebuildTable();
    const reclassified = await reclassifyAll();
    return send(res, status, { ...body, revision: await store.clientRulesRevision(), reclassified });
  }

  async function previewClientRule(req: IncomingMessage, res: ServerResponse) {
    if (!(await store.clientRulesSeeded())) throw new HttpError(409, 'Restart the service to seed client rules.');
    const body = await readJson(req) as Record<string, unknown> | null;
    const probeId = body?.probeId;
    const position = body?.position;
    if (typeof probeId !== 'number' || !Number.isSafeInteger(probeId) || probeId < 1) throw new HttpError(400, 'Choose a probe to preview.');
    if (position !== undefined && (typeof position !== 'number' || !Number.isSafeInteger(position) || position < 0)) {
      throw new HttpError(400, 'position must be a whole number from 0.');
    }
    const probe = await store.getProbe(probeId);
    if (!probe) throw new HttpError(404, 'No such probe.');
    const [entries, reviewed, checkIns] = await Promise.all([
      store.listClientRules(), store.reviewedNames(),
      probe.userAgent ? store.checkInsNear(probe.userAgent, new Date(probe.capturedAt)) : [],
    ]);
    const t = table.current().table;
    let draft;
    try { draft = validateClientRule(t, body); } catch (error) { throw new HttpError(400, (error as Error).message); }
    const frame = probeFrame(probe, checkIns[0]);
    const currentRules = t.t.clients ?? [];
    const proposedRules = entries.map(e => e.rule);
    proposedRules.splice(Math.min(position ?? proposedRules.length, proposedRules.length), 0, draft);
    const preview = (rules: typeof proposedRules) => {
      let winner = null;
      const identity = identify(t, frame, reviewed, rules, rule => {
        winner = { position: rules.indexOf(rule) + 1, system: rule.system, draft: rule === draft };
      });
      return { system: identity.system, matched: identity.matched, via: identity.via, winner };
    };
    return send(res, 200, { current: preview(currentRules), proposed: preview(proposedRules) });
  }

  const clientsFile = options.clientsFilePath ?? fileURLToPath(new URL('../data/clients.json', import.meta.url));

  async function route(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const path = url.pathname;
    if (path === '/api/health' && req.method === 'GET') {
      return send(res, 200, { ok: true, matchTable: table.current().sources });
    }
    // The tab icon is public: a browser may fetch it without the Access cookie, and it reveals nothing.
    if (path === '/favicon.svg' && (req.method === 'GET' || req.method === 'HEAD')) {
      res.writeHead(200, { 'content-type': 'image/svg+xml; charset=utf-8', 'cache-control': 'public, max-age=86400',
        'x-content-type-options': 'nosniff' });
      return void res.end(req.method === 'HEAD' ? undefined : FAVICON);
    }
    const auth = await authorizeRequest(req, path, access, keys);
    if (auth.via === 'public') throw new HttpError(403, 'Sign in through Cloudflare Access.');
    // Writes from a browser must come from this origin (the admin page); API clients send no Origin.
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      const origin = header(req, 'origin');
      if (origin) {
        let ok = false;
        try { ok = new URL(origin).host.toLowerCase() === String(req.headers.host ?? '').toLowerCase(); } catch { ok = false; }
        if (!ok) throw new HttpError(403, 'Cross-origin write refused.');
      }
    }
    if (path === '/admin' && req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store',
        'content-security-policy': "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'",
        'x-frame-options': 'DENY' });
      return void res.end(ADMIN_PAGE);
    }
    if (path === '/api/overlay' && req.method === 'GET') {
      const [entries, curated] = await Promise.all([store.listOverlay(), store.listCurated()]);
      const slugs = table.current().table.t.systems.map(x => x.slug);
      return send(res, 200, { revision: await store.overlayRevision(),
        curated: Object.fromEntries([...curated].map(([k, v]) => [k, [...v]])),
        // offeredTo is null for a general entry offered everywhere and empty when no picker offers it.
        entries: entries.map(e => {
          const to = slugs.filter(slug => isOffered(slug, e, curated));
          return { ...e, offeredTo: !e.systems.length && to.length && to.length === slugs.length ? null : to };
        }) });
    }
    const offers = /^\/api\/offers\/([a-z0-9-]+)$/.exec(path);
    if (offers && req.method === 'GET') return send(res, 200, await offersFor(offers[1]));
    if (offers && req.method === 'PUT') return setOffers(offers[1], req, res);
    if (path === '/api/overlay/export' && req.method === 'GET') {
      return send(res, 200, {
        revision: await store.overlayRevision(),
        exportedFrom: 'provenance-mcp admin', exportedAt: new Date().toISOString(),
        note: 'Curated layer over models.dev, edited in provenance-mcp\'s admin page. Each entry maps a picker label to a models.dev provider/id, or is a flagged local exception. Entries without systems apply to every system.',
        entries: (await store.listOverlay()).map(e => ({ label: e.label, model: e.model, ...(e.local ? { local: true } : {}),
          ...(e.systems.length ? { systems: e.systems } : {}), ...(e.note ? { note: e.note } : {}) })),
        ...await (async () => {
          const [entries, curated] = await Promise.all([store.listOverlay(), store.listCurated()]);
          if (!curated.size) return {};
          const labels = new Map(entries.map(e => [e.id, e.label]));
          return { curated: Object.fromEntries([...curated].map(([k, v]) => [k, entries.filter(e => v.has(e.id)).map(e => labels.get(e.id)!)])) };
        })(),
      }, { 'content-disposition': 'attachment; filename="overlay.json"' });
    }
    if (path === '/api/overlay' && req.method === 'POST') return saveOverlay(req, res);
    const overlayItem = /^\/api\/overlay\/(\d+)$/.exec(path);
    if (overlayItem && req.method === 'PUT') return saveOverlay(req, res, Number(overlayItem[1]));
    if (overlayItem && req.method === 'DELETE') {
      if (!(await store.deleteOverlay(Number(overlayItem[1])))) throw new HttpError(404, 'No such overlay entry.');
      await options.follower?.rebuildTable();
      return send(res, 200, { revision: await store.overlayRevision() });
    }
    if (path === '/api/models' && req.method === 'GET') {
      const q = normalise(url.searchParams.get('q') ?? '');
      const t = table.current().table;
      if (q.length < 2) return send(res, 200, { models: [] });
      const hits = t.t.models.filter(m => m.id.toLowerCase().includes(q) || normalise(m.name).includes(q))
        .sort((a, b) => Number(!t.makers.has(a.provider)) - Number(!t.makers.has(b.provider)) || a.id.localeCompare(b.id))
        .slice(0, 25).map(m => ({ id: m.id, name: m.name, maker: t.makers.has(m.provider) }));
      return send(res, 200, { models: hits });
    }
    if (path === '/api/credit-templates' && req.method === 'GET') return send(res, 200, table.current().table.t.credit);
    if (path === '/api/systems' && req.method === 'GET') {
      const t = table.current().table;
      return send(res, 200, { systems: t.t.systems.map(x => ({ slug: x.slug, label: x.label, status: x.status, provider: x.provider, sets: x.sets ?? [] })),
        providers: t.t.providers, makers: t.t.makers, sources: t.t.sources });
    }
    if (path === '/mcp') return handleMcp(req, res);
    if (path === '/api/match-table' && req.method === 'GET') {
      return send(res, 200, table.current().text, { 'cache-control': 'no-cache' });
    }
    if (path === '/api/sightings' && req.method === 'GET') {
      const status = url.searchParams.get('status');
      if (status && !(SIGHTING_STATUSES as readonly string[]).includes(status)) throw new HttpError(400, 'Unknown status.');
      return send(res, 200, { sightings: await store.listSightings((status as SightingStatus | null) ?? undefined) });
    }
    if (path === '/api/sightings/reclassify' && req.method === 'POST') return send(res, 200, { changed: await reclassifyAll() });
    if (path === '/api/follow' && req.method === 'GET') {
      if (!options.follower) throw new HttpError(404, 'Not following generative-systems.');
      return send(res, 200, await options.follower.status());
    }
    if (path === '/api/follow/tick' && req.method === 'POST') {
      if (!options.follower) throw new HttpError(404, 'Not following generative-systems.');
      await options.follower.tick();
      return send(res, 200, await options.follower.status());
    }
    if (path === '/api/follow/resolve' && req.method === 'POST') {
      if (!options.follower) throw new HttpError(404, 'Not following generative-systems.');
      const body = await readJson(req, {}) as { offerRecovery?: Partial<OfferRecovery> } | null;
      const recovery = body?.offerRecovery;
      if (recovery !== undefined && (!recovery || typeof recovery.log !== 'string' || typeof recovery.version !== 'number'
        || !Number.isSafeInteger(recovery.version) || !Array.isArray(recovery.labels)
        || recovery.labels.some(label => typeof label !== 'string'))) {
        throw new HttpError(400, 'Offer recovery requires the checked log, version, and model labels.');
      }
      try { return send(res, 200, await options.follower.resolveHold(recovery as OfferRecovery | undefined)); }
      catch (error) {
        if (error instanceof UnofferedModels) return send(res, 409, { error: error.message, offerRecovery: error.recovery });
        if (error instanceof StaleOfferRecovery) throw new HttpError(409, error.message);
        throw error;
      }
    }
    const review = /^\/api\/sightings\/([^/]+)\/review$/.exec(path);
    if (review && req.method === 'POST') return handleReview(decodeURIComponent(review[1]), req, res);
    const propose = /^\/api\/sightings\/([^/]+)\/propose$/.exec(path);
    if (propose && req.method === 'POST') return handlePropose(decodeURIComponent(propose[1]), req, res);
    if (path === '/api/sightings' && req.method === 'POST') {
      const body = await readJson(req) as Partial<ClientSelfReport> | null;
      if (!body || typeof body.name !== 'string' || !body.name.trim()) throw new HttpError(400, 'name is required.');
      const s = await sight({ name: body.name, title: body.title ?? null, version: body.version ?? null,
        userAgent: body.userAgent ?? null }, 'forward');
      return send(res, s ? 202 : 429, s ? { accepted: true, key: s.key } : { accepted: false, error: 'Rate limited.' });
    }
    if (path === '/api/probes' && req.method === 'GET') {
      const [probes, sightings, reviewed] = await Promise.all([store.listProbes(), store.listSightings(), store.reviewedNames()]);
      const t = table.current().table;
      const byKey = new Map(sightings.map(s => [s.key, s]));
      return send(res, 200, { probes: await Promise.all(probes.map(async p => {
        const near = p.userAgent ? await store.checkInsNear(p.userAgent, new Date(p.capturedAt)) : [];
        return { ...p, suggestion: suggestFromProbe(t, p, near, byKey, reviewed) };
      })) });
    }
    if (path === '/api/clients' && req.method === 'GET') {
      return send(res, 200, { seeded: await store.clientRulesSeeded(), revision: await store.clientRulesRevision(),
        entries: await store.listClientRules(), infrastructure: table.current().table.t.infrastructure ?? [] });
    }
    if (path === '/api/clients/export' && req.method === 'GET') {
      const file = existsSync(clientsFile) ? JSON.parse(readFileSync(clientsFile, 'utf8')) as Record<string, unknown> : {};
      return send(res, 200, {
        note: file.note ?? 'Client identification rules, in priority order. First match wins.',
        revision: await store.clientRulesRevision(), exportedFrom: 'provenance-mcp admin', exportedAt: new Date().toISOString(),
        clients: (await store.listClientRules()).map(e => e.rule),
        infrastructure: file.infrastructure ?? table.current().table.t.infrastructure ?? [],
      }, { 'content-disposition': 'attachment; filename="clients.json"' });
    }
    if (path === '/api/clients/preview' && req.method === 'POST') return previewClientRule(req, res);
    if (path === '/api/clients' && req.method === 'POST') return saveClientRule(req, res);
    const clientItem = /^\/api\/clients\/(\d+)$/.exec(path);
    if (clientItem && req.method === 'PUT') return saveClientRule(req, res, Number(clientItem[1]));
    if (clientItem && req.method === 'DELETE') {
      if (!(await store.deleteClientRule(Number(clientItem[1])))) throw new HttpError(404, 'No such client rule.');
      return afterClientRules(res, 200, {});
    }
    if (path === '/api/stamp' && req.method === 'POST') return handleStamp(req, res);
    if (path === '/api/identify' && req.method === 'POST') return handleIdentify(req, res);
    if (path === '/api/credit' && req.method === 'POST') return handleCredit(req, res);
    if (path === '/api/stamps' && req.method === 'GET') {
      const limit = Math.min(Math.max(Number(url.searchParams.get('limit') ?? 100) || 100, 1), 1000);
      return send(res, 200, { stamps: await store.listStamps(limit, url.searchParams.get('app') ?? undefined) });
    }
    throw new HttpError(404, 'Not found.');
  }

  return createServer((req, res) => {
    route(req, res).catch(error => {
      const status = error instanceof AccessError || error instanceof HttpError ? error.status : 500;
      if (status === 500) console.error(JSON.stringify({ message: 'request failed', error: String(error) }));
      if (!res.headersSent) send(res, status, { error: status === 500 ? 'Internal error.' : error.message });
      else res.end();
    });
  });
}
