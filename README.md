# provenance-mcp

Shared AI provenance for the authoring apps (Concept Clusters, iasp-build,
iasp-mcp). It holds:

- the shared design, in [docs/DESIGN.md](docs/DESIGN.md);
- the conformance fixtures, in [conformance/](conformance/);
- the match table, in [tables/match-table.json](tables/match-table.json);
- a small LAN service.

The "-mcp" suffix is about *watching* MCP traffic, not offering tools.
Write servers that agents connect to directly call `POST /api/stamp` from
their own tool handlers. Agents never call a provenance tool, and read-only
applications don't stamp.

## The service

| Route | Purpose |
|---|---|
| `POST /mcp` | MCP, stateless. One read-only tool, `probe_mcp_client`, for calibrating client identification. Every `initialize` is recorded as a silent check-in. |
| `GET /admin` | The admin page: model overlay editor, client rules editor, sightings review, stamps, probes (with rule drafts), follow status, credit templates (read-only). |
| `GET /api/overlay`, `POST /api/overlay`, `PUT`/`DELETE /api/overlay/{id}` | The model overlay, owned by the service (seeded once from data/overlay.json). Edits take effect at once in the served table. |
| `GET /api/overlay/export` | The overlay as an overlay.json file, with curated systems' lists (`curated`), for committing back to the repo. |
| `GET /api/offers/{system}`, `PUT /api/offers/{system}` | What one system's picker offers: `{mode: "open" \| "curated", entries: [overlay ids]}`. GET adds a `suggested` list for curating. |
| `GET /api/clients`, `POST /api/clients`, `PUT`/`DELETE /api/clients/{id}` | Client identification rules, in priority order, owned by the service (seeded once from data/clients.json). A body may carry `position` (0-based) to place the rule; `{moveOnly: true, position}` moves it. Edits take effect at once and reclassify sightings. |
| `GET /api/clients/export` | The rules as a clients.json file, with the repo file's infrastructure rules, for committing back. |
| `POST /api/clients/preview` | Evaluate a rule draft against a stored probe. Send the rule fields, `probeId`, and optional zero-based `position`. Returns the current and proposed match and the winning rule in each case. |
| `GET /api/models?q=` | Search the models.dev snapshot (maker rows first), for the editor. |
| `GET /api/systems`, `GET /api/credit-templates` | Read-only views of the served table. |
| `GET /api/health` | Liveness, plus the match table's `sources`. The only route open without Access. |
| `GET /api/match-table` | The current match table (schema 1). |
| `GET /api/sightings` | The client sightings queue (`?status=` to filter). |
| `POST /api/sightings/{key}/review` | A reviewer's decision: `{status: "newSystem" \| "altLabel" \| "ignored" \| "unreviewed", system?, note?}`. `altLabel` names the existing system slug. |
| `POST /api/sightings/{key}/propose` | Propose a `newSystem` sighting to terminology-mcp: `{label, provider, slug?, scopeNote?}`. |
| `POST /api/sightings/reclassify` | Re-run automatic classification after the match table changes. |
| `POST /api/stamp` | The stamping service for write servers: frame + provenance + `creditWorthy` → identified client, updated provenance, credit line. See docs/DESIGN.md, "Stamping service". |
| `POST /api/credit` | Credit line for a document's own provenance, for renderers: `{provenance, params?: {mixedDefault, preferred, maxLength, templates, authors}}` → `{creditLine, contributors, warnings, errors, matchTable}`. No stamp, no sighting. |
| `POST /api/identify` | Identify the client from a frame without stamping (no audit row). |
| `GET /api/stamps` | Recent stamp audit rows (`?app=` to filter). |
| `POST /api/sightings` | Forwarded sightings from write servers: `{name, title?, version?, userAgent?}`. |
| `GET /api/probes` | Recent probe records, each with a `suggestion`: the paired initialize check-ins, how the client identifies today, and a draft rule. |
| `GET /api/follow` | How far the service has followed `generative-systems`: cursor, last tick, errors, holds. |
| `POST /api/follow/tick` | Follow now instead of waiting for the 5-minute tick. |
| `POST /api/follow/resolve` | Accept the scheme's current state after a held change (a system slug change, a scheme deletion). |

