import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { toNodeHandler } from '@modelcontextprotocol/node';
import type { JWTVerifyGetKey } from 'jose';
import { AccessError, authorizeRequest, type RequestAccessConfig } from './access.js';
import { PER_REQUEST_CLIENT_INFO, createMcpServer } from './mcp.js';
import { REVIEW_STATUSES, SIGHTING_STATUSES, RetiredModelError, SightingLimiter, modelKey, sightingKey, type ClientSelfReport, type ReviewStatus,
  type ProbeRecord, type Sighting, type SightingSource, type SightingStatus, type StampRecord, type Store } from './store.js';
import { classifySighting } from './rules/classify.js';
import { TerminologyClient } from './terminology.js';
import type { Follower } from './follow.js';
import { ADMIN_PAGE } from './admin-page.js';
import { FAVICON } from './favicon.js';
import { publicPage } from './public-page.js';
import { currentBuild } from './builds.js';
import { VERSION, deploymentRecord } from './deployment.js';
import { N as normalise } from './rules/table.js';
import type { OverlayInput } from './store.js';
import type { ModelSync } from './models.js';
import { Table, type MatchTable as MatchTableData } from './rules/table.js';
import { COLLABORATION, type Collaboration, type Provenance } from './rules/collaboration.js';
import { reconcile, stamp } from './rules/stamp.js';
import { identify } from './rules/identify.js';
import { resolve, fields as contributorFields, type Contributor } from './rules/resolve.js';
import { bylineName, renderCreditLine, type CreditParams } from './rules/credit.js';
import { applyEdit, editorView, EditError, fieldsProblem, provenanceProblem, selectedModels, type EditFields, type EditOptions } from './rules/edit.js';
import { validate } from './rules/collaboration.js';
import type { Frame } from './rules/identify.js';
import { probeFrame, suggestFromProbe, validateClientRule } from './client-rules.js';
import { isOffered, matchOfferImport, servedSystems, suggestOffers } from './offers.js';

/**
 * The editor element, served as it is (DESIGN.md, "Editor element"). tsc doesn't copy it to dist, so it is
 * read from the shipped src tree: ../src from src/ (tsx) and from dist/ (production) is the same file.
 */
const EDITOR_ELEMENT = readFileSync(fileURLToPath(new URL('../src/elements/provenance-editor.js', import.meta.url)), 'utf8');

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
  /** Keeps the models.dev copy current. */
  modelSync?: ModelSync;
  /** The repo's data/clients.json, for its infrastructure rules and note on export. */
  clientsFilePath?: string;
  /** Test hook: JWKS for Access tokens. */
  keys?: JWTVerifyGetKey;
  /** deployed.json written by tools/deploy.py. Defaults beside the state directory. */
  deploymentFile?: string;
}

class HttpError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

/** Credit-line parameters from a request (POST /api/credit params, POST /api/edit options). */
function creditParams(t: Table, params: Record<string, unknown>): CreditParams {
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
  for (const flag of ['suffixes', 'collapseFamilies'] as const) {
    if (params[flag] !== undefined && typeof params[flag] !== 'boolean') throw new HttpError(400, `${flag} must be true or false.`);
  }
  return {
    mixedDefault: mixedDefault as Collaboration, templates: templates as Record<string, string>,
    ...(params.preferred !== undefined ? { preferred: params.preferred as string } : {}),
    ...(params.maxLength !== undefined ? { maxLength: params.maxLength as number } : {}),
    ...(params.suffixes !== undefined ? { suffixes: params.suffixes as boolean } : {}),
    ...(params.collapseFamilies !== undefined ? { collapseFamilies: params.collapseFamilies as boolean } : {}),
  };
}

function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers });
  res.end(text);
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    total += (chunk as Buffer).length;
    if (total > MAX_BODY_BYTES) throw new HttpError(413, 'Request body is too large.');
    chunks.push(chunk as Buffer);
  }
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
  private legacyText = '';
  private pickerText = '';
  private sources: unknown = null;
  private table: Table | null = null;
  constructor(private path: string) {}
  current() {
    const { ino, mtimeMs } = statSync(this.path);
    const fileVersion = `${ino}:${mtimeMs}`;
    if (fileVersion !== this.fileVersion) {
      const text = readFileSync(this.path, 'utf8');
      const table = new Table(JSON.parse(text) as MatchTableData);
      const { modelAliases, ...rest } = table.t;
      const scopes = new Map(rest.overlay.map(entry => [entry.label, entry.systems]));
      this.legacyText = rest.schema === 1 && !modelAliases ? text : JSON.stringify({ ...rest, schema: 1,
        overlay: (modelAliases ?? rest.overlay).map(alias => {
          const systems = scopes.get(alias.label);
          return systems?.length ? { ...alias, systems } : alias;
        }) });
      this.pickerText = rest.schema === 2 ? text : JSON.stringify({ ...rest, schema: 2,
        modelAliases: modelAliases ?? rest.overlay.map(({ systems: _systems, ...alias }) => alias),
        overlay: rest.overlay.filter(e => e.systems?.length && !e.retirement) });
      this.sources = table.t.sources ?? null; this.table = table; this.fileVersion = fileVersion;
    }
    return { legacyText: this.legacyText, pickerText: this.pickerText, sources: this.sources, table: this.table! };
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
const today = () => new Date().toISOString().slice(0, 10);

function calendarDate(value: unknown, field: string): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new HttpError(400, `${field} must be a date in YYYY-MM-DD form.`);
  }
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.valueOf()) || parsed.toISOString().slice(0, 10) !== value || value > today()) {
    throw new HttpError(400, `${field} must be a valid date no later than today.`);
  }
  return value;
}

