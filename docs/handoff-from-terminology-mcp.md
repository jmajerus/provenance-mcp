# Handoff from terminology-mcp (2026-11-27)

John approved the split: **provenance-mcp owns AI provenance** — client
check-ins, the sightings queue, `resolve`, and stamp concerns.
terminology-mcp keeps `generative-systems` as an ordinary vocabulary and knows
nothing about clients, models or stamps.

Design background: [AI Disclosure.md](AI%20Disclosure.md) (from iasp-build
commit 6aac162, branch `docs/ai-disclosure-proposal`).

## Decided (John, 2026-11-25 to 27)

- **Models are not kept by us.** They are models.dev ids qualified by provider
  (`anthropic/claude-opus-5-5`, `openai/gpt-6-luna`). Bare ids and display
  names resolve to the maker, not to resellers.
- **Systems and providers** live in the `generative-systems` scheme on
  terminology-mcp — the one shared source for Concept Clusters, iasp-build,
  iasp-mcp, provenance-mcp and later apps.
- The `generative-models` scheme was soft-deleted at server version 677
  (history readable at older versions; breaking `scheme-deleted` changelog entry).

## The `generative-systems` contract

The scheme's description holds the authoritative matching rules. Summary:

- Depth 0 = providers, **never matched as contributors**. Depth 1 = systems.
- A system's slug is its Concept Clusters client id. Slugs are frozen once published.
- A contributor name matches a label or alt label exactly, case-insensitive,
  optionally followed by ` (model…)`. The model is resolved against models.dev.
- Renames keep the old label as an alt label. **Retired terms still match** —
  build the match set from retired terms too.
- Slugs are unique per depth only (`cursor`, `kilo-code` exist at both depths).
- Wikidata `links` entries `{uri, match}` (exactMatch / closeMatch). Q-ids are
  links, never identifiers — key on our slugs.

As of version 695: providers anthropic, openai, google, microsoft, meta, z-ai,
cursor, kilo-code; systems chatgpt, claude, claude-code, codex, cursor, gemini,
gemini-cli, copilot, kilo-code, muse, muse-code, zcode.

## Following it

Base on the LAN (no Access needed): `http://terminology-mcp.localdomain:8000`.
Over Cloudflare Access a service token is required.

- `GET /api/state` — full snapshot; filter `scheme == "generative-systems"`.
  Includes `version` and `log` id.
- `GET /api/changes?since=N&scheme=generative-systems` — changelog since N.
  If `log` changes, the database was replaced: resnapshot.
- `GET /api/schemes/generative-systems/skos` — Turtle.
- MCP at `/mcp`: `search_terms`, `lookup`, `propose_term`.

### Subscriber loop

Our subscriber id is **`provenance-mcp`**. Full reference: terminology-mcp
`docs/following-changes.md`, sections "A subscriber's loop" and "Reporting progress".

1. **Bootstrap:** `GET /api/state?scheme=generative-systems`. Keep `log` and `version`.
2. **Tick:** `GET /api/changes?since=<version>&scheme=generative-systems`.
3. **Report progress:**
   ```
   POST /api/subscribers/provenance-mcp/progress
   {"log": "<log id>", "through": <last change fully applied>,
    "label": "provenance-mcp", "schemes": ["generative-systems"]}
   ```
   - The first report registers us.
   - `through` must never go backwards, or the server returns 409. The
     exception is `"reset": true`, sent after wiping the cursor and bootstrapping again.
   - A wrong `log` gets a 409 that carries the current log id. Treat it as "resnapshot".
   - To stop at a change we won't apply on our own, add
     `{"blocked": {"at": N, "code": "<free text>", "reason": "…"}}`.
     The next report without `blocked` clears it.
   - Report whenever the cursor advances. Also send a heartbeat every few
     minutes so `lastSeen` stays fresh.
4. **Proposals:** `POST /api/proposals` or the MCP `propose_term` tool.

