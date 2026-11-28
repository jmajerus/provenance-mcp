/**
 * The little of terminology-mcp this service needs: look up a provider's stable term id, and propose a new
 * system to generative-systems (docs/following-changes.md in terminology-mcp, "Proposing terms").
 * LAN only for now: writes over Cloudflare Access wait on terminology-mcp's service tokens.
 */
export const SCHEME = 'generative-systems';
export const PROPOSER = 'provenance-mcp';

export interface ProposeRequest {
  label: string;
  provider: string;
  slug?: string | null;
  scopeNote?: string | null;
  evidence: Record<string, unknown>;
  requestId: string;
}

export interface TerminologyReply { status: number; body: Record<string, unknown> }

export class TerminologyClient {
  constructor(private base: string, private timeoutMs = 10_000) {}

  private async call(path: string, init?: RequestInit): Promise<TerminologyReply> {
    const res = await fetch(new URL(path, this.base), { ...init, signal: AbortSignal.timeout(this.timeoutMs) });
    let body: Record<string, unknown> = {};
    try { body = await res.json() as Record<string, unknown>; } catch { /* non-JSON error page */ }
    return { status: res.status, body };
  }

  /** Stable id of a provider (depth-0 term). Slugs repeat across depths (cursor, kilo-code), ids don't. */
  async providerId(slug: string): Promise<string | null> {
    const { status, body } = await this.call(`/api/state?scheme=${SCHEME}`);
    if (status !== 200) throw new Error(`terminology-mcp state answered ${status}`);
    const terms = (body.terms as { id: string; slug: string; depth: number; scheme: string; status: string }[] | undefined) ?? [];
    return terms.find(t => t.scheme === SCHEME && t.depth === 0 && t.slug === slug)?.id ?? null;
  }

  async propose(request: ProposeRequest): Promise<TerminologyReply> {
    const broader = await this.providerId(request.provider);
    if (!broader) return { status: 422, body: { error: `No provider ${request.provider} in ${SCHEME}.` } };
    return this.call('/api/proposals', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        scheme: SCHEME, broader, label: request.label, proposer: PROPOSER, requestId: request.requestId,
        evidence: request.evidence,
        ...(request.slug ? { slug: request.slug } : {}),
        ...(request.scopeNote ? { scopeNote: request.scopeNote } : {}),
      }),
    });
  }
}