const obj = (v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null);

/** Keep only what describes the client. Anything else a caller sends is dropped, never stored. */
export function sanitizeFrame(raw: unknown): Frame {
  const f = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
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

function sendFavicon(req: IncomingMessage, res: ServerResponse) {
  res.writeHead(200, { 'content-type': 'image/svg+xml; charset=utf-8', 'cache-control': 'public, max-age=86400',
    'x-content-type-options': 'nosniff' });
  res.end(req.method === 'HEAD' ? undefined : FAVICON);
}

function sendCatalog(table: MatchTable, req: IncomingMessage, res: ServerResponse, url: URL, showAdmin: boolean) {
  const models = url.searchParams.get('models');
  const html = publicPage(table.current().table, {
    showAdmin,
    query: url.searchParams.get('q') ?? '',
    modelView: models === 'retired' || models === 'all' ? models : 'current',
  });
  res.writeHead(200, {
    'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store',
    'content-security-policy': "default-src 'self'; style-src 'unsafe-inline'; img-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
    'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer',
  });
  res.end(req.method === 'HEAD' ? undefined : html);
}

/**
 * The app for visitors only, on a port of its own, so a firewall can let the public tunnel reach it and nothing else
 * here. It has no store, never reads an Access token, and has no LAN exception: whoever asks, and whatever headers
 * they send, they get the catalog and its icon, and a 404 for the rest.
 */
export function createPublicApp(options: { matchTablePath: string }) {
  const table = new MatchTable(options.matchTablePath);
  return createServer((req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      if (url.pathname !== '/' && url.pathname !== '/favicon.svg') return void send(res, 404, { error: 'Not found.' });
      if (req.method !== 'GET' && req.method !== 'HEAD') return void res.writeHead(405, { allow: 'GET, HEAD' }).end();
      if (url.pathname === '/favicon.svg') sendFavicon(req, res);
      else sendCatalog(table, req, res, url, false);
    } catch (error) {
      console.error(JSON.stringify({ message: 'public request failed', error: String(error) }));
      if (!res.headersSent) send(res, 500, { error: 'Internal error.' });
      else res.end();
    }
  });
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

  /**
   * Record a silent check-in from what the client says about itself: the initialize handshake's clientInfo
   * (2025-era protocols), or the clientInfo a 2026-07-28 client puts in every request's _meta envelope.
   * Both pair with probes by user agent; sightings are rate-limited, so per-request reports stay cheap.
   */
  const checkIn = async (body: unknown, req: IncomingMessage) => {
    for (const message of Array.isArray(body) ? body : [body]) {
      if (!message || typeof message !== 'object') continue;
      const m = message as { method?: unknown; params?: { clientInfo?: unknown; _meta?: Record<string, unknown> } };
      const handshake = m.method === 'initialize';
      const raw = handshake ? m.params?.clientInfo : m.params?._meta?.[PER_REQUEST_CLIENT_INFO];
      const info = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : undefined;
      if (info && typeof info.name === 'string') {
        const report = { name: info.name, title: typeof info.title === 'string' ? info.title : undefined,
          version: typeof info.version === 'string' ? info.version : undefined, userAgent: header(req, 'user-agent') ?? null };
        // The check-in event itself is kept too (rate-limited with the sighting), for pairing probes.
        if (await sight(report, handshake ? 'initialize' : 'request')) await store.recordCheckIn(report);
      }
    }
  };

  /**
   * One handler for both protocol eras: 2026-07-28 requests (per-request envelope) are served on the modern
   * path, and 2025-era requests, including initialize, by the SDK's stateless legacy fallback. Each request
   * gets a fresh server instance, as before.
   */
  const mcpHandler = toNodeHandler(createMcpHandler(() => createMcpServer({
    onProbe: record => {
      (async () => {
        await store.recordProbe(record);
        if (record.client.name) {
          await sight({ name: record.client.name, title: record.client.title, version: record.client.version,
            userAgent: record.userAgent }, 'probe');
        }
      })().catch(logFailure('probe persistence failed'));
    },
  }), { legacy: 'stateless', onerror: logFailure('mcp handler error') }), { onerror: logFailure('mcp adapter error') });

  async function handleMcp(req: IncomingMessage, res: ServerResponse) {
    if (req.method !== 'POST') return send(res, 405, { error: 'Method not allowed.' }, { allow: 'POST' });
    const body = await readJson(req);
    await checkIn(body, req).catch(logFailure('check-in failed'));
    await mcpHandler(req, res, body);
  }

  /**
   * A probe relayed by another server, for clients this service cannot see directly (stdio). The record is
   * rebuilt from known fields only: metadata keys but never their values, clientInfo name/title/version, and
   * no Access assertion, which only a direct request can carry.
   */
  async function handleRelayedProbe(req: IncomingMessage, res: ServerResponse) {
    const body = obj(await readJson(req));
    const p = obj(body?.probe);
    if (!body || !p) throw new HttpError(400, 'Body must be { probe, transport, via }.');
    const transport = body.transport ?? 'stdio';
    if (transport !== 'stdio' && transport !== 'http') throw new HttpError(400, 'transport must be "stdio" or "http".');
    const via = clipText(body.via, 64);
    if (!via) throw new HttpError(400, 'via is required: the relaying server.');
    const info = (v: unknown) => {
      const o = obj(v);
      return o ? { name: clipText(o.name), title: clipText(o.title), version: clipText(o.version) } : null;
    };
    const client = info(p.client) ?? { name: null, title: null, version: null };
    const captured = typeof p.capturedAt === 'string' ? new Date(p.capturedAt) : null;
    const now = new Date();
    const record: ProbeRecord = {
      // A relay forwards at once; a missing, unparsable or future time is replaced by the receipt time.
      capturedAt: captured && !Number.isNaN(captured.getTime()) && captured <= now ? captured.toISOString() : now.toISOString(),
      label: clipText(p.label, 100),
      client,
      metaKeys: Array.isArray(p.metaKeys)
        ? [...new Set((p.metaKeys as unknown[]).map(k => clipText(k, 200)).filter((k): k is string => !!k && k !== 'progressToken'))].sort().slice(0, 50)
        : [],
      perRequestClientInfo: info(p.perRequestClientInfo),
      userAgent: clipText(p.userAgent),
      protocolVersion: clipText(p.protocolVersion, 32),
      access: null,
      transport,
      via,
    };
    await store.recordProbe(record);
    if (client.name) {
      await sight({ name: client.name, title: client.title, version: client.version, userAgent: record.userAgent }, 'probe');
    }
    return send(res, 201, { probe: record });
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
    if (body.storeKind !== undefined && typeof body.storeKind !== 'boolean') throw new HttpError(400, 'storeKind must be true or false.');
    const frame = sanitizeFrame(body.frame);
    const result = stamp(table.current().table, {
      frame, provenance: provenance as Provenance | null, creditWorthy: body.creditWorthy, mixedDefault: mixedDefault as Collaboration,
      modelForm, storeKind: body.storeKind === true, reviewedNames: await store.reviewedNames(),
    });
    const c = result.client;
    const record: StampRecord = {
      capturedAt: new Date().toISOString(), app, tool: clipText(body.tool, 100), creditWorthy: body.creditWorthy,
      changed: result.changed,
      client: c.system
        ? { system: c.system, matched: c.matched, via: c.via, clientName: c.clientName, model: c.model, modelSource: c.modelSource, reasoning: c.reasoning }
        : { unidentified: true, clientName: c.clientName,
            ...(c.model ? { model: c.model, modelSource: c.modelSource ?? 'declared' } : {}) },
      collaboration: (result.provenance.collaboration as string | undefined) ?? null,
      ...(result.warnings.includes('retiredModel') ? { warnings: result.warnings } : {}),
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
   *
   * observe: false re-asks about a frame already seen once (a caller replaying a stored stamp). It is not a
   * fresh sighting, so nothing is recorded, and an unidentified answer carries the name's sighting status so
   * the caller can stop asking about a name a reviewer marked ignored or infrastructure.
   */
  async function handleIdentify(req: IncomingMessage, res: ServerResponse) {
    const body = await readJson(req) as Record<string, unknown> | null;
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'Body must be an object.');
    if (body.observe !== undefined && typeof body.observe !== 'boolean') throw new HttpError(400, 'observe must be a boolean.');
    const frame = sanitizeFrame(body.frame);
    const t = table.current().table;
    const identity = identify(t, frame, await store.reviewedNames());
    // The credited system's display label beside its slug, so a caller needs no table of its own.
    const client = { ...identity, label: identity.system ? t.systemsBySlug.get(identity.system)?.label ?? null : null };
    const name = frame.clientInfo?.name;
    if (!client.system && name) {
      if (body.observe === false) {
        const sighting = await store.getSighting(sightingKey(name));
        return send(res, 200, { client, ...(sighting ? { sighting: { status: sighting.status } } : {}) });
      }
      try {
        await sight({ name, title: frame.clientInfo?.title ?? null, version: frame.clientInfo?.version ?? null,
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
    const credit = creditParams(t, params);
    const authors = Array.isArray(params.authors) ? params.authors.filter((a): a is string => typeof a === 'string') : [];
    const prov = body.provenance;
    const errors = validate(t, prov, { authors });
    const valid = !!prov && typeof prov === 'object' && !Array.isArray(prov);
    const list = valid && Array.isArray((prov as Provenance).contributors) ? (prov as Provenance).contributors as unknown[] : [];
    const newIndexes = params.newContributorIndexes ?? [];
    if (!Array.isArray(newIndexes) || newIndexes.some(index => !Number.isInteger(index) || index < 0 || index >= list.length)) {
      throw new HttpError(400, 'newContributorIndexes must contain zero-based indexes into contributors.');
    }
    const newContributors = new Set(newIndexes);
    const contributors = list.map((c, index) => {
      if (!(typeof c === 'string' && c.trim()) && !(c && typeof c === 'object' && !Array.isArray(c)
          && typeof (c as { name?: unknown }).name === 'string' && (c as { name: string }).name.trim())) {
        return { index, valid: false };
      }
      const r = resolve(t, c as Contributor);
      const retiredNewModel = r.kind === 'generative' && !!r.model.retirement && newContributors.has(index);
      if (retiredNewModel && !errors.includes('retiredModel')) errors.push('retiredModel');
      return {
        index, valid: true, name: contributorFields(c as Contributor).name, kind: r.kind,
        system: r.system.slug ? { slug: r.system.slug, label: r.system.label, status: r.system.status, match: r.system.match } : null,
        model: r.model.match === 'none' ? null : { id: r.model.id, name: r.model.name, pickerLabel: r.model.pickerLabel,
          local: r.model.local, written: r.model.written, match: r.model.match,
          ...(r.model.retirement ? { retirement: r.model.retirement } : {}) },
        bylineName: r.kind === 'generative' ? bylineName(t, c as Contributor) : null,
        warnings: retiredNewModel ? [...r.warnings, 'retiredModel'] : r.warnings,
      };
    });
    const warnings = contributors.flatMap(c => ('warnings' in c ? (c.warnings as string[]) : []).map(code => ({ index: c.index, code })));
    const renderable = valid && list.length > 0 && !errors.some(e => e === 'contributorInvalid' || e === 'kindInvalid');
    const creditLine = renderable
      ? renderCreditLine(t, prov as Provenance, credit)
      : null;
    return send(res, 200, { creditLine, contributors, warnings, errors, matchTable: t.t.sources });
  }

  /**
   * The provenance editor (DESIGN.md, "Editor"): apply a person's edits to a document's provenance and return
   * it with the editor's view, or with no fields, just the view. Writes nothing: the app stores the result.
   */
  async function handleEdit(req: IncomingMessage, res: ServerResponse) {
    const body = await readJson(req) as Record<string, unknown> | null;
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'Body must be an object.');
    const raw = (body.options ?? {}) as Record<string, unknown>;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new HttpError(400, 'options must be an object.');
    const prov = body.provenance ?? null;
    const f = body.fields ?? {};
    const problem = provenanceProblem(prov) ?? fieldsProblem(f);
    if (problem) throw new HttpError(400, problem);
    if (raw.authorName !== undefined && raw.authorName !== null && typeof raw.authorName !== 'string') {
      throw new HttpError(400, 'authorName must be a string.');
    }
    if (raw.modelForm !== undefined && raw.modelForm !== 'id' && raw.modelForm !== 'label') {
      throw new HttpError(400, 'modelForm must be "id" or "label".');
    }
    for (const flag of ['normalize', 'storeKind'] as const) {
      if (raw[flag] !== undefined && typeof raw[flag] !== 'boolean') throw new HttpError(400, `${flag} must be true or false.`);
    }
    const t = table.current().table;
    const options: EditOptions = {
      ...creditParams(t, raw),
      ...(typeof raw.authorName === 'string' ? { authorName: raw.authorName } : {}),
      ...(raw.modelForm ? { modelForm: raw.modelForm as 'id' | 'label' } : {}),
      ...(raw.normalize ? { normalize: true } : {}),
      ...(raw.storeKind ? { storeKind: true } : {}),
      offers: await offeredLabels(t),
    };
    try {
      const { provenance, changed, unmatched } = applyEdit(t, prov as Provenance | null, f as EditFields, options);
      await countSelections(t, prov as Provenance | null, provenance);
      return send(res, 200, { provenance, changed, ...(options.storeKind ? { unmatched } : {}), view: editorView(t, provenance, options) });
    } catch (error) {
      if (!(error instanceof EditError)) throw error;
      return send(res, 422, { error: { code: error.code, message: error.message }, view: editorView(t, prov as Provenance | null, options) });
    }
  }

  /**
   * Count the models a person chose. One edit asks for many previews and then a save, so the same choice on the
   * same credit counts once a day. Never fails the edit.
   */
  const counted = { day: '', seen: new Set<string>() };
  async function countSelections(t: Table, prior: Provenance | null, next: Provenance) {
    try {
      const day = new Date().toISOString().slice(0, 10);
      if (counted.day !== day) Object.assign(counted, { day, seen: new Set<string>() });
      const credit = [prior?.collaboration, prior?.reviewedBy, (prior?.contributors ?? []).map(c => [contributorFields(c).name, contributorFields(c).model])];
      for (const selection of selectedModels(t, prior, next)) {
        const key = createHash('sha256').update(JSON.stringify([credit, selection.system, selection.label])).digest('hex');
        if (counted.seen.has(key)) continue;
        counted.seen.add(key);
        await store.countSelection(day, selection).catch(error => { counted.seen.delete(key); throw error; });
      }
    } catch (error) {
      console.error(JSON.stringify({ message: 'selection count failed', error: String(error) }));
    }
  }

  /** Selections per model under its current label, most selected first, with totals by month and by system. */
  async function selectionTotals() {
    const t = table.current().table;
    const models = new Map<string, { label: string; model: string | null; total: number; months: Record<string, number>; systems: Record<string, number> }>();
    const rows = await store.listSelections();
    for (const row of rows) {
      const label = (row.model && (t.pickerLabelFor(row.model) ?? t.modelsById.get(row.model.toLowerCase())?.name)) || row.label;
      const entry = models.get(normalise(label)) ?? { label, model: null, total: 0, months: {}, systems: {} };
      entry.model ??= row.model;
      entry.total += row.count;
      entry.months[row.month] = (entry.months[row.month] ?? 0) + row.count;
      entry.systems[row.system] = (entry.systems[row.system] ?? 0) + row.count;
      models.set(normalise(label), entry);
    }
    return { months: [...new Set(rows.map(r => r.month))].sort(),
      models: [...models.values()].sort((a, b) => b.total - a.total || a.label.localeCompare(b.label)) };
  }

  /** Model labels each system's picker offers (the same entries GET /api/offers/:slug serves). */
  async function offeredLabels(t: Table) {
    const [entries, curated, retirements] = await Promise.all([store.listOverlay(), store.listCurated(), store.listRetirements()]);
    const live = entries.filter(e => !retirements.has(modelKey(e)));
    return Object.fromEntries(t.t.systems.map(s => [s.slug, live.filter(e => isOffered(s.slug, e, curated)).map(e => e.label)]));
  }

  /** Make an explicitly dated correction to an older work. The caller stores the returned provenance. */
  async function correctHistoricalCredit(req: IncomingMessage, res: ServerResponse) {
    const body = await readJson(req) as Record<string, unknown> | null;
    const app = clipText(body?.app, 64);
    const reason = clipText(body?.reason, 500);
    const occurredOn = calendarDate(body?.occurredOn, 'occurredOn');
    if (!app || !reason || !occurredOn || occurredOn >= today()) throw new HttpError(400, 'app, reason and a past occurredOn date are required.');
    const mixedDefault = body?.mixedDefault ?? 'humanPrimary';
    if (!(COLLABORATION as readonly unknown[]).includes(mixedDefault)) throw new HttpError(400, 'mixedDefault is not a collaboration mode.');
    const prior = body?.provenance;
    if (!prior || typeof prior !== 'object' || Array.isArray(prior)) throw new HttpError(400, 'Pass the existing work’s provenance.');
    const before = prior as Provenance;
    if (before.contributors !== undefined && !Array.isArray(before.contributors)) {
      throw new HttpError(400, 'Existing contributors must be a list.');
    }
    const draft = body?.contributor as Record<string, unknown> | undefined;
    const name = clipText(draft?.name);
    const model = clipText(draft?.model);
    if (!name || !model) throw new HttpError(400, 'contributor needs a system name and a model.');
    const t = table.current().table;
    const resolved = resolve(t, { name, model });
    const retired = resolved.model.retirement;
    if (!resolved.system.slug || !retired) throw new HttpError(422, 'Choose a known system and a retired model.');
    if (occurredOn >= (retired.effectiveOn ?? retired.recordedAt.slice(0, 10))) {
      throw new HttpError(422, retired.effectiveOn ? 'The contribution must predate the effective retirement date.'
        : 'The contribution must predate the recording of the retirement.');
    }
    const modelId = resolved.model.id;
    const released = modelId ? t.modelsById.get(modelId.toLowerCase())?.released : null;
    if (released && /^\d{4}-\d{2}-\d{2}$/.test(released) && occurredOn < released) {
      throw new HttpError(422, 'The contribution predates the recorded model release.');
    }
    const contributors = [...(before.contributors ?? [])];
    const index = body?.contributorIndex ?? contributors.length;
    if (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index > contributors.length) {
      throw new HttpError(400, 'contributorIndex must name an existing row or the end of the list.');
    }
    const modelLabel = modelId ?? resolved.model.pickerLabel ?? model;
    const modelForm = body?.modelForm ?? 'id';
    if (modelForm !== 'id' && modelForm !== 'label') throw new HttpError(400, 'modelForm must be "id" or "label".');
    const previous = contributors[index];
    const { name: _name, model: _model, unlisted: _unlisted, kind: _kind, ...details } =
      previous && typeof previous === 'object' ? previous : {};
    const contributor = { name: resolved.system.label!, model: modelLabel };
    const nameOnly = bylineName(t, contributor);
    const roundTrip = modelForm === 'label' ? resolve(t, nameOnly) : null;
    const sameModel = roundTrip?.model.retirement && (modelId ? roundTrip.model.id === modelId
      : roundTrip.model.local && (resolved.model.localModel ? roundTrip.model.localModel === resolved.model.localModel
        : normalise(roundTrip.model.pickerLabel) === normalise(resolved.model.pickerLabel)));
    contributors[index] = sameModel && roundTrip?.system.slug === resolved.system.slug
      ? (Object.keys(details).length ? { ...details, name: nameOnly } : nameOnly) : { ...details, ...contributor };
    const candidate = { ...before, contributors };
    if (validate(t, candidate).includes('contributorInvalid')) throw new HttpError(422, 'The provenance contains an invalid contributor.');
    const provenance = reconcile(t, candidate, mixedDefault as Collaboration);
    const errors = validate(t, provenance);
    if (errors.length) return send(res, 422, { error: 'The corrected provenance is invalid.', errors });
    const warnings = [...resolved.warnings, ...(!retired.effectiveOn ? ['retirementDateUnknown'] : [])];
    const changed = JSON.stringify(before) !== JSON.stringify(provenance);
    if (changed) {
      await store.recordStamp({
        capturedAt: new Date().toISOString(), app, tool: null, creditWorthy: true, changed,
        client: { historical: true, system: resolved.system.slug, model: modelLabel },
        collaboration: provenance.collaboration ?? null, historicalCorrection: { occurredOn, reason }, warnings,
      });
    }
    return send(res, 200, { provenance, changed, creditLine: renderCreditLine(t, provenance, { mixedDefault: mixedDefault as Collaboration }), warnings });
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
    const localModel = body?.localModel;
    if (localModel !== undefined && localModel !== null
      && (!local || typeof localModel !== 'string' || localModel.length > 100 || !/^[a-z0-9]+(?:[.-][a-z0-9]+)*$/.test(localModel))) {
      throw new HttpError(400, 'localModel must be a lowercase hyphen- or dot-separated ID for a local model.');
    }
    const row = model ? t.modelsById.get(model.toLowerCase()) : null;
    if (model && !row) throw new HttpError(400, `${model} is not in the models.dev snapshot. Use provider/id, or mark it local.`);
    const systems = Array.isArray(body?.systems) ? [...new Set(body.systems.filter((x): x is string => typeof x === 'string'))] : [];
    const unknown = systems.filter(x => !t.systemsBySlug.has(x));
    if (unknown.length) throw new HttpError(400, `Unknown systems: ${unknown.join(', ')}.`);
    const input: OverlayInput = { label, model: row ? row.id : null, local, localModel, systems, note: clipText(body?.note, 500) };
    let entry;
    try { entry = await store.saveOverlay(input, id, calendarDate(body?.removedOn, 'removedOn')); } catch (error) {
      if (/duplicate label/.test(String(error))) throw new HttpError(409, `Another entry already uses the label "${label}".`);
      throw error;
    }
    await options.follower?.rebuildTable();
    return send(res, id === undefined ? 201 : 200, { entry, revision: await store.overlayRevision() });
  }

  async function retireModel(id: number, req: IncomingMessage, res: ServerResponse) {
    const body = await readJson(req) as Record<string, unknown> | null;
    const effectiveOn = calendarDate(body?.effectiveOn, 'effectiveOn');
    const note = clipText(body?.note, 500);
    const t = table.current().table;
    const retirement = await store.retireModel(id, { effectiveOn, note }, id => t.modelsById.get(id.toLowerCase()));
    if (!retirement) throw new HttpError(404, 'No such overlay entry.');
    await options.follower?.rebuildTable();
    return send(res, 200, { retirement, revision: await store.overlayRevision() });
  }

  /** What one system's picker offers: its mode, the offered entry ids, and a suggested list for curating. */
  async function offersFor(slug: string) {
    const t = table.current().table;
    const system = t.systemsBySlug.get(slug);
    if (!system) throw new HttpError(404, 'No such system.');
    const [all, curated, retirements, removals] = await Promise.all([
      store.listOverlay(), store.listCurated(), store.listRetirements(), store.listOfferRemovals(slug),
    ]);
    const entries = all.filter(e => !retirements.has(modelKey(e)));
    return {
      system: { slug, label: system.label, provider: system.provider, sets: system.sets ?? [],
        makerLabel: t.makers.get(t.makerForProvider(system.provider) ?? '') ?? null },
      mode: curated.has(slug) ? 'curated' : 'open',
      offered: entries.filter(e => isOffered(slug, e, curated)).map(e => e.id),
      suggested: suggestOffers(t, slug, entries),
      removals,
    };
  }

  /** Match a copied model list to catalog entries. The caller adds the hits to a draft; nothing is saved. */
  async function matchOffers(req: IncomingMessage, res: ServerResponse) {
    const body = await readJson(req) as Record<string, unknown> | null;
    const text = body?.text;
    if (typeof text !== 'string' || !text.trim()) throw new HttpError(400, 'text must be a list of model names.');
    if (text.length > 100_000) throw new HttpError(400, 'The list is too long.');
    const [all, retirements] = await Promise.all([store.listOverlay(), store.listRetirements()]);
    const entries = all.filter(e => !retirements.has(modelKey(e))).map(e => ({ id: e.id, label: e.label, model: e.model }));
    return send(res, 200, matchOfferImport(text, entries));
  }

  async function setOffers(slug: string, req: IncomingMessage, res: ServerResponse) {
    const t = table.current().table;
    if (!t.systemsBySlug.has(slug)) throw new HttpError(404, 'No such system.');
    const body = await readJson(req) as Record<string, unknown> | null;
    const mode = body?.mode;
    if (mode !== 'open' && mode !== 'curated') throw new HttpError(400, 'mode must be "open" or "curated".');
    const ids = body?.entries;
    if (!Array.isArray(ids) || ids.some(x => !Number.isInteger(x))) throw new HttpError(400, 'entries must be a list of overlay entry ids.');
    try {
      await store.setOffers(slug, mode, [...new Set(ids as number[])], calendarDate(body?.removedOn, 'removedOn'));
    } catch (error) {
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
  const deploymentFile = options.deploymentFile ?? join(
    process.env.PROVENANCE_STATE_DIR ?? (process.env.PROVENANCE_DB ? dirname(process.env.PROVENANCE_DB) : process.cwd()),
    'deployed.json');

  async function route(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const path = url.pathname;
    if ((path === '/api/health' || path === '/health') && req.method === 'GET') {
      return send(res, 200, { ok: true, service: 'provenance-mcp', version: VERSION,
        deployed: await deploymentRecord(deploymentFile), matchTable: table.current().sources });
    }
    // The tab icon is public: a browser may fetch it without the Access cookie, and it reveals nothing.
    if (path === '/elements/provenance-editor.js' && (req.method === 'GET' || req.method === 'HEAD')) {
      // The editor element (DESIGN.md, "Editor element"). Apps serve it from their own origin, proxied.
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-cache',
        'x-content-type-options': 'nosniff' });
      return void res.end(req.method === 'HEAD' ? undefined : EDITOR_ELEMENT);
    }
    if (path === '/favicon.svg' && (req.method === 'GET' || req.method === 'HEAD')) return sendFavicon(req, res);
    await authorizeRequest(req, path, access, keys);
    // The catalog at / is also the public page on provenance.majerus.us, which has a port of its own (createPublicApp).
    if (path === '/' && (req.method === 'GET' || req.method === 'HEAD')) return sendCatalog(table, req, res, url, true);
    if (path === '/') {
      res.writeHead(405, { allow: 'GET, HEAD' });
      return void res.end();
    }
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
      const [entries, curated, retirements] = await Promise.all([store.listOverlay(), store.listCurated(), store.listRetirements()]);
      const t = table.current().table;
      const slugs = t.t.systems.map(x => x.slug);
      return send(res, 200, { revision: await store.overlayRevision(),
        curated: Object.fromEntries([...curated].map(([k, v]) => [k, [...v]])),
        entries: entries.map(e => {
          const retirement = retirements.get(modelKey(e));
          const row = e.model ? t.modelsById.get(e.model.toLowerCase()) : null;
          const maker = t.makerOf(row);
          const build = retirement ? null : currentBuild(e.label, row?.name);
          return { ...e, ...(maker ? { maker } : {}), ...(build ? { build } : {}), ...(retirement ? { retirement } : {}), offeredTo: retirement ? [] : servedSystems(e, curated, slugs) };
        }) });
    }
    if (path === '/api/offers/match' && req.method === 'POST') return matchOffers(req, res);
    const offers = /^\/api\/offers\/([a-z0-9-]+)$/.exec(path);
    if (offers && req.method === 'GET') return send(res, 200, await offersFor(offers[1]));
    if (offers && req.method === 'PUT') return setOffers(offers[1], req, res);
    if (path === '/api/overlay/export' && req.method === 'GET') {
      const active = table.current().table.systemsBySlug;
      const [entries, curated, retirements] = await Promise.all([
        store.listOverlay(), store.listCurated(), store.listRetirements({ includeUndone: true }),
      ]);
      const activeLists = [...curated].filter(([slug]) => active.has(slug));
      return send(res, 200, {
        revision: await store.overlayRevision(),
        exportedFrom: 'provenance-mcp admin', exportedAt: new Date().toISOString(),
        note: 'Curated layer over models.dev, edited in provenance-mcp\'s admin page. Each entry maps a picker label to a models.dev provider/id, or is a flagged local exception. Entries without systems are aliases only unless a curated picker explicitly lists them.',
        entries: entries.map(e => {
          const systems = e.systems.filter(slug => active.has(slug));
          return { label: e.label, model: e.model, ...(e.local ? { local: true } : {}),
            ...(e.localModel ? { localModel: e.localModel } : {}), ...(systems.length ? { systems } : {}), ...(e.note ? { note: e.note } : {}) };
        }),
        ...(retirements.size ? { retirements: [...retirements.values()] } : {}),
        ...(activeLists.length ? { curated: Object.fromEntries(activeLists.map(([slug, ids]) =>
          [slug, entries.filter(e => ids.has(e.id)).map(e => e.label)])) } : {}),
      }, { 'content-disposition': 'attachment; filename="overlay.json"' });
    }
    if (path === '/api/overlay' && req.method === 'POST') return saveOverlay(req, res);
    const retirement = /^\/api\/overlay\/(\d+)\/retire$/.exec(path);
    if (retirement && req.method === 'POST') return retireModel(Number(retirement[1]), req, res);
    if (retirement && req.method === 'DELETE') {
      const version = url.searchParams.get('version');
      if (!version) throw new HttpError(400, 'Pass the current retirement version.');
      const undone = await store.undoModelRetirement(Number(retirement[1]), version);
      if (!undone) throw new HttpError(404, 'No such model retirement.');
      await options.follower?.rebuildTable();
      return send(res, 200, { retirement: undone, revision: await store.overlayRevision() });
    }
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
      const hits = t.t.models.filter(m => !m.retirement && (m.id.toLowerCase().includes(q) || normalise(m.name).includes(q)))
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
      const current = table.current();
      const schema = url.searchParams.get('schema') ?? '1';
      if (schema !== '1' && schema !== '2') throw new HttpError(400, 'Supported match table schemas are 1 and 2.');
      if (schema === '2' && url.searchParams.get('view') === 'credit') throw new HttpError(400, 'The credit compatibility view uses schema 1.');
      return send(res, 200, schema === '2' ? current.pickerText : current.legacyText, { 'cache-control': 'no-cache' });
    }
    if (path === '/api/sightings' && req.method === 'GET') {
      const status = url.searchParams.get('status');
      if (status && !(SIGHTING_STATUSES as readonly string[]).includes(status)) throw new HttpError(400, 'Unknown status.');
      return send(res, 200, { sightings: await store.listSightings((status as SightingStatus | null) ?? undefined) });
    }
    if (path === '/api/sightings/reclassify' && req.method === 'POST') return send(res, 200, { changed: await reclassifyAll() });
    if (path === '/api/models/sync' || path === '/api/models/dismiss') {
      const sync = options.modelSync;
      if (!sync) throw new HttpError(404, 'Not syncing models.dev.');
      if (path === '/api/models/sync' && req.method === 'GET') return send(res, 200, { ...(await sync.status()), attention: await sync.attention() });
      if (path === '/api/models/sync' && req.method === 'POST') {
        const body = await readJson(req) as Record<string, unknown> | null;
        const status = await sync.sync({ force: body?.force === true });
        return send(res, 200, { ...status, attention: await sync.attention() });
      }
      if (path === '/api/models/dismiss' && req.method === 'POST') {
        const key = (await readJson(req) as Record<string, unknown> | null)?.key;
        if (typeof key !== 'string' || !(await sync.attention()).some(item => item.key === key)) throw new HttpError(404, 'No such notice.');
        await store.dismissModelNotice(key);
        return send(res, 200, { attention: await sync.attention() });
      }
    }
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
      return send(res, 200, await options.follower.resolveHold());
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
    if (path === '/api/probes' && req.method === 'POST') return handleRelayedProbe(req, res);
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
    if (path === '/api/edit' && req.method === 'POST') return handleEdit(req, res);
    if (path === '/api/credit/correct' && req.method === 'POST') return correctHistoricalCredit(req, res);
    if (path === '/api/selections' && req.method === 'GET') return send(res, 200, await selectionTotals());
    if (path === '/api/stamps' && req.method === 'GET') {
      const limit = Math.min(Math.max(Number(url.searchParams.get('limit') ?? 100) || 100, 1), 1000);
      return send(res, 200, { stamps: await store.listStamps(limit, url.searchParams.get('app') ?? undefined) });
    }
    throw new HttpError(404, 'Not found.');
  }

  return createServer((req, res) => {
    route(req, res).catch(error => {
      const status = error instanceof AccessError || error instanceof HttpError ? error.status : error instanceof RetiredModelError ? 409 : 500;
      if (status === 500) console.error(JSON.stringify({ message: 'request failed', error: String(error) }));
      if (!res.headersSent) send(res, status, { error: status === 500 ? 'Internal error.' : error.message });
      else res.end();
    });
  });
}