Over Cloudflare Access, `/api/subscribers` and proposals need an identity.
Until service tokens land, a 4xx there means that gap. From the LAN, both work today.

## What provenance-mcp owns

1. **Client check-ins** from the MCP Portal. The portal checks its own copy of
   the scheme and only checks in unknown names. Store only client name and
   version — never user or session data.
2. **Sightings queue**: name, versions seen, first/last seen, connection count.
   Rate-limited; repeat sightings merged by normalised name.
3. **Review** of each sighting: new system → propose to `generative-systems`;
   same as existing → propose raw name as alt label (e.g. `cursor-vscode` →
   Cursor); ignore (MCP Inspector, test scripts). Use a queue, **not
   provisional terms** (retired terms still match, so retiring junk wouldn't
   stop it matching).
4. **`resolve`**: contributor name → system slug + models.dev id. Keep a
   models.dev snapshot (`https://models.dev/api.json`).
5. **Shared offline matching package** (labels, alt labels, ` (model…)` tail,
   models.dev validation, maker resolution). iasp-build uses it at build time,
   we use it at run time. Home to be agreed with iasp-build.

Known limits: only portal-connected clients are seen (hand-credited names could
be queued later); MCP clients don't report their model, so check-ins cover
systems only.

## Owed by terminology-mcp

1. Service tokens for writes over Cloudflare Access (their PLAN.md step 5).
   Until then: propose from the LAN, or leave additions to John in the editor.
2. Official-page and package/repo links (non-SKOS homepage/seeAlso link kind).
3. Scoped Wikidata mirror in a named graph on the LAN SPARQL store, weekly
   refresh with drift report; gaps drafted as QuickStatements for John.

### Status (2026-11-28)

- **Items 2 and 3 are deployed** (terminology-mcp PRs #24 and #25, commit
  179937d; store still at version 696):
  - `get_term` adds `wikidata` to each Wikidata link: label, description,
    websites, developers, inception, refresh date, and `redirectedTo` for
    merged items. `GET /api/wikidata?uri=<entity IRI>` returns the same.
  - Links may carry `homepage` or `seeAlso`. The match table passes links
    through unchanged, so nothing changes here.
  - The mirror counts only active terms: a provisional system proposed from a
    sighting enters the mirror once John confirms it.
- **`generative-systems` has `proposalSource: optional`** since version 696
  (John).
- Item 1 (service tokens) is still to come. provenance-mcp reaches
  terminology-mcp over the LAN, so it doesn't need them today.

### Status (2026-11-27)

- Item 1 (service tokens) has not started.
- Items 2 and 3 are in terminology-mcp PR #24, which is not merged or deployed yet.
  - **New link kinds:** a term's `links[].match` can now be `homepage`
    (foaf:homepage) or `seeAlso` (rdfs:seeAlso), besides the five SKOS
    mappings. Link parsers must accept both. No `generative-systems` term
    uses them yet.
  - **Wikidata mirror:** the named graph `urn:wikidata:graph:mirror` on
    `http://oxigraph.localdomain:7878` is already populated and readable over
    SPARQL. Per item it holds:
    - English rdfs:label, schema:description and skos:altLabel;
    - wdt:P31 (type), P178 (developer), P749 (parent organisation), P856 (official website) and P571 (inception);
    - owl:sameAs for merged items;
    - a role, `<urn:terminology-mcp:wikidata:role>`, with value `linked`, `discovered` or `developer`.

    After deploy, `get_term` adds a `wikidata` field to each Wikidata link.
  - **Discovery** found six chatbots from our providers that no term links to:
    Microsoft Copilot (Q116793893), Copilot for Microsoft 365 (Q117266844),
    Sparrow, Tay, Xiaoice and Zo. Adding any of them is John's call.

## Agreed order

1. service tokens (terminology-mcp)
2. sightings queue and review (us)
3. check-in from the portal
4. Concept Clusters follows `generative-systems` and drops its own discovery
