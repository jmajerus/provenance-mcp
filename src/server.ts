import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFileSync, statSync } from 'node:fs';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { JWTVerifyGetKey } from 'jose';
import { AccessError, authorizeRequest, type RequestAccessConfig } from './access.js';
import { createMcpServer } from './mcp.js';
import { SightingLimiter, sightingKey, type ClientSelfReport, type SightingSource, type Store } from './store.js';

export const MAX_BODY_BYTES = 1_000_000;

export interface AppOptions {
  store: Store;
  access: RequestAccessConfig;
  matchTablePath: string;
  limiter?: SightingLimiter;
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
  private mtime = 0;
  private text = '';
  private sources: unknown = null;
  constructor(private path: string) {}
  current() {
    const mtime = statSync(this.path).mtimeMs;
    if (mtime !== this.mtime) {
      const text = readFileSync(this.path, 'utf8');
      const parsed = JSON.parse(text) as { schema?: unknown; sources?: unknown };
      if (parsed.schema !== 1) throw new Error(`match table schema ${String(parsed.schema)} is not supported`);
      this.text = text; this.sources = parsed.sources ?? null; this.mtime = mtime;
    }
    return { text: this.text, sources: this.sources };
  }
}

export function createApp(options: AppOptions) {
  const { store, access, keys } = options;
  const limiter = options.limiter ?? new SightingLimiter();
  const table = new MatchTable(options.matchTablePath);

  const sight = (report: ClientSelfReport, source: SightingSource) => {
    if (typeof report.name !== 'string' || !report.name.trim()) return null;
    const key = sightingKey(report.name);
    if (!limiter.allow(key, !store.getSighting(key))) return null;
    return store.recordSighting(report, source);
  };

  /** Every initialize carries clientInfo: record it as a silent check-in. */
  const checkIn = (body: unknown, req: IncomingMessage) => {
    for (const message of Array.isArray(body) ? body : [body]) {
      if (!message || typeof message !== 'object') continue;
      const m = message as { method?: unknown; params?: { clientInfo?: Record<string, unknown> } };
      const info = m.method === 'initialize' ? m.params?.clientInfo : undefined;
      if (info && typeof info.name === 'string') {
        sight({ name: info.name, title: info.title as string | undefined, version: info.version as string | undefined,
          userAgent: header(req, 'user-agent') ?? null }, 'initialize');
      }
    }
  };

  async function handleMcp(req: IncomingMessage, res: ServerResponse) {
    if (req.method !== 'POST') return send(res, 405, { error: 'Method not allowed.' }, { allow: 'POST' });
    const body = await readJson(req);
    try { checkIn(body, req); } catch (error) {
      console.error(JSON.stringify({ message: 'check-in failed', error: String(error) }));
    }
    const mcp = createMcpServer({
      onProbe: record => {
        store.recordProbe(record);
        if (record.client.name) {
          sight({ name: record.client.name, title: record.client.title, version: record.client.version,
            userAgent: record.userAgent }, 'probe');
        }
      },
    });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => { void transport.close(); void mcp.close(); });
    await mcp.connect(transport);
    await transport.handleRequest(req, res, body);
  }

  async function route(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const path = url.pathname;
    if (path === '/api/health' && req.method === 'GET') {
      return send(res, 200, { ok: true, matchTable: table.current().sources });
    }
    const auth = await authorizeRequest(req, path, access, keys);
    if (auth.via === 'public') throw new HttpError(403, 'Sign in through Cloudflare Access.');
    if (path === '/mcp') return handleMcp(req, res);
    if (path === '/api/match-table' && req.method === 'GET') {
      return send(res, 200, table.current().text, { 'cache-control': 'no-cache' });
    }
    if (path === '/api/sightings' && req.method === 'GET') return send(res, 200, { sightings: store.listSightings() });
    if (path === '/api/sightings' && req.method === 'POST') {
      const body = await readJson(req) as Partial<ClientSelfReport> | null;
      if (!body || typeof body.name !== 'string' || !body.name.trim()) throw new HttpError(400, 'name is required.');
      const s = sight({ name: body.name, title: body.title ?? null, version: body.version ?? null,
        userAgent: body.userAgent ?? null }, 'forward');
      return send(res, s ? 202 : 429, s ? { accepted: true, key: s.key } : { accepted: false, error: 'Rate limited.' });
    }
    if (path === '/api/probes' && req.method === 'GET') return send(res, 200, { probes: store.listProbes() });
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
