# provenance-mcp

Shared AI provenance for the authoring apps (Concept Clusters, iasp-build,
iasp-mcp). It holds:

- the shared design, in [docs/DESIGN.md](docs/DESIGN.md);
- a design for optional [approvals](docs/approvals.md), not built and not scheduled;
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
| `GET /` | Public read-only catalog at `https://provenance.majerus.us/`: systems, model aliases and which systems offer them, credit templates, and client identification rules. Nothing on the page changes the catalog. |
| `POST /mcp` | MCP, stateless, on the v2 server SDK: 2026-07-28 clients are served on the per-request envelope, 2025-era clients by the stateless legacy fallback. One read-only tool, `probe_mcp_client`, for calibrating client identification. Every `initialize`, and every 2026-07-28 request's envelope clientInfo, is recorded as a silent check-in. |
| `GET /admin` | The admin page: model overlay editor, client rules editor, sightings review, stamps, models chosen in the editor, probes (with rule drafts), follow status, credit templates (read-only). |
| `GET /api/overlay`, `POST /api/overlay`, `PUT`/`DELETE /api/overlay/{id}` | The model overlay, owned by the service (seeded from data/overlay.json on first start). Edits take effect at once in the served table. |
| `GET /api/overlay/export` | The overlay as an overlay.json file, with curated lists and retirement records, for committing back to the repo. |
| `POST /api/overlay/{id}/retire` | Retire the model across all pickers while retaining its credit aliases. Optional `effectiveOn` date and `note`. |
| `DELETE /api/overlay/{id}/retire?version=…` | Undo retirement and restore picker assignments that are still configured. Send the retirement record's `version`, or its `recordedAt` for records created before versions were added. |
| `GET /api/offers/{system}`, `PUT /api/offers/{system}` | GET returns recorded offers, suggestions and recent removals. PUT accepts `{mode: "open" \| "curated", entries: [overlay ids], removedOn?}`. Open uses model assignments; curated saves an exact list. Both require explicit offers. |
| `GET /api/clients`, `POST /api/clients`, `PUT`/`DELETE /api/clients/{id}` | Client identification rules, in priority order, owned by the service (seeded once from data/clients.json). A body may carry `position` (0-based) to place the rule; `{moveOnly: true, position}` moves it. Edits take effect at once and reclassify sightings. |
| `GET /api/clients/export` | The rules as a clients.json file, with the repo file's infrastructure rules, for committing back. |
| `POST /api/clients/preview` | Evaluate a rule draft against a stored probe. Send the rule fields, `probeId`, and optional zero-based `position`. Returns the current and proposed match and the winning rule in each case. |
| `GET /api/models?q=` | Search the models.dev copy (maker rows first), for the editor. |
| `GET /api/systems`, `GET /api/credit-templates` | Read-only views of the served table. |
| `GET /api/health`, `GET /health` | Liveness, the software `version`, the `deployed` record (branch, commit, time), and the match table's `sources`. Open without Access. |
| `GET /api/match-table` | The match table in schema 1, with the full credit alias catalog in `overlay`. Request `?schema=2` for explicit picker offers in `overlay` and the complete credit alias catalog in `modelAliases`. |
| `GET /api/sightings` | The client sightings queue (`?status=` to filter). |
| `POST /api/sightings/{key}/review` | A reviewer's decision: `{status: "newSystem" \| "altLabel" \| "ignored" \| "unreviewed", system?, note?}`. `altLabel` names the existing system slug. |
| `POST /api/sightings/{key}/propose` | Propose a `newSystem` sighting to terminology-mcp: `{label, provider, slug?, scopeNote?}`. |
| `POST /api/sightings/reclassify` | Re-run automatic classification after the match table changes. |
| `POST /api/stamp` | The stamping service for write servers: frame + provenance + `creditWorthy` (and optional `modelForm`, `storeKind`) → identified client, updated provenance, credit line. See docs/DESIGN.md, "Stamping service". |
| `POST /api/credit` | Credit line and validation for a document’s provenance. Optional params include `mixedDefault`, `preferred`, `maxLength`, `templates`, `authors`, and `newContributorIndexes` (zero-based rows to check for retired models during authoring). No stamp, no sighting. |
| `POST /api/edit` | The provenance editor: apply a person's edits (`fields`: your `part`, agent `rows`, `identify`, `add`, `reviewedBy`) to a document's provenance, with `options` (`authorName` from the app's sign-in, `modelForm`, `normalize` (rewrite every agent row into the stored form the credit line prints), `storeKind` (store every written row as an object with an explicit `kind`; with it the response lists `unmatched` names stored as human by default), `mixedDefault`, `suffixes`, `collapseFamilies`, and the credit params). Returns `{provenance, changed, view}`, or 422 `{error: {code, message}, view}`. With no `fields`, just the view. Stores nothing about the document; a model chosen adds to `GET /api/selections`. See DESIGN.md, "Editor". |
| `GET /elements/provenance-editor.js` | The `<provenance-editor>` element that draws `/api/edit`'s view and posts its `fields`. Apps proxy it and the edit endpoint through their own origin. See DESIGN.md, "Editor element". |
| `POST /api/credit/correct` | Correct an older work’s credit to a retired model. Pass the existing provenance, `app`, `contributor: {name, model}`, a past `occurredOn` date, and `reason`. Optional `contributorIndex` replaces a row, otherwise a row is appended. The caller stores the returned provenance. |
| `POST /api/identify` | Identify the client from a frame without stamping (no audit row). |
| `GET /api/stamps` | Recent stamp audit rows (`?app=` to filter). |
| `GET /api/selections` | Models people chose in the editor, most chosen first: totals by month and by system. See DESIGN.md, "Selections". |
| `POST /api/sightings` | Forwarded sightings from write servers: `{name, title?, version?, userAgent?}`. |
| `GET /api/probes` | Recent probe records, each with a `suggestion`: the paired initialize check-ins, how the client identifies today, and a draft rule. |
| `POST /api/probes` | A probe relayed by another server for clients this service can't see directly (stdio): `{probe: ProbeRecord, transport: "stdio" \| "http", via: "<relaying server>"}`. The record is rebuilt from known fields (metadata keys only, clientInfo name/title/version, no Access assertion) and stored with `transport` and `via`; answers `201 {probe}`. |
| `GET /api/models/sync` | How current the models.dev copy is: last sync, last error, models added lately, and `attention`, what needs a person. |
| `POST /api/models/sync` | Sync with models.dev now. `{force: true}` accepts a download that was refused for looking incomplete. |
| `POST /api/models/dismiss` | Hide one notice: `{key}` from `attention`. |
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

- **Models** opens on **By system**. Switch to **By model** to search model
  aliases or select **Add model** to open the editor beside the list. A picker label maps
  to a models.dev ID or a local model. Changes take effect at once.
  - *By model* records which systems offer an entry, such as Composer for
    Cursor. A model with no assigned systems can still match written credits.
  - *By system* shows recorded offers or **Availability unknown**. Edit an
    offer list by vendor or by individual model. The editor shows the
    system’s provider and existing choices by default. Search all models
    or show other vendors to add more.     **Import list** reads a text file of
    model names and adds the catalog entries it recognizes to the draft.
    Names with no catalog entry stay on an Unmatched card.
    **Review offer list** shows
    current offers alongside new provider suggestions. Include or remove
    individual models and review the planned additions and removals before
    saving. Saving records exactly the selected models, including
    any third-party models the system itself offers. Suggestions come from
    the provider's crosswalk entry, and the button is hidden when that
    provider is unmapped. App-specific overrides can live in the app.
  - Removing an offer affects that system. The **Offer removal history**
    records when it was entered and its effective date, if supplied.
    **Retire** is available from a model row in either view, including during an
    offer review. It removes the model from all pickers and puts it in
    **Retired**. Its aliases remain available for existing and historical credits,
    and the maker stays attached.
    Use **Undo** after retiring or **Undo retirement** in **Retired** to restore
    picker assignments that are still configured.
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

The overlay and the client rules are seeded from data/overlay.json and
data/clients.json on first start. After that the page owns them. A deploy
does not replace saved models, notes, or system lists. Use *Export* to commit
a copy back to the repo. Apps don't keep copies of the table; they query the
service. Only iasp-build ships a saved table, for when it can't reach the
service. Writes from a browser must come from the same origin.

LAN peers are admitted directly. The public catalog is a separate hostname,
`https://provenance.majerus.us/`, with no Access application: the mcp suffix
is not in the name, and the page is the host's root rather than `/mcp`. The
tunnel sends that hostname to this service. `https://provenance-mcp.majerus.us`
stays behind Access for the whole host, including `/mcp`, the same split as
the sibling servers. A visitor on the public hostname can read the catalog
and cannot update it.

Route the public hostname to port 8001 (`http://provenance-mcp.localdomain:8001`),
visitors' own port, as in the sibling services. It serves the catalog and its
icon and answers 404 to everything else, whatever headers a request carries.
On port 8000 the catalog needs Access, like everything else but health, the
icon, and the editor element.
Let the public tunnel's connector reach port 8001 and block it from port 8000,
which trusts direct LAN requests.

Sightings, check-ins and probes store only what a client says about itself:
name, title, version, user agent, and request metadata keys, and nothing about
the user or session. The rule is only for these logs of agent connections. People
who contribute to or review a work are named on purpose.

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
- `PROVENANCE_MODELS_SYNC=off`, which disables the daily models.dev sync (the last synced copy still applies);
- `PROVENANCE_OVERLAY_SEED`, the overlay seed for first start, which defaults to data/overlay.json;
- `PROVENANCE_LAN_HOSTS`;
- `PROVENANCE_PUBLIC_PORT`, the port that serves only the public catalog, default `8001`; `off` closes it;
- `TERMINOLOGY_URL`, which defaults to `http://terminology-mcp.localdomain:8000`;
- `ACCESS_TEAM_DOMAIN`.

## Provenance schema

[schema/provenance.schema.json](schema/provenance.schema.json) is the
structural JSON Schema for a work's `provenance` block. The normative checks
are `POST /api/credit`'s `errors` and the conformance fixtures.

## Models

The service syncs with [models.dev](https://models.dev) once a day. No rebuild
or deploy is needed for a new model:

- A new chat or code model from a company in the census joins the catalog, and
  the pickers of that company's own active systems.
- Names, release dates and deprecation follow models.dev. Picker labels don't
  change.
- A model that disappears keeps its record, so older credits still resolve. The
  admin page's **Status** tab asks whether to retire it.
- Lists kept by hand, such as GitHub Copilot's, are never changed. The Status
  tab names models they may be missing, and companies seen for the first time.
- A model you added by hand gets its models.dev ID once its company lists it, even
  if the spaces, hyphens or capitals differ. Its label stays. If only others list
  the name, or its company lists it as deprecated or not as a chat model, the
  Status tab asks you.
- When models.dev gives an ID in your catalog another name, the Status tab says so.
  Some companies move an ID to a newer version.
- A build date at the end of a name, such as the 1214 in "DeepSeek V4.1 Flash 1214",
  is only shown beside the entry. A new build adds no entry and causes no notice.
- A model you delete is not added again.

If a download fails or looks incomplete, the last good copy stays and the
service tries again within the hour.

## Match table

The committed table supplies the census, crosswalk and credit templates, and
the models until the first sync.
Regenerate it with [scripts/build_match_table.py](scripts/build_match_table.py)
from terminology-mcp's `/api/state`, a models.dev `api.json`,
[data/makers.json](data/makers.json), [data/overlay.json](data/overlay.json),
[data/credit.json](data/credit.json) and [data/clients.json](data/clients.json).
The census `asOf` must match the snapshot date. Deprecated models keep their
maker, and a maker's rows that models.dev has dropped are kept from the
previous table. A provider is left out of the census only when the rows under its id
are not that company's own models. Microsoft is in the census without a
models.dev catalog: MAI models are listed under GitHub Copilot and keep
Microsoft through their canonical id.

## Contributors

- John Majerus maintains the project.
- OpenAI Codex assisted with the model picker, model retirement workflows, and review fixes.
- Grok 4.7 assisted with the originator census, the provider crosswalk, and the review fixes.

## License

[PolyForm Noncommercial License 1.0.0](LICENSE.md).