## The one MCP tool: `probe_mcp_client`

Agents get exactly one tool here, and they never need it for provenance:
write servers stamp on their own. The probe is for **calibration**: it shows
how a client identifies itself, so its identification rule can be written or
checked. Use it once whenever you connect a new client or a new version of
one, such as Claude Code, Cursor or Codex.

1. Connect the client **directly** to `https://provenance-mcp.majerus.us/mcp`,
   not through the Authoring portal, which hides the client.
2. Ask it to call `probe_mcp_client` with a short label, e.g.
   `{"label": "cursor"}`.
3. Open the admin page's **Probes** tab. Each probe is shown with the
   `initialize` check-in from the same user agent in the hour before it,
   which carries the client's name (most clients send it only there), and with how the service
   identifies the client today.
4. If it's unidentified or wrong, **Make rule** opens the Clients tab with a
   drafted rule: the check-in's name, the probe's vendor meta keys, and the
   OAuth redirect host unless it's a loopback address. The system is guessed
   from the label when the label is a system's slug or label. Check it, place
   it, save. It takes effect at once, and sightings are reclassified.

A probe records the user agent, the request metadata keys (never their
values), any per-request clientInfo, and the Cloudflare Access token's shape.
From the token, only its claim names and client fields are kept, such as
`oauth.client_redirect_uri` (`https://claude.ai/api/mcp/auth_callback` for
Claude web). The user's subject and email are never kept.

A client whose `initialize` name is exactly a system's slug or label, such as
OpenCode's `opencode`, is identified without a rule. Slugs are client ids, so
name a new system by the client's id where you can.

## Client rules

Rules are tried in order and the first match wins. A rule names a system
(and optionally `creditAs`, for the Claude-family rule) and matches on any of:
exact client names, a name pattern, titles, meta keys, user agents or OAuth
redirect hosts. Name patterns that could backtrack catastrophically (a
repeated group containing a repeat or an alternation, or a backreference) are
refused. Identification order is: rules with anything but a user agent,
then reviewed names (`altLabel` sightings), then a system's own slug or label,
then user-agent-only rules.

The rules were seeded once from [data/clients.json](data/clients.json) on
first start; the admin page owns them from then on. Use *Export clients.json*
to commit a copy back. Infrastructure rules (gateways such as the Cloudflare
portal) stay in data/clients.json and change with a deploy.

An editor extension often reports the editor's name, not its own. Put a rule
for a specific extension above the editor's generic rule, as the note on
Copilot's "Visual Studio Code" rule says.

## Sightings review

Every client name seen gets a status:

| Status | Set by | Meaning |
|---|---|---|
| `known` | automatically | A client rule recognises the name, or the name is a system's slug or label (`system` says which) |
| `infrastructure` | automatically | A gateway, such as the Cloudflare MCP portal (`mcp-client`, user agent `Cloudflare-MCP-Portal`), never a client |
| `unreviewed` | automatically | Not recognised yet |
| `newSystem` | reviewer | Propose it to `generative-systems` |
| `altLabel` | reviewer | Another name for an existing system (`system`). Propose the raw name as an alternative label. |
| `ignored` | reviewer | Test scripts, inspectors and the like |

Automatic statuses are recomputed when the table changes, on start and with
`/api/sightings/reclassify`. A reviewer's decision is never overwritten.
Classification looks only at the client's name. A user agent alone, such as
`Claude-User`, doesn't make an unknown name known.

What a decision does:

- **`altLabel`** takes effect in this service at once: stamps from a client
  with that name identify the chosen system. Raw client ids such as
  `cursor-vscode` belong here, not in the vocabulary, because authors don't
  write them in credits. A human-facing name can also go to the vocabulary as
  an alternative label once terminology-mcp has `propose_change`, which is
  planned; until then, add it in terminology-mcp's editor.
