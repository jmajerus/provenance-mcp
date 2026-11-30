import { CLIENT_INFO_META_KEY, McpServer, PROTOCOL_VERSION_META_KEY } from '@modelcontextprotocol/server';
import { z } from 'zod';
import type { ProbeRecord } from './store.js';

/** The 2026-07-28 protocol carries clientInfo on every request under this _meta key. */
export const PER_REQUEST_CLIENT_INFO = CLIENT_INFO_META_KEY;

export interface ProbeContext {
  /** Persist the record and update the sightings queue. Must never throw into the tool. */
  onProbe(record: ProbeRecord): void;
}

const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 200) : null);

/**
 * Claims that can say which application or OAuth client a token was issued to. Never the user:
 * sub, email, name, ip, country, identity and custom claims are reduced to their names only.
 */
const CLIENT_CLAIMS = ['aud', 'azp', 'client_id', 'cid', 'type', 'iss', 'service_token_id', 'common_name', 'policy_id'];
/** Inside an object claim such as `oauth`: fields that describe the OAuth client, not the user. */
const OAUTH_CLIENT_FIELDS = ['client_id', 'client_name', 'azp', 'client_redirect_uri', 'client_redirect_uris', 'redirect_uri', 'redirect_uris', 'scope', 'grant_type',
  'software_id', 'software_version'];

function describeObjectClaim(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { type: Array.isArray(value) ? 'array' : typeof value };
  const v = value as Record<string, unknown>;
  const fields: Record<string, unknown> = {};
  for (const name of OAUTH_CLIENT_FIELDS) if (name in v) fields[name] = v[name];
  return { keys: Object.keys(v).sort(), fields };
}

/**
 * Decode the Access assertion's payload without verifying it. The route has already verified it,
 * and this only reports its shape for calibration.
 */
export function describeAccessAssertion(token: string | undefined): ProbeRecord['access'] {
  if (!token) return null;
  try {
    const payload = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8'));
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
    const claims: Record<string, unknown> = {};
    for (const name of CLIENT_CLAIMS) if (name in payload) claims[name] = payload[name];
    if ('oauth' in payload) claims.oauth = describeObjectClaim(payload.oauth);
    return { claimNames: Object.keys(payload).sort(), claims };
  } catch { return null; }
}

/** Lower-cased header map from the web-standard request the v2 SDK hands to tools. */
function headersOf(req: Request | undefined): Record<string, string> | undefined {
  if (!req) return undefined;
  const out: Record<string, string> = {};
  req.headers.forEach((value, name) => { out[name] = value; });
  return out;
}

/** Build a probe record from what the client says about itself. Nothing about the user or session. */
export function buildProbeRecord(
  label: string | null,
  meta: Record<string, unknown> | undefined,
  headers: Record<string, string | string[] | undefined> | undefined,
  now = new Date(),
): ProbeRecord {
  const raw = meta?.[PER_REQUEST_CLIENT_INFO];
  const info = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : null;
  const header = (name: string) => {
    const v = headers?.[name];
    return str(Array.isArray(v) ? v[0] : v);
  };
  return {
    capturedAt: now.toISOString(),
    label: str(label),
    client: { name: str(info?.name), title: str(info?.title), version: str(info?.version) },
    metaKeys: meta ? Object.keys(meta).filter(k => k !== 'progressToken').sort() : [],
    perRequestClientInfo: info ? { name: str(info.name), title: str(info.title), version: str(info.version) } : null,
    userAgent: header('user-agent'),
    protocolVersion: header('mcp-protocol-version') ?? str(meta?.[PROTOCOL_VERSION_META_KEY]),
    access: describeAccessAssertion((() => {
      const v = headers?.['cf-access-jwt-assertion'];
      return Array.isArray(v) ? v[0] : v;
    })()),
  };
}

/**
 * provenance-mcp deliberately offers agents a single tool. Provenance is stamped by write servers at
 * their own invocation boundary, never by agents calling a tool (docs/DESIGN.md, principle 3). The probe
 * exists to calibrate client identification, and it is what the Cloudflare MCP server definition and
 * the Authoring MCP Portal connect to.
 */
export function createMcpServer(ctx: ProbeContext) {
  const server = new McpServer({ name: 'provenance-mcp', version: '0.1.0' }, {
    instructions: 'Provenance is recorded automatically by the servers you write through. ' +
      'You never need to call a tool here unless asked to calibrate client identification with probe_mcp_client.',
  });
  server.registerTool('probe_mcp_client', {
    title: 'Probe MCP client identity',
    description: 'Return and record how this MCP client identifies itself (clientInfo, request metadata keys, ' +
      'user agent). Call once per client when calibrating attribution; label is any short client name you choose ' +
      '(for example cursor, codex, claude-code, claude-web). Attribution reads the call frame, not the label. ' +
      'Nothing about you or your session is stored.',
    inputSchema: z.object({ label: z.string().min(1).max(100).optional() }),
    annotations: { readOnlyHint: true, idempotentHint: false, openWorldHint: false },
  }, async ({ label }, call) => {
    // The SDK lifts the 2026-07-28 envelope keys (clientInfo, protocol version, capabilities) off _meta;
    // put them back so the record sees the call frame as the client sent it.
    const envelope = call.mcpReq.envelope as Record<string, unknown> | undefined;
    const sent = call.mcpReq._meta as Record<string, unknown> | undefined;
    const meta = envelope || sent ? { ...envelope, ...sent } : undefined;
    const record = buildProbeRecord(label ?? null, meta, headersOf(call.http?.req));
    try { ctx.onProbe(record); } catch (error) {
      console.error(JSON.stringify({ message: 'probe persistence failed', error: String(error) }));
    }
    return {
      content: [{ type: 'text', text: JSON.stringify({ probe: record }, null, 2) }],
      structuredContent: { probe: record } as unknown as Record<string, unknown>,
    };
  });
  return server;
}