- **`newSystem`** can be proposed with `POST /api/sightings/{key}/propose`.
  That creates a provisional system under the provider, with the sighting as
  evidence and a retry-safe `requestId`. The outcome is kept on the sighting
  as `proposal`. The service then pulls the new system into its table and
  marks the sighting `altLabel` for it, so the raw name identifies it at once.
  John confirms or merges the provisional term in terminology-mcp's editor,
  or adds systems there by hand. Use the slug that Concept Clusters will use
  as the client id; slugs are frozen once published.

## Admin page

Open `/admin` on the LAN (`http://provenance-mcp.localdomain:8000/admin`), or
through the server's Access hostname.

- **Models** edits the model overlay. Search the configured picker models, or
  select **Add model** to open the editor beside the list. A picker label maps
  to a models.dev ID or a local model. Changes take effect at once.
  - *By model* edits entries. "Specific systems" makes an entry
    system-specific, such as Composer for Cursor. Naming a curated system
    there also ticks the entry in that system's list.
  - *By system* picks a system and ticks the entries its picker offers. An
    **open** system (the default) offers every general entry plus the
    system-specific ones ticked for it. The general entries are listed under
    **Inherited models**. A **curated** system offers exactly the selected
    entries. Use search to find models in the list. *Suggest* selects the entries whose model the system's provider
    makes, plus local entries named like them.
  - A change that would leave an entry offered by no system is refused: the
    served table can't express "nowhere", because an empty `systems` list
    means every system.
- **Sightings** opens on **Needs review**. Choose **Review** to link the client
  to a system, propose a new one, or ignore the sighting. **All sightings**
  includes reviewed clients and infrastructure.
- **Probes** shows calibration records paired with their check-ins. **Make rule**
  opens the draft beside the list of client rules, keeps the probe evidence
  visible, and previews which rule wins at the chosen position.
- **Clients** searches, edits, and orders identification rules. Choose a rule
  to place a draft before it, or choose **At the end**.
- **Stamps** shows the audit rows.
- **Status** shows how far the service has followed `generative-systems`,
  with "follow now" and "accept held change", plus the systems and the
  credit templates.

The overlay and the client rules are seeded once, from data/overlay.json and
data/clients.json, on first start. After that, the service owns them: edit
them on the page, and use *Export* to commit a copy back to the repo. Apps don't keep copies of the table; they query the
service. Writes from a browser must come from the same origin.

LAN peers are admitted directly. Requests that come through Cloudflare need an
Access assertion, using the same guard as terminology-mcp.

Only what a client says about itself is stored: name, title, version, user
agent, and request metadata keys. Nothing about the user or session is stored.

```sh
npm install
npm test           # runs the store on PGlite (Postgres in-process)
npm run dev        # PORT=8010, HOST=127.0.0.1 by default
```

Environment variables:

- `PORT`, `HOST`;
- `PROVENANCE_DATABASE_URL` (required): the service's Postgres database,
  `postgres://provenance:…@postgresql.localdomain/provenance`. On the host
  it's in /etc/provenance-mcp/env, never in a release;
- `PROVENANCE_DB`, the SQLite file used before Postgres, imported once on first start;
- `PROVENANCE_STATE_DIR`, the folder for the local served-table cache;
- `PROVENANCE_MATCH_TABLE`, the committed base table;
- `PROVENANCE_RUNTIME_TABLE`, the served-table cache, which defaults to `match-table.runtime.json` in the state folder;
- `PROVENANCE_FOLLOW=off`, which disables following (the overlay from the database still applies);
- `PROVENANCE_OVERLAY_SEED`, the overlay seed for first start, which defaults to data/overlay.json;
- `PROVENANCE_LAN_HOSTS`;
- `TERMINOLOGY_URL`, which defaults to `http://terminology-mcp.localdomain:8000`;
- `ACCESS_TEAM_DOMAIN`.

## Provenance schema

[schema/provenance.schema.json](schema/provenance.schema.json) is the
structural JSON Schema for a work's `provenance` block. The normative checks
are `POST /api/credit`'s `errors` and the conformance fixtures.

## Match table

Regenerate it with [scripts/build_match_table.py](scripts/build_match_table.py)
from terminology-mcp's `/api/state`, a models.dev `api.json`,
[data/overlay.json](data/overlay.json), [data/credit.json](data/credit.json) and [data/clients.json](data/clients.json).
